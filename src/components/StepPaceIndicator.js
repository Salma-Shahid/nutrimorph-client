import React, { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useIsFocused } from "@react-navigation/native";

// Small walking / jogging / running figure for the Steps Tracking card.
// One native-driver loop (runs on the UI thread, no JS frames); it only
// restarts when the pace category changes, and stops when idle, when the
// screen isn't focused, or when the OS "reduce motion" setting is on.
const PACES = {
  idle: { icon: "human-handsdown", label: "Idle", stride: 0, lift: 0, tilt: 0 },
  walk: { icon: "walk", label: "Walking", stride: 520, lift: 2, tilt: 3 },
  jog: { icon: "run", label: "Jogging", stride: 360, lift: 3, tilt: 5 },
  run: { icon: "run-fast", label: "Running", stride: 240, lift: 4, tilt: 7 },
};

export default function StepPaceIndicator({ pace = "idle", colors }) {
  const config = PACES[pace] || PACES.idle;
  const isFocused = useIsFocused();
  const [reduceMotion, setReduceMotion] = useState(false);
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => active && setReduceMotion(Boolean(value)))
      .catch(() => {});
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (value) => setReduceMotion(Boolean(value)),
    );
    return () => {
      active = false;
      subscription?.remove?.();
    };
  }, []);

  const animate = config.stride > 0 && isFocused && !reduceMotion;

  useEffect(() => {
    if (!animate) {
      progress.stopAnimation();
      progress.setValue(0);
      return undefined;
    }
    const half = config.stride / 2;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(progress, {
          toValue: 1,
          duration: half,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(progress, {
          toValue: 0,
          duration: half,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [animate, config.stride, progress]);

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -config.lift],
  });
  const rotate = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [`-${config.tilt}deg`, `${config.tilt}deg`],
  });

  const tint = pace === "idle" ? colors.textSecondary : colors.primary;

  return (
    <View
      style={styles.row}
      accessible
      accessibilityRole="text"
      accessibilityLabel={`Current pace: ${config.label}`}
    >
      <Animated.View style={{ transform: [{ translateY }, { rotate }] }}>
        <MaterialCommunityIcons name={config.icon} size={20} color={tint} />
      </Animated.View>
      <Text style={[styles.label, { color: tint }]}>{config.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 6 },
  label: { fontSize: 12, fontWeight: "700" },
});
