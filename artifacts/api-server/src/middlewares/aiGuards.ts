import type { Request, Response, NextFunction } from "express";

// Limits that keep one account from running up the AI bill. Normal studying never reaches them.

/** About 20 pages of pasted text. Longer texts belong in an uploaded file. */
export const MAX_QUESTION_CHARS = 40_000;
/** Earlier chat messages sent along with the newest one, so long chats don't cost more and more. */
export const MAX_CHAT_CHARS = 60_000;
/** Far longer than any real chat. Checked before the messages are validated, because zod 3 can run out of memory on huge lists. */
export const MAX_MESSAGES = 1_000;
/** Applies to Premium too: far more than a person can read, but it stops a script. */
export const MAX_REQUESTS = 60;
export const REQUEST_WINDOW_MS = 10 * 60 * 1000;

export function limitTextLength(req: Request, res: Response, next: NextFunction): void {
  const { messages, imageBase64: _photo, ...fields } = (req.body ?? {}) as Record<string, unknown>;
  if (Array.isArray(messages) && messages.length > MAX_MESSAGES) {
    res.status(413).json({ error: "This chat is too long. Please start a new one.", code: "too_long" });
    return;
  }
  const newest = Array.isArray(messages) ? (messages.at(-1) as { content?: unknown } | undefined)?.content : undefined;
  const length = [...Object.values(fields), newest].reduce<number>((sum, v) => sum + (typeof v === "string" ? v.length : 0), 0);
  if (length > MAX_QUESTION_CHARS) {
    res.status(413).json({
      error: "This text is too long (the limit is about 20 pages). Upload it to your course as a file instead, then ask about it.",
      code: "too_long",
    });
    return;
  }
  next();
}

/** The newest messages that fit, always including the last one. */
export function recentMessages<T extends { content: string }>(messages: T[]): T[] {
  let left = MAX_CHAT_CHARS;
  let first = messages.length;
  while (first > 0 && (first === messages.length || messages[first - 1].content.length <= left)) {
    first--;
    left -= messages[first].content.length;
  }
  return messages.slice(first);
}

// Request times per student. Kept in memory: there is one server, and a restart may forget them.
const recent = new Map<string, number[]>();

export function limitRequestRate(req: Request, res: Response, next: NextFunction): void {
  const now = Date.now();
  if (recent.size > 10_000) {
    for (const [id, times] of recent) if (times.at(-1)! < now - REQUEST_WINDOW_MS) recent.delete(id);
  }
  const times = (recent.get(req.clerkUserId!) ?? []).filter((t) => t > now - REQUEST_WINDOW_MS);
  if (times.length >= MAX_REQUESTS) {
    // Not 429: the apps show that as "daily limit reached, get Premium".
    res.status(503).json({ error: "That's a lot of requests at once. Please wait a few minutes and try again.", code: "too_fast" });
    return;
  }
  times.push(now);
  recent.set(req.clerkUserId!, times);
  next();
}
