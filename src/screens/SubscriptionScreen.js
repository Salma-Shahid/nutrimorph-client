import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Alert } from "../components/AppDialog";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import axios from "axios";
import { useAuthStore } from "../store/useAuthStore";
import { getThemeColors } from "../theme/colors";
import { getPlanLabel, isActiveProUser } from "../utils/subscription";
import NeonCard from "../components/NeonCard";
import LottieFeedback from "../components/LottieFeedback";
import {
  addRevenueCatListener,
  changeRevenueCatPlan,
  describePackage,
  findCurrentPackage,
  getActivePlan,
  getCurrentPackages,
  getIneligibleTrialProductIds,
  getRevenueCatError,
  getUnavailableReason,
  hasProEntitlement,
  identifyRevenueCatUser,
  isExpoGo,
  isRevenueCatAvailable,
  openManageSubscriptions,
  purchaseRevenueCatPackage,
  readActivePlan,
  restoreRevenueCatPurchases,
} from "../services/revenueCat";

const BASE_URL =
  process.env.EXPO_PUBLIC_API_URL || "https://api.nutrimorph.app";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const BENEFITS = [
  { icon: "scan-outline", text: "Unlimited AI meal & barcode scans" },
  { icon: "chatbubbles-outline", text: "Unlimited NutriBot conversations" },
  { icon: "restaurant-outline", text: "7-day and longer AI meal plans" },
  { icon: "create-outline", text: "AI text meal logging" },
];

