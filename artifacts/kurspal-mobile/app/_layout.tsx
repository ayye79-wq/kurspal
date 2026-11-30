import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from "@expo-google-fonts/inter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import React, { useEffect } from "react";
import { Platform } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { ClerkProvider, ClerkLoaded, useAuth } from "@clerk/expo";
import { tokenCache } from "@clerk/expo/token-cache";
import { setAuthTokenGetter, setBaseUrl } from "@workspace/api-client-react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { initializeRevenueCat, SubscriptionProvider } from "@/lib/revenuecat";
import { AiConsentModal } from "@/components/AiConsentModal";
import { API_BASE_URL } from "@/lib/config";

setBaseUrl(API_BASE_URL);
initializeRevenueCat();

const publishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY!;
const proxyUrl = process.env.EXPO_PUBLIC_CLERK_PROXY_URL || undefined;

SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 30000 } },
});

/**
 * Attaches the signed-in user's token to every API request. It runs while
 * rendering, above every screen, so even a screen's very first request is
 * signed (an effect in the tab layout ran after the screens' first fetch,
 * which was rejected as Unauthorized).
 */
function AuthTokenBridge({ children }: { children: React.ReactNode }) {
  const { getToken } = useAuth();
  setAuthTokenGetter(() => getToken());
  return <>{children}</>;
}

function KeyboardWrapper({ children }: { children: React.ReactNode }) {
  if (Platform.OS === "web") return <>{children}</>;
  const { KeyboardProvider } = require("react-native-keyboard-controller");
  return <KeyboardProvider>{children}</KeyboardProvider>;
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) return null;

  return (
    <ClerkProvider publishableKey={publishableKey} tokenCache={tokenCache} proxyUrl={proxyUrl}>
      <ClerkLoaded>
        <AuthTokenBridge>
        <SafeAreaProvider>
          <StatusBar style="light" translucent />
          <ErrorBoundary>
            <QueryClientProvider client={queryClient}>
              <SubscriptionProvider>
                <GestureHandlerRootView style={{ flex: 1 }}>
                  <KeyboardWrapper>
                    <AiConsentModal />
                    <Stack screenOptions={{ headerShown: false }}>
                      <Stack.Screen name="index" options={{ headerShown: false, animation: "none" }} />
                      <Stack.Screen name="demo" options={{ headerShown: false, presentation: "card" }} />
                      <Stack.Screen name="(auth)" options={{ headerShown: false, animation: "none" }} />
                      <Stack.Screen name="(tabs)" options={{ headerShown: false, animation: "none" }} />
                      <Stack.Screen name="course/[id]" options={{ headerShown: false, presentation: "card" }} />
                      <Stack.Screen name="paywall" options={{ headerShown: false, presentation: "modal" }} />
                      <Stack.Screen name="legal" options={{ headerShown: false, presentation: "card" }} />
                    </Stack>
                  </KeyboardWrapper>
                </GestureHandlerRootView>
              </SubscriptionProvider>
            </QueryClientProvider>
          </ErrorBoundary>
        </SafeAreaProvider>
        </AuthTokenBridge>
      </ClerkLoaded>
    </ClerkProvider>
  );
}
