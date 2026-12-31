import { Alert } from "react-native";
import { fetch } from "expo/fetch";
import type { Router } from "expo-router";
import { API_BASE_URL } from "@/lib/config";

type GetToken = () => Promise<string | null>;

// Thrown when a free account has used up today's AI requests (server answers 429).
export class AiLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiLimitError";
  }
}

// The server refused with a reason the student can act on, such as a text that is too long.
export class AiRefusedError extends Error {}

export const failureText = (err: unknown) => (err instanceof AiRefusedError ? err.message : "Please try again.");

// Native apps send no cookies, so every API call needs the Clerk session token.
export async function authHeaders(getToken: GetToken): Promise<Record<string, string>> {
  const token = await getToken();
  // Lets the server reset the free AI limit at the student's local midnight.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(zone ? { "X-Timezone": zone } : {}),
  };
}

export async function postAi(path: string, body: object, getToken: GetToken) {
  const resp = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authHeaders(getToken)) },
    body: JSON.stringify(body),
  });
  if (resp.status === 429) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new AiLimitError(data.error ?? "You've used today's free AI requests.");
  }
  if (resp.status === 409 || resp.status === 413 || resp.status === 503) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string; code?: string };
    if (data.error && data.code) throw new AiRefusedError(data.error);
    throw new Error("Something went wrong. Please try again.");
  }
  return resp;
}

// The store only knows about purchases made in this app; the server also knows about the website's.
export async function hasPremium(getToken: GetToken): Promise<boolean> {
  const resp = await fetch(`${API_BASE_URL}/api/me/usage`, { headers: await authHeaders(getToken) });
  if (!resp.ok) throw new Error("Couldn't check your plan.");
  return ((await resp.json()) as { isPremium?: boolean }).isPremium === true;
}

export function showLimitAlert(err: AiLimitError, router: Router) {
  Alert.alert("Daily limit reached", err.message, [
    { text: "Not now", style: "cancel" },
    { text: "See Premium", onPress: () => router.push("/paywall") },
  ]);
}
