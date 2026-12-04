import "./src/services/stepTrackingTask";
// TEMP diagnostics (grey screen after interstitial): loaded first so its
// AppState/Dimensions listeners and heartbeat start with the JS runtime.
import { addDiagBackListener, diag } from "./src/utils/diagLog";
import { installJsErrorGuard } from "./src/utils/jsErrorGuard";
import RootErrorBoundary from "./src/components/RootErrorBoundary";
import React, { useEffect, useRef, useState } from "react";
import {
  AppState,
  StatusBar,
  StyleSheet,
  View,
  ActivityIndicator,
} from "react-native";
import {
  NavigationContainer,
  DarkTheme,
  DefaultTheme,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { SafeAreaProvider } from "react-native-safe-area-context";
import crashlytics from "@react-native-firebase/crashlytics";
import { useAuthStore } from "./src/store/useAuthStore";
import { useMealStore } from "./src/store/useMealStore";
import { useMealPlanStore } from "./src/store/useMealPlanStore";
import { getThemeColors } from "./src/theme/colors";
import { ensureWaterReminderScheduled } from "./src/services/notificationService";
import { stopBackgroundStepTracking } from "./src/services/stepTrackingTask";
import { initializeMobileAds } from "./src/services/ads";
import useDeviceStepSync from "./src/hooks/useDeviceStepSync";
import {
  identifyRevenueCatUser,
  resetRevenueCatUser,
} from "./src/services/revenueCat";

import { AppDialogHost } from "./src/components/AppDialog";
import AppNavigator from "./src/navigation/AppNavigator";
import LogFoodScreen from "./src/screens/LogFoodScreen";
import LoginScreen from "./src/screens/LoginScreen";
import SignupScreen from "./src/screens/SignupScreen";
import ForgotPasswordScreen from "./src/screens/ForgotPasswordScreen";
import OnboardingScreen from "./src/screens/OnboardingScreen";
import SubscriptionScreen from "./src/screens/SubscriptionScreen";
import SavedMealsScreen from "./src/screens/SavedMealsScreen";

const Stack = createNativeStackNavigator();

// An uncaught JS error after startup must not silently destroy the React
// instance (grey screen). See src/utils/jsErrorGuard.js.
installJsErrorGuard();

// TEMP diagnostics: >1 means App was mounted again in the same JS runtime
// (e.g. the activity/root view was recreated).
let appMountCount = 0;
let appRenderCount = 0;

export default function App() {
  const { user, theme, loadStorage } = useAuthStore();
  const activeUserId = String(user?._id || user?.id || "");
  const refreshUserProfile = useAuthStore((state) => state.refreshUserProfile);
  const [isInitializing, setIsInitializing] = useState(true);
  const isDark = theme === "dark";
  const colors = getThemeColors(theme);
  const navigationRef = useRef(null);

  appRenderCount += 1;
  diag("App render", {
    render: appRenderCount,
    isInitializing,
    hasUser: Boolean(user),
    isOnboarded: Boolean(user?.isOnboarded),
  });

  useEffect(() => {
    appMountCount += 1;
    diag("App mounted", { mountCount: appMountCount });
    return () => diag("App unmounted", { mountCount: appMountCount });
  }, []);

  // Added after the navigator registers its back handler, so this observer
  // runs first and sees every hardware back press (it never consumes it).
  useEffect(() => {
    if (isInitializing) return undefined;
    const subscription = addDiagBackListener();
    return () => subscription.remove();
  }, [isInitializing]);

  const logCurrentRoute = (event) => {
    const route = navigationRef.current?.getCurrentRoute?.();
    diag(`Navigation ${event}`, { route: route?.name });
  };

  // Single app-wide device step reader (foreground). Inert until a signed-in
  // user has connected a device.
  useDeviceStepSync();

  useEffect(() => {
    useMealStore.setState({
      todaySummary: { calories: 0, protein: 0, carbs: 0, fats: 0 },
      todayMeals: [],
      meals: [],
      totalCalories: 0,
      weeklyHistory: [],
      weeklyAiInsight: "",
      waterIntake: 0,
      savedMeals: [],
    });
    useMealPlanStore.setState({ activeMealPlan: null, error: null });

    // Keep the RevenueCat customer bound to the signed-in account so store
    // purchases and entitlements never carry over to another user.
    if (activeUserId) {
      identifyRevenueCatUser(activeUserId);
    } else {
      resetRevenueCatUser();
    }
  }, [activeUserId]);

  useEffect(() => {
    const initApp = async () => {
      try {
        if (typeof loadStorage === "function") {
          await loadStorage();
        }
        const storedAuth = useAuthStore.getState();
        if (storedAuth.user && storedAuth.token) {
          storedAuth.refreshUserProfile();
        } else {
          await stopBackgroundStepTracking().catch((error) => {
            console.error("Could not stop signed-out step tracking:", error);
          });
        }

        //  Ensure water notification reminder is scheduled on app start
        await ensureWaterReminderScheduled();
        await initializeMobileAds();

        //  Safety check: Firebase Crashlytics initialization guard
        try {
          if (
            typeof crashlytics === "function" ||
            crashlytics()?.setCrashlyticsCollectionEnabled
          ) {
            await crashlytics().setCrashlyticsCollectionEnabled(true);
            console.log("Firebase Crashlytics initialized successfully.");
          }
        } catch (firebaseErr) {
          console.log(
            "Firebase Crashlytics native module not available in Expo Go. Skipping.",
            firebaseErr,
          );
        }

      } catch (err) {
        console.error("Boot Load Error:", err);
        diag("Boot load error", err);
      } finally {
        diag("App initialization finished");
        setIsInitializing(false);
      }
    };

    initApp();
  }, []);

  useEffect(() => {
    let previousState = AppState.currentState;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && previousState !== "active" && user) {
        refreshUserProfile();
      }
      previousState = nextState;
    });

    return () => subscription.remove();
  }, [refreshUserProfile, user?._id, user?.id]);

  if (isInitializing) {
    return (
      <View style={[styles.loadingContainer, { backgroundColor: colors.bg }]}>
        <ActivityIndicator size="large" color="#42F5A1" />
      </View>
    );
  }

  return (
    <RootErrorBoundary>
    <View
      style={[styles.container, { backgroundColor: colors.bg }]}
      onLayout={(event) =>
        diag("Root view layout", event.nativeEvent.layout)
      }
    >
    <SafeAreaProvider
      style={[styles.container, { backgroundColor: colors.bg }]}
    >
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
        backgroundColor={colors.bg}
      />

      <NavigationContainer
        ref={navigationRef}
        theme={isDark ? DarkTheme : DefaultTheme}
        onReady={() => logCurrentRoute("ready")}
        onStateChange={() => logCurrentRoute("state change")}
      >
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          {user ? (
            !user.isOnboarded ? (
              <Stack.Screen
                name="OnboardingScreen"
                component={OnboardingScreen}
              />
            ) : (
              <>
                {/* Main Flow with Bottom Tabs */}
                <Stack.Screen name="MainTabs" component={AppNavigator} />
                <Stack.Screen name="LogFoodScreen" component={LogFoodScreen} />
                <Stack.Screen
                  name="SavedMealsScreen"
                  component={SavedMealsScreen}
                />
                <Stack.Screen
                  name="SubscriptionScreen"
                  component={SubscriptionScreen}
                />
              </>
            )
          ) : (
            <>
              {/* Screen Name Aliases ("Login"/"LoginScreen" &"Signup"/"SignupScreen") */}
              <Stack.Screen name="Login" component={LoginScreen} />
              <Stack.Screen name="Signup" component={SignupScreen} />
              <Stack.Screen name="LoginScreen" component={LoginScreen} />
              <Stack.Screen name="SignupScreen" component={SignupScreen} />
              <Stack.Screen
                name="ForgotPassword"
                component={ForgotPasswordScreen}
              />
            </>
          )}
        </Stack.Navigator>
      </NavigationContainer>
      <AppDialogHost />
    </SafeAreaProvider>
    </View>
    </RootErrorBoundary>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
});
