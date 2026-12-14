// The one place the app reacts to `workspace://synced`: which cached queries
// refresh when the background sync applies remote events, and the
// cross-device follow-ups for the open chat. Views don't subscribe to the
// event themselves; App mounts the bridge once (`useEventBridge`).
//
// Today the event carries no scope, so every sync refreshes the whole list
// below. The payload is parsed into a `SyncScope` and handed to
// `refreshesFor`, the hook for narrowing the list once the backend sends
// which kinds of data, and which chats, changed.
import { useEffect, useRef } from "react";
import type { Query, QueryClient, QueryKey } from "@tanstack/react-query";
import { maybeRespond, notifyMentions, onWorkspaceSynced } from "@/lib/ipc";
import { qkRoot } from "@/lib/queries/keys";

/// What a sync changed, as far as the event says. `null` means unknown,
/// which is read as "anything".
export interface SyncScope {
  kinds: string[] | null;
  sessionIds: string[] | null;
}

export const UNSCOPED: SyncScope = { kinds: null, sessionIds: null };

const stringList = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null;

/// Reads a `workspace://synced` payload. Anything but an object with string
/// lists (today's bare `1`, null, a malformed object) is unscoped.
export function parseSyncScope(payload: unknown): SyncScope {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return UNSCOPED;
  const p = payload as { kinds?: unknown; sessionIds?: unknown };
  return { kinds: stringList(p.kinds), sessionIds: stringList(p.sessionIds) };
}

/// One refresh on sync.
/// - `all`: invalidate every cached query under `key` (stale now; the ones a
///   view shows refetch at once).
/// - `shown`: refetch only the queries under `key` that a mounted view reads,
///   and leave cached-but-hidden ones alone. These are the panes that used to
///   subscribe to the event themselves while mounted.
export interface SyncRefresh {
  key: QueryKey;
  scope: "all" | "shown";
}

const all = (key: QueryKey): SyncRefresh => ({ key, scope: "all" });
const shown = (key: QueryKey): SyncRefresh => ({ key, scope: "shown" });

export const SYNC_REFRESHES: readonly SyncRefresh[] = [
  // The health pill (flips back to Live on recovery) and the guards.
  all(qkRoot.syncStatus),
  all(qkRoot.dearthState),
  all(qkRoot.chatLockdown),
  // Chats and their contents. Channels and skills ride the synced log too, so
  // one a headless agent made while this device was offline shows up.
  all(qkRoot.chats),
  all(qkRoot.chat),
  all(qkRoot.channels),
  all(qkRoot.skills),
  all(qkRoot.contextTelemetry),
  all(qkRoot.proposals),
  all(qkRoot.members),
  all(qkRoot.agents),
  all(qkRoot.vaults),
  // Unanswered mentions and host status.
  all(qkRoot.queuedWork),
  // A synced message may @-mention the local user: which chats light up, and
  // which background workspaces flag an unread mention.
  all(qkRoot.mentionStates),
  all(qkRoot.allMentionStates),
  // Panes that refresh while shown: memory, agents' task reports, the work
  // board, working notes, the review backlog, the assignment report, and
  // workflow definitions and runs (an approved workflow can arrive by sync).
  shown(qkRoot.memory),
  shown(qkRoot.taskState),
  shown(qkRoot.flowBoard),
  shown(qkRoot.flowMarks),
  shown(qkRoot.flowQueue),
  shown(qkRoot.flowRouting),
  shown(qkRoot.workflows),
  shown(qkRoot.workflowRuns),
];

/// The refreshes a sync with this scope calls for. Every scope gets the full
/// list for now; narrowing by `kinds` and `sessionIds` belongs here.
export function refreshesFor(_scope: SyncScope): readonly SyncRefresh[] {
  return SYNC_REFRESHES;
}

const isShown = (q: Query) => q.getObserversCount() > 0;

// The follow-ups are best effort: the next sync tries again, so a failure is
// only logged.
const logFailure = (what: string) => (e: unknown) => console.warn(`After a sync, ${what} failed:`, e);

/// Applies one `workspace://synced` event: refreshes the queries, then, for
/// the open chat, answers a teammate's message if this device runs the
/// responder and notifies the local user of an @-mention.
export function handleWorkspaceSynced(qc: QueryClient, payload: unknown, openChatId: string | null): void {
  for (const r of refreshesFor(parseSyncScope(payload))) {
    void qc.invalidateQueries(r.scope === "all" ? { queryKey: r.key } : { queryKey: r.key, predicate: isShown });
  }
  if (openChatId) {
    void maybeRespond(openChatId).catch(logFailure("answering the open chat"));
    void notifyMentions(openChatId).catch(logFailure("checking for mentions"));
  }
}

/// Subscribes to `workspace://synced` for as long as the returned stop
/// function isn't called. `openChat` is read at event time.
export function startEventBridge(qc: QueryClient, openChat: () => string | null): () => void {
  let stopped = false;
  let unlisten: (() => void) | undefined;
  void onWorkspaceSynced((payload) => {
    if (!stopped) handleWorkspaceSynced(qc, payload, openChat());
  }).then((fn) => {
    if (stopped) fn();
    else unlisten = fn;
  });
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/// Mounts the bridge for the app's lifetime. The open chat changes without
/// re-subscribing.
export function useEventBridge(qc: QueryClient, openChatId: string | null): void {
  const openChat = useRef(openChatId);
  openChat.current = openChatId;
  useEffect(() => startEventBridge(qc, () => openChat.current), [qc]);
}
