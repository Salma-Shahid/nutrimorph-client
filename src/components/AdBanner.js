import React, { useEffect, useSyncExternalStore } from "react";
import { View, StyleSheet, Platform } from "react-native";
import Constants from "expo-constants";
import { useAuthStore } from "../store/useAuthStore";
import { getThemeColors } from "../theme/colors";
import { isActiveProUser } from "../utils/subscription";
import {
  areMobileAdsReady,
  ensureMobileAdsReady,
  getBannerAdUnitId,
  subscribeAdsReady,
} from "../services/ads";

let BannerAd, BannerAdSize;
try {
  const MobileAds = require("react-native-google-mobile-ads");
  BannerAd = MobileAds.BannerAd;
  BannerAdSize = MobileAds.BannerAdSize;
} catch {
  console.log("AdMob native module not found in this runtime environment.");
}

export default function AdBanner() {
  const { user, theme } = useAuthStore();
  const colors = getThemeColors(theme);
  const isPro = isActiveProUser(user);
  // Re-renders when ads become ready (e.g. after a retried initialization).
  const adsReady = useSyncExternalStore(subscribeAdsReady, areMobileAdsReady);

  // Check if running inside Expo Go or Web where native AdMob modules are unsupported
  const isExpoGo = Constants.appOwnership === "expo";
  const eligible = !isPro && !isExpoGo && Platform.OS !== "web" && !!BannerAd;

  // If startup initialization failed, ask for a retry when a banner mounts.
  useEffect(() => {
    if (eligible && !adsReady) ensureMobileAdsReady("banner");
  }, [eligible, adsReady]);

  if (!eligible || !adsReady) {
    return null;
  }

  const adUnitId = getBannerAdUnitId();

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.cardBg,
          borderTopColor: colors.border,
        },
      ]}
    >
      <BannerAd
        unitId={adUnitId}
        size={BannerAdSize.ANCHORED_ADAPTIVE_BANNER}
        requestOptions={{
          requestNonPersonalizedAdsOnly: true,
        }}
        onAdLoaded={() => console.log("AdMob banner loaded successfully.")}
        onAdFailedToLoad={(error) =>
          console.warn("[Ads] banner failed to load", {
            code: error?.code ?? null,
            message: error?.message,
          })
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: "100%",
    alignItems: "center",
    borderTopWidth: 1,
    paddingVertical: 4,
  },
});
