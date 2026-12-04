import { useEffect } from "react";
import { AppState } from "react-native";
import { useAuthStore } from "../store/useAuthStore";
import { startBackgroundStepTracking } from "../services/stepTrackingTask";
import { getUserId, processStepReading } from "../services/stepSync";

// Safe import for Expo Go compatibility
let Pedometer = null;
try {
  Pedometer = require("expo-pedometer");
} catch {
  Pedometer = null;
}

const STEP_SYNC_INTERVAL_MS = 5000;

// The ONLY foreground step reader. Mount once, near the app root (App.js).
// UI components (DeviceSyncSection) only show status and connect/disconnect;
// they never read the pedometer or upload steps themselves.
export default function useDeviceStepSync() {
  const userId = useAuthStore((state) => getUserId(state.user));
  const isDeviceSynced = useAuthStore((state) =>
    Boolean(state.user?.isDeviceSynced),
  );
  const hasToken = useAuthStore((state) => Boolean(state.token));

  useEffect(() => {
    if (!userId || !isDeviceSynced || !hasToken || !Pedometer) return undefined;

    let cancelled = false;
    let reading = false;
    let interval = null;
    const updateUserStats = useAuthStore.getState().updateUserStats;

    const isCurrentUser = () =>
      getUserId(useAuthStore.getState().user) === userId;

    const disableSync = async () => {
      if (cancelled || !isCurrentUser()) return;
      await updateUserStats({ isDeviceSynced: false });
    };

    const readNow = async () => {
      if (cancelled || reading) return;
      reading = true;
      try {
        const steps = await Pedometer.getTodayStepCountAsync();
        if (cancelled || !isCurrentUser()) return;
        if (!Number.isFinite(steps) || steps < 0) {
          console.warn("Pedometer returned an invalid step count.");
          return;
        }
        await processStepReading({ steps, observedAt: Date.now() });
      } catch (error) {
        if (!cancelled) {
          console.error("Could not read today's device step count:", error);
        }
      } finally {
        reading = false;
      }
    };

    const start = async () => {
      try {
        const permission = await Pedometer.getPermissionsAsync();
        if (cancelled) return;
        if (permission.status !== "granted") {
          await disableSync();
          return;
        }
        const isAvailable = await Pedometer.isAvailableAsync();
        if (cancelled) return;
        if (!isAvailable) {
          console.warn("Pedometer is unavailable on this device.");
          await disableSync();
          return;
        }

        await readNow();
        await startBackgroundStepTracking().catch((error) => {
          console.warn("Background step tracking is unavailable:", error?.message);
        });
        if (!cancelled) interval = setInterval(readNow, STEP_SYNC_INTERVAL_MS);
      } catch (error) {
        if (!cancelled) {
          console.error("Could not start device step synchronization:", error);
          await disableSync();
        }
      }
    };

    start();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") readNow();
    });

    return () => {
      cancelled = true;
      if (interval) clearInterval(interval);
      subscription.remove();
    };
  }, [userId, isDeviceSynced, hasToken]);
}
