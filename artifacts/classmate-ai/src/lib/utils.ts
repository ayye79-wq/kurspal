import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** A course or accent color, brightened so small text in it can be read on the dark background. */
export function textColor(color: string) {
  return `color-mix(in srgb, ${color}, white 45%)`;
}
