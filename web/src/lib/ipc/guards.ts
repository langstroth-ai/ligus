import { invoke } from "@tauri-apps/api/core";
import { shownWorkspace } from "@/lib/shownWorkspace";

export type { GuardSignalDto } from "@/bindings/GuardSignalDto";
export type { RunLeaseDto } from "@/bindings/RunLeaseDto";

/// Device-local guard signals (never synced; content-free), oldest first.
export const listGuardSignals = (afterRow?: number, kind?: string, limit?: number) =>
  invoke<import("@/bindings/GuardSignalDto").GuardSignalDto[]>("list_guard_signals", {
    afterRow: afterRow ?? null,
    kind: kind ?? null,
    limit: limit ?? null,
  });

// ── Workspace guards: Guarded mode (dearth, in code) ──
export type { DearthStateDto } from "@/bindings/DearthStateDto";
export type { PendingJoinDto } from "@/bindings/PendingJoinDto";
export type { EntranceDto } from "@/bindings/EntranceDto";

export const getDearthState = () =>
  invoke<import("@/bindings/DearthStateDto").DearthStateDto>("get_dearth_state");

/// Switch Guarded mode (Admin+). Lists are trimmed; empty entries dropped.
export const setDearthMode = (
  enabled: boolean,
  reason: string,
  broodPaths: string[],
  allowedMcpServers: string[],
) => invoke<void>("set_dearth_mode", { workspaceId: shownWorkspace(), enabled, reason, broodPaths, allowedMcpServers });

/// Approve a member or device waiting on Guarded mode's second approval.
export const approveJoin = (subject: string) => invoke<void>("approve_join", { workspaceId: shownWorkspace(), subject });

// ── Sandbox (Phase C): effective policy and signed grants ──

/// One line of a turn's effective filesystem policy.
export type SandboxPolicyEntry = { path: string; access: "denied" | "read" | "read-write"; why: string };
/// What an agent turn of one runtime may reach on this device, and why.
/// `localServers`: whether this agent's turns may run local servers here, and what that means on this tier.
export type EffectivePolicy = { runtime: string; tier: string; home: string | null; entries: SandboxPolicyEntry[]; shell: string; localServers: string };
/// Extra paths (`~/...` or absolute). Empty lists are omitted on the wire.
export type PathGrants = { readOnly?: string[]; readWrite?: string[] };
/// One agent's grants: paths, the shell for other members' turns, and
/// local servers (listen and connect on this machine; both the Owner's).
export type AgentGrant = PathGrants & { shell?: boolean; localServers?: boolean };
/// The signed sandbox grants in force (workspace config log).
export type SandboxGrants = { workspace?: PathGrants; agents?: Record<string, AgentGrant> };
export type SandboxAgent = { id: string; name: string; runtime: string };
export type SandboxPolicyDto = {
  policies: EffectivePolicy[];
  grants: SandboxGrants;
  agents: SandboxAgent[];
  canEditPaths: boolean;
  canEditShell: boolean;
  local: boolean;
  /// Whether this device applies the signed grants (the policies show what
  /// applies here), its default, its own choice, and why.
  appliesHere: boolean;
  appliesByDefault: boolean;
  appliesSetting: boolean | null;
  appliesWhy: string;
  /// The signed grants changed since you last looked.
  changed: boolean;
};

/// The effective sandbox policy on this device (for one agent, or every
/// runtime the workspace's agents use) and the signed grants in force.
/// This device's "Run my agents without the sandbox on this device" switch.
export const getSandboxSwitch = () => invoke<import("@/bindings/SandboxSwitchDto").SandboxSwitchDto>("get_sandbox_switch");

/// Turn the sandbox off (Touch ID or the login password on a Mac, a passkey
/// elsewhere: this device's own person) or back on (nothing to confirm).
export const setSandboxSwitch = (o: { unsandboxed: boolean; keep?: boolean; confirmKeep?: boolean; sharedWorkspaces?: boolean }) =>
  invoke<import("@/bindings/SandboxSwitchDto").SandboxSwitchDto>("set_sandbox_switch", {
    unsandboxed: o.unsandboxed,
    keep: o.keep ?? false,
    confirmKeep: o.confirmKeep ?? false,
    sharedWorkspaces: o.sharedWorkspaces ?? false,
  });

/// The weekly "still unsandboxed" reminder was seen (Keep it off).
export const ackSandboxReminder = () => invoke<void>("ack_sandbox_reminder");

/// The workspace Owner's rule for unsandboxed turns (a passkey).
export const setUnsandboxedTurnsRule = (forbidden: boolean) =>
  invoke<import("@/bindings/SandboxSwitchDto").SandboxSwitchDto>("set_unsandboxed_turns_rule", { forbidden });

