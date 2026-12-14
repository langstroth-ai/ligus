// Workspace-level queries: the workspace list and sync health, connection
// and trust settings, guards, repositories, hosts and queued work.
import { useQuery } from "@tanstack/react-query";
import {
  getConnectionSettings,
  getDearthState,
  getSandboxPolicy,
  getWorkspaceTrust,
  hasIssuerKey,
  listChannels,
  listChats,
  listMcpServers,
  listPendingInvites,
  listQueuedWork,
  listWorkspaceHosts,
  listWorkspaceRepos,
  listWorkspaces,
  syncStatus,
  workspaceRules4Status,
} from "@/lib/ipc";
import { qk } from "./keys";
import type { QueryOpts } from "./options";

type Data<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

export const useWorkspaces = (opts?: QueryOpts<Data<typeof listWorkspaces>>) =>
  useQuery({ queryKey: qk.workspaces(), queryFn: listWorkspaces, ...opts });

export const useSyncStatus = (opts?: QueryOpts<Data<typeof syncStatus>>) =>
  useQuery({ queryKey: qk.syncStatus(), queryFn: syncStatus, ...opts });

export const useConnectionSettings = (opts?: QueryOpts<Data<typeof getConnectionSettings>>) =>
  useQuery({ queryKey: qk.connectionSettings(), queryFn: getConnectionSettings, ...opts });

export const usePendingInvites = (opts?: QueryOpts<Data<typeof listPendingInvites>>) =>
  useQuery({ queryKey: qk.pendingInvites(), queryFn: listPendingInvites, ...opts });

export const useWorkspaceTrust = (opts?: QueryOpts<Data<typeof getWorkspaceTrust>>) =>
  useQuery({ queryKey: qk.workspaceTrust(), queryFn: getWorkspaceTrust, ...opts });

export const useDearthState = (opts?: QueryOpts<Data<typeof getDearthState>>) =>
  useQuery({ queryKey: qk.dearthState(), queryFn: getDearthState, ...opts });

export const useRules4Status = (opts?: QueryOpts<Data<typeof workspaceRules4Status>>) =>
  useQuery({ queryKey: qk.rules4Status(), queryFn: workspaceRules4Status, ...opts });

export const useHasIssuerKey = (opts?: QueryOpts<Data<typeof hasIssuerKey>>) =>
  useQuery({ queryKey: qk.hasIssuerKey(), queryFn: hasIssuerKey, ...opts });

export const useWorkspaceRepos = (opts?: QueryOpts<Data<typeof listWorkspaceRepos>>) =>
  useQuery({ queryKey: qk.workspaceRepos(), queryFn: listWorkspaceRepos, ...opts });

export const useWorkspaceHosts = (opts?: QueryOpts<Data<typeof listWorkspaceHosts>>) =>
  useQuery({ queryKey: qk.workspaceHosts(), queryFn: listWorkspaceHosts, ...opts });

export const useQueuedWork = (opts?: QueryOpts<Data<typeof listQueuedWork>>) =>
  useQuery({ queryKey: qk.queuedWork(), queryFn: listQueuedWork, ...opts });

export const useMcpServers = (opts?: QueryOpts<Data<typeof listMcpServers>>) =>
  useQuery({ queryKey: qk.mcp(), queryFn: listMcpServers, ...opts });

/// The workspace's sandbox policy (no agent picked).
export const useWorkspaceSandboxPolicy = (opts?: QueryOpts<Data<typeof getSandboxPolicy>>) =>
  useQuery({ queryKey: qk.sandboxPolicy(null), queryFn: () => getSandboxPolicy(null), ...opts });

/// The shown workspace's chats; the key carries the workspace id so each
/// workspace keeps its own list.
export const useChats = (workspaceId: string | null | undefined, opts?: QueryOpts<Data<typeof listChats>>) =>
  useQuery({ queryKey: qk.chats(workspaceId), queryFn: listChats, ...opts });

export const useChannels = (workspaceId: string | null | undefined, opts?: QueryOpts<Data<typeof listChannels>>) =>
  useQuery({ queryKey: qk.channels(workspaceId), queryFn: listChannels, ...opts });
