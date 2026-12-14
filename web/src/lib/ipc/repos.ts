import { invoke } from "@tauri-apps/api/core";
import { shownWorkspace } from "@/lib/shownWorkspace";

// ── Code hosts (forges): Settings → Code hosts and the repo picker ─────────
// Tokens go from this window to this device's backend and its OS secret
// store, and nowhere else: never synced, never sent to the relay.

export type ForgeConnection = {
  id: string;
  kind: "github" | "gitlab" | "gitea";
  flavor?: string | null;
  displayName: string;
  baseUrl: string;
  authSource: "gh" | "token" | "oauth" | "none";
  hasRead: boolean;
  hasWrite: boolean;
  user?: string | null;
  deviceFlow: boolean;
  openLabel: string;
  holder: string;
  available?: boolean;
  reason?: string | null;
  /** Marked internal on this device: a loopback, private or link-local address is allowed. */
  internal?: boolean;
};

export type ForgeRepo = {
  repo: { owner: string; name: string };
  description: string;
  private: boolean;
  defaultBranch: string;
  updatedAt: string;
  webUrl: string;
  fork: boolean;
};

export type ForgeDeviceStart = { userCode: string; verificationUri: string; expiresIn: number };
export type ForgeDeviceStatus = { id: string; state: "pending" | "done" | "denied" | "expired" | "error"; error?: string | null };

export const forgesList = (check = false) => invoke<ForgeConnection[]>("forges_list", { check });
export const forgesAdd = (kind: string, baseUrl: string, auth?: string, clientId?: string, internal?: boolean) =>
  invoke<ForgeConnection>("forges_add", { kind, baseUrl, auth, clientId, internal });
export const forgesRemove = (id: string) => invoke<void>("forges_remove", { id });
export const forgesSetToken = (id: string, purpose: "read" | "write", token: string) =>
  invoke<ForgeConnection>("forges_set_token", { id, purpose, token });
export const forgesTest = (id: string) => invoke<ForgeConnection>("forges_test", { id });
export const forgesDeviceStart = (id: string) => invoke<ForgeDeviceStart>("forges_device_start", { id });
export const forgesDeviceStatus = () => invoke<ForgeDeviceStatus>("forges_device_status");
export const forgesRepos = (id: string, q?: string, owner?: string, page?: number) =>
  invoke<{ login: string; owners: string[]; repos: ForgeRepo[]; hasMore: boolean }>("forges_repos", { id, q, owner, page });
export const forgesClone = (id: string, repo: string, parent: string) => invoke<string>("forges_clone", { id, repo, parent });

// ── Workspace repositories (repos-and-checkouts) ─────────────────────────

/// One other host's coverage of a repo (never a path).
export interface RepoHostCoverage {
  hostId: string;
  label: string;
  kind: "device" | "worker";
  online: boolean;
  /// "present" | "cloning" | "missing" | "error" | "unknown"
  state: string;
  viaFork: boolean;
}

export interface WorkspaceRepoDto {
  id: string;
  name: string;
  canonical: string;
  forgeKind: string;
  defaultBranch: string;
  removed: boolean;
  /// This device: its own checkout path, and folders a scan found.
  /// `viaAlias`: the checkout matches only through an accepted synced alias.
  here: {
    state: string;
    code: string;
    viaFork: boolean;
    viaAlias?: boolean;
    path: string | null;
    found: string[];
    /// A fork checkout: the parent project, the fork, and the branch Sync my fork keeps current.
    fork?: { upstream: string; fork: string; branch: string } | null;
  };
  hosts: RepoHostCoverage[];
  /// Same claimed history as this other repo, different canonical.
  lookalikeOf?: string | null;
  /// Synced aliases (other spellings of this repo), and whether this device
  /// accepted each. Names only: they never change where git connects.
  aliases?: RepoAliasDto[];
  /// A scratch repository (the "scratch" tag).
  scratch?: boolean;
  /// This device's scratch entry for it (removal date, notice), when this
  /// device made it.
  scratchInfo?: ScratchRepoDto | null;
}

/// One synced alias and whether a person on this device accepted it.
export interface RepoAliasDto {
  alias: string;
  accepted: boolean;
}

/// One synced host alias (an SSH host a forge serves from → its host).
export interface HostAliasDto {
  alias: string;
  host: string;
  accepted: boolean;
}

