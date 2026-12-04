import React, { useState, useEffect, useRef } from "react";
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
} from "react-native";
import { Alert } from "../components/AppDialog";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useMealPlanStore } from "../store/useMealPlanStore";
import { useAuthStore } from "../store/useAuthStore";
import { getThemeColors } from "../theme/colors";
import { saveDataToCache, getDataFromCache } from "../utils/cache";
import { isActiveProUser } from "../utils/subscription";
import UpgradeTrialModal from "../components/UpgradeTrialModal";
import { showTestInterstitialAfterAction } from "../services/ads";
import { diag } from "../utils/diagLog"; // TEMP grey-screen diagnostics

let mealPlanRenderCount = 0; // TEMP diagnostics

export default function MealPlanScreen({ navigation }) {
  const user = useAuthStore((state) => state.user);
  const isPro = isActiveProUser(user);
  const userId = String(user?._id || user?.id || "");
  const mealPlanCacheKey = `active_meal_plan:${encodeURIComponent(userId)}`;
  const refreshUserProfile = useAuthStore((state) => state.refreshUserProfile);
  const theme = useAuthStore((state) => state.theme);
  const colors = getThemeColors(theme);

  const { activeMealPlan, isLoading, generateMealPlan, fetchActiveMealPlan } =
    useMealPlanStore();

  const [goal, setGoal] = useState(
    user?.goal || user?.fitnessGoal || "weight_loss",
  );
  const [dietType, setDietType] = useState("Desi / Pakistani Standard");
  const [duration, setDuration] = useState(3);
  const [targetCalories, setTargetCalories] = useState(
    user?.dailyCalorieGoal || user?.dailyCalories
      ? String(user.dailyCalorieGoal || user.dailyCalories)
      : "2000",
  );
  const [selectedDayIndex, setSelectedDayIndex] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [showTrialModal, setShowTrialModal] = useState(false);
  // Busy for the whole generate -> ad -> feedback sequence. The ref blocks
  // double taps synchronously; the state drives the button UI.
  const generatingRef = useRef(false);
  const [generationPhase, setGenerationPhase] = useState(null); // null | "generating" | "ad"
  // Inline, non-modal success feedback (no Modal right after a full-screen ad).
  const [successBanner, setSuccessBanner] = useState(null);
  const bannerTimerRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    diag("MealPlanScreen mounted");
    return () => {
      mountedRef.current = false;
      clearTimeout(bannerTimerRef.current);
      diag("MealPlanScreen unmounted");
    };
  }, []);

  // TEMP diagnostics: phase/banner transitions.
  useEffect(() => {
    diag("MealPlan phase", { phase: generationPhase });
  }, [generationPhase]);
  useEffect(() => {
    diag("MealPlan banner", { visible: Boolean(successBanner) });
  }, [successBanner]);

  const showSuccessBanner = (message) => {
    if (!mountedRef.current) return;
    clearTimeout(bannerTimerRef.current);
    setSuccessBanner(message);
    bannerTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setSuccessBanner(null);
    }, 6000);
  };

  const isGenerating = generationPhase !== null;

  const globalDietOptions = [
    "Desi / Pakistani Standard",
    "Western Balanced",
    "Keto Diet",
    "Vegan / Plant-Based",
    "Mediterranean",
    "High Protein / Gym",
  ];

  const durationOptions = [3, 5, 7, 15, 30];

  const continueToPro = () => {
    setShowTrialModal(false);
    navigation.navigate("SubscriptionScreen");
  };

  useEffect(() => {
    if (user) {
      if (user.goal || user.fitnessGoal) setGoal(user.goal || user.fitnessGoal);
      if (user.dailyCalorieGoal || user.dailyCalories) {
        setTargetCalories(String(user.dailyCalorieGoal || user.dailyCalories));
      }
    }
  }, [user]);

  useEffect(() => {
    useMealPlanStore.setState({ activeMealPlan: null });
    const loadMealPlan = async () => {
      const result = await fetchActiveMealPlan();
      if (!result?.success && !result?.notFound) {
        console.warn(
          "Could not load the active meal plan:",
          result?.message || "Unexpected response.",
        );
        const cachedPlan = await getDataFromCache(mealPlanCacheKey);
        if (cachedPlan && String(cachedPlan.userId) === userId) {
          useMealPlanStore.setState({ activeMealPlan: cachedPlan });
        }
      }
    };

    loadMealPlan();
  }, [mealPlanCacheKey, userId]);

  useEffect(() => {
    if (activeMealPlan && String(activeMealPlan.userId) === userId) {
      saveDataToCache(mealPlanCacheKey, activeMealPlan);
    }
  }, [activeMealPlan, mealPlanCacheKey, userId]);

  const handleGenerate = async () => {
    if (generatingRef.current) return;
    if (!isPro && duration !== 3) {
      setShowTrialModal(true);
      return;
    }

    generatingRef.current = true;
    setGenerationPhase("generating");
    setSuccessBanner(null);
    const requestedDuration = duration;
    diag("MealPlan generate: start", { duration: requestedDuration, isPro });
    try {
      const res = await generateMealPlan({
        goal,
        dietType,
        duration: Number(requestedDuration),
        targetCalories: Number(targetCalories) || 2000,
        preferredMealsCount: user?.preferredMealsCount || 4,
      });
      diag("MealPlan generate: result", {
        success: Boolean(res.success),
        busy: Boolean(res.busy),
        status: res.status,
        days: res.data?.days?.length,
      });

      if (res.busy) return; // another generation is already running

      if (!res.success) {
        if (res.code === "TRIAL_REQUIRED" || res.status === 403) {
          setShowTrialModal(true);
          return;
        }
        Alert.alert(
          "Pro Feature Required",
          res.message || "Please upgrade to access AI Meal Planner.",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Upgrade to Pro",
              onPress: () => navigation.navigate("SubscriptionScreen"),
            },
          ],
        );
        return;
      }

      if (!isPro) {
        if (mountedRef.current) setGenerationPhase("ad");
        // Resolves only after the ad is closed and the app has settled back
        // in the foreground (see services/ads.js).
        diag("MealPlan ad: requesting interstitial");
        const shown = await showTestInterstitialAfterAction(user);
        diag("MealPlan ad: returned", {
          shown,
          mounted: mountedRef.current,
        });
      }
      // Non-blocking inline banner instead of a Modal dialog.
      showSuccessBanner(
        `Your ${requestedDuration}-day personalized meal plan is ready!`,
      );
    } catch (error) {
      diag("MealPlan generate: threw", error);
      throw error;
    } finally {
      generatingRef.current = false;
      if (mountedRef.current) setGenerationPhase(null);
      diag("MealPlan generate: finished");
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const [profileResult] = await Promise.all([
        refreshUserProfile({ force: true }),
        fetchActiveMealPlan(),
      ]);
      if (!profileResult.success && !profileResult.sessionExpired) {
        Alert.alert(
          "Refresh failed",
          profileResult.message || "Could not refresh your profile.",
        );
      }
    } finally {
      setRefreshing(false);
    }
  };

  const currentDayPlan = activeMealPlan?.days?.[selectedDayIndex];

  mealPlanRenderCount += 1;
  diag("MealPlan render", {
    render: mealPlanRenderCount,
    phase: generationPhase,
    isLoading,
    planDays: activeMealPlan?.days?.length || 0,
    banner: Boolean(successBanner),
    trialModal: showTrialModal,
  });

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: colors.bg }]}
      onLayout={(event) =>
        diag("MealPlan layout", event.nativeEvent.layout)
      }
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      >
        {/* Header */}
        <View style={styles.header}>
          <Text style={[styles.headerTitle, { color: colors.text }]}>
            AI Meal Planner
          </Text>
          <Text
            style={[styles.headerSubtitle, { color: colors.textSecondary }]}
          >
            Custom diet plans powered by Gemini AI
          </Text>
        </View>

        {/* Inline success banner (non-modal; safe right after an ad) */}
        {successBanner ? (
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => setSuccessBanner(null)}
            accessibilityRole="alert"
            accessibilityLabel={`${successBanner} Tap to dismiss.`}
            style={[
              styles.successBanner,
              {
                backgroundColor: colors.inputBg,
                borderColor: colors.primary,
              },
            ]}
          >
            <Ionicons
              name="checkmark-circle"
              size={20}
              color={colors.primary}
              style={{ marginRight: 8 }}
            />
            <Text
              style={[styles.successBannerText, { color: colors.text }]}
            >
              {successBanner}
            </Text>
            <Ionicons name="close" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
        ) : null}

        {/* Generator Form Card */}
        <View
          style={[
            styles.card,
            { backgroundColor: colors.cardBg, borderColor: colors.border },
          ]}
        >
          <Text style={[styles.cardTitle, { color: colors.text }]}>
            Configure Your Plan
          </Text>

          {/* Goal Selector */}
          <Text style={[styles.label, { color: colors.textSecondary }]}>
            Fitness Goal
          </Text>
          <View style={styles.optionsRow}>
            {[
              { id: "weight_loss", label: "Weight Loss" },
              { id: "muscle_gain", label: "Muscle Gain" },
              { id: "maintenance", label: "Maintenance" },
            ].map((item) => (
              <TouchableOpacity
                key={item.id}
                style={[
                  styles.optionChip,
                  {
                    backgroundColor:
                      goal === item.id ? colors.primary : colors.inputBg,
                    borderColor: colors.border,
                    borderWidth: 1,
                  },
                ]}
                onPress={() => setGoal(item.id)}
              >
                <Text
                  style={{
                    color: goal === item.id ? "#FFF" : colors.text,
                    fontWeight: "600",
                    fontSize: 12,
                  }}
                >
                  {item.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* Duration Selector */}
          <Text
            style={[
              styles.label,
              { color: colors.textSecondary, marginTop: 14, marginBottom: 8 },
            ]}
          >
            Plan Duration
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ marginBottom: 8 }}
          >
            {durationOptions.map((days) => (
              <TouchableOpacity
                key={days}
                style={[
                  styles.dietChip,
                  {
                    backgroundColor:
                      duration === days ? colors.primary : colors.inputBg,
                    borderColor: colors.border,
                  },
                ]}
                onPress={() => {
                  if (days > 3 && !isPro) {
                    setShowTrialModal(true);
                    return;
                  }
                  setDuration(days);
                }}
              >
                {days > 3 && !isPro ? (
                  <Ionicons
                    name="lock-closed"
                    size={12}
                    color={duration === days ? "#FFF" : colors.textSecondary}
                  />
                ) : null}
                <Text
                  style={{
                    color: duration === days ? "#FFF" : colors.text,
                    fontWeight: "600",
                    fontSize: 11,
                  }}
                >
                  {days} Days
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {/* Global Diet Preference Selector */}
          <Text
            style={[
              styles.label,
              { color: colors.textSecondary, marginTop: 14, marginBottom: 8 },
            ]}
          >
            Diet Preference / Cuisine
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ marginBottom: 16 }}
          >
            {globalDietOptions.map((type) => (
              <TouchableOpacity
                key={type}
                style={[
                  styles.dietChip,
                  {
                    backgroundColor:
                      dietType === type ? colors.primary : colors.inputBg,
                    borderColor: colors.border,
                  },
                ]}
                onPress={() => setDietType(type)}
              >
                <Text
                  style={{
                    color: dietType === type ? "#FFF" : colors.text,
                    fontWeight: "600",
                    fontSize: 11,
                  }}
                >
                  {type}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {/* Dynamic Generate Button */}
          <TouchableOpacity
            style={[
              styles.generateBtn,
              { backgroundColor: colors.primary },
              (isLoading || isGenerating) && { opacity: 0.7 },
            ]}
            onPress={handleGenerate}
            disabled={isLoading || isGenerating}
            accessibilityState={{ disabled: isLoading || isGenerating, busy: isGenerating }}
          >
            {isGenerating ? (
              <>
                <ActivityIndicator color="#FFF" style={{ marginRight: 8 }} />
                <Text style={styles.generateBtnText}>
                  {generationPhase === "ad"
                    ? "Preparing your plan…"
                    : "Generating…"}
                </Text>
              </>
            ) : isLoading ? (
              <ActivityIndicator color="#FFF" />
            ) : (
              <>
                <Ionicons
                  name="sparkles"
                  size={18}
                  color="#FFF"
                  style={{ marginRight: 8 }}
                />
                <Text style={styles.generateBtnText}>
                  Generate {duration}-Day Plan
                </Text>
              </>
            )}
          </TouchableOpacity>
        </View>

        {/* Active Meal Plan View */}
        {activeMealPlan &&
          activeMealPlan.days &&
          activeMealPlan.days.length > 0 && (
            <View
              style={[
                styles.card,
                { backgroundColor: colors.cardBg, borderColor: colors.border },
              ]}
            >
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 14,
                }}
              >
                <Text style={[styles.cardTitle, { color: colors.text }]}>
                  Your Active Plan ({activeMealPlan.days.length} Days)
                </Text>
                <Text
                  style={{
                    color: colors.primary,
                    fontWeight: "bold",
                    fontSize: 12,
                  }}
                >
                  {activeMealPlan.targetCalories} kcal/day
                </Text>
              </View>

              {/* Days Tabs */}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ marginBottom: 16 }}
              >
                {activeMealPlan.days.map((d, index) => (
                  <TouchableOpacity
                    key={index}
                    style={[
                      styles.dayTab,
                      {
                        backgroundColor:
                          selectedDayIndex === index
                            ? colors.primary
                            : colors.inputBg,
                        borderWidth: 1,
                        borderColor: colors.border,
                      },
                    ]}
                    onPress={() => setSelectedDayIndex(index)}
                  >
                    <Text
                      style={{
                        color:
                          selectedDayIndex === index ? "#FFF" : colors.text,
                        fontWeight: "bold",
                        fontSize: 13,
                      }}
                    >
                      {d.day}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>

              {/* Meals for Selected Day */}
              {currentDayPlan && currentDayPlan.meals && (
                <View style={{ gap: 10 }}>
                  {Object.entries(currentDayPlan.meals).map(
                    ([mealType, mealInfo]) => (
                      <View
                        key={mealType}
                        style={[
                          styles.mealItem,
                          {
                            backgroundColor: colors.inputBg,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        <View style={{ flex: 1 }}>
                          <Text
                            style={[
                              styles.mealTypeTitle,
                              { color: colors.primary },
                            ]}
                          >
                            {mealType.toUpperCase()}
                          </Text>
                          <Text
                            style={[styles.mealName, { color: colors.text }]}
                          >
                            {mealInfo.name}
                          </Text>
                          <Text
                            style={{
                              color: colors.textSecondary,
                              fontSize: 11,
                              marginTop: 2,
                            }}
                          >
                            {`P: ${mealInfo.protein}g | C: ${mealInfo.carbs}g | F: ${mealInfo.fats}g`}
                          </Text>
                        </View>
                        <Text
                          style={{
                            color: colors.primary,
                            fontWeight: "bold",
                            fontSize: 13,
                          }}
                        >
                          {mealInfo.calories} kcal
                        </Text>
                      </View>
                    ),
                  )}
                </View>
              )}
            </View>
          )}
      </ScrollView>
      <UpgradeTrialModal
        visible={showTrialModal}
        colors={colors}
        onClose={() => setShowTrialModal(false)}
        onContinue={continueToPro}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: { padding: 20, paddingBottom: 40 },
  header: { marginBottom: 20, paddingHorizontal: 4 },
  headerTitle: { fontSize: 22, fontWeight: "bold" },
  headerSubtitle: { fontSize: 13, marginTop: 2 },
  card: {
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    marginBottom: 16,
    shadowColor: "#42F5A1",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 3,
  },
  cardTitle: { fontSize: 16, fontWeight: "bold", marginBottom: 12 },
  label: { fontSize: 12, fontWeight: "600", marginBottom: 6 },
  optionsRow: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  optionChip: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: "center",
  },
  dietChip: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    marginRight: 8,
    borderWidth: 1,
  },
  generateBtn: {
    flexDirection: "row",
    height: 48,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
    marginTop: 6,
    shadowColor: "#42F5A1",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 5,
  },
  generateBtnText: { color: "#FFF", fontWeight: "bold", fontSize: 15 },
  successBanner: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 16,
  },
  successBannerText: { flex: 1, fontSize: 13, fontWeight: "600" },
  dayTab: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
    marginRight: 8,
  },
  mealItem: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  mealTypeTitle: { fontSize: 11, fontWeight: "bold", marginBottom: 2 },
  mealName: { fontWeight: "bold", fontSize: 13 },
});
