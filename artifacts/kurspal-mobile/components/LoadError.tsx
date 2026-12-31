import { Feather } from "@expo/vector-icons";
import React from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";

import { useColors } from "@/hooks/useColors";

/** Short, human message for a failed request. */
export function errorMessage(error: unknown, fallback = "Please check your connection and try again."): string {
  const status = (error as { status?: number } | null)?.status;
  if (status === 401) return "Your session has expired. Please sign out and sign in again.";
  if (status === 429) return "You've reached today's free limit. Upgrade to Premium or try again tomorrow.";
  // These come with a reason from the server.
  const reason = (error as { data?: { error?: unknown } | null } | null)?.data?.error;
  if ((status === 409 || status === 413) && typeof reason === "string") return reason;
  if (status && status >= 500) return "Kurspal is having trouble right now. Please try again in a moment.";
  return fallback;
}

/** Alert shown when saving or sending something fails, so a button never just does nothing. */
export function alertError(title: string, error: unknown) {
  Alert.alert(title, errorMessage(error));
}

/**
 * Shown instead of a screen's content when loading failed. Without it a
 * failed load looked like an empty screen ("Add your first course").
 */
export function LoadError({
  what,
  error,
  onRetry,
  retrying,
}: {
  what: string;
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
}) {
  const colors = useColors();
  return (
    <View style={[s.card, { backgroundColor: colors.card, borderColor: colors.border }]} accessibilityRole="alert">
      <Feather name="wifi-off" size={22} color={colors.mutedForeground} />
      <Text style={[s.title, { color: colors.foreground }]}>Couldn't load {what}</Text>
      <Text style={[s.body, { color: colors.mutedForeground }]}>{errorMessage(error)}</Text>
      <Pressable
        onPress={onRetry}
        disabled={retrying}
        style={({ pressed }) => [s.button, { backgroundColor: colors.primary, opacity: pressed || retrying ? 0.7 : 1 }]}
        accessibilityRole="button"
        accessibilityLabel={`Try loading ${what} again`}
      >
        <Text style={[s.buttonText, { color: colors.primaryForeground }]}>{retrying ? "Trying…" : "Try again"}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  card: { margin: 16, padding: 20, borderRadius: 16, borderWidth: 1, alignItems: "center", gap: 8 },
  title: { fontFamily: "Inter_600SemiBold", fontSize: 17, textAlign: "center" },
  body: { fontFamily: "Inter_400Regular", fontSize: 14, lineHeight: 20, textAlign: "center" },
  button: { marginTop: 8, minHeight: 44, paddingHorizontal: 22, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  buttonText: { fontFamily: "Inter_600SemiBold", fontSize: 15 },
});
