import { invoke } from "@tauri-apps/api/core";
import type { WorkspaceAgentDto } from "@/bindings/WorkspaceAgentDto";
import type { SkillDto } from "@/bindings/SkillDto";
import type { McpServerDto } from "@/bindings/McpServerDto";
import type { DetectedMcpDto } from "@/bindings/DetectedMcpDto";
import type { VaultSourceDto } from "@/bindings/VaultSourceDto";
import type { QueuedWorkDto } from "@/bindings/QueuedWorkDto";
import type { WorkspaceHostDto } from "@/bindings/WorkspaceHostDto";
import type { MentionStateDto } from "@/bindings/MentionStateDto";
import type { AgentUsageDto } from "@/bindings/AgentUsageDto";

export const listAgents = (sessionId: string) =>
  invoke<WorkspaceAgentDto[]>("list_agents", { sessionId });

export const addAgent = (
  sessionId: string,
  name: string,
  runtimeId: string,
  role: string,
  /** The host it runs on; omitted or "" = this device. */
  hostId?: string,
) => invoke<void>("add_agent", { sessionId, name, runtimeId, role, hostId: hostId || null });

export const removeAgent = (sessionId: string, agentId: string) =>
  invoke<void>("remove_agent", { sessionId, agentId });

// ── Agent access controls: who may use an agent, its budgets, its usage ─────
export type { AgentUsageDto } from "@/bindings/AgentUsageDto";
export type { AgentUsageRowDto } from "@/bindings/AgentUsageRowDto";

/// Who may use an agent ("owner": only its owner, or Admins on a shared
/// agent; "everyone"), its daily budgets (`memberTurnsPerDay`: null = the
/// default, 0 = unlimited; `usdCentsPerDay`: null = no cap) and the owner's
/// "notify me" setting. The owner's alone (an Admin's on a shared agent).
export const setAgentAccess = (
  agentId: string,
  access: "owner" | "everyone",
  memberTurnsPerDay: number | null,
  usdCentsPerDay: number | null,
  notifyOnUse: boolean,
) => invoke<void>("set_agent_access", { agentId, access, memberTurnsPerDay, usdCentsPerDay, notifyOnUse });

/// The agent's usage as this device counted it, per member: today and this
/// month (UTC days). Its owner's only.
export const getAgentUsage = (agentId: string) => invoke<AgentUsageDto>("get_agent_usage", { agentId });

// ── Queued work (spec §12.5): unanswered agent mentions + host status ────────
export type { QueuedWorkDto } from "@/bindings/QueuedWorkDto";
export type { WorkspaceHostDto } from "@/bindings/WorkspaceHostDto";

/// Every unanswered agent mention in the active workspace, each tagged with its
/// agent's host status ("online" | "offline" | "device" | "unknown").
export const listQueuedWork = () => invoke<QueuedWorkDto[]>("list_queued_work");

/// What each chat of the active workspace is waiting on (open agent
/// questions, proposals awaiting a decision, a lockdown). Chats waiting on
/// nothing are left out. Feeds the sidebar's state chips and the palette.
export type { ChatAttention } from "@/lib/sessionState";
export const listChatAttention = () =>
  invoke<import("@/lib/sessionState").ChatAttention[]>("list_chat_attention");
/// Show how many things need you on the dock icon (macOS) and the tray
/// tooltip; 0 clears it.
export const setNeedsYouCount = (count: number) => invoke<void>("set_needs_you_count", { count });

/// The active workspace's registered hosts (devices + workers) with live state.
export const listWorkspaceHosts = () =>
  invoke<WorkspaceHostDto[]>("list_workspace_hosts");

/// Whether this computer lists its tools (names and sign-in state only) on
/// its host record, so members can place agents here.
export const getListTools = () => invoke<boolean>("get_list_tools");
/// "Run other people's agents on this computer" (host.toml
/// `run_others_agents`; off by default).
export const getRunOthersAgents = () => invoke<boolean>("get_run_others_agents");
export const setRunOthersAgents = (run: boolean) => invoke<void>("set_run_others_agents", { run });
export const setListTools = (list: boolean) => invoke<void>("set_list_tools", { list });

/// Reassign an agent to a host — "run on worker instead". Empty host = owner's
/// device.
export const setAgentHost = (agentId: string, hostId: string) =>
  invoke<void>("set_agent_host", { agentId, hostId });

// ── Mention highlights: chats where the local user was @-mentioned ───────────
export type { MentionStateDto } from "@/bindings/MentionStateDto";

/// Every chat in the active workspace where the local user has been mentioned,
/// with the position of the last mention. The sidebar compares it against a
/// per-chat read cursor (localStorage) to highlight unread mentions.
export const listMentionStates = () =>
  invoke<MentionStateDto[]>("list_mention_states");

