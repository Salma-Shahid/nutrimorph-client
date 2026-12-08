import Constants from "expo-constants";
import { AppState, Platform } from "react-native";
import { isActiveProUser } from "../utils/subscription";

const TAG = "[Ads]";

// Ad IDs come from .env / EAS env at build time (static access so Expo
// inlines them). Unset values fall back to Google's test IDs below.
const ENV_BANNER_ID = process.env.EXPO_PUBLIC_ADMOB_BANNER_ID;
const ENV_INTERSTITIAL_ID = process.env.EXPO_PUBLIC_ADMOB_INTERSTITIAL_ID;
const ENV_REWARDED_ID = process.env.EXPO_PUBLIC_ADMOB_REWARDED_ID;
const GOOGLE_TEST_PUBLISHER = "ca-app-pub-3940256099942544";

// --- Initialization state ---------------------------------------------------
// adsReady flips to true only after MobileAds().initialize() succeeds. A
// failure never locks ads off for the session: the next ad request (or the
// app returning to the foreground) retries after a short cooldown.
let adsReady = false;
let initPromise = null;
let initAttempts = 0;
let lastInitFailureAt = 0;
let lastInitError = null; // { step, code, message, at }
let lastConsent = null; // { status, canRequestAds, isConsentFormAvailable, source }
let foregroundRetryRegistered = false;
let unsupportedLogged = false;
let idSourcesLogged = false;
const readyListeners = new Set();

const CONSENT_INFO_TIMEOUT_MS = 10000;
// The consent form waits for the user, so this is generous; if it expires
// the SDK still initializes (the form keeps running on its own).
const CONSENT_FORM_TIMEOUT_MS = 45000;
const SDK_INIT_TIMEOUT_MS = 20000;
const INIT_RETRY_COOLDOWN_MS = 15000;
// How long an ad placement waits for a retry before giving up this time.
const INTERSTITIAL_READY_WAIT_MS = 6000;
const REWARDED_READY_WAIT_MS = 10000;

// One interstitial at a time: a second request while one is loading or on
// screen reuses the same promise instead of stacking full-screen ads.
let interstitialInFlight = null;

// Max time to wait for an interstitial to LOAD. Watching it is not limited.
const INTERSTITIAL_LOAD_TIMEOUT_MS = 12000;
// After the ad closes, let Android finish returning to the app's activity
// before callers open any UI (modals created mid-transition can render as an
// empty grey window that swallows the back button).
const POST_AD_SETTLE_MS = 350;
// If the SDK never reports CLOSED but the app is back in the foreground,
// treat the ad as closed after this long.
const MISSED_CLOSE_FALLBACK_MS = 1500;

// Removes any listener handle safely. react-native-google-mobile-ads'
// addAdEventListener returns a plain unsubscribe FUNCTION, while
// AppState.addEventListener returns an object with remove(). Calling
// `.remove()` on the ad's function threw a TypeError inside the CLOSED
// handler: the promise never resolved and, as an uncaught fatal JS error,
// React Native destroyed the React instance (grey screen after the ad).
const unsubscribe = (subscription) => {
  try {
    if (typeof subscription === "function") subscription();
    else subscription?.remove?.();
  } catch (error) {
    console.warn("Ad listener cleanup failed:", error);
  }
};

// Resolves once the app is back in the foreground and a short settle delay
// has passed. (No InteractionManager: it is a deprecated stub in this React
// Native version whose error path itself throws.)
const waitForAppToSettle = () =>
  new Promise((resolve) => {
    const settle = () => {
      setTimeout(resolve, POST_AD_SETTLE_MS);
    };
    if (AppState.currentState === "active") {
      settle();
      return;
    }
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      unsubscribe(subscription);
      settle();
    });
  });

// --- Diagnostics helpers ----------------------------------------------------
const logStep = (message, details) => {
  if (details === undefined) console.log(`${TAG} ${message}`);
  else console.log(`${TAG} ${message}`, details);
};

const describeError = (error) => ({
  code: error?.code ?? error?.userInfo?.code ?? null,
  message: error?.message ?? String(error),
  stack: error?.stack,
});

