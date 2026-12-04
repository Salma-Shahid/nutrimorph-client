import * as TaskManager from "expo-task-manager";
import { processStepReading } from "./stepSync";

// Safe import for Expo Go support
let Pedometer = null;
try {
  Pedometer = require("expo-pedometer");
} catch (e) {
  console.warn(
    "expo-pedometer native module is unavailable in this environment (e.g. Expo Go).",
  );
}

export const STEP_COUNT_TASK = "nutrimorph-step-count-updates";

// Background deliveries go through the same serialized processor as the
// foreground poller (services/stepSync), sharing one sensor baseline and one
// upload queue, so a step seen by both is counted and uploaded only once.
TaskManager.defineTask(STEP_COUNT_TASK, async ({ data, error }) => {
  if (error) {
    console.error("Background step tracking failed:", error);
    return;
  }

  const sensorSteps = Number(data?.steps);
  if (!Number.isInteger(sensorSteps) || sensorSteps < 0) return;

  await processStepReading({
    steps: sensorSteps,
    observedAt: Number(data?.observedAt) || Date.now(),
  });
});

export const startBackgroundStepTracking = async () => {
  if (!Pedometer) return false;
  try {
    if (!(await TaskManager.isAvailableAsync())) return false;
    if (!(await Pedometer.isBackgroundAvailableAsync())) return false;
    const permission = await Pedometer.requestBackgroundPermissionsAsync();
    if (permission.status !== "granted") return false;
    if (!(await TaskManager.isTaskRegisteredAsync(STEP_COUNT_TASK))) {
      await Pedometer.startStepCountUpdatesAsync(STEP_COUNT_TASK);
    }
    return true;
  } catch (e) {
    console.warn("Background step tracking unavailable:", e.message);
    return false;
  }
};

export const stopBackgroundStepTracking = async () => {
  if (!Pedometer) return;
  try {
    if (!(await TaskManager.isAvailableAsync())) return;
    if (!(await TaskManager.isTaskRegisteredAsync(STEP_COUNT_TASK))) return;
    await Pedometer.stopStepCountUpdatesAsync(STEP_COUNT_TASK);
  } catch (e) {
    console.warn("Stop background tracking error:", e.message);
  }
};
