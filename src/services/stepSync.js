import AsyncStorage from "@react-native-async-storage/async-storage";
import axios from "axios";

// Single, shared step-tracking engine.
//
// Daily steps have two local parts, kept separately per user/day (A3):
// - device steps: counted here from pedometer readings. Both the foreground
//   poller (hooks/useDeviceStepSync) and the background TaskManager task
//   (services/stepTrackingTask) feed readings in, processed one at a time
//   against ONE persisted state, so the same steps are counted once;
// - manual steps: the dashboard's +/- and "Add steps" (saveManualSteps).
// Shown total = device + manual. Neither part ever overwrites the other.
//
// The server keeps one total per day and receives each part's changes as
// `stepsDelta` batches with a `clientRequestId`, so a retry after a lost
// response is applied only once (A6).

const BASE_URL =
  process.env.EXPO_PUBLIC_API_URL || "https://api.nutrimorph.app";
// Highest sustained cadence accepted (fast running is ~3-3.5 steps/s).
const MAX_STEPS_PER_SECOND = 4;
// A count that stays below what was already accepted for this long is
// treated as a real restart of the count (re-based instead of stalling).
const DIP_REBASE_MS = 30 * 60 * 1000;
// Uploads never hang the serialized queue.
const REQUEST_TIMEOUT_MS = 15000;
// Server limit for one stepsDelta; larger amounts go up in chunks.
const MAX_UPLOAD_DELTA = 100000;
// Automatic retries back off after failures instead of firing on every
// 5-second reading.
const RETRY_BASE_MS = 5000;
const RETRY_MAX_MS = 5 * 60 * 1000;
// Leftover uploads from earlier days are looked for at most this often.
const PAST_DAYS_SCAN_INTERVAL_MS = 60000;
// Fully uploaded per-day records older than this are deleted.
const PRUNE_AFTER_DAYS = 14;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const getUserId = (user) => String(user?._id || user?.id || "");

export const getLocalDate = (timestamp = Date.now()) => {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
};

// Shown daily total (device + manual).
export const getStepsKey = (userId, date) =>
  `dailySteps:${encodeURIComponent(userId)}:${date}`;

// Device part: pedometer state and not-yet-uploaded device steps.
export const getSensorKey = (userId, date) =>
  `stepSensorState:${encodeURIComponent(userId)}:${date}`;

// Manual part: { value, synced, uploadBatch }.
export const getManualKey = (userId, date) =>
  `manualSteps:${encodeURIComponent(userId)}:${date}`;

// Every per-day key of one user/date (pruned together).
const dayKeys = (userId, date) => [
  getSensorKey(userId, date),
  getStepsKey(userId, date),
  getManualKey(userId, date),
];

// Per-user upload bookkeeping (backoff / auth pause / connect time). Same key
// prefix as the sensor state, so logout's user-scoped cleanup removes it too.
const getMetaKey = (userId) =>
  `stepSensorState:${encodeURIComponent(userId)}:meta`;

let requestCounter = 0;
const newRequestId = () => {
  requestCounter = (requestCounter + 1) % 1679616;
  return [
    Date.now().toString(36),
    requestCounter.toString(36),
    Math.random().toString(36).slice(2, 10),
  ].join("-");
};

// Identifies a token without storing it again.
const tokenFingerprint = (token) => (token ? String(token).slice(-16) : "");

// Lazy: useAuthStore -> stepTrackingTask -> stepSync would otherwise be a
// circular import at module-evaluation time.
const getAuthStore = () => {
  try {
    return require("../store/useAuthStore").useAuthStore;
  } catch {
    return null;
  }
};

// In-process serialization. When the app is alive, the background task runs
// in the same JS runtime as the foreground poller and the dashboard, so this
// prevents them from reading the same state and uploading in parallel.
let queue = Promise.resolve();
const serialize = (task) => {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
};

