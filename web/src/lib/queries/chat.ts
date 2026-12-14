// Queries about one chat: the chat itself, its agents, members, proposals,
// asks, presence, skills, sources, repository, workflows and context budget.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  chatWorkspaceRepo,
  getChat,
  getContextTelemetry,
  getGitStatus,
  listAgents,
  listAsks,
  listMembers,
  listProposals,
  listSkills,
  listVaults,
  listWorkflowRuns,
  listWorkflows,
  presenceList,
} from "@/lib/ipc";
import { fetchLatestChat } from "./chatPages";
import { qk, type SessionArg } from "./keys";
import type { QueryOpts } from "./options";

type Data<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

// A missing chat id is fetched as "" (what call sites always passed); such a
// query is normally disabled with `enabled: Boolean(sessionId)`.
const sid = (sessionId: SessionArg) => sessionId ?? "";

/// A chat with its latest page of messages and any older pages loaded above
/// it (lib/queries/chatPages): a refetch keeps the older pages.
export const useChat = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof getChat>>) => {
  const qc = useQueryClient();
  return useQuery({ queryKey: qk.chat(sessionId), queryFn: () => fetchLatestChat(qc, sessionId), ...opts });
};

export const useAgents = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof listAgents>>) =>
  useQuery({ queryKey: qk.agents(sessionId), queryFn: () => listAgents(sid(sessionId)), ...opts });

export const useMembers = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof listMembers>>) =>
  useQuery({ queryKey: qk.members(sessionId), queryFn: () => listMembers(sid(sessionId)), ...opts });

export const useProposals = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof listProposals>>) =>
  useQuery({ queryKey: qk.proposals(sessionId), queryFn: () => listProposals(sid(sessionId)), ...opts });

export const useAsks = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof listAsks>>) =>
  useQuery({ queryKey: qk.asks(sessionId), queryFn: () => listAsks(sid(sessionId)), ...opts });

/// Who is here. The relay answers for the shown workspace, so the chat id
/// only keys the cache.
export const usePresence = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof presenceList>>) =>
  useQuery({ queryKey: qk.presence(sessionId), queryFn: presenceList, ...opts });

export const useSkills = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof listSkills>>) =>
  useQuery({ queryKey: qk.skills(sessionId), queryFn: () => listSkills(sid(sessionId)), ...opts });

export const useVaults = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof listVaults>>) =>
  useQuery({ queryKey: qk.vaults(sessionId), queryFn: () => listVaults(sid(sessionId)), ...opts });

export const useChatRepo = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof chatWorkspaceRepo>>) =>
  useQuery({ queryKey: qk.chatRepo(sessionId), queryFn: () => chatWorkspaceRepo(sid(sessionId)), ...opts });

/// Git status of the checkout at `root` that a chat works in.
export const useChatGitStatus = (sessionId: SessionArg, root: string, opts?: QueryOpts<Data<typeof getGitStatus>>) =>
  useQuery({ queryKey: qk.chatGitStatus(sessionId, root), queryFn: getGitStatus, ...opts });

/// The workflow definitions kept with a chat, and their runs.
export const useWorkflows = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof listWorkflows>>) =>
  useQuery({ queryKey: qk.workflows(sessionId), queryFn: () => listWorkflows(sid(sessionId)), ...opts });

export const useWorkflowRuns = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof listWorkflowRuns>>) =>
  useQuery({ queryKey: qk.workflowRuns(sessionId), queryFn: () => listWorkflowRuns(sid(sessionId)), ...opts });

/// A chat's context budget on a runtime (the runtime only keys the cache:
/// switching it re-reads the budget).
export const useContextTelemetry = (sessionId: SessionArg, runtimeId: string | undefined, opts?: QueryOpts<Data<typeof getContextTelemetry>>) =>
  useQuery({ queryKey: qk.contextTelemetry(sessionId, runtimeId), queryFn: () => getContextTelemetry(sid(sessionId)), ...opts });
