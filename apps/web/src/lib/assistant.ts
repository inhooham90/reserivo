"use client";

import {
  type AssistantChatInput,
  type AssistantConfirmInput,
  type AssistantStatus,
  type AssistantStreamEvent,
  assistantStreamEventSchema,
} from "@reserivo/shared";
import { useQuery } from "@tanstack/react-query";
import { API_URL, ApiError, api, getAccessToken, refresh } from "@/lib/api";

export const assistantStatusKey = (salonId: string) => ["salons", salonId, "assistant", "status"] as const;

export function useAssistantStatus(salonId: string) {
  return useQuery({
    queryKey: assistantStatusKey(salonId),
    queryFn: () => api<AssistantStatus>(`/salons/${salonId}/assistant/status`),
    staleTime: 5 * 60_000,
  });
}

export type AssistantRequest = { route: "chat"; body: AssistantChatInput } | { route: "confirm"; body: AssistantConfirmInput };

/**
 * Sends one message to Mona, or the person's answer to a change she proposed,
 * and calls `onEvent` for each event of what follows as it streams in. fetch
 * rather than EventSource, as in live.ts: the access token has to travel as a
 * header, and this is a POST with a body. A 401 refreshes the token and
 * retries once; any other HTTP failure throws ApiError before a single event
 * arrives.
 */
export async function streamAssistant(
  salonId: string,
  { route, body }: AssistantRequest,
  onEvent: (event: AssistantStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const post = () =>
    fetch(`${API_URL}/salons/${salonId}/assistant/${route}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: `Bearer ${getAccessToken() ?? ""}`,
      },
      credentials: "include",
      body: JSON.stringify(body),
      signal,
    });

  let res = await post();
  if (res.status === 401 && (await refresh())) res = await post();
  if (!res.ok || !res.body) {
    const err = (await res.json().catch(() => ({}))) as { message?: string };
    throw new ApiError(res.status, err.message ?? res.statusText);
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    // Events already buffered when the caller gave up must not reach it.
    if (done || signal.aborted) return;
    buffer += value;
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      // Keep-alive lines start with ":" and carry no data.
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (!data || signal.aborted) continue;
      const parsed = assistantStreamEventSchema.safeParse(JSON.parse(data));
      if (parsed.success) onEvent(parsed.data);
    }
  }
}