const readJson = (value) => {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const toInt = (value) => Math.floor(Number(value) || 0);

// The live in-memory session when the app is running; otherwise (headless
// background task) the persisted one.
const resolveSession = async () => {
  const store = getAuthStore();
  const state = store?.getState?.();
  if (state?.user && getUserId(state.user)) {
    return {
      live: true,
      user: state.user,
      token: state.token || (await AsyncStorage.getItem("token")),
    };
  }
  const [storedUser, token] = await Promise.all([
    AsyncStorage.getItem("user"),
    AsyncStorage.getItem("token"),
  ]);
  const user = readJson(storedUser);
  if (!user) return null;
  return { live: false, user, token };
};

const isStillActiveSession = async (userId, token) => {
  const store = getAuthStore();
  const state = store?.getState?.();
  if (state?.user) {
    return getUserId(state.user) === userId && (!state.token || state.token === token);
  }
  const [storedUser, storedToken] = await Promise.all([
    AsyncStorage.getItem("user"),
    AsyncStorage.getItem("token"),
  ]);
  return getUserId(readJson(storedUser)) === userId && storedToken === token;
};

// Applies a patch to the user without clobbering newer fields:
// - app running: through the store (merges into the latest in-memory user
//   and persists it), so a background write can never be overwritten later
//   by a stale in-memory copy (or vice versa);
// - headless: patches only the given fields of the latest persisted user.
const patchUser = async (userId, patch) => {
  const store = getAuthStore();
  const liveUser = store?.getState?.().user;
  if (liveUser) {
    if (getUserId(liveUser) !== userId) return;
    await store.getState().updateUserStats(patch);
    return;
  }
  const latest = readJson(await AsyncStorage.getItem("user"));
  if (!latest || getUserId(latest) !== userId) return;
  const next = { ...latest, ...patch };
  if (!Array.isArray(patch.unlockedBadges)) {
    next.unlockedBadges = latest.unlockedBadges;
  }
  await AsyncStorage.setItem("user", JSON.stringify(next));
};

// ---- Device part: absolute daily counts (A4 / A5) -------------------------
//
// expo-pedometer reports TODAY'S CUMULATIVE steps (device time zone) from
// both getTodayStepCountAsync() and background deliveries; on Android it is
// the larger of Health Connect and the step-counter sensor, with reboots and
// midnight already handled by the module. So each reading is an absolute
// count, not a delta:
//
//   target   = reading - offset   (offset 0 when connected before the day
//                                  began; else the count at connect time)
//   accepted = never decreases, and grows at most MAX_STEPS_PER_SECOND
//
// - A burst (e.g. a watch syncing to Health Connect) is not thrown away: it is
//   caught up over the next readings at the maximum plausible rate.
// - A dip (source switch, data revision) is held: nothing is subtracted and
//   the same steps are not counted again when the count recovers.
// - A dip that persists (the count really restarted lower) re-bases after
//   DIP_REBASE_MS so counting resumes instead of stalling.

const startOfLocalDay = (date) => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day).getTime();
};

// Current device state for `date`, migrating the previous delta format
// (whose not-yet-uploaded steps become accepted device steps).
const loadDeviceState = (stored, date, meta) => {
  const kept = {
    unsyncedSteps: Math.max(0, toInt(stored?.unsyncedSteps)),
    uploadBatch: stored?.uploadBatch || null,
  };
  if (stored?.v === 2) {
    return { ...stored, ...kept, accepted: Math.max(0, toInt(stored.accepted)) };
  }
  if (
    typeof stored?.lastSensorSteps === "number" &&
    Number.isFinite(stored.lastSensorSteps)
  ) {
    // Old format: everything up to `lastSensorSteps` was already counted.
    return {
      v: 2,
      offset: stored.lastSensorSteps - kept.unsyncedSteps,
      accepted: kept.unsyncedSteps,
      lastCount: stored.lastSensorSteps,
      lastObservedAt: Number(stored.lastObservedAt) || null,
      ...kept,
    };
  }
  // No readings for this day yet. If the device was connected before the day
  // began, count from midnight (the reading is "steps today"); otherwise
  // (connected today / just reconnected) count from the first reading.
  const connectedAt = Number(meta?.connectedAt) || 0;
  const countFromMidnight = !stored && connectedAt < startOfLocalDay(date);
  return {
    v: 2,
    offset: countFromMidnight ? 0 : null,
    accepted: kept.unsyncedSteps,
    lastCount: null,
    lastObservedAt: null,
    ...kept,
  };
};

const readDeviceState = async (userId, date, meta) =>
  loadDeviceState(
    readJson(await AsyncStorage.getItem(getSensorKey(userId, date))),
    date,
    meta,
  );

