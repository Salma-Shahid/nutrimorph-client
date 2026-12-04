import React, { useState } from "react";
import { Share, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Alert } from "./AppDialog";
import { clearDiagLogs, DIAG_ENABLED, getDiagReport } from "../utils/diagLog";

// TEMPORARY: lets testers copy/share the grey-screen diagnostics log without
// adb. Remove together with utils/diagLog.js.
let Clipboard = null;
try {
  Clipboard = require("expo-clipboard");
} catch {
  Clipboard = null;
}

export default function DiagnosticsPanel({ colors }) {
  const [busy, setBusy] = useState(false);
  if (!DIAG_ENABLED) return null;

  const run = async (action) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      Alert.alert("Diagnostics", error?.message || "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  const copy = () =>
    run(async () => {
      const report = await getDiagReport();
      if (!Clipboard?.setStringAsync) {
        await Share.share({ message: report });
        return;
      }
      await Clipboard.setStringAsync(report);
      Alert.alert("Copied", "The diagnostics log was copied. Paste it in your message.");
    });

  const share = () =>
    run(async () => {
      await Share.share({ message: await getDiagReport() });
    });

  const clear = () =>
    run(async () => {
      await clearDiagLogs();
      Alert.alert("Cleared", "Diagnostics logs were cleared.");
    });

  const buttonStyle = [
    styles.button,
    { borderColor: colors.border, backgroundColor: colors.inputBg },
  ];

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: colors.cardBg, borderColor: colors.border },
      ]}
    >
      <Text style={[styles.title, { color: colors.text }]}>
        Diagnostics (temporary)
      </Text>
      <Text style={[styles.description, { color: colors.textSecondary }]}>
        After the grey screen, swipe the app away, reopen it, then copy the log
        here. "Previous session" is the one that got stuck.
      </Text>
      <View style={styles.row}>
        <TouchableOpacity style={buttonStyle} onPress={copy} disabled={busy}>
          <Text style={[styles.buttonText, { color: colors.primary }]}>Copy log</Text>
        </TouchableOpacity>
        <TouchableOpacity style={buttonStyle} onPress={share} disabled={busy}>
          <Text style={[styles.buttonText, { color: colors.primary }]}>Share log</Text>
        </TouchableOpacity>
        <TouchableOpacity style={buttonStyle} onPress={clear} disabled={busy}>
          <Text style={[styles.buttonText, { color: colors.textSecondary }]}>Clear</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 14, padding: 16, marginBottom: 12, borderWidth: 1 },
  title: { fontSize: 15, fontWeight: "bold", marginBottom: 6 },
  description: { fontSize: 12, lineHeight: 17, marginBottom: 12 },
  row: { flexDirection: "row", gap: 8 },
  button: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: "center",
    borderWidth: 1,
  },
  buttonText: { fontWeight: "700", fontSize: 13 },
});
