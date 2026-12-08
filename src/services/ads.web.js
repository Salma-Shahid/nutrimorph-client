export const initializeMobileAds = async () => false;
export const ensureMobileAdsReady = async () => false;
export const areMobileAdsReady = () => false;
export const subscribeAdsReady = () => () => {};
export const getAdsStatus = () => ({
  ready: false,
  initializing: false,
  attempts: 0,
  lastError: { step: "platform", code: "web", message: "Ads are not supported on web." },
  consent: null,
});
export const getBannerAdUnitId = () => null;
export const showTestInterstitialAfterAction = async () => false;
export const canShowRewardedAds = () => false;
export const ensureRewardedAdsReady = async () => false;
export const showRewardedAd = async () => ({ rewarded: false, reason: "unavailable" });
