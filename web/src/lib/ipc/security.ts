import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";
import { shownWorkspace } from "@/lib/shownWorkspace";

// ── S1: trust this workspace ──
/// A runtime or MCP server the open repository ships. Inert until this
/// device enables its exact digest (a changed command is a new digest).
export type WorkspaceTrustItem = {
  kind: "mcpServer" | "runtime";
  id: string;
  commandLine: string;
  source: string;
  digest: string;
  enabled: boolean;
};
export type WorkspaceTrust = { root: string; items: WorkspaceTrustItem[] };

export const getWorkspaceTrust = () => invoke<WorkspaceTrust>("get_workspace_trust");
export const setWorkspaceTrust = (digest: string, enabled: boolean) =>
  invoke<WorkspaceTrust>("set_workspace_trust", { digest, enabled });
export const trustWorkspace = () => invoke<WorkspaceTrust>("trust_workspace");

// ── Passkeys and workspace keys (Phase 0, Track B) ─────────────────────────

export type PasskeyDto = { credentialId: string; recovery: boolean };
export type SecurityStatusDto = {
  passkeys: PasskeyDto[];
  /** Workspace rules version (2 = passkey presence enforced). */
  rules: number;
  /** The newest authorized workspace key version (0 = the passphrase key). */
  keyVersion: number;
  /** Where this device keeps Ligus's secrets ("keychain", "file", …). */
  secretBackend: string;
  /// This device counts on the workspace (rules v2: a new device of an
  /// account with a passkey needs Confirm this device).
  deviceConfirmed: boolean;
  /** This account is an Owner here (only an Owner switches the rules). */
  isOwner?: boolean;
  /** Rules 3's readiness list: devices whose certificate would stop counting. */
  rules3Gaps?: string[];
  /** This account is an Admin or Owner here. */
  isAdmin?: boolean;
  /** The workspace requires quantum-safe key delivery. */
  pqRequired?: boolean;
  /** Devices that still receive the workspace key without quantum protection. */
  pqGaps?: string[];
  /** Security is off (local mode): only the founder, on the computer that made
   * the workspace, with no passkey yet. Changes a passkey would approve ask for
   * a click in the app instead. Ends for good once a passkey is created. */
  localMode?: boolean;
  /** Local mode ended explicitly on rules below 6: move the workspace to the
   * current rules before anyone else joins (the turn-on sheet's step 3). */
  rulesUpgradeNeeded?: boolean;
};
/** What the "Confirm with passkey" sheet shows while a ceremony runs. `via`:
 * `browser` (the hand-off page is open), `native` (the system passkey dialog
 * is up), `dismissed` (the system dialog closed, or couldn't open twice),
 * `local` (security is off: `op: "confirm"` asks for a click, no passkey). */
export type PresencePromptDto = {
  kind: string;
  summary: string;
  digestShort: string;
  op: "get" | "create" | "confirm";
  via?: "browser" | "native" | "dismissed" | "local" | "securityOff";
  /** False when the account has no passkey this request could be confirmed
   * with (outside local mode, where a click confirms instead): the sheet
   * explains what a passkey is and offers to set one up. */
  hasPasskey?: boolean;
  /** Security is off and local mode doesn't stand in for this step (`via:
   * "securityOff"`): no passkey exists to confirm it. The sheet says it
   * needs security on and offers Turn on security; the request is refused. */
  securityOff?: boolean;
};

/** Confirm the pending local-mode request (security off) whose short digest is
 * `digestShort`. Only the app's own Confirm button calls it. Cancel with
 * `presenceCancel`. */
export const presenceConfirmLocal = (digestShort: string) => invoke<void>("presence_confirm_local", { digestShort });
/** The start of the runtime's `SECURITY_OFF` refusal (inviting someone or adding
 * a computer, a phone or a box while security is off). Prefix match. */
export const SECURITY_OFF_TEXT = "security is off in this workspace (local only)";
/** Whether `err` is the runtime's "security is off, turn it on first" refusal. */
export function isSecurityOff(err: unknown): boolean {
  const text = typeof err === "string" ? err : err instanceof Error ? err.message : err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message) : String(err ?? "");
  const t = text.trim().toLowerCase();
  // Errors arrive bare or behind a short prefix ("Couldn't add it: …").
  return t.startsWith(SECURITY_OFF_TEXT) || t.includes(`: ${SECURITY_OFF_TEXT}`);
}

