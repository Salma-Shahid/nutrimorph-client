// Keeps one uncaught JS error from silently killing the whole app.
//
// Why this exists (grey screen after the meal-plan interstitial):
// In this release setup (React Native New Architecture + Expo), an uncaught
// *fatal* JS error does not crash the app. React Native reports it as a host
// exception and DESTROYS the React instance (ReactHostImpl.handleHostException
// -> destroy()), then hands the error to Expo's host handlers. expo-updates is
// one of them, and once ~10 s have passed since launch its ErrorRecovery no
// longer handles instance exceptions, so nothing crashes or restarts the app.
// What is left is a live MainActivity with no React instance: an empty grey
// window, no JS (no timers, no state updates), Back falls through to Android's
// default (app goes to background), and only swiping the app away recovers.
//
// After startup we therefore report uncaught JS errors as NON-fatal: React
// Native logs them (and Crashlytics records them) but keeps the instance
// alive. Render errors are still handled by RootErrorBoundary. During the
// first seconds after launch, fatal errors keep their normal behaviour so
// expo-updates can still roll back a broken update.
import { diag, flushDiagLog } from "./diagLog";

const STARTUP_GRACE_MS = 15000;
const startedAt = Date.now();
let installed = false;

export const installJsErrorGuard = () => {
  const ErrorUtils = global.ErrorUtils;
  if (installed || typeof ErrorUtils?.getGlobalHandler !== "function") return;
  installed = true;

  // Make sure Crashlytics has installed its own global handler first, so the
  // chain is: this guard -> Crashlytics (records) -> React Native default.
  try {
    require("@react-native-firebase/crashlytics").default();
  } catch {
    // Crashlytics unavailable (Expo Go / web): chain to whatever is installed.
  }

  const previousHandler = ErrorUtils.getGlobalHandler();

  ErrorUtils.setGlobalHandler((error, isFatal) => {
    const afterStartup = Date.now() - startedAt > STARTUP_GRACE_MS;
    const keepFatal = Boolean(isFatal) && (__DEV__ || !afterStartup);
    try {
      diag(isFatal ? "JS FATAL error (uncaught)" : "JS error (uncaught)", {
        message: String(error?.message || error),
        name: error?.name,
        stack: String(error?.stack || "").slice(0, 2000),
        reportedAsFatal: keepFatal,
      });
      flushDiagLog();
    } catch {
      // Never let diagnostics interfere with error handling.
    }
    if (typeof previousHandler === "function") {
      previousHandler(error, keepFatal);
    }
  });
};
