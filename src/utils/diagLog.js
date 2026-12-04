// TEMPORARY DIAGNOSTICS for the "grey screen after interstitial" issue.
// Remove this file and every `diag(` call once the root cause is fixed.
//
// Each marker is:
//  - printed to logcat as "[NMDIAG] ..." (tag ReactNativeJS),
//  - added as a Crashlytics breadcrumb (attached to any later crash/non-fatal),
//  - kept in an on-device ring buffer persisted to AsyncStorage, so the log of
//    a session that ended stuck/grey (and was swiped away) can be read and
//    copied on the next launch (Profile tab -> "Diagnostics (temporary)").
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, BackHandler, Dimensions } from "react-native";

export const DIAG_ENABLED = true;

const MAX_ENTRIES = 500;
const CURRENT_KEY = "nm_diag_log_current";
const PREVIOUS_KEY = "nm_diag_log_previous";
const PERSIST_DELAY_MS = 300;
const HEARTBEAT_MS = 2000;
const HEARTBEAT_WINDOW_MS = 60000;

const session = {
  id: Date.now().toString(36),
  startedAt: new Date().toISOString(),
  entries: [],
};
let persistTimer = null;
let rotated = false;
let rotation = null;
let heartbeatTimer = null;
let heartbeatUntil = 0;

const stringify = (data) => {
  if (data === undefined) return "";
  if (data instanceof Error) return ` ${data.name}: ${data.message}`;
  try {
    return ` ${JSON.stringify(data)}`;
  } catch {
    return ` ${String(data)}`;
  }
};

const crashlyticsLog = (line) => {
  try {
    const crashlytics = require("@react-native-firebase/crashlytics").default;
    crashlytics().log(line);
  } catch {
    // Crashlytics unavailable (Expo Go / web): ignore.
  }
};

const persistNow = async () => {
  clearTimeout(persistTimer);
  persistTimer = null;
  try {
    if (!rotated) await rotation;
    await AsyncStorage.setItem(CURRENT_KEY, JSON.stringify(session));
  } catch {
    // Diagnostics must never break the app.
  }
};

const schedulePersist = () => {
  if (persistTimer) return;
  persistTimer = setTimeout(persistNow, PERSIST_DELAY_MS);
};

// Write the log now (no timer): used around lifecycle events and errors,
// where JS timers may never get another chance to run.
export const flushDiagLog = () => persistNow();

export const diag = (tag, data) => {
  if (!DIAG_ENABLED) return;
  const time = new Date().toISOString().slice(11, 23);
  const line = `${time} [${AppState.currentState}] ${tag}${stringify(data)}`;
  console.log(`[NMDIAG] ${line}`);
  crashlyticsLog(line);
  session.entries.push(line);
  if (session.entries.length > MAX_ENTRIES) {
    session.entries.splice(0, session.entries.length - MAX_ENTRIES);
  }
  schedulePersist();
};

export const recordDiagError = (error, context) => {
  diag(`ERROR ${context || ""}`.trim(), error);
  try {
    const crashlytics = require("@react-native-firebase/crashlytics").default;
    crashlytics().recordError(
      error instanceof Error ? error : new Error(String(error)),
      context,
    );
  } catch {
    // ignore
  }
};

const formatSession = (value, label) => {
  if (!value?.entries?.length) return `${label}: (empty)`;
  return [
    `${label}: session ${value.id}, started ${value.startedAt}, ${value.entries.length} entries`,
    ...value.entries,
  ].join("\n");
};

// Text of the previous session (the one that got stuck) and this one.
export const getDiagReport = async () => {
  if (!rotated) await rotation;
  let previous = null;
  try {
    previous = JSON.parse((await AsyncStorage.getItem(PREVIOUS_KEY)) || "null");
  } catch {
    previous = null;
  }
  return [
    "NutriMorph diagnostics",
    formatSession(previous, "PREVIOUS SESSION"),
    "",
    formatSession(session, "CURRENT SESSION"),
  ].join("\n");
};

export const clearDiagLogs = async () => {
  session.entries = [];
  await AsyncStorage.multiRemove([PREVIOUS_KEY, CURRENT_KEY]).catch(() => {});
};

// Heartbeat for 60 s after the app becomes active: proves whether the JS
// thread keeps running while the screen is grey.
const startHeartbeat = () => {
  heartbeatUntil = Date.now() + HEARTBEAT_WINDOW_MS;
  if (heartbeatTimer) return;
  let beat = 0;
  heartbeatTimer = setInterval(() => {
    if (Date.now() > heartbeatUntil) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
      diag("heartbeat stopped");
      return;
    }
    beat += 1;
    diag("heartbeat", { beat });
  }, HEARTBEAT_MS);
};

if (DIAG_ENABLED) {
  // Move the last session's log to "previous" before writing this one.
  rotation = (async () => {
    try {
      const last = await AsyncStorage.getItem(CURRENT_KEY);
      if (last) await AsyncStorage.setItem(PREVIOUS_KEY, last);
    } catch {
      // ignore
    } finally {
      rotated = true;
    }
  })();

  diag("JS runtime started", {
    window: Dimensions.get("window"),
    screen: Dimensions.get("screen"),
  });

  AppState.addEventListener("change", (state) => {
    diag("AppState change", { state });
    if (state === "active") startHeartbeat();
    persistNow();
  });
  // Android-only events (no-ops elsewhere): focus/blur of the RN window.
  AppState.addEventListener("focus", () => {
    diag("AppState focus");
    persistNow();
  });
  AppState.addEventListener("blur", () => {
    diag("AppState blur");
    persistNow();
  });

  Dimensions.addEventListener("change", ({ window, screen }) =>
    diag("Dimensions change", { window, screen }),
  );

  startHeartbeat();
}

// Observe-only back listener. RN calls the most recently added listener
// first, so App.js adds this after the navigator has registered its own;
// returning false keeps the normal back behaviour.
export const addDiagBackListener = () => {
  if (!DIAG_ENABLED) return { remove: () => {} };
  return BackHandler.addEventListener("hardwareBackPress", () => {
    diag("hardwareBackPress received by JS");
    persistNow();
    return false;
  });
};
