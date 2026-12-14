import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";
import type { AppInfo } from "@/bindings/AppInfo";
import type { ChatSummaryDto } from "@/bindings/ChatSummaryDto";
import type { ChannelDto } from "@/bindings/ChannelDto";
import type { ChatSessionDto } from "@/bindings/ChatSessionDto";
import type { ChatStreamEvent } from "@/bindings/ChatStreamEvent";
import type { ChatActivityEvent } from "@/bindings/ChatActivityEvent";
import type { GitFileDiffDto } from "@/bindings/GitFileDiffDto";
import type { AppSettingsDto } from "@/bindings/AppSettingsDto";
import type { ContextTelemetryDto } from "@/bindings/ContextTelemetryDto";

export const getAppInfo = () => invoke<AppInfo>("get_app_info");

export const listChats = () => invoke<ChatSummaryDto[]>("list_chats");

export const createChat = (title: string) =>
  invoke<ChatSessionDto>("create_chat", { title });

// ── Channels (spec §11) ──────────────────────────────────────────────────────
export const listChannels = () => invoke<ChannelDto[]>("list_channels");

export const createChannel = (name: string, purpose?: string) =>
  invoke<ChannelDto>("create_channel", { name, purpose: purpose ?? null });

export const renameChannel = (channelId: string, name: string, purpose?: string) =>
  invoke<void>("rename_channel", { channelId, name, purpose: purpose ?? null });

export const reorderChannels = (channelIds: string[]) =>
  invoke<void>("reorder_channels", { channelIds });

export const archiveChannel = (channelId: string, archived: boolean) =>
  invoke<void>("archive_channel", { channelId, archived });

export const createChatInChannel = (channelId: string, title: string) =>
  invoke<ChatSessionDto>("create_chat_in_channel", { channelId, title });

export const moveChat = (chatId: string, channelId: string) =>
  invoke<void>("move_chat", { chatId, channelId });

/// A chat and its messages. With `page`, only a page of them: the latest
/// `limit` (or those before the message `before`), with `olderCursor` set
/// while older ones exist. Without it, the whole transcript.
export const getChat = (sessionId: string, page?: { limit: number; before?: string }) =>
  invoke<ChatSessionDto | null>(
    "get_chat",
    page ? { sessionId, limit: page.limit, before: page.before ?? null } : { sessionId },
  );

export const getContextTelemetry = (sessionId: string) =>
  invoke<ContextTelemetryDto | null>("get_context_telemetry", { sessionId });

/// "Run here this time" for a person's own message whose turn waits (its
/// agent's host is offline or gone): runs that turn once on this device.
/// `useClaudeCode`: "Use Claude Code instead", for a turn that can't run
/// here as its agent asks (no key, or a runtime this device doesn't have).
/// What "Run here this time" did: "ran"; "unconfirmed" (nothing confirmed
/// the agent's host hadn't claimed the turn first, so it didn't run: the row
/// asks "Run anyway", which calls again with `runAnyway`); or "stopped".
export type RunHereOutcome = "ran" | "unconfirmed" | "stopped";

export const runTurnHere = (sessionId: string, triggerId: string, useClaudeCode = false, runAnyway = false) =>
  invoke<RunHereOutcome>("run_turn_here", { sessionId, triggerId, useClaudeCode, runAnyway });

/// `runHereAgent`: "Run here this time" — the turn of this agent (pinned to
/// a host without the chat's repository) runs on this device instead, once.
/// Any other agent the message mentions stays with its own host.
export const sendMessage = (sessionId: string, body: string, runHereAgent?: string) =>
  invoke<void>("send_message", runHereAgent ? { sessionId, body, runHere: true, runHereAgent } : { sessionId, body });

/// Stop the in-flight turn for a session (the composer's Stop button). Aborts
/// generation and kills any CLI subprocess; safe no-op if nothing is running.
/** Stop the chat's turns, or only the one answering with `messageId`. */
export const stopTurn = (sessionId: string, messageId?: string) =>
  invoke<void>("stop_turn", { sessionId, messageId: messageId ?? null });

/// Force a chat out of a wedged "responding" state: aborts any in-flight turn,
/// frees the per-chat busy slot a stuck turn couldn't release, and clears a
/// lingering "generating" placeholder. Escape hatch for the stalled banner.
export const resetChatDispatch = (sessionId: string) =>
  invoke<void>("reset_chat_dispatch", { sessionId });

/// Replace the last assistant/agent turn with a fresh generation.
export const regenerate = (sessionId: string) =>
  invoke<void>("regenerate", { sessionId });

export const archiveChat = (sessionId: string, archived: boolean) =>
  invoke<void>("archive_chat", { sessionId, archived });

/// Rename a chat (the pencil affordance in the chat header).
export const renameChat = (sessionId: string, title: string) =>
  invoke<void>("rename_chat", { sessionId, title });

export const deleteChat = (sessionId: string) =>
  invoke<void>("delete_chat", { sessionId });

export const getWorkspaceDiffs = () =>
  invoke<GitFileDiffDto[]>("get_workspace_diffs");

export const getAppSettings = () => invoke<AppSettingsDto>("get_app_settings");
/// Record first-run progress in Ligus's data dir (settings.json), so it resets
/// with the data dir rather than living in the webview's storage.
export const markOnboarded = () => invoke<void>("mark_onboarded");
export const markTourSeen = () => invoke<void>("mark_tour_seen");
/// Subscribe to streaming chat updates. Returns an unlisten function.
export const onChatStream = (
  cb: (e: ChatStreamEvent) => void,
): Promise<UnlistenFn> =>
  listen<ChatStreamEvent>("chat://stream", (evt) => cb(evt.payload));

/// Subscribe to live background-activity (tool calls, results, thinking) for a
/// running subprocess-agent turn. Ephemeral — shown under the generating bubble.
export const onChatActivity = (
  cb: (e: ChatActivityEvent) => void,
): Promise<UnlistenFn> =>
  listen<ChatActivityEvent>("chat://activity", (evt) => cb(evt.payload));

export type { ChatActivityEvent };

/// `/summarize` — post a model summary of the chat (transcript kept intact).
export const summarizeChat = (sessionId: string) => invoke<void>("summarize_chat", { sessionId });
/// `/compact` — collapse the conversation into a single summary checkpoint.
export const compactChat = (sessionId: string) => invoke<void>("compact_chat", { sessionId });
