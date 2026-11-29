import React, { useEffect, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

// App-styled replacement for the grey system Alert dialog.
//
// `Alert.alert(title, message, buttons, options)` keeps the React Native
// signature, so call sites only swap their import. Dialogs are queued: a
// button's onPress runs after its dialog closes, so chained dialogs (e.g. a
// confirm that opens a second step) show one after another.
// <AppDialogHost /> must be mounted once near the app root.

export const DIALOG_COLORS = {
  surface: "#0c1820",
  border: "rgba(24, 201, 122, 0.22)",
  accent: "#18c97a",
  onAccent: "#04130c",
  text: "#EAF4EF",
  muted: "#93A6B0",
  input: "#08121a",
  inputBorder: "rgba(147, 166, 176, 0.25)",
  danger: "#F87171",
  dangerBorder: "rgba(248, 113, 113, 0.45)",
  overlay: "rgba(2, 8, 12, 0.72)",
};

let queue = [];
let current = null;
const listeners = new Set();
const emit = () => listeners.forEach((listener) => listener(current));

const showNext = () => {
  current = queue.shift() || null;
  emit();
};

const close = (button) => {
  const dialog = current;
  if (!dialog) return null; // already closing (double tap)
  current = null;
  emit();
  // Let the closing dialog leave before its callback can open another.
  setTimeout(() => {
    try {
      button?.onPress?.();
    } finally {
      if (!current) showNext();
    }
  }, 0);
  return dialog;
};

export const Alert = {
  alert(title, message, buttons, options = {}) {
    const list =
      Array.isArray(buttons) && buttons.length ? buttons : [{ text: "OK" }];
    queue.push({
      title: title == null ? "" : String(title),
      message: message == null ? "" : String(message),
      buttons: list.slice(0, 3),
      cancelable: options.cancelable ?? false,
      onDismiss: options.onDismiss,
    });
    if (!current) showNext();
  },
};

// Promise helper for simple yes/no confirmations.
export const confirmDialog = ({
  title,
  message,
  confirmText = "Confirm",
  cancelText = "Cancel",
  destructive = false,
}) =>
  new Promise((resolve) =>
    Alert.alert(
      title,
      message,
      [
        { text: cancelText, style: "cancel", onPress: () => resolve(false) },
        {
          text: confirmText,
          style: destructive ? "destructive" : "default",
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );

export function AppDialogHost() {
  const [dialog, setDialog] = useState(current);

  useEffect(() => {
    listeners.add(setDialog);
    setDialog(current);
    return () => listeners.delete(setDialog);
  }, []);

  const dismiss = () => {
    if (!dialog) return;
    const cancelButton = dialog.buttons.find((b) => b.style === "cancel");
    if (cancelButton) {
      close(cancelButton);
    } else if (dialog.cancelable || dialog.buttons.length === 1) {
      const closed = close(null);
      closed?.onDismiss?.();
    }
  };

  const buttons = dialog?.buttons || [];
  // Primary action last (rightmost / bottom), cancel first, like iOS.
  const ordered = [
    ...buttons.filter((b) => b.style === "cancel"),
    ...buttons.filter((b) => b.style !== "cancel"),
  ];
  const stacked = ordered.length > 2 || ordered.some((b) => (b.text || "").length > 14);

  return (
    <Modal
      visible={Boolean(dialog)}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={dismiss}
    >
      <Pressable style={styles.overlay} onPress={dismiss}>
        {dialog ? (
          <Pressable style={styles.card} onPress={() => {}} accessibilityRole="alert">
            <View style={styles.accentBar} />
            {dialog.title ? <Text style={styles.title}>{dialog.title}</Text> : null}
            {dialog.message ? (
              <ScrollView style={styles.messageScroll} bounces={false}>
                <Text style={styles.message}>{dialog.message}</Text>
              </ScrollView>
            ) : null}
            <View style={[styles.actions, stacked && styles.actionsStacked]}>
              {ordered.map((button, index) => {
                const isCancel = button.style === "cancel";
                const isDestructive = button.style === "destructive";
                return (
                  <TouchableOpacity
                    key={`${button.text}-${index}`}
                    accessibilityRole="button"
                    onPress={() => close(button)}
                    style={[
                      styles.button,
                      !stacked && styles.buttonRow,
                      isCancel
                        ? styles.buttonGhost
                        : isDestructive
                          ? styles.buttonDanger
                          : styles.buttonPrimary,
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.buttonText,
                        {
                          color: isCancel
                            ? DIALOG_COLORS.muted
                            : isDestructive
                              ? DIALOG_COLORS.danger
                              : DIALOG_COLORS.onAccent,
                        },
                      ]}
                    >
                      {button.text || "OK"}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </Pressable>
        ) : null}
      </Pressable>
    </Modal>
  );
}

// Shared styles so custom modals (e.g. password confirm) match the dialog.
export const dialogStyles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: DIALOG_COLORS.overlay,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  card: {
    width: "100%",
    maxWidth: 380,
    backgroundColor: DIALOG_COLORS.surface,
    borderColor: DIALOG_COLORS.border,
    borderWidth: 1,
    borderRadius: 18,
    paddingHorizontal: 20,
    paddingTop: 22,
    paddingBottom: 16,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.5,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 16,
  },
  accentBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 3,
    backgroundColor: DIALOG_COLORS.accent,
    opacity: 0.85,
  },
  title: {
    color: DIALOG_COLORS.text,
    fontSize: 17,
    fontWeight: "800",
    marginBottom: 8,
  },
  message: { color: DIALOG_COLORS.muted, fontSize: 14, lineHeight: 20 },
  button: {
    minHeight: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
    borderWidth: 1,
  },
  buttonPrimary: {
    backgroundColor: DIALOG_COLORS.accent,
    borderColor: DIALOG_COLORS.accent,
  },
  buttonGhost: {
    backgroundColor: "transparent",
    borderColor: DIALOG_COLORS.inputBorder,
  },
  buttonDanger: {
    backgroundColor: "rgba(248, 113, 113, 0.08)",
    borderColor: DIALOG_COLORS.dangerBorder,
  },
  buttonText: { fontSize: 15, fontWeight: "700" },
  input: {
    borderWidth: 1,
    borderColor: DIALOG_COLORS.inputBorder,
    backgroundColor: DIALOG_COLORS.input,
    color: DIALOG_COLORS.text,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
});

const styles = StyleSheet.create({
  ...dialogStyles,
  messageScroll: { maxHeight: 320 },
  actions: { flexDirection: "row", gap: 10, marginTop: 20 },
  actionsStacked: { flexDirection: "column-reverse" },
  buttonRow: { flex: 1 },
});
