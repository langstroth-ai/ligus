// Fetching a chat's transcript a page at a time (the merge rules are in
// lib/transcriptPages). The chat query (`qk.chat`) holds the latest page and
// any older pages loaded above it; every refetch of it merges under them.

import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ChatSessionDto } from "@/bindings/ChatSessionDto";
import type { ChatMessageDto } from "@/bindings/ChatMessageDto";
import { getChat } from "@/lib/ipc";
import { mergeLatest, mergeOlder } from "@/lib/transcriptPages";
import { qk, type SessionArg } from "./keys";

/// Messages in the page a chat opens on, and in each page loaded above it.
export const TRANSCRIPT_PAGE = 100;
/// Messages per page while looking for one message further back (a jump to
/// it): fewer round trips.
const SEEK_PAGE = 500;

type Chat = ChatSessionDto | null | undefined;

/// The chat query's fetch: the latest page, merged under the older pages
/// already loaded.
export async function fetchLatestChat(qc: QueryClient, sessionId: SessionArg): Promise<ChatSessionDto | null> {
  const page = await getChat(sessionId ?? "", { limit: TRANSCRIPT_PAGE });
  return mergeLatest(qc.getQueryData<Chat>(qk.chat(sessionId)), page);
}

// One older page on its way per chat, and who wants to hear when that changes.
const inFlight = new Map<string, Promise<boolean>>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/// Whether an older page of the chat is on its way.
export function useLoadingOlder(sessionId: string): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => inFlight.has(sessionId),
  );
}

/// Called with the update that puts an older page on top, so the view can
/// note where it is scrolled first and put it back after. `apply` returns
/// whether the page went on (false: it was stale and dropped).
type PrependHook = (apply: () => boolean) => void;
const prependHooks = new Map<string, PrependHook>();

export function onTranscriptPrepend(sessionId: string, hook: PrependHook): () => void {
  prependHooks.set(sessionId, hook);
  return () => {
    if (prependHooks.get(sessionId) === hook) prependHooks.delete(sessionId);
  };
}

/// Load the page above the loaded messages. One request per chat at a time:
/// a call while one is on its way gets that one. Resolves true when a page
/// went on top, false when there was nothing older or the page was stale.
export function loadOlderMessages(qc: QueryClient, sessionId: string, limit = TRANSCRIPT_PAGE): Promise<boolean> {
  const pending = inFlight.get(sessionId);
  if (pending) return pending;
  const key = qk.chat(sessionId);
  const before = qc.getQueryData<Chat>(key)?.olderCursor;
  if (!before) return Promise.resolve(false);
  const p = getChat(sessionId, { limit, before })
    .then((page) => {
      let put = false;
      const apply = () => {
        const cached = qc.getQueryData<Chat>(key);
        const next = mergeOlder(cached, before, page);
        put = next !== cached;
        if (put) qc.setQueryData(key, next);
        return put;
      };
      const hook = prependHooks.get(sessionId);
      if (hook) hook(apply);
      else apply();
      return put;
    })
    .finally(() => {
      inFlight.delete(sessionId);
      changed();
    });
  inFlight.set(sessionId, p);
  changed();
  return p;
}

/// Load older pages until `found` holds for the loaded messages, or none are
/// left. Resolves whether it holds.
export async function loadOlderUntil(
  qc: QueryClient,
  sessionId: string,
  found: (messages: readonly ChatMessageDto[]) => boolean,
): Promise<boolean> {
  const key = qk.chat(sessionId);
  for (;;) {
    const cached = qc.getQueryData<Chat>(key);
    if (!cached) return false;
    if (found(cached.messages)) return true;
    if (!cached.olderCursor) return false;
    const put = await loadOlderMessages(qc, sessionId, SEEK_PAGE);
    // Dropped as stale: go on only if the chat changed under it.
    if (!put && qc.getQueryData<Chat>(key)?.olderCursor === cached.olderCursor) return false;
  }
}
