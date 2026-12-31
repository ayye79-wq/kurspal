import { useQuery, useQueryClient } from "@tanstack/react-query";

export type ChatSummary = { id: number; title: string; updatedAt: string };
export type SavedMessage = { role: "user" | "assistant"; content: string; mode: string | null };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", ...init });
  if (!res.ok) throw Object.assign(new Error("Request failed"), { status: res.status });
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** A course's saved chats, newest first. */
export function useChats(courseId: number) {
  const queryClient = useQueryClient();
  const queryKey = ["chats", courseId];
  const { data, isLoading, isError } = useQuery({
    queryKey,
    queryFn: () => api<ChatSummary[]>(`/api/courses/${courseId}/chats`),
    enabled: !!courseId,
    // Always the current list when a course is opened, not the one from the last visit.
    gcTime: 0,
  });

  return {
    chats: data,
    isLoading,
    isError,
    refresh: () => queryClient.invalidateQueries({ queryKey }),
    read: (id: number) => api<{ messages: SavedMessage[] }>(`/api/chats/${id}`),
    rename: (id: number, title: string) =>
      api(`/api/chats/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title }) }),
    // Already deleted in another tab is fine too.
    remove: (id: number) =>
      api(`/api/chats/${id}`, { method: "DELETE" }).catch((e) => {
        if (e.status !== 404) throw e;
      }),
  };
}

/** The newest messages that fit in one request. The server passes on no more than this to the AI anyway. */
export function newestThatFit<T extends { content: string }>(messages: T[], budget = 60_000): T[] {
  let first = messages.length - 1;
  let left = budget - (messages[first]?.content.length ?? 0);
  while (first > 0 && messages[first - 1].content.length <= left) {
    first--;
    left -= messages[first].content.length;
  }
  return messages.slice(Math.max(first, 0));
}
