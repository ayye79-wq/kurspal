import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"
import { plainText } from "./markdown"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** A course or accent color, brightened so small text in it can be read on the dark background. */
export function textColor(color: string) {
  return `color-mix(in srgb, ${color}, white 45%)`;
}

/** Copies an AI answer without its ## and ** symbols. Resolves to false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(plainText(text));
    return true;
  } catch {
    return false;
  }
}

/** Why a request failed, in words a student can act on. */
export function failureReason(err: unknown): string {
  const status = (err as { status?: unknown } | null)?.status;
  if (status === 401) return "You're signed out. Reload this page, sign in, and try again.";
  if (typeof status !== "number") return "Check your internet connection and try again.";
  return "Something went wrong on our side. Please try again in a minute.";
}