/// Self-mention state across every known workspace (each DTO tagged with its
/// `workspaceId`), so the workspace switcher can flag a background workspace
/// holding an unread self-mention. Grouped client-side by `workspaceId`.
export const listAllMentionStates = () =>
  invoke<MentionStateDto[]>("list_all_mention_states");

export const listSkills = (sessionId: string) =>
  invoke<SkillDto[]>("list_skills", { sessionId });

export const addSkillInline = (
  sessionId: string,
  name: string,
  instructions: string,
  agentIds: string[] = [],
) => invoke<void>("add_skill_inline", { sessionId, name, instructions, agentIds });

export const installSkill = (
  sessionId: string,
  name: string,
  source: string,
  agentIds: string[] = [],
) => invoke<void>("install_skill", { sessionId, name, source, agentIds });

export const removeSkill = (sessionId: string, skillId: string) =>
  invoke<void>("remove_skill", { sessionId, skillId });

export const listMcpServers = () => invoke<McpServerDto[]>("list_mcp_servers");
/// MCP servers other tools on this device set up (Claude Code, Cursor, …),
/// for "Found on this device". Names only: never an env or header value.
export const detectMcpServers = () => invoke<DetectedMcpDto[]>("detect_mcp_servers");
/// List an enabled server's tools now; returns the ones that run shell
/// commands (such a server is offered only to turns that have the shell).
export const inspectMcpServer = (serverId: string) => invoke<string[]>("inspect_mcp_server", { serverId });

export const installMcpServer = (source: string) =>
  invoke<void>("install_mcp_server", { source });

export const removeMcpServer = (serverId: string) =>
  invoke<void>("remove_mcp_server", { serverId });

export const setMcpEnabled = (serverId: string, enabled: boolean) =>
  invoke<void>("set_mcp_enabled", { serverId, enabled });

export const listVaults = (sessionId: string) =>
  invoke<VaultSourceDto[]>("list_vaults", { sessionId });

export const addVault = (
  sessionId: string,
  kind: string,
  reference: string,
  agentIds: string[] = [],
) => invoke<void>("add_vault", { sessionId, kind, reference, agentIds });

export const removeVault = (sessionId: string, url: string) =>
  invoke<void>("remove_vault", { sessionId, url });

export const previewVault = (url: string) => invoke<string>("preview_vault", { url });

/// Scheduled / triggered agents (Settings → Schedules).
export type ScheduleTrigger =
  | { kind: "interval"; every_secs: number }
  | { kind: "daily_at"; hour: number; minute: number };

export interface ScheduledAgent {
  id: string;
  enabled: boolean;
  label: string;
  workspaceId: string | null;
  runtimeId: string;
  prompt: string;
  trigger: ScheduleTrigger;
  lastRun: string | null;
}

export const listSchedules = () => invoke<ScheduledAgent[]>("list_schedules");
export const addSchedule = (args: {
  label: string;
  prompt: string;
  runtimeId?: string;
  workspaceId?: string;
  trigger: ScheduleTrigger;
}) => invoke<ScheduledAgent>("add_schedule", args);
export const removeSchedule = (id: string) => invoke<void>("remove_schedule", { id });
export const setScheduleEnabled = (id: string, enabled: boolean) =>
  invoke<void>("set_schedule_enabled", { id, enabled });

/// Add a remote HTTP MCP server by URL (e.g. a hosted server like Linear's).
/// `bearerToken` (optional) is a static token stored on this device only;
/// omit it to leave any saved token alone.
export const addRemoteMcpServer = (id: string, url: string, bearerToken?: string) =>
  invoke<void>("add_remote_mcp_server", { id, url, bearerToken });
/// Save (or clear, with "") a static bearer token for an HTTP MCP server. The
/// token stays on this device and is never read back — `McpServerDto` only
/// reports `hasBearerToken`. Resolves to whether a token is now set.
export const setMcpBearerToken = (serverId: string, token: string) =>
  invoke<boolean>("set_mcp_bearer_token", { serverId, token });
/// Connect a remote MCP server via OAuth 2.1 + PKCE (opens the browser).
export const authorizeMcpServer = (serverId: string, scope?: string) =>
  invoke<void>("authorize_mcp_server", { serverId, scope });

/// Linear context source (#145 L3): pull issues from the connected Linear MCP
/// server as a block to insert into the composer.
export const linearIssuesContext = () => invoke<string>("linear_issues_context");

/// Store a remote MCP server's OAuth client credentials before connecting
/// (e.g. a Linear OAuth app's Client ID + secret). Secret stays local.
export const setMcpOauthClient = (serverId: string, clientId: string, clientSecret?: string) =>
  invoke<void>("set_mcp_oauth_client", { serverId, clientId, clientSecret });
