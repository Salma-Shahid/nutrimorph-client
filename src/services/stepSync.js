import AsyncStorage from "@react-native-async-storage/async-storage";
import axios from "axios";

// Single, shared processor for device step readings.
//
// Both the foreground poller (hooks/useDeviceStepSync) and the background
// TaskManager task (services/stepTrackingTask) feed readings in here. Readings
// are processed one at a time and share ONE persisted sensor state per
// user/day, so the same physical steps are counted and uploaded exactly once,
// no matter which source observed them first.
//
// Only the device's own accepted steps are uploaded (as `stepsDelta`);
// manual adjustments are uploaded separately by the dashboard and are never
// re-sent from here.

const BASE_URL =
  process.env.EXPO_PUBLIC_API_URL || "https://api.nutrimorph.app";
const MIN_VALID_STEP_DELTA = 3;
const MAX_STEPS_PER_SECOND = 3;

export const getUserId = (user) => String(user?._id || user?.id || "");

export const getLocalDate = (timestamp = Date.now()) => {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
};

export const getStepsKey = (userId, date) =>
  `dailySteps:${encodeURIComponent(userId)}:${date}`;

export const getSensorKey = (userId, date) =>
  `stepSensorState:${encodeURIComponent(userId)}:${date}`;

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
// in the same JS runtime as the foreground poller, so this prevents both from
// reading the same sensor state and uploading the same delta in parallel.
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

const readStoredDailySteps = async (user, userId, date) => {
  const value = await AsyncStorage.getItem(getStepsKey(userId, date));
  const stored = Number(value);
  if (value !== null && Number.isFinite(stored)) {
    return Math.max(0, Math.floor(stored));
  }
  return user?.stepUserId === userId && user?.stepCountDate === date
    ? Math.max(0, Math.floor(Number(user.dailySteps) || 0))
    : 0;
};

// Records a new local daily total. The per-date key is always written; the
// user object's "today" fields only when `date` is today (a late reading for
// yesterday must not roll the dashboard back a day).
const saveLocalDailySteps = async (userId, date, dailySteps) => {
  await AsyncStorage.setItem(getStepsKey(userId, date), String(dailySteps));
  if (date !== getLocalDate()) return;
  const store = getAuthStore();
  const liveUser = store?.getState?.().user;
  if (liveUser && getUserId(liveUser) === userId) {
    // Also unlocks local step badges, like before.
    await store.getState().recordDailySteps(dailySteps, date);
    return;
  }
  await patchUser(userId, {
    dailySteps,
    stepCountDate: date,
    stepUserId: userId,
  });
};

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
  const sensorKey = getSensorKey(userId, date);
  let state = readJson(await AsyncStorage.getItem(sensorKey));
  let acceptedDelta = 0;

  if (!state || !Number.isFinite(state.lastSensorSteps)) {
    // First reading of the day (or after connecting): baseline only.
    state = {
      lastSensorSteps: sensorSteps,
      lastObservedAt: at,
      pendingSteps: 0,
      pendingSince: at,
      unsyncedSteps: Number(state?.unsyncedSteps) || 0,
    };
  } else {
    // Out-of-order reading (e.g. a background delivery observed before the
    // last foreground read): already covered, ignore it.
    if (at < state.lastObservedAt) return null;

    const delta = sensorSteps - state.lastSensorSteps;
    const elapsedSeconds = Math.max(1, (at - state.lastObservedAt) / 1000);
    state.lastSensorSteps = sensorSteps;
    state.lastObservedAt = at;
    state.pendingSteps = Number(state.pendingSteps) || 0;
    state.unsyncedSteps = Number(state.unsyncedSteps) || 0;

    if (delta < 0 || delta / elapsedSeconds > MAX_STEPS_PER_SECOND) {
      state.pendingSteps = 0;
      state.pendingSince = at;
    } else if (delta > 0) {
      if (!state.pendingSteps) state.pendingSince = at - elapsedSeconds * 1000;
      state.pendingSteps += delta;
      if (state.pendingSteps >= MIN_VALID_STEP_DELTA) {
        const pendingSeconds = Math.max(1, (at - state.pendingSince) / 1000);
        if (state.pendingSteps / pendingSeconds <= MAX_STEPS_PER_SECOND) {
          acceptedDelta = state.pendingSteps;
        }
        state.pendingSteps = 0;
        state.pendingSince = at;
      }
    }
  }

  state.unsyncedSteps = (Number(state.unsyncedSteps) || 0) + acceptedDelta;
  // Persist the reading (and the not-yet-uploaded steps) before any network
  // call, so the next reading never re-counts these sensor steps.
  await AsyncStorage.setItem(sensorKey, JSON.stringify(state));

  let dailySteps = await readStoredDailySteps(user, userId, date);
  if (acceptedDelta > 0) {
    dailySteps += acceptedDelta;
    await saveLocalDailySteps(userId, date, dailySteps);
  }

  const toUpload = state.unsyncedSteps;
  if (!token || toUpload <= 0) return { dailySteps };

  try {
    const response = await axios.post(
      `${BASE_URL}/api/exercise`,
      { date, stepsDelta: toUpload },
      { headers: { Authorization: `Bearer ${token}` } },
    );
    // Uploaded: clear exactly what was sent (serialized, so nothing else
    // touched this state meanwhile).
    state.unsyncedSteps = Math.max(0, state.unsyncedSteps - toUpload);
    await AsyncStorage.setItem(sensorKey, JSON.stringify(state));

    if (!(await isStillActiveSession(userId, token))) return { dailySteps };

    const serverSteps = Number(response.data?.data?.steps);
    const stats = response.data?.userStats;
    if (Number.isFinite(serverSteps) && state.unsyncedSteps === 0) {
      dailySteps = serverSteps;
      await AsyncStorage.setItem(getStepsKey(userId, date), String(serverSteps));
    }
    const patch = {};
    if (stats) {
      patch.steps = stats.steps;
      patch.streakCount = stats.streakCount;
      if (Array.isArray(stats.unlockedBadges)) {
        patch.unlockedBadges = stats.unlockedBadges;
      }
    }
    if (date === getLocalDate()) {
      patch.dailySteps = dailySteps;
      patch.stepCountDate = date;
      patch.stepUserId = userId;
    }
    if (Object.keys(patch).length) await patchUser(userId, patch);
  } catch (error) {
    // Kept in `unsyncedSteps` and retried with the next reading.
    console.warn(
      "Could not upload device steps (will retry):",
      error?.response?.data?.message || error?.message,
    );
  }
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

// Restart today's sensor baseline (used when a device is (re)connected), so
// steps walked while disconnected are not attributed. Steps that were counted
// but not uploaded yet are kept and still uploaded.
export const resetStepSensorBaseline = (userId, date = getLocalDate()) =>
  serialize(async () => {
    if (!userId) return;
    const sensorKey = getSensorKey(userId, date);
    const previous = readJson(await AsyncStorage.getItem(sensorKey));
    const unsyncedSteps = Number(previous?.unsyncedSteps) || 0;
    if (unsyncedSteps > 0) {
      await AsyncStorage.setItem(sensorKey, JSON.stringify({ unsyncedSteps }));
    } else {
      await AsyncStorage.removeItem(sensorKey);
    }
  });
