import { invoke } from "@tauri-apps/api/core";

/// Add the local user to a chat's roster on open (so People shows who's here).
export const ensureSelfMember = (sessionId: string) =>
  invoke<void>("ensure_self_member", { sessionId });

/// Cross-device dispatch: ask this device to answer a synced, unanswered user
/// message if it owns the responder (no-op otherwise). Safe to call on sync.
export const maybeRespond = (sessionId: string) =>
  invoke<void>("maybe_respond", { sessionId });

/// Raise a local notification if the newest synced message @-mentions you.
/// Deduped server-side; safe to call on every sync.
export const notifyMentions = (sessionId: string) =>
  invoke<void>("notify_mentions", { sessionId });

export interface PresenceDto {
  actorId: string;
  name: string;
  typing: boolean;
  sessionId: string;
}

/// Heartbeat the local user's presence (online + typing in `sessionId`) to the
/// relay, sealed under the workspace key. No-op when relay-less or keyless, and
/// only "not typing" is sent while "Share typing status" is off.
export const presencePing = (sessionId: string, typing: boolean) =>
  invoke<void>("presence_ping", { sessionId, typing });

/// Live presence for the workspace (excludes self + stale entries).
export const presenceList = () => invoke<PresenceDto[]>("presence_list");

/// Whether this device tells others when you're typing (Settings → Profile →
/// Privacy). Only that you're typing, sealed under the workspace key; never what.
export const getShareTyping = () => invoke<boolean>("get_share_typing");
export const setShareTyping = (enabled: boolean) => invoke<void>("set_share_typing", { enabled });
/// Whether other members may use this device's `@ligus` in shared chats.
export const getPrimaryOpenToMembers = () => invoke<boolean>("get_primary_open_to_members");
export const setPrimaryOpenToMembers = (enabled: boolean) => invoke<void>("set_primary_open_to_members", { enabled });
