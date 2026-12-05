import Constants from "expo-constants";
import { AppState, Platform } from "react-native";
import { isActiveProUser } from "../utils/subscription";

let adsReady = false;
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

export const initializeMobileAds = async () => {
  if (Platform.OS === "web" || Constants.appOwnership === "expo") return false;
  try {
    const { AdsConsent, MobileAds } = require("react-native-google-mobile-ads");
    await AdsConsent.requestInfoUpdate();
    const updatedConsent =
      await AdsConsent.loadAndShowConsentFormIfRequired();
    if (!updatedConsent.canRequestAds) return false;
    await MobileAds().initialize();
    adsReady = true;
    return true;
  } catch (error) {
    console.error("Could not initialize Google Mobile Ads:", error);
    return false;
  }
};

export const areMobileAdsReady = () => adsReady;

export const getBannerAdUnitId = () => {
  const { TestIds } = require("react-native-google-mobile-ads");
  return process.env.EXPO_PUBLIC_ADMOB_BANNER_ID || TestIds.BANNER;
};

const showInterstitialAfterAction = async (user) => {
  if (
    !adsReady ||
    isActiveProUser(user) ||
    Platform.OS === "web" ||
    Constants.appOwnership === "expo"
  ) {
    return false;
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
      process.env.EXPO_PUBLIC_ADMOB_INTERSTITIAL_ID || TestIds.INTERSTITIAL,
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
export const canShowRewardedAds = () =>
  adsReady && Platform.OS !== "web" && Constants.appOwnership !== "expo";

// Shows a rewarded ad. Resolves { rewarded: true } only when AdMob reports the
// reward was earned (the user watched to the end); never rejects.
// `userId` is attached for AdMob server-side verification (SSV).
export const showRewardedAd = async ({ userId } = {}) => {
  if (!canShowRewardedAds()) {
    return { rewarded: false, reason: "unavailable" };
  }
  try {
    const { AdEventType, RewardedAd, RewardedAdEventType, TestIds } = require(
      "react-native-google-mobile-ads",
    );
    const ad = RewardedAd.createForAdRequest(
      process.env.EXPO_PUBLIC_ADMOB_REWARDED_ID || TestIds.REWARDED,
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
          console.warn("Rewarded ad failed:", error?.message);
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