export interface WorkspaceReposDto {
  repos: WorkspaceRepoDto[];
  canAdmin: boolean;
  /// The bound folder's remote, when it isn't a workspace repo yet.
  suggestion: { canonical: string; name: string; viaFork: boolean; path: string } | null;
  hostLabel: string;
  coverageReporting: boolean;
  scanRoots: string[];
  hostAliases?: HostAliasDto[];
}

export interface ChatWorkspaceRepoDto {
  id: string;
  name: string | null;
  canonical: string | null;
  removed: boolean;
  baseBranch: string;
  basePinned: boolean;
  /// The pinned base in force (40 or 64 hex), when one is pinned.
  baseCommit?: string | null;
  /// This person may move the pinned base (an Admin, or the chat's creator).
  canRepin?: boolean;
  /// "present" | "cloning" | a refusal code ("no_checkout", "remote_mismatch", …)
  here: { state: string; reason: string };
  /// The chat's agents pinned to another host that says it has no checkout
  /// of this repo (the composer's warning).
  pinnedElsewhere?: PinnedElsewhere[];
  /// A scratch repository (the "scratch" tag).
  scratch?: boolean;
  /// This device's scratch entry for it, when this device made it.
  scratchInfo?: ScratchRepoDto | null;
}

export interface PinnedElsewhere {
  agentId: string;
  agentName: string;
  hostId: string;
  hostLabel: string;
  /// This device has the repo, runs the agent's runtime, and the agent is yours.
  canRunHere: boolean;
}

export const listWorkspaceRepos = () => invoke<WorkspaceReposDto>("list_workspace_repos");
export const addWorkspaceRepo = (input: string, opts: { name?: string; kind?: string; branch?: string; path?: string } = {}) =>
  invoke<{ id: string; canonical: string; name: string }>("add_workspace_repo", {
    input,
    name: opts.name ?? null,
    kind: opts.kind ?? null,
    branch: opts.branch ?? null,
    path: opts.path ?? null,
  });
export const renameWorkspaceRepo = (repoId: string, name: string, branch?: string) =>
  invoke<void>("rename_workspace_repo", { repoId, name, branch: branch ?? null });
export const removeWorkspaceRepo = (repoId: string) => invoke<void>("remove_workspace_repo", { repoId });
/// Admin, with a passkey: replace a repo's synced aliases.
export const setRepoAliases = (repoId: string, aliases: string[]) => invoke<string[]>("set_repo_aliases", { workspaceId: shownWorkspace(), repoId, aliases });
/// Admin, with a passkey: map a host alias to a repository host ("" clears it).
export const setHostAlias = (alias: string, host: string) => invoke<void>("set_host_alias", { workspaceId: shownWorkspace(), alias, host });
/// This device only: use a synced alias here (or stop using it).
/// `target`: the repo id or host shown with the alias; the device refuses if
/// the workspace has since pointed the alias elsewhere.
export const acceptRepoAlias = (alias: string, accept: boolean, target?: string) =>
  invoke<string>("accept_repo_alias", { workspaceId: shownWorkspace(), alias, accept, target: target ?? null });
export const bindRepoCheckout = (repoId: string, path: string) => invoke<void>("bind_repo_checkout", { repoId, path });
export const unbindRepoCheckout = (repoId: string, path: string) => invoke<void>("unbind_repo_checkout", { repoId, path });
export const rescanRepos = (root?: string) => invoke<number>("rescan_repos", { root: root ?? null });
/// What Sync my fork did: `upToDate`, `updated`, `wouldUpdate` (dry run) or `forkAhead`.
export interface ForkSyncDto {
  state: "upToDate" | "updated" | "wouldUpdate" | "forkAhead";
  upstream: string;
  fork: string;
  branch: string;
  before: string;
  after: string;
  behind: number;
  dryRun: boolean;
}
/// Sync my fork: fast-forward the fork's default branch on the code host to
/// upstream's, never forced (an error when it diverged).
export const syncForkCheckout = (repoId: string, dryRun = false) => invoke<ForkSyncDto>("sync_fork_checkout", { repoId, dryRun });
export const setRepoCoverageReporting = (on: boolean | null) => invoke<void>("set_repo_coverage_reporting", { workspaceId: shownWorkspace(), on });
export const chatWorkspaceRepo = (sessionId: string) => invoke<ChatWorkspaceRepoDto | null>("chat_workspace_repo", { sessionId });
export const setChatWorkspaceRepo = (sessionId: string, repoId: string | null, baseBranch = "") =>
  invoke<void>("set_chat_workspace_repo", { sessionId, repoId, baseBranch });
