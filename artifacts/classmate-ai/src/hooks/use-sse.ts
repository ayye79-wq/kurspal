import { readAiAnswer } from "@workspace/api-client-react";
import { useState, useCallback, useRef } from "react";

export class DailyLimitError extends Error {
  constructor() {
    super("DAILY_LIMIT_REACHED");
    this.name = "DailyLimitError";
  }
}

export function useSSE() {
  const [isStreaming, setIsStreaming] = useState(false);
  const [content, setContent] = useState("");
  const abortControllerRef = useRef<AbortController | null>(null);

  const stream = useCallback(async (url: string, body: any) => {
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
      if (!response.ok) throw new Error("Stream failed");
      if (!response.body) throw new Error("No body");

      return await readAiAnswer(response.body, setContent);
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