const withTimeout = (promise, ms, label) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${label} timed out after ${ms}ms`);
      error.code = "timeout";
      reject(error);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const isUnsupportedRuntime = () =>
  Platform.OS === "web" || Constants.appOwnership === "expo";

const setAdsReady = (next, reason) => {
  if (adsReady === next) return;
  const previous = adsReady;
  adsReady = next;
  logStep(`adsReady: ${previous} -> ${next} (${reason})`);
  readyListeners.forEach((listener) => {
    try {
      listener(next);
    } catch (error) {
      console.warn(`${TAG} adsReady listener failed:`, error);
    }
  });
};

// Records a failed step so "Ads unavailable" is always explained in logs.
const recordInitFailure = (step, error) => {
  const { code, message, stack } = describeError(error);
  lastInitFailureAt = Date.now();
  lastInitError = { step, code, message, at: new Date(lastInitFailureAt).toISOString() };
  console.error(
    `${TAG} ${step} failed; adsReady stays false (retry allowed in ${INIT_RETRY_COOLDOWN_MS / 1000}s)`,
    { code, message },
  );
  if (stack) console.error(`${TAG} ${step} stack:`, stack);
};

const idKind = (id) =>
  !id ? "missing" : id.startsWith(GOOGLE_TEST_PUBLISHER) ? "google-test" : "live";
const publisherOf = (id) => id?.match(/^ca-app-pub-\d+/)?.[0] || null;

// Logs (once) whether each ID is live or a Google test ID, and flags common
// mistakes: a unit ID used as the App ID, or IDs from different accounts.
const logIdSourcesOnce = () => {
  if (idSourcesLogged) return;
  idSourcesLogged = true;
  const plugin = Constants.expoConfig?.plugins?.find(
    (entry) =>
      Array.isArray(entry) && entry[0] === "react-native-google-mobile-ads",
  );
  const appId =
    Platform.OS === "android" ? plugin?.[1]?.androidAppId : plugin?.[1]?.iosAppId;
  const units = {
    banner: ENV_BANNER_ID,
    interstitial: ENV_INTERSTITIAL_ID,
    rewarded: ENV_REWARDED_ID,
  };
  logStep("ad ID sources", {
    appId: plugin ? idKind(appId) : "unknown (not in embedded config)",
    banner: ENV_BANNER_ID ? idKind(ENV_BANNER_ID) : "google-test (env unset)",
    interstitial: ENV_INTERSTITIAL_ID
      ? idKind(ENV_INTERSTITIAL_ID)
      : "google-test (env unset)",
    rewarded: ENV_REWARDED_ID ? idKind(ENV_REWARDED_ID) : "google-test (env unset)",
  });
  if (appId && !appId.includes("~")) {
    console.warn(`${TAG} App ID is not in "ca-app-pub-…~…" form (a unit ID uses "/").`);
  }
  const appPublisher = publisherOf(appId);
  Object.entries(units).forEach(([format, id]) => {
    if (!id) return;
    if (!id.includes("/")) {
      console.warn(`${TAG} ${format} unit ID is not in "ca-app-pub-…/…" form.`);
    }
    if (appPublisher && publisherOf(id) && publisherOf(id) !== appPublisher) {
      console.warn(
        `${TAG} ${format} unit ID belongs to a different AdMob account than the App ID (${idKind(appId)} App ID).`,
      );
    }
  });
};

const summarizeConsent = (info) =>
  info
    ? {
        status: info.status ?? null,
        canRequestAds: info.canRequestAds ?? null,
        isConsentFormAvailable: info.isConsentFormAvailable ?? null,
      }
    : { status: null, canRequestAds: null, isConsentFormAvailable: null };

// --- Consent (UMP), isolated from SDK init ---------------------------------
// Returns { canRequestAds }. A consent ERROR or timeout (offline, a privacy
// message still propagating, misconfiguration) does not block the SDK: it is
// logged and initialization continues. Only an explicit, successfully
// obtained canRequestAds=false keeps ads off.
const runConsentFlow = async (AdsConsent) => {
  logStep("consent check started");
  try {
    const info = await withTimeout(
      AdsConsent.requestInfoUpdate(),
      CONSENT_INFO_TIMEOUT_MS,
      "AdsConsent.requestInfoUpdate()",
    );
    logStep("consent info updated", summarizeConsent(info));
    const updated = await withTimeout(
      AdsConsent.loadAndShowConsentFormIfRequired(),
      CONSENT_FORM_TIMEOUT_MS,
      "AdsConsent.loadAndShowConsentFormIfRequired()",
    );
    lastConsent = { ...summarizeConsent(updated), source: "fresh" };
    logStep("consent status", lastConsent);
    return { canRequestAds: updated?.canRequestAds !== false };
  } catch (error) {
    const { code, message } = describeError(error);
    console.warn(
      `${TAG} consent flow failed; continuing with MobileAds().initialize()`,
      { code, message },
    );
    let cached = null;
    try {
      cached = await withTimeout(
        AdsConsent.getConsentInfo(),
        3000,
        "AdsConsent.getConsentInfo()",
      );
    } catch {
      // Cached info is only for the log.
    }
    lastConsent = { ...summarizeConsent(cached), source: "cached-after-error" };
    logStep("consent status (cached, after error)", lastConsent);
    return { canRequestAds: true };
  }
};

// --- SDK initialization -----------------------------------------------------
const runInitialization = async (reason) => {
  initAttempts += 1;
  const attempt = initAttempts;
  logStep(`initialization attempt #${attempt} started`, { reason });
  logIdSourcesOnce();

  let AdsConsent;
  let MobileAds;
  try {
    ({ AdsConsent, MobileAds } = require("react-native-google-mobile-ads"));
  } catch (error) {
    recordInitFailure("loading react-native-google-mobile-ads", error);
    return false;
  }

  const consent = await runConsentFlow(AdsConsent);
  if (!consent.canRequestAds) {
    recordInitFailure("consent", {
      code: "consent-not-granted",
      message:
        "UMP reports canRequestAds=false; ads stay off until consent changes.",
    });
    return false;
  }

  logStep("MobileAds().initialize() started");
  const sdkInit = MobileAds().initialize();
  try {
    const adapters = await withTimeout(
      sdkInit,
      SDK_INIT_TIMEOUT_MS,
      "MobileAds().initialize()",
    );
    logStep("MobileAds().initialize() succeeded", {
      adapters: Array.isArray(adapters) ? adapters.length : null,
    });
    lastInitError = null;
    lastInitFailureAt = 0;
    setAdsReady(true, `init attempt #${attempt}`);
    return true;
  } catch (error) {
    recordInitFailure("MobileAds().initialize()", error);
    // If it was only slow, become ready as soon as it does finish.
    sdkInit
      .then(() => {
        if (adsReady) return;
        logStep("MobileAds().initialize() finished late; marking ready");
        lastInitError = null;
        lastInitFailureAt = 0;
        setAdsReady(true, "late SDK init");
      })
      .catch(() => {});
    return false;
  }
};