/// "Clone into…": clone a workspace repo by id into `parent` through this
/// device's connection to its host, and bind it here.
export const cloneWorkspaceRepo = (repoId: string, parent: string) =>
  invoke<{ path: string; rootMatches: boolean | null }>("clone_workspace_repo", { repoId, parent });
/// Move the chat's pinned base (Admin or the chat's creator, with presence):
/// to `commit`, or with none to the latest of its base branch on this device.
export const repinChatBase = (sessionId: string, commit?: string) =>
  invoke<string>("repin_chat_base", commit ? { sessionId, commit } : { sessionId });
/// Open the chat's folder for its repository with the OS's default handler.
export const openChatCheckout = (sessionId: string) => invoke<string>("open_chat_checkout", { sessionId });
/// After an apply conflict: a follow-up turn asking the proposal's agent to rebase it.
export const askAgentToRebase = (sessionId: string, proposalId: string) =>
  invoke<void>("ask_agent_to_rebase", { sessionId, proposalId });

// ── Scratch repositories (app/src/scratch_ui.rs) ─────────────────────────
// A throwaway git repository a chat works in, made on this device. Unkept
// ones are removed after the cleanup days without activity, with a notice
// `noticeDays` before.

export interface ScratchRepoDto {
  id: string;
  name: string;
  /// The folder's name under the scratch root ("spike-1a2b3c4d").
  folder: string;
  /// This device's own path.
  path: string;
  state: "live" | "kept" | "removed";
  repoId: string | null;
  /// Unix seconds.
  createdAt: number;
  lastActivity: number;
  /// When the cleanup removes it (unix seconds), or null (kept, or cleanup off).
  removeAt: number | null;
  noticeFrom: number | null;
  /// Inside the notice window: show "will be removed on …".
  notice: boolean;
  chats: number;
  /// The private repository's URL once published.
  published: string | null;
}

export interface ScratchSettingsDto {
  root: string;
  rootIsDefault: boolean;
  /// Days without activity before removal; 0 off; null the default (14).
  cleanupDays: number | null;
  noticeDays: number;
  maxPerHost: number;
  maxPerMember: number;
  live: number;
}

export interface ScratchReposDto {
  scratch: ScratchRepoDto[];
  settings: ScratchSettingsDto;
}

export const listScratchRepos = () => invoke<ScratchReposDto>("list_scratch_repos");
/// "New scratch repo" (Admin, as adding any repository): for `sessionId`, or
/// none from Settings. Binds it here and sets it as the chat's repository.
export const createScratchRepo = (sessionId?: string | null, name?: string | null) =>
  invoke<ScratchRepoDto & { repoId: string }>("create_scratch_repo", { sessionId: sessionId ?? null, name: name ?? null });
/// "Keep it as a repo": move it to `path` (an absolute folder that doesn't
/// exist yet) and drop the scratch flag.
export const keepScratchRepo = (id: string, path: string, name?: string | null) =>
  invoke<ScratchRepoDto & { workspaceFlagDropped: boolean }>("keep_scratch_repo", { id, path, name: name ?? null });
/// Publish a kept scratch repository to GitHub as a private repository.
/// `confirm` repeats `owner/name` exactly as the confirmation showed it.
export const publishScratchRepo = (id: string, owner: string, name: string, confirm: string, forge?: string | null) =>
  invoke<{ url: string; private: true }>("publish_scratch_repo", { id, owner, name, confirm, forge: forge ?? null });
export const removeScratchRepo = (id: string) => invoke<void>("remove_scratch_repo", { id });
/// `cleanupDays` 0 = off; `resetDays` back to the default; `root` "" = the default root.
export const setScratchSettings = (opts: { cleanupDays?: number | null; resetDays?: boolean | null; root?: string | null }) =>
  invoke<ScratchReposDto>("set_scratch_settings", {
    cleanupDays: opts.cleanupDays ?? null,
    resetDays: opts.resetDays ?? null,
    root: opts.root ?? null,
  });
