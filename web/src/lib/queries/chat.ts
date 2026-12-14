// Queries about one chat: the chat itself, its agents, members, proposals,
// asks, presence, skills, sources and repository.
import { useQuery } from "@tanstack/react-query";
import {
  chatWorkspaceRepo,
  getChat,
  getGitStatus,
  listAgents,
  listAsks,
  listMembers,
  listProposals,
  listSkills,
  listVaults,
  presenceList,
} from "@/lib/ipc";
import { qk, type SessionArg } from "./keys";
import type { QueryOpts } from "./options";

type Data<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

// A missing chat id is fetched as "" (what call sites always passed); such a
// query is normally disabled with `enabled: Boolean(sessionId)`.
const sid = (sessionId: SessionArg) => sessionId ?? "";

export const useChat = (sessionId: SessionArg, opts?: QueryOpts<Data<typeof getChat>>) =>
  useQuery({ queryKey: qk.chat(sessionId), queryFn: () => getChat(sid(sessionId)), ...opts });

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
