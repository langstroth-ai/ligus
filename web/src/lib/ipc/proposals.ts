import { invoke } from "@tauri-apps/api/core";
import type { ProposalDto } from "@/bindings/ProposalDto";
import type { ArchivedProposalDto } from "@/bindings/ArchivedProposalDto";
import type { ProposalSetDto } from "@/bindings/ProposalSetDto";
import type { ImplementPreviewDto } from "@/bindings/ImplementPreviewDto";

export const listProposals = (sessionId: string) =>
  invoke<ProposalDto[]>("list_proposals", { sessionId });

export const createProposal = (
  sessionId: string,
  title: string,
  body: string,
  kind: string,
  requiredApprovals: number,
) => invoke<void>("create_proposal", { sessionId, title, body, kind, requiredApprovals });

export const voteProposal = (sessionId: string, proposalId: string, approved: boolean) =>
  invoke<ProposalDto | null>("vote_proposal", { sessionId, proposalId, approved });

/// Append a refinement note (comment or change request) to a proposal's thread.
export const refineProposal = (
  sessionId: string,
  proposalId: string,
  text: string,
  requestChanges: boolean,
) => invoke<ProposalDto | null>("refine_proposal", { sessionId, proposalId, text, requestChanges });

/// Send a proposal back to the agent to revise per the thread's feedback; the
/// agent produces a linked new version and this one is marked superseded.
export const requestProposalChanges = (sessionId: string, proposalId: string) =>
  invoke<void>("request_proposal_changes", { sessionId, proposalId });

/// Archive (or restore) proposals for everyone in the workspace. Archives
/// only: the proposals stay in the event log as a paper trail. A proposal that
/// still waits on someone is refused. Resolves to the number changed. (The
/// command keeps its old name, from when this was Dismiss.)
export const archiveProposals = (
  sessionId: string,
  proposalIds: string[],
  archived: boolean,
) => invoke<number>("dismiss_proposals", { sessionId, proposalIds, dismissed: archived });

/// Hide proposals for me on this device only, or show them again. Never synced.
export const hideProposals = (proposalIds: string[], hidden: boolean) =>
  invoke<void>("hide_proposals", { proposalIds, hidden });

/// Every archived or hidden-for-me proposal in the workspace, newest first.
export const listArchivedProposals = () => invoke<ArchivedProposalDto[]>("list_archived_proposals");

/// The workspace's auto-archive days in force (`days: null`: off), and whether
/// this person may change them (an Admin).
export type ProposalArchiveSetting = { days: number | null; canEdit: boolean };
export const proposalArchiveDays = () => invoke<ProposalArchiveSetting>("proposal_archive_days");

/// Set the workspace's auto-archive days (0 = off). An Admin's.
export const setProposalArchiveDays = (days: number) => invoke<void>("set_proposal_archive_days", { days });

export const toggleReaction = (sessionId: string, messageId: string, emoji: string) =>
  invoke<void>("toggle_reaction", { sessionId, messageId, emoji });

/// Carry out an approved proposal (agreement-gated): a structured command
/// runs its exact argv; anything else goes to the producing agent (or
/// `targetAgentId`) as the exact instruction the preview shows.
export const implementProposal = (sessionId: string, proposalId: string, targetAgentId?: string | null) =>
  invoke<void>("implement_proposal", { sessionId, proposalId, targetAgentId: targetAgentId ?? null });

/// "Apply on ‹host›": ask one host to apply an approved proposal. That host
/// applies it once and reports back; nobody else applies it meanwhile.
/// Returns the request id.
export const requestApplyOnHost = (sessionId: string, proposalId: string, hostDeviceId: string) =>
  invoke<string>("request_apply_on_host", { sessionId, proposalId, hostDeviceId });

/// Withdraw an open apply request (yours, or any as an Admin).
export const withdrawApplyRequest = (sessionId: string, requestId: string) =>
  invoke<void>("withdraw_apply_request", { sessionId, requestId });

/// What Implement will do, exactly (built by the same function that runs it).
export const getImplementPlan = (sessionId: string, proposalId: string, targetAgentId?: string | null) =>
  invoke<ImplementPreviewDto>("get_implement_plan", { sessionId, proposalId, targetAgentId: targetAgentId ?? null });

// ── Proposal sets ───────────────────────────────────────────────────────────
// Competing alternatives scored blind by agent scouts; a person decides after
// a pre-flight (see the Review pane's set view).

export type { ProposalSetDto } from "@/bindings/ProposalSetDto";
export type { SetAlternativeDto } from "@/bindings/SetAlternativeDto";

export const listProposalSets = (sessionId: string) =>
  invoke<ProposalSetDto[]>("list_proposal_sets", { sessionId });

/// Send one scout turn per alternative that still needs assessments this round.
/// Resolves to the number of scout turns sent.
export const sendScouts = (sessionId: string, setId: string) =>
  invoke<number>("send_scouts", { sessionId, setId });

/// The "fast ↔ careful" dial, or explicit knobs.
export const tuneProposalSet = (
  sessionId: string,
  setId: string,
  knobs: { dial?: string; agentQuorum?: number; requiredApprovals?: number; qualityBar?: number },
) =>
  invoke<ProposalSetDto>("tune_proposal_set", {
    sessionId,
    setId,
    dial: knobs.dial ?? null,
    agentQuorum: knobs.agentQuorum ?? null,
    requiredApprovals: knobs.requiredApprovals ?? null,
    qualityBar: knobs.qualityBar ?? null,
  });

/// New evidence: advance the round so scout support decays and scouts re-evaluate.
export const advanceProposalSetRound = (sessionId: string, setId: string) =>
  invoke<ProposalSetDto>("advance_proposal_set_round", { sessionId, setId });

export const withdrawSetAlternative = (sessionId: string, setId: string, proposalId: string) =>
  invoke<ProposalSetDto>("withdraw_set_alternative", { sessionId, setId, proposalId });

export const closeProposalSet = (sessionId: string, setId: string) =>
  invoke<ProposalSetDto>("close_proposal_set", { sessionId, setId });

/// Phase one of the two-phase commit: run and record the pre-flight.
export const preflightProposalSet = (sessionId: string, setId: string, proposalId: string) =>
  invoke<ProposalSetDto>("preflight_proposal_set", { sessionId, setId, proposalId });

/// Phase two: apply the alternative whose pre-flight passed and decide the set.
export const applyProposalSet = (sessionId: string, setId: string, proposalId: string) =>
  invoke<ProposalSetDto>("apply_proposal_set", { sessionId, setId, proposalId });

/// Revert an applied file change (reverse patch + commit in the chat's worktree).
export const revertProposal = (sessionId: string, proposalId: string) =>
  invoke<void>("revert_proposal", { sessionId, proposalId });