// Retry when the app comes back to the foreground with ads still off
// (e.g. it started offline).
const registerForegroundRetry = () => {
  if (foregroundRetryRegistered) return;
  foregroundRetryRegistered = true;
  AppState.addEventListener("change", (state) => {
    if (state === "active" && !adsReady) {
      ensureMobileAdsReady("app-foreground");
    }
  });
};

// Starts (or joins) initialization. Safe to call repeatedly: concurrent calls
// share one attempt, and a ready SDK returns immediately.
export const initializeMobileAds = ({ reason = "app-start" } = {}) => {
  if (isUnsupportedRuntime()) {
    if (!unsupportedLogged) {
      unsupportedLogged = true;
      logStep("skipped: native ads are unavailable on web / Expo Go");
    }
    return Promise.resolve(false);
  }
  registerForegroundRetry();
  if (adsReady) return Promise.resolve(true);
  if (initPromise) return initPromise;
  initPromise = runInitialization(reason)
    .catch((error) => {
      recordInitFailure("initialization", error);
      return false;
    })
    .finally(() => {
      initPromise = null;
    });
  return initPromise;
};

// Resolves true when ads are ready, retrying initialization if an earlier
// attempt failed (after INIT_RETRY_COOLDOWN_MS). With `waitMs`, gives up
// waiting after that long (initialization keeps running in the background).
export const ensureMobileAdsReady = async (
  reason = "on-demand",
  { waitMs } = {},
) => {
  if (adsReady) return true;
  if (isUnsupportedRuntime()) return false;

  let attempt = initPromise;
  if (!attempt) {
    const sinceFailure = Date.now() - lastInitFailureAt;
    if (lastInitFailureAt && sinceFailure < INIT_RETRY_COOLDOWN_MS) {
      logStep(
        `retry skipped: cooldown ${Math.ceil((INIT_RETRY_COOLDOWN_MS - sinceFailure) / 1000)}s left`,
        { reason, lastError: lastInitError },
      );
      return false;
    }
    logStep("ads not ready; retrying initialization", {
      reason,
      lastError: lastInitError,
    });
    attempt = initializeMobileAds({ reason });
  }
  if (!waitMs) return attempt;
  try {
    return await withTimeout(attempt, waitMs, `waiting for ads (${reason})`);
  } catch (error) {
    logStep(`stopped waiting for ads (${reason}); init continues in background`, {
      message: error?.message,
    });
    return false;
  }
};