// Device steps the server already has.
const deviceOnServer = (device) =>
  Math.max(0, device.accepted - Math.max(0, toInt(device.unsyncedSteps)));

// Applies one reading to `state`; returns the newly accepted steps, or null
// for an out-of-order reading.
const acceptReading = (state, count, at, date) => {
  if (state.lastObservedAt && at < state.lastObservedAt) return null;
  const accepted = Math.max(0, toInt(state.accepted));

  if (state.offset === null || state.offset === undefined) {
    // (Re)connected: start from this reading, keep what was already counted.
    state.offset = count - accepted;
    state.lastCount = count;
    state.lastObservedAt = at;
    state.dipSince = null;
    return 0;
  }

  const target = count - state.offset;
  const since = state.lastObservedAt || startOfLocalDay(date);
  const elapsedSeconds = Math.max(1, (at - since) / 1000);
  state.lastCount = count;
  state.lastObservedAt = at;

  if (target < accepted) {
    // Dip: hold. If the count stays lower for long, it really restarted.
    if (!state.dipSince) state.dipSince = at;
    if (at - state.dipSince >= DIP_REBASE_MS) {
      state.offset = count - accepted;
      state.dipSince = null;
    }
    return 0;
  }
  state.dipSince = null;

  const allowance = Math.ceil(elapsedSeconds * MAX_STEPS_PER_SECOND);
  const gain = Math.min(target - accepted, allowance);
  state.accepted = accepted + gain;
  return gain;
};

// ---- Manual part (A3) ------------------------------------------------------

// Manual state for `date`. Days recorded before the split derive it from the
// stored total minus the device part (what the server already holds).
const readManualState = async (userId, date, device, user) => {
  const stored = readJson(await AsyncStorage.getItem(getManualKey(userId, date)));
  if (stored && Number.isFinite(Number(stored.value))) {
    return {
      value: toInt(stored.value),
      synced: toInt(stored.synced),
      uploadBatch: stored.uploadBatch || null,
    };
  }
  const raw = await AsyncStorage.getItem(getStepsKey(userId, date));
  let total = 0;
  if (raw !== null && Number.isFinite(Number(raw))) {
    total = toInt(raw);
  } else if (user?.stepUserId === userId && user?.stepCountDate === date) {
    total = toInt(user.dailySteps);
  }
  const value = Math.max(-device.accepted, total - device.accepted);
  return { value, synced: value, uploadBatch: null };
};

const saveManualState = (userId, date, manual) =>
  AsyncStorage.setItem(getManualKey(userId, date), JSON.stringify(manual));

const hasPendingManual = (manual) =>
  Boolean(manual?.uploadBatch) || manual?.value !== manual?.synced;

// Adopts a server total into the manual part: manual = server - device steps
// the server holds. Picks up changes made on other devices (or the web);
// skipped while local manual changes are still unsent. Returns true if the
// manual part changed.
const reconcileWithServer = (device, manual, serverSteps) => {
  if (!Number.isFinite(serverSteps) || hasPendingManual(manual)) return false;
  const next = Math.max(
    -device.accepted,
    Math.floor(serverSteps) - deviceOnServer(device),
  );
  if (next === manual.value) return false;
  manual.value = next;
  manual.synced = next;
  return true;
};

// Writes the shown total (device + manual) locally. The user object's
// "today" fields are only written when `date` is today (a late reading for
// yesterday must not roll the dashboard back a day).
const publishDay = async (userId, date, device, manual) => {
  const dailySteps = Math.max(0, device.accepted + manual.value);
  await AsyncStorage.setItem(getStepsKey(userId, date), String(dailySteps));
  if (date !== getLocalDate()) return dailySteps;
  const patch = {
    dailySteps,
    dailyDeviceSteps: device.accepted,
    dailyManualSteps: manual.value,
    stepCountDate: date,
    stepUserId: userId,
  };
  const store = getAuthStore();
  const liveUser = store?.getState?.().user;
  if (liveUser && getUserId(liveUser) === userId) {
    // Also unlocks local step badges.
    await store.getState().applyDailyStepParts(patch);
    return dailySteps;
  }
  await patchUser(userId, patch);
  return dailySteps;
};

// ---- Uploads: idempotent batches, timeout, backoff (A6) -------------------

