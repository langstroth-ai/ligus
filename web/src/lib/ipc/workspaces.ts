import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";
import type { InviteTrust } from "./people";

/// Real connection health for the relay sync loop, updated on every sync
/// attempt: `live` (last sync ok), `limited` (syncing, but the relay refused
/// this workspace's writes, e.g. "workspace full", or the room is truncated;
/// see `lastError`), `error` (last sync failed — see `lastError`), or
/// `offline` (not syncing / no relay).
export type ConnectionState = "live" | "limited" | "error" | "offline" | "needs_key";

export interface SyncStatusDto {
  relayConfigured: boolean;
  relayUrl: string;
  room: string;
  encrypted: boolean;
  /// Live health, so the UI reflects a dead relay / bad key instead of just
  /// "a URL is set".
  connectionState: ConnectionState;
  /// Actionable message from the last failed sync (null when healthy).
  lastError: string | null;
  /// Events of the active workspace held aside until this device can judge
  /// them (a certificate or admission not here yet, a disputed account key).
  /// They never stop sync and apply on their own once it arrives.
  heldEvents?: number;
  /// Signing devices among the held events.
  heldSigners?: number;
  /// Held events given up (past every cap and refetch try, or older than
  /// 30 days): missing on this device. One dropped by a cap is fetched
  /// again from the relay once what it waited for arrives.
  heldDropped?: number;
}

export const syncStatus = () => invoke<SyncStatusDto>("sync_status");

/// Whether sending in a chat waits for its workspace's founder (their signed
/// founding hasn't synced to this device yet). A state, not a failure.
export interface FounderStatusDto {
  waiting: boolean;
  founderName: string | null;
}
export const founderStatus = (sessionId: string) => invoke<FounderStatusDto>("founder_status", { sessionId });

export type RelayProbeStatus =
  | "ok"
  | "unauthorized"
  | "httpError"
  | "unreachable"
  | "unconfigured";

export interface RelayProbeDto {
  status: RelayProbeStatus;
  detail: string;
}

/// Actually hit the configured relay and report reachability + auth, as opposed
/// to `sync_status` which only reflects whether a URL is set.
export const probeRelay = () => invoke<RelayProbeDto>("probe_relay");

/// Probe a URL + token being entered (onboarding/settings), before saving it.
export const probeRelayAt = (url: string, accessToken: string | null) =>
  invoke<RelayProbeDto>("probe_relay_at", { url, accessToken });

export interface WorkspaceInfoDto {
  id: string;
  name: string;
  /** "local" | "room" */
  kind: string;
  active: boolean;
  /** Optional workspace icon as a `data:` URL; rail renders it over initials. */
  iconUrl?: string | null;
}

/// The selectable workspaces: "My workspace" (local) + any joined relay room.
export const listWorkspaces = () => invoke<WorkspaceInfoDto[]>("list_workspaces");

/// Scope the chat list to a workspace (local id or a joined room id).
export const setActiveWorkspace = (workspaceId: string) =>
  invoke<void>("set_active_workspace", { workspaceId });

/// Point the effective code dir at a chat's isolated worktree (or `null` to
/// revert to the active workspace's folder). No-op fallback on a non-git root.
export const setActiveChat = (sessionId: string | null) =>
  invoke<void>("set_active_chat", { sessionId });

/// Set a workspace icon (a `data:image/…` URL), or clear it with `null`.
export const setWorkspaceIcon = (workspaceId: string, icon: string | null) =>
  invoke<void>("set_workspace_icon", { workspaceId, icon });

/// Create a new team workspace (generates a room + E2EE key), switch to it.
/// `relayUrl`: the relay the creator picked ("" = none); omitted keeps the
/// currently configured relay.
export const createWorkspace = (name: string, relayUrl?: string) =>
  invoke<WorkspaceInfoDto>("create_workspace", { name, relayUrl: relayUrl ?? null });

/// Join a team workspace from an invite code (`hivews1:…`).
export const joinWorkspace = (invite: string) =>
  invoke<WorkspaceInfoDto>("join_workspace", { invite });

/// Shareable invite code for a workspace (bundles relay + room + key).
export const workspaceInvite = (workspaceId: string) =>
  invoke<string>("workspace_invite", { workspaceId });

/// A box's join request (`ligusjoin1:…` from `ligus admit request`), read
/// so the Admin can compare its fingerprint with the box's own.
export type BoxRequest = { fingerprint: string; label: string; accountId: string };
export const inspectBoxRequest = (request: string) => invoke<BoxRequest>("inspect_box_request", { request });

/// A box admission: `ligusadmit1:…` sealed to the box that asked, or a bearer
/// `hivews1:…` code for a Kubernetes Secret. Single use, expiring.
export type BoxAdmission = { code: string; sealed: boolean; expiresInMinutes: number };
/// Admit a `ligus serve` / `ligus worker` box as its own service member
/// (Admins; confirmed with a passkey).
export const admitBox = (workspaceId: string, request: string | null, ttlMinutes: number | null) =>
  invoke<BoxAdmission>("admit_box", { workspaceId, request, ttlMinutes });

