// Review: decisions waiting on people, and how the review queue is doing.
// Top to bottom: the queue health line, the questions agents asked here, this
// chat's proposal sets and pending proposals, the queue (work waiting for a
// host, runs waiting at a gate, unassigned work), then settled proposals and
// notes on files behind their own lines.
import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { waitsForHost } from "@/lib/sessionState";
import { qk, useProposals, useQueuedWork, useWorkflowRuns, useWorkspaceHosts } from "@/lib/queries";
import { archiveProposals, hideProposals, setAgentHost, type ProposalDto, type QueuedWorkDto, type WorkspaceHostDto } from "@/lib/ipc";
import { PANE_DOCS } from "@/lib/docs";
import { groupProposals, isSettled } from "@/lib/proposals";
import { withoutSetAlternatives } from "@/lib/proposalSets";
import { toast, errMsg } from "@/components/Toast";
import { Menu } from "@/components/Menu";
import { ProposalSets, useProposalSets } from "@/components/ProposalSets";
import { ReviewBacklogLine } from "@/components/work/ReviewBacklog";
import { UnassignedWorkItems, useUnassignedWork } from "@/components/work/UnassignedWork";
import { WorkspaceNotesSection } from "@/components/work/WorkspaceNotes";
import { AgentAsks } from "@/components/AgentAsks";
import { hostGatewaysLabel } from "@/components/settings/GatewayPicker";
import { openArchivedProposals } from "@/lib/nav";
import { Badge, EmptyHint, ErrorState, LinkButton, ListRow, LoadingState, RowList, Section } from "@/components/ui";
import { IconInbox } from "@/lib/icons";
import { RailFrame } from "./RailFrame";
import { ProposalCard } from "./ProposalCard";
import { Disclosure } from "./Disclosure";
import { runIsLive } from "@/components/WorkflowsPane";
import type { UtilityPane } from "@/lib/panes";

// ─── Queue ───────────────────────────────────────────────────────────────────
// Unanswered agent mentions in the workspace, tagged with each agent's host
// status. The desktop counterpart of the CLI's `ligus queue`: an agent bound to
// an offline host (or a member's device) has its mentions *queued* until the
// host returns — so we surface a one-click "run on worker" handoff
// (`ligus set-agent-host`) to move it to an always-on worker instead.

/// Status pill for a queued item's host: online = success, offline = warn
/// ("OFFLINE → queued"), device/unknown = neutral. All tints route through
/// --ligus-* tokens (R1).
function HostStatusBadge({ item }: { item: QueuedWorkDto }) {
  // The host said it won't run this agent: that, not its online dot.
  if (item.refusal) {
    return (
      <Badge tone="warn" title={item.refusal}>
        {item.hostLabel ? `can't run · ${item.hostLabel}` : "can't run"}
      </Badge>
    );
  }
  switch (item.hostStatus) {
    case "online":
      // Its host is up but hasn't answered: not queued, and not "all fine".
      return (
        <Badge title={item.hostLabel ? `${item.hostLabel} is online but hasn't answered yet` : undefined}>
          {item.hostLabel ? `no reply yet · ${item.hostLabel}` : "no reply yet"}
        </Badge>
      );
    case "offline":
      return (
        <Badge tone="warn" title={item.hostLabel ? `${item.hostLabel} is offline` : undefined}>
          offline · queued
        </Badge>
      );
    case "device":
      return <Badge>device</Badge>;
    default:
      return <Badge>unknown host</Badge>;
  }
}

/// "Run on worker" affordance: a small menu of the online workers. Selecting
/// one reassigns the agent's host and refreshes the queue + roster.
function RunOnWorkerMenu({
  workers,
  onReassign,
}: {
  workers: WorkspaceHostDto[];
  onReassign: (hostId: string) => void;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={anchorRef}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="shrink-0 rounded-lg border px-2 py-1 text-[11.5px] font-medium transition-colors hover:bg-[color:var(--ligus-overlay)]"
        style={{ borderColor: "var(--ligus-line)", background: "var(--ligus-mist)", color: "var(--ligus-ink)" }}
      >
        Run on worker
      </button>
      <Menu
        open={open}
        anchorRef={anchorRef}
        onClose={() => setOpen(false)}
        align="right"
        minWidth={200}
        label="Online workers"
        items={[
          { type: "header", label: "Online workers" },
          ...(workers.length === 0
            ? [{ label: "No online workers", onClick: () => {}, disabled: true }]
            : workers.map((w) => ({
                label: hostGatewaysLabel(w) ? `${w.label || w.id} · gateways: ${hostGatewaysLabel(w)}` : w.label || w.id,
                onClick: () => onReassign(w.id),
              }))),
        ]}
      />
    </>
  );
}