const readMeta = async (userId) =>
  readJson(await AsyncStorage.getItem(getMetaKey(userId))) || {};

const writeMeta = (userId, meta) =>
  AsyncStorage.setItem(getMetaKey(userId), JSON.stringify(meta));

const isAuthBlocked = (meta, token) =>
  Boolean(meta.authBlocked) && meta.authBlocked === tokenFingerprint(token);

// Automatic uploads wait after failures (exponential backoff) and stay paused
// while the token is one the server rejected (a new login clears that).
const isUploadPaused = (meta, token, now = Date.now()) =>
  isAuthBlocked(meta, token) || Number(meta.retryAt) > now;

const recordUploadSuccess = async (userId) => {
  const meta = await readMeta(userId);
  if (!meta.failures && !meta.retryAt && !meta.authBlocked) return;
  await writeMeta(userId, { ...meta, failures: 0, retryAt: 0, authBlocked: null });
};

const recordUploadFailure = async (userId, token, error) => {
  const status = Number(error?.response?.status) || 0;
  const meta = await readMeta(userId);
  if (status === 401 || status === 403) {
    meta.authBlocked = tokenFingerprint(token);
  }
  meta.failures = Math.min((Number(meta.failures) || 0) + 1, 10);
  meta.retryAt =
    Date.now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (meta.failures - 1));
  await writeMeta(userId, meta);
};

// A 4xx other than auth / timeout / rate limit: the same request can never
// succeed, so retrying it forever would block every later upload.
const isPermanentRejection = (error) => {
  const status = Number(error?.response?.status) || 0;
  return status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);
};

const postStepsDelta = async (token, date, batch) => {
  const response = await axios.post(
    `${BASE_URL}/api/exercise`,
    { date, stepsDelta: batch.delta, clientRequestId: batch.id },
    {
      headers: { Authorization: `Bearer ${token}` },
      timeout: REQUEST_TIMEOUT_MS,
    },
  );
  if (response.data?.success === false) {
    throw new Error(response.data?.message || "Step upload failed.");
  }
  return response;
};

const PARTS = {
  device: {
    key: getSensorKey,
    pending: (state) => Math.max(0, toInt(state.unsyncedSteps)),
    commit: (state, delta) => {
      state.unsyncedSteps = Math.max(0, toInt(state.unsyncedSteps) - delta);
    },
  },
  manual: {
    key: getManualKey,
    pending: (state) => state.value - state.synced,
    commit: (state, delta) => {
      state.synced += delta;
    },
  },
};

// Uploads one part's pending steps for one date. Each upload is a persisted
// batch with a request ID: a retry after a lost response re-sends the SAME
// batch, which the server applies only once. Returns { ok, response, error }.
const uploadPart = async (kind, userId, token, date, state) => {
  const part = PARTS[kind];
  const key = part.key(userId, date);
  let response = null;
  // Bounded: one batch is at most MAX_UPLOAD_DELTA steps.
  for (let round = 0; round < 10; round += 1) {
    if (!state.uploadBatch) {
      const pending = part.pending(state);
      if (!pending) break;
      state.uploadBatch = {
        id: newRequestId(),
        delta: Math.sign(pending) * Math.min(Math.abs(pending), MAX_UPLOAD_DELTA),
      };
      // The ID is stored before sending, so a retry reuses it.
      await AsyncStorage.setItem(key, JSON.stringify(state));
    }
    const batch = state.uploadBatch;
    try {
      response = await postStepsDelta(token, date, batch);
      await recordUploadSuccess(userId);
    } catch (error) {
      if (!isPermanentRejection(error)) {
        await recordUploadFailure(userId, token, error);
        console.warn(
          `Could not upload ${kind} steps (will retry):`,
          error?.response?.data?.message || error?.message,
        );
        return { ok: false, response, error };
      }
      console.warn(
        `${kind} steps rejected by the server; dropping this batch:`,
        error?.response?.data?.message || error?.message,
      );
    }
    // Uploaded (or permanently rejected): settle exactly this batch.
    part.commit(state, batch.delta);
    state.uploadBatch = null;
    await AsyncStorage.setItem(key, JSON.stringify(state));
  }
  return { ok: true, response };
};

