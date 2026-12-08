import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Alert } from "./AppDialog";
import { Ionicons } from "@expo/vector-icons";
import { useAuthStore } from "../store/useAuthStore";
import {
  TIER_STYLES,
  claimAdGems,
  fetchGemStatus,
  getLocalDate,
  proReviveStreak,
  reviveStreak,
} from "../services/gems";
import {
  canShowRewardedAds,
  ensureRewardedAdsReady,
  getAdsStatus,
  showRewardedAd,
} from "../services/ads";

// Gems balance, Pro tier, and the broken-streak revive flow.
// Free: tap the card (or the header 💎) to watch a rewarded ad for +2 gems,
// any time, up to the server's daily cap. Pro: ad-free, monthly tier gems.
// The parent can start the same ad flow through the ref: ref.current.watchAd().
function GemsStreakCard({ colors, refreshKey, onStatus, onUpgrade }, ref) {
  const token = useAuthStore((state) => state.token);
  const userId = useAuthStore((state) => String(state.user?._id || state.user?.id || ""));
  const updateUserStats = useAuthStore((state) => state.updateUserStats);
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(""); // "" | ad | revive
  const [notice, setNotice] = useState("");
  const mounted = useRef(true);
  // Synchronous lock: a header tap and a card tap in the same frame must not
  // start two ads (busy state only updates on the next render).
  const busyRef = useRef(false);
  const statusRef = useRef(null);
  statusRef.current = status;
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const applyStatus = useCallback(
    (data) => {
      if (!data || !mounted.current) return;
      setStatus(data);
      onStatusRef.current?.(data);
      updateUserStats({ gems: data.gems });
    },
    [updateUserStats],
  );

  const load = useCallback(async () => {
    if (!token) return null;
    const res = await fetchGemStatus(token);
    if (!mounted.current) return null;
    if (res.success) {
      applyStatus(res.data);
      if (res.data?.justGranted) {
        setNotice(
          `+${res.data.justGranted.amount} gems from your ${res.data.justGranted.tier} tier this month!`,
        );
      }
      return res.data;
    }
    return null;
  }, [applyStatus, token]);

  useEffect(() => {
    load();
  }, [load, refreshKey, userId]);

  // Claims the reward; retries once on a network/server error so a fully
  // watched ad isn't lost to a blip. The server's atomic daily cap makes a
  // retry safe (it can never grant more than the cap).
  const claimWithRetry = async () => {
    let res = await claimAdGems(token);
    if (!res.success && !res.code && mounted.current) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (!mounted.current) return res;
      res = await claimAdGems(token);
    }
    return res;
  };

  const handleWatchAd = async () => {
    if (busyRef.current || !token) return;
    busyRef.current = true;
    setBusy("ad");
    setNotice("");
    try {
      // Status can be stale (e.g. app left open past midnight): refresh it so
      // today's ad allowance is correct before playing anything.
      let current = statusRef.current;
      if (!current || current.date !== getLocalDate()) {
        current = (await load()) || current;
        if (!mounted.current) return;
      }
      if (!current) {
        Alert.alert("Gems", "Couldn't load your gems. Check your connection and try again.");
        return;
      }
      if (current.isPro) return; // Pro is ad-free.
      if (!current.ad?.eligible) {
        Alert.alert(
          "Daily limit reached",
          "You've earned today's ad gems. Come back tomorrow for more.",
        );
        return;
      }

      let watched = false;
      // If startup ad initialization failed, retry it before giving up.
      const adsAvailable =
        canShowRewardedAds() || (await ensureRewardedAdsReady());
      if (!mounted.current) return;
      if (adsAvailable) {
        const result = await showRewardedAd({ userId });
        watched = result.rewarded;
        if (!watched) {
          Alert.alert(
            result.reason === "closed_early" ? "Ad not finished" : "No ad available",
            result.reason === "closed_early"
              ? "Watch the whole ad to earn your gems."
              : "There's no ad to show right now. Please try again in a few minutes.",
          );
        }
      } else if (__DEV__) {
        // Expo Go / dev without AdMob: simulate a completed ad for testing.
        watched = await new Promise((resolve) =>
          Alert.alert(
            "Simulated rewarded ad",
            "Ads can't play in this build. Simulate watching an ad to the end?",
            [
              { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
              { text: "Simulate", onPress: () => resolve(true) },
            ],
            { cancelable: true, onDismiss: () => resolve(false) },
          ),
        );
      } else {
        console.warn("[Ads] 'Ads unavailable' shown to user", getAdsStatus());
        Alert.alert("Ads unavailable", "Ads can't be shown right now. Please try again later.");
      }
      if (!watched || !mounted.current) return;

      const res = await claimWithRetry();
      if (!mounted.current) return;
      if (res.data) applyStatus(res.data);
      setNotice(res.success ? res.message : "");
      if (!res.success) Alert.alert("Gems", res.message);
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy("");
    }
  };

  const handleWatchAdRef = useRef(handleWatchAd);
  handleWatchAdRef.current = handleWatchAd;
  useImperativeHandle(ref, () => ({ watchAd: () => handleWatchAdRef.current() }), []);

  // Free users revive via /revive (gems usually earned from ads); Pro users
  // via the ad-free /pro-revive perk. Same response shape for both.
  const handleRevive = async () => {
    if (busyRef.current || !status) return;
    const isProRevive = Boolean(status.isPro);
    const cost = Number(status.streak?.reviveCost) || 2;
    if (isProRevive && (Number(status.gems) || 0) < cost) {
      // Never spend (or prompt an ad) without enough gems.
      Alert.alert("Not enough gems", `Reviving your streak needs ${cost} gems.`);
      return;
    }
    busyRef.current = true;
    setBusy("revive");
    setNotice("");
    try {
      const res = await (isProRevive ? proReviveStreak : reviveStreak)(token);
      if (!mounted.current) return;
      if (res.success) {
        // Store first (header badge, StreakHeader), then the card's status.
        if (res.userStats) await updateUserStats(res.userStats);
        if (!mounted.current) return;
        if (res.data) applyStatus(res.data);
        setNotice(res.message);
      } else {
        // Errors never touch the balance/streak locally; only the server's
        // current status (if sent) is applied, so nothing can look revived.
        if (res.data) applyStatus(res.data);
        Alert.alert("Couldn't revive", res.message);
        // Streak changed underneath us, or the Pro plan lapsed (the card
        // then switches to the free flow).
        if (res.code === "STATE_CHANGED" || res.code === "PRO_REQUIRED") load();
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy("");
    }
  };

  if (!status) return null;

  const { gems, isPro, tier, streak, ad, monthlyGrant } = status;
  const tierStyle = TIER_STYLES[tier?.id] || { color: colors.primary, icon: "diamond" };
  const gemColor = isPro ? tierStyle.color : "#38BDF8";
  const adsLeft = Number(ad?.rewardsLeftToday) || 0;
  const balanceContent = (
    <>
      <Ionicons name="diamond" size={20} color={gemColor} />
      <Text style={[styles.balanceText, { color: colors.text }]}>
        {gems} {gems === 1 ? "gem" : "gems"}
      </Text>
    </>
  );

  return (
    <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
      <View style={styles.topRow}>
        {isPro ? (
          <View style={styles.balance}>{balanceContent}</View>
        ) : (
          // Free users: tapping the balance plays a rewarded ad (not Pro).
          <TouchableOpacity
            style={styles.balance}
            onPress={handleWatchAd}
            disabled={Boolean(busy)}
            accessibilityRole="button"
            accessibilityLabel={`${gems} gems. Watch an ad to earn ${ad?.rewardGems ?? 2} more`}
          >
            {balanceContent}
          </TouchableOpacity>
        )}
        {isPro && tier ? (
          <View style={[styles.tierChip, { borderColor: tierStyle.color }]}>
            <Text style={[styles.tierText, { color: tierStyle.color }]}>
              {tier.name} · {tier.monthlyGems}/month
            </Text>
          </View>
        ) : (
          <TouchableOpacity onPress={onUpgrade} accessibilityRole="button">
            <Text style={[styles.link, { color: colors.primary }]}>Pro: monthly gems</Text>
          </TouchableOpacity>
        )}
      </View>

      {isPro && tier?.next ? (
        <Text style={[styles.muted, { color: colors.textSecondary }]}>
          {tier.next.name} ({tier.next.monthlyGems} gems/month) at a{" "}
          {tier.next.minBestStreak}-day best streak · {tier.next.daysToGo} to go
        </Text>
      ) : null}
      {isPro && monthlyGrant && !notice ? (
        <Text style={[styles.muted, { color: colors.textSecondary }]}>
          {monthlyGrant.grantedThisMonth
            ? "This month's gems have been added."
            : "Your monthly gems arrive shortly."}
        </Text>
      ) : null}

      {!isPro ? (
        ad?.eligible ? (
          <TouchableOpacity
            style={[styles.adBtn, { borderColor: "#38BDF8", opacity: busy ? 0.6 : 1 }]}
            onPress={handleWatchAd}
            disabled={Boolean(busy)}
            accessibilityRole="button"
          >
            {busy === "ad" ? (
              <ActivityIndicator color="#38BDF8" />
            ) : (
              <>
                <Ionicons name="play-circle" size={18} color="#38BDF8" />
                <Text style={styles.adText}>Watch ad · +{ad.rewardGems} 💎</Text>
                <Text style={[styles.adLeft, { color: colors.textSecondary }]}>
                  {adsLeft} left today
                </Text>
              </>
            )}
          </TouchableOpacity>
        ) : (
          <Text style={[styles.muted, { color: colors.textSecondary }]}>
            You've earned today's ad gems. Come back tomorrow for more.
          </Text>
        )
      ) : null}

      {streak.broken ? (
        <View style={[styles.revivePanel, { borderColor: "#F59E0B" }]}>
          <View style={styles.reviveHeader}>
            <Ionicons name="flame-outline" size={18} color="#F59E0B" />
            <Text style={[styles.reviveTitle, { color: colors.text }]}>
              {streak.revivable
                ? `Your ${streak.lostStreak}-day streak broke`
                : "Your streak ended"}
            </Text>
          </View>
          <Text style={[styles.muted, { color: colors.textSecondary }]}>
            {streak.revivable
              ? `You missed ${streak.missedDays} day${streak.missedDays === 1 ? "" : "s"}. Revive it for ${streak.reviveCost} gems.`
              : "It was missed for too long to revive. Log today to start a new streak."}
          </Text>

          {streak.revivable ? (
            streak.canAfford ? (
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: "#F59E0B", opacity: busy ? 0.6 : 1 }]}
                onPress={handleRevive}
                disabled={Boolean(busy)}
                accessibilityRole="button"
              >
                {busy === "revive" ? (
                  <ActivityIndicator color="#FFF" />
                ) : (
                  <Text style={styles.primaryText}>
                    {isPro ? "Pro revive" : "Revive streak"} · {streak.reviveCost} 💎
                  </Text>
                )}
              </TouchableOpacity>
            ) : (
              // The "Watch ad" button above the panel is the single entry
              // point for earning gems, so it isn't duplicated here.
              <Text style={[styles.muted, { color: colors.textSecondary }]}>
                {isPro
                  ? `Reviving needs ${streak.reviveCost} gems (you have ${gems}). Your next monthly gems arrive at the start of next month.`
                  : ad?.eligible
                    ? `Watch an ad above to earn ${ad.rewardGems} gems, then revive.`
                    : "Today's ad rewards are used up. Upgrade to Pro for monthly gems."}
              </Text>
            )
          ) : null}
        </View>
      ) : null}

      {notice ? (
        <Text style={[styles.notice, { color: colors.primary }]}>{notice}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 16, padding: 14, marginBottom: 12, gap: 6 },
  topRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  balance: { flexDirection: "row", alignItems: "center", gap: 6 },
  balanceText: { fontSize: 16, fontWeight: "800" },
  tierChip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  tierText: { fontSize: 12, fontWeight: "700" },
  link: { fontSize: 12, fontWeight: "700" },
  muted: { fontSize: 12, lineHeight: 17 },
  revivePanel: { borderWidth: 1, borderRadius: 12, padding: 12, marginTop: 6, gap: 6 },
  reviveHeader: { flexDirection: "row", alignItems: "center", gap: 6 },
  reviveTitle: { fontSize: 14, fontWeight: "800" },
  primaryBtn: {
    minHeight: 42,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  primaryText: { color: "#FFF", fontWeight: "800" },
  adBtn: {
    minHeight: 40,
    borderWidth: 1,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 4,
    paddingHorizontal: 10,
    backgroundColor: "rgba(56, 189, 248, 0.10)",
  },
  adText: { color: "#38BDF8", fontWeight: "800" },
  adLeft: { fontSize: 11, fontWeight: "600" },
  notice: { fontSize: 12, fontWeight: "700", marginTop: 4 },
});

export default forwardRef(GemsStreakCard);