function QueuedWorkRow({
  item,
  workers,
  onReassign,
}: {
  item: QueuedWorkDto;
  workers: WorkspaceHostDto[];
  onReassign: (agentId: string, hostId: string) => void;
}) {
  const needsHandoff = !item.refusal && (item.hostStatus === "offline" || item.hostStatus === "device");
  return (
    <ListRow
      title={`@${item.agentName}`}
      meta={`in ${item.chatTitle || "Untitled chat"}`}
      tip={item.refusal ? `${item.hostLabel || "Its host"} won't run @${item.agentName}: ${item.refusal}` : undefined}
      trailing={
        <>
          <HostStatusBadge item={item} />
          {needsHandoff && (
            <RunOnWorkerMenu
              workers={workers}
              onReassign={(hostId) => onReassign(item.agentId, hostId)}
            />
          )}
        </>
      }
    >
      {item.refusal && (
        <div className="mt-0.5 text-[11.5px] leading-snug" style={{ color: "var(--ligus-ink-soft)" }}>
          {item.hostLabel || "Its host"} won't run it: {item.refusal}
        </div>
      )}
    </ListRow>
  );
}


/// Review > Queue: what waits on something other than a vote. Work waiting
/// for its host (with a hand-off to an online worker), this chat's workflow
/// runs waiting at an approval gate (their decision is a pending proposal
/// above; Open shows the run in Session), and work nobody was asked to do.
/// Nothing waiting: no section at all.
function QueueSection({ sessionId, onOpenPane }: { sessionId: string; onOpenPane?: (pane: UtilityPane) => void }) {
  const qc = useQueryClient();
  const queued = useQueuedWork();
  const hosts = useWorkspaceHosts();
  const runs = useWorkflowRuns(sessionId, { enabled: Boolean(sessionId) });
  const unassigned = useUnassignedWork(sessionId);
  const workers = (hosts.data ?? []).filter((h) => h.kind === "worker" && h.online);

  const reassign = useMutation({
    mutationFn: (v: { agentId: string; hostId: string }) => setAgentHost(v.agentId, v.hostId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.queuedWork() });
      qc.invalidateQueries({ queryKey: ["agents"] });
      toast.success("Moved to worker — it'll run there.");
    },
    onError: (e) => toast.error(`Couldn't reassign: ${errMsg(e)}`),
  });

  const items = queued.data ?? [];
  const atGate = (runs.data ?? []).filter((r) => runIsLive(r) && r.status === "awaitingGate");
  if (items.length === 0 && atGate.length === 0 && unassigned.rows.length === 0) return null;
  return (
    <Section
      title="Queue"
      help="flow.task-board"
      info="Work that waits on something other than a vote: an agent whose host is offline (hand it to an online worker), a workflow run at an approval gate, or work nobody was asked to handle (hand it to an agent)."
    >
      {(items.length > 0 || atGate.length > 0) && (
        <RowList label={items.some(waitsForHost) ? "Queued work" : "Not answered yet"}>
          {items.map((item) => (
            <QueuedWorkRow
              key={`${item.sessionId}:${item.agentId}`}
              item={item}
              workers={workers}
              onReassign={(agentId, hostId) => reassign.mutate({ agentId, hostId })}
            />
          ))}
          {atGate.map((run) => {
            const gate = run.nodes.find((n) => n.status === "awaitingApproval");
            return (
              <ListRow
                key={run.id}
                title={`Run “${run.definitionName}”`}
                meta={gate ? `waits at “${gate.name}”` : "waits at an approval gate"}
                tip="Its gate is a pending proposal in this pane; approving it lets the run go on."
                trailing={onOpenPane ? <LinkButton onClick={() => onOpenPane("session")}>Open</LinkButton> : undefined}
              />
            );
          })}
        </RowList>
      )}
      <UnassignedWorkItems rows={unassigned.rows} agents={unassigned.agents} onHand={unassigned.onHand} />
    </Section>
  );
}