export const areMobileAdsReady = () => adsReady;

// For components that must re-render when ads become ready (e.g. via
// useSyncExternalStore). Returns an unsubscribe function.
export const subscribeAdsReady = (listener) => {
  readyListeners.add(listener);
  return () => readyListeners.delete(listener);
};

// Snapshot for logs/debugging when an ad cannot be shown.
export const getAdsStatus = () => ({
  ready: adsReady,
  initializing: Boolean(initPromise),
  attempts: initAttempts,
  lastError: lastInitError,
  consent: lastConsent,
});

export const getBannerAdUnitId = () => {
  const { TestIds } = require("react-native-google-mobile-ads");
  return ENV_BANNER_ID || TestIds.BANNER;
};

const showInterstitialAfterAction = async (user) => {
  if (isActiveProUser(user) || isUnsupportedRuntime()) {
    return false;
  }
  if (!adsReady) {
    const ready = await ensureMobileAdsReady("interstitial", {
      waitMs: INTERSTITIAL_READY_WAIT_MS,
    });
    if (!ready) {
      console.warn(`${TAG} interstitial skipped: ads not ready`, getAdsStatus());
      return false;
    }
  }

  if (interstitialInFlight) {
    return interstitialInFlight;
  }
  interstitialInFlight = runInterstitial().finally(() => {
    interstitialInFlight = null;
  });
  return interstitialInFlight;
};

// Loads and shows one interstitial. Resolves true if it was shown, false if
// it could not load/show. It resolves only when no ad is on screen and the
// app is back in the foreground, so callers can safely open UI afterwards.
const runInterstitial = async () => {
  try {
    const { AdEventType, InterstitialAd, TestIds } = require(
      "react-native-google-mobile-ads",
    );
    const ad = InterstitialAd.createForAdRequest(
      ENV_INTERSTITIAL_ID || TestIds.INTERSTITIAL,
      {
        requestNonPersonalizedAdsOnly: true,
      },
    );

    const shown = await new Promise((resolve) => {
      let completed = false;
      let showRequested = false;
      let opened = false;
      let missedCloseTimer = null;
      const subscriptions = [];
      const finish = (result, reason) => {
        if (completed) return;
        completed = true;
        clearTimeout(loadTimeout);
        clearTimeout(missedCloseTimer);
        // Resolve first: listener cleanup can never block the caller again.
        resolve(result);
        subscriptions.forEach(unsubscribe);
      };
      // Only the load is time-limited; it is cancelled as soon as the ad
      // loads, so a long video can never "time out" while it is on screen.
      const loadTimeout = setTimeout(
        () => finish(false, "load timeout"),
        INTERSTITIAL_LOAD_TIMEOUT_MS,
      );

      subscriptions.push(
        ad.addAdEventListener(AdEventType.LOADED, () => {
          clearTimeout(loadTimeout);
          if (completed || showRequested) return;
          showRequested = true;
          ad.show().catch((error) => {
            console.error("Could not display the interstitial ad:", error);
            finish(false, "show failed");
          });
        }),
        ad.addAdEventListener(AdEventType.OPENED, () => {
          opened = true;
        }),
        ad.addAdEventListener(AdEventType.CLOSED, () => {
          finish(true, "closed");
        }),
        ad.addAdEventListener(AdEventType.ERROR, (error) => {
          console.error("Interstitial ad error:", error);
          finish(opened, "error");
        }),
        // Safety net: if the SDK never reports CLOSED after the ad was shown,
        // resolve once the app has been back in the foreground for a moment.
        AppState.addEventListener("change", (state) => {
          clearTimeout(missedCloseTimer);
          if (state === "active" && opened) {
            missedCloseTimer = setTimeout(
              () => finish(true, "missed-close fallback"),
              MISSED_CLOSE_FALLBACK_MS,
            );
          }
        }),
      );
      ad.load();
    });

    // Let Android finish switching back from the ad's activity first.
    if (shown) await waitForAppToSettle();
    return shown;
  } catch (error) {
    console.error("Google Mobile Ads is unavailable in this build:", error);
    return false;
  }
};