export const securityStatus = () => invoke<SecurityStatusDto>("security_status");
export const passkeyRegister = (label: string) => invoke<void>("passkey_register", { label });
export const recoveryKeyCreate = () => invoke<string>("recovery_key_create");
export const passkeyRemove = (credentialId: string) => invoke<void>("passkey_remove", { workspaceId: shownWorkspace(), credentialId });
export const workspaceRulesSet = (version: number) => invoke<void>("workspace_rules_set", { workspaceId: shownWorkspace(), version });
/** Require (or stop requiring) quantum-safe key delivery; turning it on rotates the key. Returns the devices the new key reached. */
export const quantumSafeDeliverySet = (on: boolean) => invoke<number>("quantum_safe_delivery_set", { workspaceId: shownWorkspace(), on });
// ── Workspace rules (rules 4: workspace model v3, 15.2; rules 5: 0.6; rules 6: 0.10; rules 7: 0.11; app/src/rules4_ui.rs) ─────

export type DeviceBuildDto = { name: string; person: string; build: string | null };
export type EndpointRuntimeDto = {
  runtimeId: string;
  name: string;
  agents: { id: string; name: string }[];
  /** This person can move the address to this computer (rules 4). */
  movableHere: boolean;
};
export type PinOfferDto = { agentId: string; name: string; label: string; mine: boolean };
export type Rules4StatusDto = {
  rules: number;
  /** The newest rules this build enforces: what an upgrade switches to. */
  latest: number;
  isOwner: boolean;
  /** What switching to `latest` changes, one plain line each (empty: on it already). */
  changes: string[];
  /** The readiness list, one plain line each (empty: nothing to say). */
  readiness: string[];
  oldDevices: DeviceBuildDto[];
  unknownDevices: DeviceBuildDto[];
  /** What goes read-only, for one sentence ("lt on Mac", "2 of Ben's devices"): never another person's device name. */
  readOnly?: string[];
  endpointRuntimes: EndpointRuntimeDto[];
  /** Rules 4: agents a person here may pin to what their runtime runs. */
  pins: PinOfferDto[];
};
export const workspaceRules4Status = () => invoke<Rules4StatusDto>("workspace_rules4_status", { workspaceId: shownWorkspace() });
/** The Owner's switch to the newest rules: one passkey, never back. `true` when it switched. */
export const workspaceRulesUpgrade = () => invoke<boolean>("workspace_rules_upgrade", { workspaceId: shownWorkspace() });
/** Move a runtime's model server address to this computer (rules 4); returns how many agents moved. */
export const runtimeEndpointMove = (runtimeId: string) => invoke<number>("runtime_endpoint_move", { workspaceId: shownWorkspace(), runtimeId });
/** Agents this chat still carries an old copy of (Admins, rules 4). */
export const chatOldAgentCopies = (sessionId: string) => invoke<{ id: string; name: string }[]>("chat_old_agent_copies", { sessionId });
/** Confirm this device on the active workspace with your passkey (rules v2). */
export const deviceConfirm = () => invoke<boolean>("device_confirm");
/** Let a member register a first passkey again (an Admin's re-grant, confirmed with your passkey). */
export const passkeyRegrant = (memberId: string) => invoke<void>("passkey_regrant", { workspaceId: shownWorkspace(), memberId });
export const rotateWorkspaceKey = () => invoke<{ rotated: boolean; recipients: number }>("rotate_workspace_key");
export const presenceCancel = () => invoke<void>("presence_cancel");
/** Use the browser hand-off instead of the system passkey dialog. */
export const presenceUseBrowser = () => invoke<void>("presence_use_browser");
/** Confirm the pending request with the recovery key's 24 words (signed on this device, never stored).
 * `digest` is the short digest the sheet shows: the key answers only that request. */
export const presenceUseRecovery = (words: string, digest: string) => invoke<void>("presence_use_recovery", { words, digest });
export const onPresenceRequested = (cb: (p: PresencePromptDto) => void): Promise<UnlistenFn> =>
  listen<PresencePromptDto>("presence://requested", (e) => cb(e.payload));
export const onPresenceDone = (cb: (ok: boolean) => void): Promise<UnlistenFn> =>
  listen<boolean>("presence://done", (e) => cb(e.payload));