export function ReviewPane({ sessionId, onOpenPane }: { sessionId: string; onOpenPane?: (pane: UtilityPane) => void }) {
  const qc = useQueryClient();
  const proposals = useProposals(sessionId);
  // Settled work is history, so it starts collapsed. Archived and hidden
  // proposals leave the pane for the Archived proposals view (⋯); nothing is
  // deleted.
  const [showSettled, setShowSettled] = useState(false);
  // "Leave a note…" (⋯): a Working on / Don't touch / Please review note on a file.
  const [leavingNote, setLeavingNote] = useState(false);

  // Alternatives of a proposal set render inside their set, not on their own.
  const sets = useProposalSets(sessionId);
  const groups = groupProposals(withoutSetAlternatives(proposals.data ?? [], sets.data ?? []));
  const refresh = () => {
    qc.invalidateQueries({ queryKey: qk.proposals(sessionId) });
    qc.invalidateQueries({ queryKey: qk.chat(sessionId) });
  };
  const afterShelving = () => {
    qc.invalidateQueries({ queryKey: qk.proposals(sessionId) });
    qc.invalidateQueries({ queryKey: ["archived-proposals"] });
    qc.invalidateQueries({ queryKey: ["chats", "attention"] });
  };
  const archive = async (ids: string[], archived: boolean) => {
    try {
      const n = await archiveProposals(sessionId, ids, archived);
      afterShelving();
      if (archived && n > 0) toast.success(n === 1 ? "Archived." : `${n} archived.`);
    } catch (e) {
      toast.error(`Couldn't ${archived ? "archive" : "restore"}: ${errMsg(e)}`);
    }
  };
  const hide = async (ids: string[], hidden: boolean) => {
    try {
      await hideProposals(ids, hidden);
      afterShelving();
    } catch (e) {
      toast.error(`Couldn't ${hidden ? "hide" : "show"} it: ${errMsg(e)}`);
    }
  };
  const card = (proposal: ProposalDto, i = 1) => (
    <ProposalCard
      key={proposal.id}
      proposal={proposal}
      sessionId={sessionId}
      onChanged={refresh}
      onArchive={(archived) => archive([proposal.id], archived)}
      onHide={(hidden) => hide([proposal.id], hidden)}
      defaultOpen={!isSettled(proposal) && i === 0}
    />
  );

  const loading = proposals.isPending || sets.isPending;
  const failed = proposals.isError || sets.isError;
  const archivable = groups.settled.filter((p) => p.canArchive).map((p) => p.id);
  return (
    <RailFrame
      title="Review"
      about="Decisions waiting on people in this chat (agents' questions, proposals and their quorum), plus what waits in the whole workspace: queued and unassigned work, and notes on files."
      docs={PANE_DOCS.review}
      more={[
        { label: "Archived proposals", onSelect: openArchivedProposals },
        { label: "Leave a note…", onSelect: () => setLeavingNote(true) },
      ]}
    >
      <ReviewBacklogLine />
      <AgentAsks sessionId={sessionId} />
      {failed && (
        <div className="mb-4">
          <ErrorState
            text="Couldn't load proposals for this chat."
            onRetry={() => {
              void proposals.refetch();
              void sets.refetch();
            }}
          />
        </div>
      )}
      {loading && !failed && <LoadingState rows={3} label="Loading proposals" />}
      {!loading && !failed && (
        <>
          {(sets.data ?? []).length > 0 && (
            <Section title="Proposal sets">
              <ProposalSets sessionId={sessionId} sets={sets.data ?? []} />
            </Section>
          )}
          <Section title="Pending proposals">
            {groups.active.length > 0 && <RowList label="Pending proposals">{groups.active.map((p, i) => card(p, i))}</RowList>}
            {groups.active.length === 0 && <EmptyHint icon={<IconInbox size={18} />} text="Nothing to review" />}
          </Section>
        </>
      )}
      <QueueSection sessionId={sessionId} onOpenPane={onOpenPane} />
      {!loading && !failed && groups.settled.length > 0 && (
        <Disclosure
          label={`${groups.settled.length} settled`}
          open={showSettled}
          onToggle={() => setShowSettled((v) => !v)}
          testId="settled-proposals"
        >
          {archivable.length > 0 && (
            <div className="flex justify-end px-1">
              <button
                type="button"
                className="text-xs text-ink-soft transition-colors hover:text-ink"
                data-tip="Archives them for everyone"
                onClick={() => void archive(archivable, true)}
              >
                Archive settled
              </button>
            </div>
          )}
          <RowList label="Settled proposals">{groups.settled.map((p) => card(p))}</RowList>
        </Disclosure>
      )}
      <WorkspaceNotesSection adding={leavingNote} onAdding={setLeavingNote} collapsed />
    </RailFrame>
  );
}
