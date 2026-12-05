import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
} from "react-native";
import { Alert } from "./AppDialog";
import { Ionicons } from "@expo/vector-icons";
import {
  startBackgroundStepTracking,
  stopBackgroundStepTracking,
} from "../services/stepTrackingTask";
import { resetStepSensorBaseline } from "../services/stepSync";
import { useAuthStore } from "../store/useAuthStore";
import { getThemeColors } from "../theme/colors";

// Safe import for Expo Go compatibility
let Pedometer = null;
try {
  Pedometer = require("expo-pedometer");
} catch (e) {
  console.warn(
    "expo-pedometer native module is unavailable in this environment (e.g. Expo Go).",
  );
}

const getLocalDate = () => {
  const date = new Date();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
};

export default function DeviceSyncSection({ onSyncSuccess }) {
  const { theme, user, updateUserStats } = useAuthStore();
  const userId = String(user?._id || user?.id || "");
  const colors = getThemeColors(theme);
  const [isSynced, setIsSynced] = useState(user?.isDeviceSynced || false);
  const [syncing, setSyncing] = useState(false);
  const onSyncSuccessRef = useRef(onSyncSuccess);

  useEffect(() => {
    onSyncSuccessRef.current = onSyncSuccess;
  }, [onSyncSuccess]);

  useEffect(() => {
    setIsSynced(Boolean(user?.isDeviceSynced));
  }, [user?.isDeviceSynced]);

  // Step reading and uploading run once, app-wide (hooks/useDeviceStepSync,
  // mounted in App.js). This card only shows status and connects/disconnects.
  const executeDisconnect = () => {
    setIsSynced(false);
    updateUserStats({ isDeviceSynced: false });
    stopBackgroundStepTracking().catch((error) => {
      console.error("Could not stop background step tracking:", error);
    });
    onSyncSuccessRef.current?.(Number(user?.dailySteps) || 0);
    const msg = "Device successfully disconnected.";
    Alert.alert("Disconnected", msg);
  };

  const handleToggleSync = async () => {
    if (!Pedometer) {
      const message =
        "Step tracking native module is unavailable in Expo Go. Please test on a native dev/preview build.";
      Alert.alert("Native Feature Unavailable", message);
      return;
    }

    if (isSynced) {
      {
        Alert.alert(
          "Disconnect Device",
          "Are you sure you want to disconnect your health tracking device?",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Disconnect",
              style: "destructive",
              onPress: executeDisconnect,
            },
          ],
        );
      }
    } else {
      const providerName =
        Platform.OS === "ios"
          ? "Apple Health"
          : "Health Connect / Pedometer Sensor";

      const confirmPermissionPrompt = async () => {
        setSyncing(true);
        try {
          const permissionResult = await Pedometer.requestPermissionsAsync();

          if (permissionResult.status !== "granted") {
            setSyncing(false);
            const message =
              "Physical activity permission is required to track steps.";
            Alert.alert("Permission Denied", message);
            return;
          }

          const isAvailable = await Pedometer.isAvailableAsync();
          if (!isAvailable) {
            setSyncing(false);
            const message =
              "Pedometer is unavailable on this device. Physical step sensors are not available in most emulators.";
            Alert.alert("Not Available", message);
            return;
          }

          await Pedometer.getTodayStepCountAsync();
          const activeUser = useAuthStore.getState().user;
          if (String(activeUser?._id || activeUser?.id || "") !== userId) {
            setSyncing(false);
            return;
          }
          const date = getLocalDate();
          const todaysTotal =
            activeUser.stepUserId === userId &&
            activeUser.stepCountDate === date
              ? Number(activeUser.dailySteps) || 0
              : 0;

          const backgroundEnabled = await startBackgroundStepTracking().catch(
            (error) => {
              console.warn(
                "Background step tracking could not be enabled:",
                error.message,
              );
              return false;
            },
          );
          // Count from now on: start today's shared sensor baseline fresh
          // (before sync is switched on, so no reading uses an old baseline).
          await resetStepSensorBaseline(userId, date);
          await updateUserStats({ isDeviceSynced: true });
          setIsSynced(true);
          setSyncing(false);
          // stepSync records device steps from the next reading on; today's
          // existing total is kept as is (no second write here).
          onSyncSuccessRef.current?.(todaysTotal);

          const trackingStatus = backgroundEnabled
            ? "Background tracking is enabled."
            : "Step updates will sync while the app is active. Background access was not granted.";
          // Counting starts now (steps walked before connecting today are not
          // imported), so don't claim a "synced" count.
          const successMsg = `Successfully connected with ${providerName}. New steps are counted from now on and added to today's ${todaysTotal.toLocaleString("en-US")} steps. ${trackingStatus}`;

          Alert.alert("Success", successMsg);
        } catch (error) {
          setSyncing(false);
          console.log("Sync error details:", error);
          const errorMsg =
            error?.message ||
            "Could not connect to the pedometer or read today's steps.";
          Alert.alert("Sync Error", errorMsg);
        }
      };

      if (Platform.OS === "web") {
        Alert.alert(
          "Mobile only",
          "Step tracking is available in the NutriMorph mobile app.",
        );
      } else {
        Alert.alert(
          "Connect Fitness Provider",
          `NutriMorph needs permission to read your step count from ${providerName}.`,
          [
            {
              text: "Cancel",
              style: "cancel",
              onPress: () => setSyncing(false),
            },
            {
              text: "Allow & Connect",
              onPress: confirmPermissionPrompt,
            },
          ],
        );
      }
    }
  };

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.cardBg,
          borderColor: colors.neonBorder || colors.border,
          shadowColor: colors.cardShadow || "#000",
          shadowOpacity: colors.cardShadowOpacity ?? 0.1,
        },
      ]}
    >
      <View style={styles.headerRow}>
        <View style={styles.titleContainer}>
          <Ionicons name="fitness-outline" size={22} color={colors.primary} />
          <Text
            style={[styles.title, { color: colors.text }]}
            numberOfLines={1}
          >
            Health & Device Sync
          </Text>
        </View>
        <View
          style={[
            styles.statusBadge,
            {
              backgroundColor: isSynced
                ? "rgba(16, 185, 129, 0.15)"
                : "rgba(100, 116, 139, 0.15)",
            },
          ]}
        >
          <Text
            style={[
              styles.statusText,
              { color: isSynced ? colors.primary : colors.textSecondary },
            ]}
          >
            {isSynced ? "Connected" : "Not Connected"}
          </Text>
        </View>
      </View>

      <Text style={[styles.description, { color: colors.textSecondary }]}>
        Sync steps from your device pedometer or connected health provider.
      </Text>

      <TouchableOpacity
        style={[
          styles.syncButton,
          {
            backgroundColor: isSynced ? colors.inputBg : colors.primary,
            borderColor: colors.border,
          },
        ]}
        onPress={handleToggleSync}
        disabled={syncing}
      >
        <Text
          style={[
            styles.syncButtonText,
            { color: isSynced ? "#EF4444" : "#FFFFFF" },
          ]}
        >
          {syncing
            ? "Requesting Permissions..."
            : isSynced
              ? "Disconnect Device"
              : "Connect Health Device"}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 14,
    padding: 16,
    // Parent screens already provide horizontal padding.
    marginHorizontal: 0,
    marginBottom: 12,
    borderWidth: 1,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.1,
    shadowRadius: 6,
    elevation: 3,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
    gap: 8,
  },
  titleContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  title: { fontSize: 15, fontWeight: "bold", flexShrink: 1 },
  statusBadge: {
    flexShrink: 0,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  statusText: { fontSize: 11, fontWeight: "bold" },
  description: {
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 16,
  },
  syncButton: {
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: "center",
    borderWidth: 1,
  },
  syncButtonText: {
    fontWeight: "bold",
    fontSize: 14,
  },
});
