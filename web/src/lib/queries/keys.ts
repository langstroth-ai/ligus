// Query keys, in one place. Every `useQuery` hook in ./hooks and every
// invalidation in the event bridge builds its key here, so a key can't drift
// between the place that reads a query and the places that refresh it.
//
// `qk.<name>(...)` is the exact key a query is cached under; `qkRoot.<name>`
// is its first element alone, the prefix that matches every variant (every
// session's agents, every chat). The key strings are the ones the app has
// always used: tests and older call sites still spell some of them out.

/// A chat id where one may be missing (a pane rendered before a chat opens).
/// Kept in the key as given, so a missing id stays its own cache entry.
export type SessionArg = string | null | undefined;

export const qkRoot = {
  agents: ["agents"],
  allMentionStates: ["all-mention-states"],
  appInfo: ["app-info"],
  asks: ["asks"],
  channels: ["channels"],
  chat: ["chat"],
  chatLockdown: ["chat-lockdown"],
  chatRepo: ["chat-repo"],
  chats: ["chats"],
  connectionSettings: ["connection-settings"],
  contextTelemetry: ["context-telemetry"],
  dearthState: ["dearth-state"],
  deviceRequests: ["device-requests"],
  flowBoard: ["flow-board"],
  flowMarks: ["flow-marks"],
  flowQueue: ["flow-queue"],
  flowRouting: ["flow-routing"],
  forges: ["forges"],
  gitStatus: ["git-status"],
  hasIssuerKey: ["has-issuer-key"],
  linkSettings: ["link-settings"],
  mcp: ["mcp"],
  members: ["members"],
  memory: ["memory"],
  mentionStates: ["mention-states"],
  myDevices: ["my-devices"],
  myProfile: ["my-profile"],
  pendingInvites: ["pending-invites"],
  presence: ["presence"],
  proposals: ["proposals"],
  queuedWork: ["queued-work"],
  rules4Status: ["rules4-status"],
  runtimes: ["runtimes"],
  sandboxPolicy: ["sandbox-policy"],
  settings: ["settings"],
  skills: ["skills"],
  syncStatus: ["sync-status"],
  taskState: ["task-state"],
  vaults: ["vaults"],
  workflowRuns: ["workflow-runs"],
  workflows: ["workflows"],
  workspaceHosts: ["workspace-hosts"],
  workspaceRepos: ["workspace-repos"],
  workspaces: ["workspaces"],
  workspaceTrust: ["workspace-trust"],
} as const satisfies Record<string, readonly [string]>;

export type QueryRoot = keyof typeof qkRoot;

export const qk = {
  // App and device
  settings: () => qkRoot.settings,
  appInfo: () => qkRoot.appInfo,
  runtimes: () => qkRoot.runtimes,
  myProfile: () => qkRoot.myProfile,
  myDevices: () => qkRoot.myDevices,
  deviceRequests: () => qkRoot.deviceRequests,
  linkSettings: () => qkRoot.linkSettings,
  forges: () => qkRoot.forges,

  // Workspace
  workspaces: () => qkRoot.workspaces,
  syncStatus: () => qkRoot.syncStatus,
  connectionSettings: () => qkRoot.connectionSettings,
  pendingInvites: () => qkRoot.pendingInvites,
  workspaceTrust: () => qkRoot.workspaceTrust,
  dearthState: () => qkRoot.dearthState,
  rules4Status: () => qkRoot.rules4Status,
  hasIssuerKey: () => qkRoot.hasIssuerKey,
  workspaceRepos: () => qkRoot.workspaceRepos,
  workspaceHosts: () => qkRoot.workspaceHosts,
  queuedWork: () => qkRoot.queuedWork,
  mcp: () => qkRoot.mcp,
  /// The sandbox policy for one agent, or the workspace's (`null`).
  sandboxPolicy: (agentId: string | null) => [...qkRoot.sandboxPolicy, agentId] as const,
  /// The chat list and channel list, cached per workspace so switching back
  /// shows the right sidebar at once.
  chats: (workspaceId: string | null | undefined) => [...qkRoot.chats, workspaceId] as const,
  channels: (workspaceId: string | null | undefined) => [...qkRoot.channels, workspaceId] as const,

  // One chat
  chat: (sessionId: SessionArg) => [...qkRoot.chat, sessionId] as const,
  agents: (sessionId: SessionArg) => [...qkRoot.agents, sessionId] as const,
  members: (sessionId: SessionArg) => [...qkRoot.members, sessionId] as const,
  proposals: (sessionId: SessionArg) => [...qkRoot.proposals, sessionId] as const,
  asks: (sessionId: SessionArg) => [...qkRoot.asks, sessionId] as const,
  presence: (sessionId: SessionArg) => [...qkRoot.presence, sessionId] as const,
  skills: (sessionId: SessionArg) => [...qkRoot.skills, sessionId] as const,
  vaults: (sessionId: SessionArg) => [...qkRoot.vaults, sessionId] as const,
  chatRepo: (sessionId: SessionArg) => [...qkRoot.chatRepo, sessionId] as const,
  /// The git status of the checkout a chat works in.
  chatGitStatus: (sessionId: SessionArg, root: string) => [...qkRoot.gitStatus, "chat", sessionId, root] as const,
  workflows: (sessionId: SessionArg) => [...qkRoot.workflows, sessionId] as const,
  workflowRuns: (sessionId: SessionArg) => [...qkRoot.workflowRuns, sessionId] as const,
  taskState: (sessionId: SessionArg) => [...qkRoot.taskState, sessionId] as const,
  /// A chat's context budget, per runtime (`contextTelemetryOf` matches
  /// every runtime's).
  contextTelemetry: (sessionId: SessionArg, runtimeId: string | undefined) => [...qkRoot.contextTelemetry, sessionId, runtimeId] as const,
  contextTelemetryOf: (sessionId: SessionArg) => [...qkRoot.contextTelemetry, sessionId] as const,
};
