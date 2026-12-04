import React, { Component } from "react";
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { diag, recordDiagError } from "../utils/diagLog";

// Root error boundary (added with the temporary grey-screen diagnostics).
// Without it, any render error unmounts the whole app and leaves only the
// bare Android window background (grey). With it, the error is logged and a
// visible, recoverable screen is shown instead.
export default class RootErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    recordDiagError(error, "RootErrorBoundary");
    diag("RootErrorBoundary componentStack", {
      stack: String(info?.componentStack || "").slice(0, 1500),
    });
  }

  handleRetry = () => {
    diag("RootErrorBoundary retry pressed");
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <View style={styles.container}>
        <Text style={styles.title}>Something went wrong</Text>
        <ScrollView style={styles.box}>
          <Text style={styles.message}>
            {String(error?.message || error)}
          </Text>
        </ScrollView>
        <TouchableOpacity style={styles.button} onPress={this.handleRetry}>
          <Text style={styles.buttonText}>Try again</Text>
        </TouchableOpacity>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#0B0F19",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  title: { color: "#EAF4EF", fontSize: 18, fontWeight: "800", marginBottom: 12 },
  box: { maxHeight: 220, alignSelf: "stretch", marginBottom: 20 },
  message: { color: "#93A6B0", fontSize: 13, lineHeight: 19 },
  button: {
    backgroundColor: "#18c97a",
    borderRadius: 12,
    paddingHorizontal: 24,
    paddingVertical: 12,
  },
  buttonText: { color: "#04130c", fontWeight: "700", fontSize: 15 },
});