export const showTestInterstitialAfterAction = showInterstitialAfterAction;

// Rewarded ads need the native AdMob module (dev/preview/production builds).
// Synchronous snapshot; use ensureRewardedAdsReady() to retry init first.
export const canShowRewardedAds = () => adsReady && !isUnsupportedRuntime();

// Retries initialization if needed, waiting up to REWARDED_READY_WAIT_MS.
export const ensureRewardedAdsReady = () =>
  ensureMobileAdsReady("rewarded", { waitMs: REWARDED_READY_WAIT_MS });

// Shows a rewarded ad. Resolves { rewarded: true } only when AdMob reports the
// reward was earned (the user watched to the end); never rejects.
// `userId` is attached for AdMob server-side verification (SSV).
export const showRewardedAd = async ({ userId } = {}) => {
  if (!adsReady && !(await ensureRewardedAdsReady())) {
    console.warn(`${TAG} rewarded ad unavailable: ads not ready`, getAdsStatus());
    return { rewarded: false, reason: "unavailable" };
  }
  try {
    const { AdEventType, RewardedAd, RewardedAdEventType, TestIds } = require(
      "react-native-google-mobile-ads",
    );
    const ad = RewardedAd.createForAdRequest(
      ENV_REWARDED_ID || TestIds.REWARDED,
      {
        requestNonPersonalizedAdsOnly: true,
        ...(userId
          ? { serverSideVerificationOptions: { userId: String(userId) } }
          : {}),
      },
    );

    return await new Promise((resolve) => {
      let completed = false;
      let earned = false;
      const subscriptions = [];
      const finish = (result) => {
        if (completed) return;
        completed = true;
        clearTimeout(loadTimeout);
        // Same fix as the interstitial: resolve first, then clean up safely
        // (ad listeners return unsubscribe functions, not { remove }).
        resolve(result);
        subscriptions.forEach(unsubscribe);
      };
      // Only the load is time-limited; watching the ad is not.
      const loadTimeout = setTimeout(
        () => finish({ rewarded: false, reason: "timeout" }),
        15000,
      );

      subscriptions.push(
        ad.addAdEventListener(RewardedAdEventType.LOADED, () => {
          clearTimeout(loadTimeout);
          ad.show().catch(() => finish({ rewarded: false, reason: "show_failed" }));
        }),
        ad.addAdEventListener(RewardedAdEventType.EARNED_REWARD, () => {
          earned = true;
        }),
        ad.addAdEventListener(AdEventType.CLOSED, () =>
          finish(earned ? { rewarded: true } : { rewarded: false, reason: "closed_early" }),
        ),
        ad.addAdEventListener(AdEventType.ERROR, (error) => {
          console.warn(`${TAG} rewarded ad failed to load/show`, {
            code: error?.code ?? null,
            message: error?.message,
          });
          finish({ rewarded: false, reason: "no_fill" });
        }),
      );
      ad.load();
    });
  } catch (error) {
    console.warn("Rewarded ads are unavailable in this build:", error?.message);
    return { rewarded: false, reason: "unavailable" };
  }
};
