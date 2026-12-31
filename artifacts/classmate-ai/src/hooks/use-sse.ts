import { readAiAnswer } from "@workspace/api-client-react";
import { useState, useCallback, useRef } from "react";
import { toast } from "@/hooks/use-toast";

export class DailyLimitError extends Error {
  constructor() {
    super("DAILY_LIMIT_REACHED");
    this.name = "DailyLimitError";
  }
}

/** The server refused with a reason the student can act on, such as a text that is too long. */
export class RefusedError extends Error {}

export async function refusal(response: Response): Promise<Error> {
  const { error, code } = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
  return error && code ? new RefusedError(error) : new Error("Request failed");
}

/** Text to show under "Something went wrong", when the server gave a reason. */
export const reasonOf = (e: unknown) => (e instanceof RefusedError ? e.message : undefined);

export function useSSE() {
  const [isStreaming, setIsStreaming] = useState(false);
  const [content, setContent] = useState("");
  const abortControllerRef = useRef<AbortController | null>(null);

  /** `onResponse` runs once the server accepted the request, before the answer arrives. */
  const stream = useCallback(async (url: string, body: any, onResponse?: (response: Response) => void) => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    abortControllerRef.current = new AbortController();
    setIsStreaming(true);
    setContent("");

    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Timezone": Intl.DateTimeFormat().resolvedOptions().timeZone },
        credentials: "include",
        body: JSON.stringify(body),
        signal: abortControllerRef.current.signal,
      });

      if (response.status === 429) throw new DailyLimitError();
      if (response.status === 401) throw new Error("UNAUTHENTICATED");
      if (!response.ok) throw await refusal(response);
      if (!response.body) throw new Error("No body");

      onResponse?.(response);
      return await readAiAnswer(response.body, setContent, () =>
        toast({ title: "This answer was cut short", description: "It reached the length limit. Ask for the rest, or for a shorter answer." }));
    } catch (e: any) {
      if (e.name !== "AbortError") {
        console.error("SSE error", e);
      }
      throw e;
    } finally {
      setIsStreaming(false);
      abortControllerRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
  }, []);

  return { stream, stop, isStreaming, content };
}