// Uploads both parts of one date (device first).
const uploadDay = async (userId, token, date, device, manual) => {
  const deviceResult = await uploadPart("device", userId, token, date, device);
  if (!deviceResult.ok) return deviceResult;
  const manualResult = await uploadPart("manual", userId, token, date, manual);
  return {
    ...manualResult,
    response: manualResult.response || deviceResult.response,
  };
};

// Applies the server's answer after an upload: the day's total (into the
// manual part, see reconcileWithServer) and streak/badge stats.
const applyServerResult = async (userId, token, date, response, device, manual) => {
  if (!(await isStillActiveSession(userId, token))) return;
  const serverSteps = Number(response.data?.data?.steps);
  if (reconcileWithServer(device, manual, serverSteps)) {
    await saveManualState(userId, date, manual);
  }
  await publishDay(userId, date, device, manual);
  const stats = response.data?.userStats;
  if (stats) {
    const patch = { steps: stats.steps, streakCount: stats.streakCount };
    if (Array.isArray(stats.unlockedBadges)) {
      patch.unlockedBadges = stats.unlockedBadges;
    }
    await patchUser(userId, patch);
  }
};

// Uploads leftovers of earlier days (e.g. the network was down before
// midnight); before, they were only retried by readings of the SAME day.
// Also prunes old, fully uploaded day records.
let lastPastDaysScan = { at: 0, key: "" };
const flushPastDays = async (userId, token, today) => {
  const now = Date.now();
  // Throttled, except right after the date (or account) changes.
  const scanKey = `${userId}:${today}`;
  if (
    lastPastDaysScan.key === scanKey &&
    now - lastPastDaysScan.at < PAST_DAYS_SCAN_INTERVAL_MS
  ) {
    return;
  }
  lastPastDaysScan = { at: now, key: scanKey };

  const scope = encodeURIComponent(userId);
  const prefixes = [`stepSensorState:${scope}:`, `manualSteps:${scope}:`];
  const dates = new Set();
  (await AsyncStorage.getAllKeys()).forEach((key) => {
    const prefix = prefixes.find((candidate) => key.startsWith(candidate));
    const date = prefix && key.slice(prefix.length);
    if (date && DATE_PATTERN.test(date) && date < today) dates.add(date);
  });

  const meta = await readMeta(userId);
  const pruneBefore = getLocalDate(now - PRUNE_AFTER_DAYS * 86400000);
  let uploadsFailed = false;
  for (const date of [...dates].sort()) {
    const device = await readDeviceState(userId, date, meta);
    const storedManual = readJson(
      await AsyncStorage.getItem(getManualKey(userId, date)),
    );
    const manual = storedManual
      ? {
          value: toInt(storedManual.value),
          synced: toInt(storedManual.synced),
          uploadBatch: storedManual.uploadBatch || null,
        }
      : { value: 0, synced: 0, uploadBatch: null };
    const pending =
      PARTS.device.pending(device) > 0 ||
      device.uploadBatch ||
      hasPendingManual(manual);
    if (!pending) {
      // Fully uploaded and old: drop the per-day records (one per day would
      // otherwise pile up forever).
      if (date < pruneBefore) {
        await AsyncStorage.multiRemove(dayKeys(userId, date));
      }
      continue;
    }
    // After one failure, stop uploading (backoff applies) but keep pruning.
    if (uploadsFailed) continue;
    const result = await uploadDay(userId, token, date, device, manual);
    if (result.response) {
      await applyServerResult(userId, token, date, result.response, device, manual);
    }
    if (!result.ok) uploadsFailed = true;
  }
};

// ---- Entry points -----------------------------------------------------------

