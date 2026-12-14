import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";

/// Tail of today's app log (internal errors/warnings/panics) for the Diagnostics
/// view.
export const readRecentLogs = (maxLines?: number) =>
  invoke<string>("read_recent_logs", { maxLines: maxLines ?? null });

/// Absolute path of the log directory (for "where are my logs" when sharing).
export const logDirPath = () => invoke<string | null>("log_dir_path");

export type MembershipAuditEntry = {
  action: "added" | "removed" | "left";
  member: string;
  role: string | null;
  by: string;
  at: string;
};

/// Workspace-join audit: who added/removed whom and when, from the signed config
/// log (newest first).
export const listMembershipAudit = () =>
  invoke<MembershipAuditEntry[]>("list_membership_audit");

export const removeWorkspaceFromList = (path: string) =>
  invoke<string[]>("remove_workspace_from_list", { path });

export const setDisplayName = (name: string) =>
  invoke<void>("set_display_name", { name });

/// Set (or clear, with null) the local user's avatar — a small `data:image` URL.
/// Rides the synced roster so every member sees it.
export const setAvatar = (avatar: string | null) =>
  invoke<void>("set_avatar", { avatar });

/// Set (or clear) an owned agent's avatar image and/or accent color.
export const setAgentAvatar = (
  sessionId: string,
  agentId: string,
  avatar: string | null,
  colorHex: string | null,
) => invoke<void>("set_agent_avatar", { sessionId, agentId, avatar, colorHex });

/// Git email used to attribute commits agents make on this user's behalf.
export const setGitEmail = (email: string) =>
  invoke<void>("set_git_email", { email });

/// Direct peer-to-peer (iroh): connect to friends by their peer code.
export interface ContactDto {
  peerId: string;
  label: string;
}
/// This device's shareable friend code (its P2P public key).
export const p2pMyCode = () => invoke<string>("p2p_my_code");
export const p2pListContacts = () => invoke<ContactDto[]>("p2p_list_contacts");
export const p2pAddContact = (code: string, label: string) =>
  invoke<void>("p2p_add_contact", { code, label });
export const p2pRemoveContact = (peerId: string) =>
  invoke<void>("p2p_remove_contact", { peerId });

/// Short, speakable pairing codes brokered through the relay.
export interface ShortCodeDto {
  code: string;
  expiresIn: number;
}
export interface RedeemResultDto {
  /** "peer" | "workspace" */
  kind: string;
  label: string;
}
/// Publish this device's friend code as a short code (e.g. "K7P2QX").
export const p2pShareCode = () => invoke<ShortCodeDto>("p2p_share_code");
/// Publish a workspace invite as a short code.
export const workspaceShareCode = (workspaceId: string) =>
  invoke<ShortCodeDto>("workspace_share_code", { workspaceId });
/// Resolve a short code and act on it (add peer / join workspace).
export const redeemShortCode = (code: string) =>
  invoke<RedeemResultDto>("redeem_short_code", { code });

export const openInEditor = () => invoke<void>("open_in_editor");

/// Both sides of one file's diff (HEAD blob vs working tree) for the
/// side-by-side editor. Binary files come back flagged and empty.
export interface FileDiffSidesDto {
  original: string;
  modified: string;
  isBinary: boolean;
}
export const getFileDiffSides = (path: string) =>
  invoke<FileDiffSidesDto>("get_file_diff_sides", { path });

/// Code editors installed on this machine (VS Code, Cursor, Zed, …).
export interface EditorDto {
  id: string;
  label: string;
}
export const detectEditors = () => invoke<EditorDto[]>("detect_editors");

/// Open a workspace file (or the root, when path is "") in a detected editor.
export const openPathInEditor = (editorId: string, path: string) =>
  invoke<void>("open_path_in_editor", { editorId, path });

/// Open an http(s) URL in the system browser (window.open doesn't reach the OS
/// browser from the Tauri webview).
export const openExternal = (url: string) =>
  invoke<void>("open_external", { url });

export type LaunchHealth = {
  macos: boolean;
  translocated: boolean;
  quarantined: boolean;
};

/// macOS signals that predict silent agent stalls (a quarantined/translocated
/// bundle can't persist the file-access grant Ligus's spawned CLIs need).
export const launchHealth = () => invoke<LaunchHealth>("launch_health");

/// Open the macOS Full Disk Access pane so the user can grant Ligus persistent
/// file access.
export const openFileAccessSettings = () =>
  invoke<void>("open_file_access_settings");

/// Check for an app update. Resolves to the new version if one is available,
/// null if up to date; rejects with a friendly message if the updater isn't
/// configured yet (#144).
export const checkForUpdate = () => invoke<string | null>("check_for_update");

/// Download + install the latest signed update in place and relaunch (VSCode
/// style). Resolves by relaunching on success; rejects if the updater isn't
/// configured / no signed release yet — so the caller can fall back to the
/// release page.
export const installUpdate = () => invoke<void>("install_update");

/// Download progress for `installUpdate`, streamed from the updater.
export interface UpdateProgress {
  downloaded?: number;
  total?: number | null;
  done?: boolean;
}
export const onUpdateProgress = (cb: (p: UpdateProgress) => void): Promise<UnlistenFn> =>
  listen<UpdateProgress>("update://progress", (e) => cb(e.payload));

/// Lightweight "is a newer published version available?" check (independent of
/// the auto-updater). Returns the update info, or null when current / dev / offline.
export interface AppUpdateInfo { tag: string; name: string; url: string; notes: string }
export const checkForAppUpdate = () => invoke<AppUpdateInfo | null>("check_for_app_update");