// ── Code-match approval (docs/design/code-match-approval.md 7.2) ──────────
/// An invite delivered to this device's contact drop box (sealed to it,
/// opened locally).
export type PendingInvite = {
  relay: string;
  seq: number;
  isDm: boolean;
  workspaceName: string;
  founderAccount: string | null;
  founderName: string | null;
  safetyCode: string | null;
  trust: InviteTrust;
  code: string;
};
export type PendingInvites = {
  /// "on" | "unsupported" (the relay has no contact routes: invites come as
  /// links and QR codes only) | "noRelay".
  contacts: string;
  invites: PendingInvite[];
};

/// Refresh this device's contact and read its drop boxes.
export const listPendingInvites = () => invoke<PendingInvites>("list_pending_invites");

/// Accept a delivered invite (a DM from someone you share no workspace with
/// needs `confirmSafetyCode` after comparing codes).
export const acceptPendingInvite = (invite: PendingInvite, confirmSafetyCode = false) =>
  invoke<WorkspaceInfoDto>("accept_pending_invite", {
    relay: invite.relay,
    seq: invite.seq,
    code: invite.code,
    confirmSafetyCode,
  });

/// Dismiss a delivered invite (deleted on the relay at the next read).
export const dismissPendingInvite = (invite: PendingInvite) =>
  invoke<void>("dismiss_pending_invite", { relay: invite.relay, seq: invite.seq });

/// Remove a team workspace from this device only (the rail); you stay a member.
export const removeWorkspace = (workspaceId: string) =>
  invoke<void>("remove_workspace", { workspaceId });

/// What leaving a workspace would do: "ready", "passkey" (your passkey
/// confirms it), "left" (already asked to leave) or "refused" (why, in
/// `refusal`). `line` and `reminder` are the confirmation's text.
export interface LeaveCheckDto {
  state: "ready" | "passkey" | "left" | "refused";
  refusal: string | null;
  line: string;
  reminder: string;
}
export const leaveWorkspaceCheck = (workspaceId: string) => invoke<LeaveCheckDto>("leave_workspace_check", { workspaceId });
/// Leave a team workspace: others see you as asked to leave, then it is
/// removed from this device. Not a revocation of any device.
export const leaveWorkspace = (workspaceId: string) => invoke<void>("leave_workspace", { workspaceId });

export type ClaudePermissionMode =
  | "default"
  | "acceptEdits"
  | "runCommands"
  | "bypassPermissions";

export interface ConnectionSettingsDto {
  relayUrl: string;
  room: string;
  hasWorkspaceKey: boolean;
  hasApiKey: boolean;
  /// Whether a relay access token (for a token-gated relay) is set.
  hasRelayAccessToken: boolean;
  permissionMode: ClaudePermissionMode;
}

export const getConnectionSettings = () =>
  invoke<ConnectionSettingsDto>("get_connection_settings");

/// Update connection settings. For `workspaceKey`/`apiKey`/`relayAccessToken`:
/// pass `null` to leave unchanged, "" to clear, or a value to set (secrets
/// aren't echoed back).
export const updateConnectionSettings = (args: {
  relayUrl: string;
  room: string;
  workspaceKey: string | null;
  apiKey: string | null;
  relayAccessToken: string | null;
  permissionMode: ClaudePermissionMode;
}) => invoke<ConnectionSettingsDto>("update_connection_settings", args);

/// Fires when the background relay sync applies remote events. The payload is
/// passed through untyped: today it carries nothing useful (a bare `1`); the
/// event bridge (`@/state/eventBridge`) reads a scoped `{ kinds, sessionIds }`
/// shape when one arrives.
export const onWorkspaceSynced = (cb: (payload: unknown) => void): Promise<UnlistenFn> =>
  listen<unknown>("workspace://synced", (evt) => cb(evt.payload));

/// Fires when the background relay sync fails. The payload is an actionable
/// error message (e.g. "unauthorized — check your relay token"), mirrored into
/// `sync_status`'s `lastError` / `connectionState: "error"`.
export const onSyncError = (cb: (message: string) => void): Promise<UnlistenFn> =>
  listen<string>("workspace://sync-error", (evt) => cb(evt.payload));

/// Fires once when this device syncs a removal of the local user from the active
/// workspace (an owner/admin removed them). Payload is the workspace id.
export const onWorkspaceRemoved = (cb: (workspaceId: string) => void): Promise<UnlistenFn> =>
  listen<string>("workspace://removed", (evt) => cb(evt.payload));

/// Fires when a system-tray menu item asks the UI to navigate. The payload is a
/// route string: `"friends"`, `"settings"`, or `"settings:<Tab>"`.
export const onTrayNavigate = (cb: (route: string) => void): Promise<UnlistenFn> =>
  listen<string>("tray://navigate", (evt) => cb(evt.payload));

/// Tint the native title bar to match the app background (Windows 11; no-op
/// elsewhere). Called by `applyTheme` on launch and every theme change.
export const setTitlebarColor = (r: number, g: number, b: number, dark: boolean) =>
  invoke<void>("set_titlebar_color", { r, g, b, dark });

/// Mirror the theme to the app data dir so `ligus serve` on this machine can
/// tell a paired phone which theme to follow ("Match host").
export const saveAppearance = (palette: string, mode: string) =>
  invoke<void>("save_appearance", { palette, mode });

/// Factory reset: wipe all local data (chats, identity, keys, settings,
/// workspaces) and relaunch the app. The backend defers the actual deletion to
/// the next launch (the DB file is open/locked) and restarts immediately.
export const resetLocalData = () => invoke<void>("reset_local_data");