const processReading = async ({ steps, observedAt }) => {
  const sensorSteps = Number(steps);
  const at = Number(observedAt) || Date.now();
  if (!Number.isFinite(sensorSteps) || sensorSteps < 0) return null;

  const session = await resolveSession();
  if (!session) return null;
  const { user, token } = session;
  const userId = getUserId(user);
  if (!userId || !user.isDeviceSynced) return null;

  const date = getLocalDate(at);
  const meta = await readMeta(userId);

  // Clock / time zone moved backwards: a NEWER reading lands on an EARLIER
  // date. Its "today" count no longer matches that day, so don't count it.
  // (A late delivery observed yesterday is older, and still counted.)
  if (
    meta.lastDate &&
    date < meta.lastDate &&
    at > (Number(meta.lastObservedAt) || 0)
  ) {
    return null;
  }

  const device = await readDeviceState(userId, date, meta);
  const acceptedDelta = acceptReading(device, sensorSteps, at, date);
  if (acceptedDelta === null) return null; // out of order: already covered

  device.unsyncedSteps = toInt(device.unsyncedSteps) + acceptedDelta;
  // Persist the reading (and the not-yet-uploaded steps) before any network
  // call, so the next reading never re-counts these sensor steps.
  await AsyncStorage.setItem(getSensorKey(userId, date), JSON.stringify(device));
  if (!meta.lastDate || date >= meta.lastDate) {
    meta.lastDate = date;
    meta.lastObservedAt = Math.max(Number(meta.lastObservedAt) || 0, at);
    await writeMeta(userId, meta);
  }

  const manual = await readManualState(userId, date, device, user);
  let dailySteps = Math.max(0, device.accepted + manual.value);
  if (acceptedDelta > 0) {
    dailySteps = await publishDay(userId, date, device, manual);
  }

  if (!token) return { dailySteps };
  // Backoff after failures / paused on a rejected token: keep counting
  // locally, upload later.
  if (isUploadPaused(await readMeta(userId), token)) return { dailySteps };

  const result = await uploadDay(userId, token, date, device, manual);
  if (result.response) {
    await applyServerResult(userId, token, date, result.response, device, manual);
    dailySteps = Math.max(0, device.accepted + manual.value);
  }
  // Steps of earlier days whose upload failed before midnight (A5).
  if (result.ok) await flushPastDays(userId, token, date);
  return { dailySteps };
};

// Process one cumulative reading ({ steps, observedAt }) from either source.
export const processStepReading = (reading) =>
  serialize(() =>
    processReading(reading).catch((error) => {
      console.error("Could not process the device step reading:", error);
      return null;
    }),
  );

// Saves the manual part for `date` (dashboard +/- / "Add steps"), then
// uploads its change. Resolves to the manual value to show (it may include
// changes made elsewhere), or undefined if the account changed. Rejects when
// the upload failed (the local value is kept and retried later).
export const saveManualSteps = (userId, date, value) =>
  serialize(async () => {
    const session = await resolveSession();
    if (!session || getUserId(session.user) !== userId) return undefined;
    const { user, token } = session;
    const meta = await readMeta(userId);
    const device = await readDeviceState(userId, date, meta);
    const manual = await readManualState(userId, date, device, user);
    manual.value = Math.max(-device.accepted, toInt(value));
    await saveManualState(userId, date, manual);
    await publishDay(userId, date, device, manual);

    if (!token) return manual.value;
    if (isAuthBlocked(meta, token)) {
      throw new Error("Session expired. Sign in again to sync steps.");
    }
    const result = await uploadPart("manual", userId, token, date, manual);
    if (result.response) {
      await applyServerResult(userId, token, date, result.response, device, manual);
    }
    if (!result.ok) throw result.error || new Error("Step sync failed.");
    return manual.value;
  });

// Adopts a server-fetched daily total (dashboard refresh) without touching
// the device part or unsent manual changes. Resolves to the shown total.
export const adoptServerSteps = (userId, date, serverSteps) =>
  serialize(async () => {
    const session = await resolveSession();
    if (!session || getUserId(session.user) !== userId) return undefined;
    const meta = await readMeta(userId);
    const device = await readDeviceState(userId, date, meta);
    const manual = await readManualState(userId, date, device, session.user);
    if (reconcileWithServer(device, manual, Number(serverSteps))) {
      await saveManualState(userId, date, manual);
    }
    return publishDay(userId, date, device, manual);
  });

// Used when a device is (re)connected: counting restarts from the next
// reading, so steps walked while disconnected are not attributed. Steps
// already counted today stay counted, and unsent ones are still uploaded.
export const resetStepSensorBaseline = (userId, date = getLocalDate()) =>
  serialize(async () => {
    if (!userId) return;
    const meta = await readMeta(userId);
    const state = await readDeviceState(userId, date, meta);
    state.offset = null; // re-base on the next reading
    state.dipSince = null;
    await AsyncStorage.setItem(getSensorKey(userId, date), JSON.stringify(state));
    // Later days count from midnight again.
    await writeMeta(userId, { ...meta, connectedAt: Date.now() });
  });