export const getSandboxPolicy = (agentId?: string | null) =>
  invoke<SandboxPolicyDto>("get_sandbox_policy", { agentId: agentId ?? null });

/// Replace the workspace's sandbox grants (signed; the desktop asks for a
/// passkey). Admin to change paths; only the Owner changes a shell grant.
export const setSandboxGrants = (grants: SandboxGrants) => invoke<void>("set_sandbox_grants", { workspaceId: shownWorkspace(), grants });

/// Apply the active workspace's signed grants on this device (`true`/`false`),
/// or go back to the default (`null`: on for the Owner's own devices only).
export const setSandboxGrantsHere = (apply: boolean | null) => invoke<void>("set_sandbox_grants_here", { workspaceId: shownWorkspace(), apply });

/// You have seen the signed grants as they are now (the change notice goes).
export const ackSandboxGrants = () => invoke<void>("ack_sandbox_grants", { workspaceId: shownWorkspace() });

// ── Egress presets (device-local, off by default) ──
export type { EgressPresetsDto } from "@/bindings/EgressPresetsDto";
export type { EgressPresetDto } from "@/bindings/EgressPresetDto";

/// Presets that exist, what the active workspace (and `sessionId`'s chat)
/// has on, and whether a guard overrides them for that chat.
export const getEgressPresets = (sessionId?: string | null) =>
  invoke<import("@/bindings/EgressPresetsDto").EgressPresetsDto>("get_egress_presets", { sessionId: sessionId ?? null });

/// Whether the active workspace's CLI agents use the user's own CLI setup
/// (Claude Code: user settings, hooks, plugins, skills) on this device.
export const getWorkspaceCliUserConfig = () => invoke<boolean>("get_workspace_cli_user_config");

/// Opt the active workspace's CLI agents into (or out of) the user's own
/// CLI setup on this device. Off by default.
export const setWorkspaceCliUserConfig = (enabled: boolean) => invoke<void>("set_workspace_cli_user_config", { workspaceId: shownWorkspace(), enabled });

/// "Let agents use my GitHub login on this device" (Settings → Code hosts)
/// and which login it would use; never the token.
export type GithubLoginForAgents = { enabled: boolean; source: string | null; detail: string };
export const getGithubLoginForAgents = () => invoke<GithubLoginForAgents>("get_github_login_for_agents");
export const setGithubLoginForAgents = (enabled: boolean) => invoke<void>("set_github_login_for_agents", { enabled });

/// Turn presets on for the active workspace on this device (`[]` = off).
export const setWorkspaceEgressPresets = (presets: string[]) =>
  invoke<void>("set_workspace_egress_presets", { workspaceId: shownWorkspace(), presets });

/// Override the workspace for one chat: `null` = follow the workspace,
/// `[]` = off for this chat.
export const setChatEgressPresets = (sessionId: string, presets: string[] | null) =>
  invoke<void>("set_chat_egress_presets", { sessionId, presets });

// ── Workspace guards: chat lockdown (self-medication) ──
export type { ChatLockdownDto } from "@/bindings/ChatLockdownDto";
export type { LockdownSignalDto } from "@/bindings/LockdownSignalDto";

export const getChatLockdown = (sessionId: string) =>
  invoke<import("@/bindings/ChatLockdownDto").ChatLockdownDto>("get_chat_lockdown", { sessionId });
/// Clear a chat's lockdown (a human member; re-checked on every device).
/// Clear exactly the lockdown signals the person was shown, each named by
/// its `raiseEventId`: one raised since stays in force.
export const clearChatLockdown = (sessionId: string, raiseIds: string[]) =>
  invoke<void>("clear_chat_lockdown", { sessionId, raiseIds });
/// Lock a chat down by hand.
export const lockChat = (sessionId: string) => invoke<void>("lock_chat", { sessionId });

// ── Workspace guards: hygiene ──
export type { HygieneReportDto } from "@/bindings/HygieneReportDto";
export const getHygieneReport = () =>
  invoke<import("@/bindings/HygieneReportDto").HygieneReportDto>("get_hygiene_report");
/// Sweep leftover worktrees and stale proposals now.
export const runHygieneNow = () =>
  invoke<import("@/bindings/HygieneReportDto").HygieneReportDto>("run_hygiene_now");

// ── Workspace guards: staggered throttles ──
export type { ThrottleStateDto } from "@/bindings/ThrottleStateDto";
export const getThrottleState = () =>
  invoke<import("@/bindings/ThrottleStateDto").ThrottleStateDto>("get_throttle_state");

// ── Nuc workspaces: growth suggestions from occupancy ──
export type { GrowthSuggestionDto } from "@/bindings/GrowthSuggestionDto";
export const growthSuggestions = () =>
  invoke<import("@/bindings/GrowthSuggestionDto").GrowthSuggestionDto[]>("growth_suggestions");