export default function SubscriptionScreen({ navigation }) {
  const { theme, user, token, setUser, refreshUserProfile } = useAuthStore();
  const colors = getThemeColors(theme || "dark");
  const userId = String(user?._id || user?.id || "");
  const isPro = isActiveProUser(user);

  const [packages, setPackages] = useState([]);
  // Product IDs whose trial this user can't get (iOS StoreKit check).
  const [trialIneligible, setTrialIneligible] = useState(() => new Set());
  const [selectedId, setSelectedId] = useState(null);
  const [offeringsState, setOfferingsState] = useState("loading"); // loading | ready | empty | error | unavailable
  const [offeringsError, setOfferingsError] = useState("");
  const [busy, setBusy] = useState(""); // "" | purchase | restore | verify
  const [notice, setNotice] = useState("");
  const [celebrate, setCelebrate] = useState(false);
  // Active plan on this device's store account (from RevenueCat CustomerInfo).
  const [activePlan, setActivePlan] = useState(null);
  const [activePlanLoaded, setActivePlanLoaded] = useState(false);
  const activePlanKeyRef = useRef(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const useRevenueCat = isRevenueCatAvailable();

  // Ask the server to verify the RevenueCat entitlement and update the
  // account. Retries briefly because store receipts can take a few seconds.
  const syncWithServer = useCallback(
    async ({ quiet = false } = {}) => {
      if (!token) return false;
      setBusy((current) => current || "verify");
      try {
        for (let attempt = 0; attempt < 4; attempt += 1) {
          if (attempt > 0) await wait(2000);
          try {
            const res = await axios.post(
              `${BASE_URL}/api/payment/revenuecat/sync`,
              {},
              { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 },
            );
            const snapshot = res.data?.user;
            if (snapshot && String(useAuthStore.getState().user?._id || "") === userId) {
              await setUser(snapshot);
            }
            if (snapshot?.isPro) {
              await refreshUserProfile({ force: true });
              return true;
            }
          } catch (error) {
            const data = error?.response?.data;
            if (data?.user && String(useAuthStore.getState().user?._id || "") === userId) {
              await setUser(data.user);
            }
            // Server setup problem (503): retrying now won't help.
            if (error?.response?.status === 503) {
              if (!quiet) setNotice(data?.message || "Pro will activate once verification completes.");
              return false;
            }
            if (attempt === 3 && !quiet) {
              setNotice(
                error?.response?.data?.message ||
                  "Purchase received. We'll finish activating Pro as soon as you're back online.",
              );
              return false;
            }
          }
        }
        // Server answered but never confirmed Pro: say so instead of
        // silently leaving the old plan on screen.
        if (!quiet && mounted.current) {
          setNotice(
            "The store confirmed your purchase, but your account hasn't updated yet. Pull down on this screen in a minute or tap \"Restore purchases\".",
          );
        }
        return false;
      } finally {
        if (mounted.current) setBusy("");
      }
    },
    [refreshUserProfile, setUser, token, userId],
  );

  const loadOfferings = useCallback(async () => {
    if (!useRevenueCat) {
      setOfferingsState("unavailable");
      return;
    }
    if (!userId) {
      // Profile still loading; this re-runs when the user ID arrives.
      setOfferingsState("loading");
      return;
    }
    setOfferingsState("loading");
    setOfferingsError("");
    try {
      // Stop here if setup failed (bad key, no network) instead of calling
      // getOfferings() on an unconfigured SDK.
      if (!(await identifyRevenueCatUser(userId))) {
        throw new Error(getRevenueCatError() || "In-app purchases could not be started.");
      }
      const [{ packages: list }, plan] = await Promise.all([
        getCurrentPackages(),
        getActivePlan(),
      ]);
      const ineligible = await getIneligibleTrialProductIds(list);
      if (!mounted.current) return;
      setTrialIneligible(ineligible);
      setPackages(list);
      setActivePlan(plan);
      activePlanKeyRef.current = plan?.key || null;
      setActivePlanLoaded(true);
      const current = findCurrentPackage(
        list,
        plan,
        useAuthStore.getState().user?.revenueCatProductId,
      );
      setSelectedId((selected) => {
        if (list.some((p) => p.identifier === selected) && selected !== current?.identifier) {
          return selected;
        }
        // Subscribers start on another plan (the one they'd switch to);
        // new users start on yearly.
        const others = current ? list.filter((p) => p !== current) : list;
        return (
          (others.find((p) => p.packageType === "ANNUAL") || others[0] || current)
            ?.identifier || null
        );
      });
      setOfferingsState(list.length ? "ready" : "empty");
    } catch (error) {
      if (__DEV__) console.warn("RevenueCat offerings failed:", error?.message);
      if (!mounted.current) return;
      setPackages([]);
      setSelectedId(null);
      setActivePlanLoaded(false);
      setOfferingsError(error?.message || "");
      setOfferingsState("error");
    }
  }, [useRevenueCat, userId]);

  useEffect(() => {
    loadOfferings();
  }, [loadOfferings]);

  const retryBilling = () => {
    loadOfferings();
  };

  // Renewals/expirations reported by the SDK while this screen is open.
  // Attached once the SDK is configured (offerings loaded), not before.
  const sdkReady = offeringsState === "ready" || offeringsState === "empty";
  useEffect(() => {
    if (!useRevenueCat || !sdkReady) return undefined;
    return addRevenueCatListener((customerInfo) => {
      if (!mounted.current) return;
      const plan = readActivePlan(customerInfo);
      const planChanged = (plan?.key || null) !== activePlanKeyRef.current;
      activePlanKeyRef.current = plan?.key || null;
      setActivePlan(plan);
      // Pro gained/lost, or the plan itself changed (e.g. a deferred
      // downgrade took effect): pull the verified state from the server.
      if (
        planChanged ||
        hasProEntitlement(customerInfo) !== isActiveProUser(useAuthStore.getState().user)
      ) {
        syncWithServer({ quiet: true });
      }
    });
  }, [sdkReady, syncWithServer, useRevenueCat]);

  const selectedPackage = packages.find((p) => p.identifier === selectedId);
  // A trial is offered only if the store says so, the user is eligible, and
  // the server has no record of an earlier trial.
  const packageInfo = (aPackage) =>
    describePackage(aPackage, {
      trialEligible:
        !user?.trialUsedAt &&
        !trialIneligible.has(aPackage?.product?.identifier),
    });
  const selectedInfo = selectedPackage ? packageInfo(selectedPackage) : null;

  // Plan switching applies only to Pro billed through this store account.
  const billedInStore = isPro && user?.billingProvider === "revenuecat";
  const currentPackage = billedInStore
    ? findCurrentPackage(packages, activePlan, user?.revenueCatProductId)
    : null;
  const currentInfo = currentPackage ? packageInfo(currentPackage) : null;
  // Pro is active on the account but not on this device's store account
  // (bought on another phone / Google account): a purchase here would bill a
  // second subscription, so switching is blocked.
  const ownedElsewhere = billedInStore && activePlanLoaded && !activePlan;
  const canSwitch = billedInStore && Boolean(activePlan) && Boolean(currentPackage);
  // Plans are listed for new buyers, and for subscribers who can switch.
  const showPlans = !isPro || canSwitch || !activePlanLoaded;
  const isSelectedCurrent =
    Boolean(currentPackage) && currentPackage.identifier === selectedId;

  const finishPurchase = async (result, { switching = false } = {}) => {
    if (!mounted.current) return;
    if (result.cancelled) {
      setBusy("");
      return;
    }
    if (!result.success) {
      setBusy("");
      Alert.alert(
        switching ? "Plan not changed" : "Purchase not completed",
        result.message,
      );
      return;
    }
    if (result.customerInfo) {
      const plan = readActivePlan(result.customerInfo);
      activePlanKeyRef.current = plan?.key || null;
      setActivePlan(plan);
    }
    setBusy("verify");
    const activated = await syncWithServer();
    if (!mounted.current) return;
    if (switching) {
      const info = packageInfo(selectedPackage);
      if (result.deferred) {
        const until = result.plan?.expiresAt
          ? new Date(result.plan.expiresAt).toLocaleDateString()
          : null;
        setNotice(
          `You'll move to the ${info.title} plan${until ? ` on ${until}` : " at your next renewal"}. Pro stays active until then.`,
        );
      } else if (activated) {
        setNotice(`You're now on the ${info.title} plan.`);
      }
    } else if (activated) {
      setCelebrate(true);
    }
  };

  const runSwitch = async () => {
    setNotice("");
    setBusy("purchase");
    const result = await changeRevenueCatPlan(selectedPackage, activePlan, currentPackage);
    await finishPurchase(result, { switching: true });
  };

  const handlePurchase = async () => {
    if (!selectedPackage || busy) return;
    if (ownedElsewhere) {
      Alert.alert(
        "Change your plan in the store",
        "Your Pro subscription was bought with a different store account or device. Sign in with that account, or manage it from the store, to change plans. This avoids being billed twice.",
      );
      return;
    }
    if (canSwitch) {
      if (isSelectedCurrent) return;
      const next = packageInfo(selectedPackage);
      const isUpgrade =
        (Number(selectedPackage.product?.price) || 0) >=
        (Number(currentPackage.product?.price) || 0);
      Alert.alert(
        `Switch to ${next.title}?`,
        `${currentInfo.title} (${currentInfo.price} ${currentInfo.period}) → ${next.title} (${next.price} ${next.period}).\n\n` +
          (isUpgrade
            ? "The change starts right away. The store credits the unused time on your current plan."
            : "The change starts at your next renewal. You keep your current plan until then.") +
          `\n\nBilled by ${Platform.OS === "ios" ? "the App Store" : "Google Play"}.`,
        [
          { text: "Cancel", style: "cancel" },
          { text: "Switch plan", onPress: runSwitch },
        ],
      );
      return;
    }
    setNotice("");
    setBusy("purchase");
    const result = await purchaseRevenueCatPackage(selectedPackage);
    await finishPurchase(result);
  };

  const handleManage = async () => {
    const opened = await openManageSubscriptions(activePlan);
    if (!opened) {
      Alert.alert(
        "Couldn't open the store",
        `Open ${Platform.OS === "ios" ? "Settings → Apple ID → Subscriptions" : "Google Play → Payments & subscriptions"} to manage your plan.`,
      );
    }
  };

  const handleRestore = async () => {
    if (busy) return;
    setNotice("");
    setBusy("restore");
    const result = await restoreRevenueCatPurchases();
    if (!mounted.current) return;
    if (!result.success) {
      setBusy("");
      Alert.alert("Restore failed", result.message);
      return;
    }
    const restoredPlan = readActivePlan(result.customerInfo);
    activePlanKeyRef.current = restoredPlan?.key || null;
    setActivePlan(restoredPlan);
    setActivePlanLoaded(true);
    if (!result.active) {
      setBusy("");
      Alert.alert(
        "Nothing to restore",
        "No active NutriMorph Pro subscription was found for this store account.",
      );
      return;
    }
    setBusy("verify");
    const activated = await syncWithServer();
    if (activated && mounted.current) setCelebrate(true);
  };

  const renderPackages = () => {
    if (offeringsState === "loading") {
      return (
        <View style={styles.centerRow}>
          <ActivityIndicator color={colors.primary} />
          <Text style={[styles.muted, { color: colors.textSecondary }]}>
            Loading plans…
          </Text>
        </View>
      );
    }
    if (offeringsState === "error" || offeringsState === "empty") {
      return (
        <NeonCard accent="amber">
          <Text style={[styles.noticeTitle, { color: colors.text }]}>
            {offeringsState === "error" ? "Plans couldn't load" : "No plans available yet"}
          </Text>
          <Text style={[styles.muted, { color: colors.textSecondary }]}>
            {offeringsState === "error"
              ? offeringsError || "Check your connection and try again."
              : __DEV__
                ? "RevenueCat returned no packages. Mark an offering as Current and attach products to it in the RevenueCat dashboard."
                : "Subscriptions are being set up for your region. Please check back soon."}
          </Text>
          <TouchableOpacity onPress={retryBilling} style={styles.inlineAction}>
            <Text style={{ color: colors.primary, fontWeight: "700" }}>Retry</Text>
          </TouchableOpacity>
        </NeonCard>
      );
    }
    return packages.map((aPackage) => {
      const info = packageInfo(aPackage);
      const selected = aPackage.identifier === selectedId;
      const isCurrent = currentPackage?.identifier === aPackage.identifier;
      return (
        <NeonCard
          key={aPackage.identifier}
          active={selected}
          onPress={() => setSelectedId(aPackage.identifier)}
          accessibilityRole="radio"
          accessibilityLabel={`${info.title} ${info.price} ${info.period}`}
          style={styles.packageCard}
        >
          <Ionicons
            name={selected ? "radio-button-on" : "radio-button-off"}
            size={22}
            color={selected ? colors.primary : colors.textSecondary}
          />
          <View style={styles.packageText}>
            <View style={styles.packageTitleRow}>
              <Text style={[styles.packageTitle, { color: colors.text }]} numberOfLines={1}>
                {info.title}
              </Text>
              {isCurrent ? (
                <View style={[styles.currentTag, { borderColor: colors.primary }]}>
                  <Text style={[styles.currentTagText, { color: colors.primary }]}>
                    Current plan
                  </Text>
                </View>
              ) : null}
            </View>
            {isPro ? null : info.hasTrial ? (
              <Text style={[styles.trialTag, { color: colors.primary }]}>
                {info.trialLabel}, then {info.price} {info.period}
              </Text>
            ) : info.introLabel ? (
              <Text style={[styles.trialTag, { color: colors.primary }]}>
                {info.introLabel}
              </Text>
            ) : null}
          </View>
          <Text style={[styles.packagePrice, { color: colors.text }]} numberOfLines={1}>
            {info.price}
            <Text style={[styles.packagePeriod, { color: colors.textSecondary }]}>
              {info.period ? ` ${info.period}` : ""}
            </Text>
          </Text>
        </NeonCard>
      );
    });
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.topRow}>
          {navigation?.canGoBack?.() && (
            <TouchableOpacity
              onPress={() => navigation.goBack()}
              style={[styles.backBtn, { borderColor: colors.border, backgroundColor: colors.cardBg }]}
              accessibilityRole="button"
              accessibilityLabel="Go back"
            >
              <Ionicons name="arrow-back" size={20} color={colors.text} />
            </TouchableOpacity>
          )}
          <View style={[styles.planPill, { borderColor: colors.primary }]}>
            <Text style={{ color: colors.primary, fontWeight: "800", fontSize: 12 }}>
              Current plan: {getPlanLabel(user)}
              {currentInfo ? ` · ${currentInfo.title}` : ""}
            </Text>
          </View>
        </View>

        <View style={styles.heading}>
          {celebrate ? (
            <LottieFeedback name="success" size={88} loop={false} color={colors.primary} />
          ) : (
            <Ionicons name="ribbon-outline" size={40} color={colors.primary} />
          )}
          <Text style={[styles.title, { color: colors.text }]}>
            {isPro ? "You're on NutriMorph Pro" : "Upgrade to NutriMorph Pro"}
          </Text>
          <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
            {isPro
              ? user?.subscriptionExpiresAt
                ? `Active until ${new Date(user.subscriptionExpiresAt).toLocaleDateString()}.`
                : "All Pro features are unlocked."
              : "Unlock unlimited AI tracking and coaching."}
          </Text>
        </View>

        <NeonCard>
          {BENEFITS.map((benefit) => (
            <View key={benefit.text} style={styles.benefitRow}>
              <Ionicons name={benefit.icon} size={18} color={colors.primary} />
              <Text style={[styles.benefitText, { color: colors.text }]}>
                {benefit.text}
              </Text>
            </View>
          ))}
        </NeonCard>

        {notice ? (
          <NeonCard accent="amber" active>
            <Text style={[styles.muted, { color: colors.text }]}>{notice}</Text>
          </NeonCard>
        ) : null}

        {isPro && !billedInStore ? (
          <NeonCard accent="sky">
            <Text style={[styles.noticeTitle, { color: colors.text }]}>
              Your Pro access isn't billed through the app store
            </Text>
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              {user?.billingProvider === "admin"
                ? "It was granted by NutriMorph support, so there's no plan to change."
                : "It's billed on the NutriMorph website. Change or cancel it from your account there."}
            </Text>
          </NeonCard>
        ) : useRevenueCat ? (
          <>
            {isPro && activePlan && !activePlan.willRenew ? (
              <NeonCard accent="amber">
                <Text style={[styles.muted, { color: colors.text }]}>
                  Your subscription is cancelled and won't renew
                  {activePlan.expiresAt
                    ? ` after ${new Date(activePlan.expiresAt).toLocaleDateString()}`
                    : ""}
                  . Resubscribe from the store to keep Pro.
                </Text>
              </NeonCard>
            ) : null}
            {ownedElsewhere ? (
              <NeonCard accent="amber">
                <Text style={[styles.noticeTitle, { color: colors.text }]}>
                  Subscription on another store account
                </Text>
                <Text style={[styles.muted, { color: colors.textSecondary }]}>
                  Your Pro plan was bought with a different{" "}
                  {Platform.OS === "ios" ? "Apple ID" : "Google account"} or device. Sign in
                  to that account to change plans, or tap "Restore purchases" if it's this one.
                </Text>
              </NeonCard>
            ) : null}
            {isPro && canSwitch ? (
              <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
                Change plan
              </Text>
            ) : null}
            {isPro && activePlan && !currentPackage && sdkReady ? (
              <Text style={[styles.muted, { color: colors.textSecondary }]}>
                Your current plan isn't offered in the app anymore. Use the store to change it.
              </Text>
            ) : null}
            {showPlans ? renderPackages() : null}
            {showPlans && !ownedElsewhere && offeringsState === "ready" ? (
              <TouchableOpacity
                style={[
                  styles.proButton,
                  {
                    backgroundColor: colors.primary,
                    opacity: !selectedPackage || busy || isSelectedCurrent ? 0.6 : 1,
                  },
                ]}
                onPress={handlePurchase}
                disabled={!selectedPackage || Boolean(busy) || isSelectedCurrent}
                accessibilityRole="button"
              >
                {busy === "purchase" || busy === "verify" ? (
                  <View style={styles.centerRow}>
                    <ActivityIndicator color="#FFF" />
                    <Text style={styles.proButtonText}>
                      {busy === "verify"
                        ? isPro
                          ? "Updating your plan…"
                          : "Activating Pro…"
                        : "Processing…"}
                    </Text>
                  </View>
                ) : (
                  <Text style={styles.proButtonText}>
                    {isPro
                      ? isSelectedCurrent
                        ? "This is your current plan"
                        : `Switch to ${selectedInfo?.title || "this plan"}`
                      : selectedInfo?.hasTrial
                        ? selectedInfo.trialDays
                          ? `Start ${selectedInfo.trialDays}-day free trial`
                          : "Start free trial"
                        : "Continue"}
                  </Text>
                )}
              </TouchableOpacity>
            ) : null}
            {billedInStore ? (
              <TouchableOpacity
                style={[styles.secondaryBtn, { borderColor: colors.primary, marginTop: 10 }]}
                onPress={handleManage}
                disabled={Boolean(busy)}
                accessibilityRole="button"
              >
                <Text style={{ color: colors.primary, fontWeight: "700" }}>
                  Manage or cancel in {Platform.OS === "ios" ? "App Store" : "Google Play"}
                </Text>
              </TouchableOpacity>
            ) : null}
          </>
        ) : (
          <NeonCard accent="sky">
            <Text style={[styles.noticeTitle, { color: colors.text }]}>
              {Platform.OS === "web"
                ? isPro
                  ? "Manage your plan in the NutriMorph app"
                  : "Subscribe in the NutriMorph app"
                : isExpoGo()
                  ? "Store billing isn't available in Expo Go"
                  : "Subscriptions aren't available in this build"}
            </Text>
            <Text style={[styles.muted, { color: colors.textSecondary }]}>
              {getUnavailableReason() ||
                "Pro will be available to purchase soon. Your free features keep working in the meantime."}
            </Text>
          </NeonCard>
        )}

        {useRevenueCat && (
          <TouchableOpacity
            onPress={handleRestore}
            disabled={Boolean(busy)}
            style={styles.restoreBtn}
            accessibilityRole="button"
          >
            {busy === "restore" ? (
              <ActivityIndicator color={colors.primary} />
            ) : (
              <Text style={{ color: colors.primary, fontWeight: "700" }}>
                Restore purchases
              </Text>
            )}
          </TouchableOpacity>
        )}

        {useRevenueCat && !isPro && (
          <Text style={[styles.legal, { color: colors.textSecondary }]}>
            Payment is charged to your {Platform.OS === "ios" ? "Apple ID" : "Google Play"} account.
            Subscriptions renew automatically unless cancelled at least 24 hours before the
            end of the period. Manage or cancel anytime in your store account settings.
          </Text>
        )}
      </ScrollView>

    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { padding: 16, paddingBottom: 40 },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
    gap: 8,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  planPill: {
    marginLeft: "auto",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  heading: { alignItems: "center", marginVertical: 12, gap: 6 },
  title: { fontSize: 22, fontWeight: "800", textAlign: "center" },
  subtitle: { fontSize: 14, textAlign: "center" },
  benefitRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 5 },
  benefitText: { fontSize: 14, flex: 1, minWidth: 0 },
  packageCard: { flexDirection: "row", alignItems: "center", gap: 12 },
  packageText: { flex: 1, minWidth: 0 },
  packageTitle: { fontSize: 15, fontWeight: "700", flexShrink: 1 },
  packageTitleRow: { flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 },
  currentTag: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1 },
  currentTagText: { fontSize: 10, fontWeight: "800" },
  sectionLabel: {
    fontSize: 12,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.6,
    marginTop: 4,
    marginBottom: 6,
  },
  packagePrice: { fontSize: 16, fontWeight: "800", flexShrink: 0 },
  packagePeriod: { fontSize: 12, fontWeight: "500" },
  trialTag: { fontSize: 12, fontWeight: "600", marginTop: 2 },
  proButton: {
    minHeight: 52,
    borderRadius: 14,
    justifyContent: "center",
    alignItems: "center",
    marginTop: 4,
  },
  proButtonText: { color: "#FFF", fontSize: 16, fontWeight: "800" },
  secondaryBtn: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  restoreBtn: { alignItems: "center", paddingVertical: 14 },
  centerRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, padding: 8 },
  muted: { fontSize: 13, lineHeight: 19 },
  noticeTitle: { fontSize: 15, fontWeight: "700", marginBottom: 4 },
  inlineAction: { marginTop: 8, alignSelf: "flex-start" },
  legal: { fontSize: 11, lineHeight: 16, textAlign: "center", marginTop: 4 },
});
