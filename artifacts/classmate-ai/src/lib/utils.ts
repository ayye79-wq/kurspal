import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** A course or accent color, brightened so small text in it can be read on the dark background. */
export function textColor(color: string) {
  return `color-mix(in srgb, ${color}, white 45%)`;
}

/** Why a request failed, in words a student can act on. */
export function failureReason(err: unknown): string {
  const status = (err as { status?: unknown } | null)?.status;
  if (status === 401) return "You're signed out. Reload this page, sign in, and try again.";
  if (typeof status !== "number") return "Check your internet connection and try again.";
  return "Something went wrong on our side. Please try again in a minute.";
}
