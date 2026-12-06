import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

// Derives a coarse movement pace ("idle" | "walk" | "jog" | "run") from the
// device step count that stepSync already publishes (~every 5 s from the
// single foreground poller). It reads NO sensor itself.
//
// Render cost: state changes only when the pace category changes, never on
// every step reading. Samples live in a ref.

// Steps-per-minute bands (typical cadence: walking ~90-125, jogging
// ~130-160, running 160+).
const IDLE_BELOW_SPM = 30;
const JOG_FROM_SPM = 130;
const RUN_FROM_SPM = 160;
// Rolling window the rate is measured over (smooths sensor batching).
const WINDOW_MS = 30000;
// Need at least this much history before classifying.
const MIN_SPAN_MS = 8000;
// No new steps for this long → idle.
const IDLE_AFTER_MS = 15000;
// Faster than this is a catch-up burst (e.g. background steps arriving at
// once on resume), not real cadence: re-baseline instead of showing "run".
const MAX_PLAUSIBLE_SPM = 240;

export const classifyPace = (spm) => {
  if (!Number.isFinite(spm) || spm < IDLE_BELOW_SPM) return "idle";
  if (spm < JOG_FROM_SPM) return "walk";
  if (spm < RUN_FROM_SPM) return "jog";
  return "run";
};

export default function useStepPace(deviceSteps, enabled = true) {
  const [pace, setPace] = useState("idle");
  const paceRef = useRef("idle");
  const samples = useRef([]);
  const candidate = useRef(null);
  const idleTimer = useRef(null);

  const commit = (next) => {
    candidate.current = null;
    if (paceRef.current === next) return;
    paceRef.current = next;
    setPace(next);
  };

  const reset = () => {
    clearTimeout(idleTimer.current);
    idleTimer.current = null;
    samples.current = [];
    commit("idle");
  };

  // Backgrounded: steps arrive in bursts on resume, so start fresh.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") reset();
    });
    return () => {
      subscription.remove();
      clearTimeout(idleTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!enabled) {
      reset();
      return;
    }
    const value = Number(deviceSteps);
    if (!Number.isFinite(value)) return;

    const now = Date.now();
    const list = samples.current;
    const last = list[list.length - 1];
    // Count went down (new day / re-based): start over.
    if (last && value < last.steps) list.length = 0;
    list.push({ t: now, steps: value });
    while (list.length > 2 && now - list[0].t > WINDOW_MS) list.shift();

    // Any new reading postpones idle; silence means the user stopped.
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(reset, IDLE_AFTER_MS);

    const first = list[0];
    const span = now - first.t;
    if (list.length < 2 || span < MIN_SPAN_MS) return;

    const spm = ((value - first.steps) / span) * 60000;
    if (spm > MAX_PLAUSIBLE_SPM) {
      samples.current = [list[list.length - 1]];
      return;
    }

    // Light hysteresis: a new category must be seen on two readings in a
    // row before the animation switches (dropping to idle is immediate).
    const next = classifyPace(spm);
    if (next === paceRef.current || next === "idle" || candidate.current === next) {
      commit(next);
    } else {
      candidate.current = next;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceSteps, enabled]);

  return pace;
}
