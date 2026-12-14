// One proposal in the Review pane: its votes, diff, refinement thread and
// what implementing it does, plus the full-width diff view proposal sets
// share.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { qk, useAgents, useMembers, useWorkspaceHosts } from "@/lib/queries";
import {
  askAgentToRebase,
  implementProposal,
  openChatCheckout,
  refineProposal,
  requestApplyOnHost,
  requestProposalChanges,
  voteProposal,
  withdrawApplyRequest,
  type ApplyRequestDto,
  type ProposalDto,
} from "@/lib/ipc";
import { implementRefusal, isSettled, isVotable, myVote } from "@/lib/proposals";
import { parseUnifiedDiff } from "@/lib/diff";
import { relTime } from "@/lib/time";
import { toast, errMsg } from "@/components/Toast";
import { useRowMenu } from "@/components/RowMenu";
import { Markdown } from "@/components/Markdown";
import { WorkflowStages } from "@/components/WorkflowsPane";
import { ProposalBadges } from "@/components/ReviewBadges";
import { ImplementPreview } from "@/components/ImplementPreview";
import { Badge, Button, IconButton, LinkButton, Modal, type Tone } from "@/components/ui";
import { IconCheck, IconChevronDown, IconX } from "@/lib/icons";
import { fieldStyle } from "./RailFrame";

/// A host a person can name in "Apply on ‹host›": one with a workspace device id.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/// Per-file, collapsible unified-diff view for a proposal — closer to a PR
/// review than one flat block: each file has its own header (+adds/−removes) and
/// its own horizontal scroll, with line numbers on the new side.
function ProposalDiff({ diff, wide = false }: { diff: string; wide?: boolean }) {
  const files = parseUnifiedDiff(diff);
  return (
    <div className={wide ? "space-y-3" : "mt-3 space-y-2"}>
      {files.map((f, fi) => (
        <DiffFileBlock
          key={`${f.path}-${fi}`}
          file={f}
          // In the wide (modal) view every file opens — you came to read them.
          defaultOpen={wide || files.length <= 2}
          wide={wide}
        />
      ))}
    </div>
  );
}

function DiffFileBlock({
  file,
  defaultOpen,
  wide = false,
}: {
  file: ReturnType<typeof parseUnifiedDiff>[number];
  defaultOpen: boolean;
  wide?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  // Roomier type in the full-diff modal, compact in the narrow pane.
  const fontClass = wide ? "text-[13px] leading-[1.6]" : "text-[11px] leading-[1.5]";
  const pathClass = wide ? "text-[13px]" : "text-[11px]";
  let newLine = 0;
  return (
    <div className="overflow-hidden rounded-lg border" style={{ borderColor: "var(--ligus-line)" }}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="ligus-press flex w-full items-center gap-2 px-2.5 py-1.5 text-left"
        style={{ background: "var(--ligus-mist)" }}
      >
        <span className="text-ink-soft" aria-hidden>{open ? "▾" : "▸"}</span>
        <span className={`min-w-0 flex-1 truncate font-mono ${pathClass}`}>{file.path}</span>
        {file.added > 0 && <span className={pathClass} style={{ color: "var(--ligus-success-ink)" }}>+{file.added}</span>}
        {file.removed > 0 && <span className={pathClass} style={{ color: "var(--ligus-danger-ink)" }}>−{file.removed}</span>}
      </button>
      {open && (
        <div className={`overflow-x-auto font-mono ${fontClass}`} style={{ background: "var(--ligus-overlay)" }}>
          {file.lines.map((line, i) => {
            const isAdd = line.startsWith("+") && !line.startsWith("+++");
            const isDel = line.startsWith("-") && !line.startsWith("---");
            const isHunk = line.startsWith("@@");
            const isMeta = line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("+++") || line.startsWith("---");
            if (isHunk) {
              const m = /\+(\d+)/.exec(line);
              if (m) newLine = parseInt(m[1], 10);
            }
            const num = isDel || isMeta || isHunk ? "" : String(newLine++);
            const color = isAdd
              ? "var(--ligus-success-ink)"
              : isDel
                ? "var(--ligus-danger-ink)"
                : isHunk
                  ? "var(--ligus-accent-ink)"
                  : isMeta
                    ? "var(--ligus-ink-soft)"
                    : "var(--ligus-ink)";
            const rowBg = isAdd ? "var(--ligus-success-tint)" : isDel ? "var(--ligus-danger-tint)" : isHunk ? "var(--ligus-info-tint)" : undefined;
            return (
              <div key={i} className="flex" style={{ whiteSpace: "pre", background: rowBg }}>
                <span
                  className="select-none pr-2 pl-2 text-right"
                  style={{ minWidth: "3ch", color: "var(--ligus-ink-faint)" }}
                  aria-hidden
                >
                  {num}
                </span>
                <span style={{ color }}>{line || " "}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export type ApplyConflictKind = "conflict" | "dirty";

/// Which apply failure on a repo chat's branch this is (the backend's
/// "Not applied: …" sentences): a patch that conflicts with what landed
/// since (rebase it, or look at it), or local changes in the chat's folder
/// that are in the way (look at them). Anything else is a plain error.
export function applyConflictKind(message: string): ApplyConflictKind | null {
  if (!message.startsWith("Not applied")) return null;
  if (message.includes("doesn't apply on this chat's branch")) return "conflict";
  if (message.includes("local changes in the way")) return "dirty";
  return null;
}

/// "Ask the agent to rebase" files a follow-up turn with the conflict;
/// "Open in editor" opens the chat's folder for its repository.
export function ApplyConflictActions({
  conflict,
  busy,
  rebasing,
  onRebase,
  onOpen,
}: {
  conflict: { kind: ApplyConflictKind; message: string };
  busy: boolean;
  rebasing: boolean;
  onRebase: () => void;
  onOpen: () => void;
}) {
  return (
    <div role="alert" className="mt-2 rounded-lg border px-3 py-2 text-xs" style={{ borderColor: "var(--ligus-line)" }}>
      <div className="mb-1.5">{conflict.message}</div>
      <div className="flex flex-wrap gap-2">
        {conflict.kind === "conflict" && (
          <Button size="sm" variant="primary" disabled={busy} onClick={onRebase}>
            {rebasing ? "Asking…" : "Ask the agent to rebase"}
          </Button>
        )}
        <Button size="sm" disabled={busy} onClick={onOpen}>
          Open in editor
        </Button>
      </div>
    </div>
  );
}

/// One proposal in the Review inbox.
///
/// `settled` proposals keep their record and their diff, but lose the vote
/// buttons — a proposal that's already applied or rejected can't be voted on, so
/// offering Approve/Reject there only invites a click that does nothing.
export function ProposalCard({
  proposal,
  sessionId,
  onChanged,
  onArchive,
  onHide,
  defaultOpen,
}: {
  proposal: ProposalDto;
  sessionId: string;
  onChanged: () => void;
  /// Archive for everyone (true) or restore to the inbox (false).
  onArchive: (archived: boolean) => void;
  /// Hide for me on this device (true) or show again (false).
  onHide: (hidden: boolean) => void;
  /// Open the detail on mount. Rows start as one line; the first active
  /// proposal opens (you're reviewing it), the rest and settled ones don't.
  defaultOpen?: boolean;
}) {
  const qc = useQueryClient();
  const settled = isSettled(proposal);
  const [expanded, setExpanded] = useState(defaultOpen ?? !settled);
  const hasDetail = Boolean(proposal.body) || Boolean(proposal.diff) || Boolean(proposal.workflow);
  // Who "you" are, to show your own vote (shares the People pane's cache).
  const members = useMembers(sessionId);
  const selfActorId = members.data?.find((m) => m.isSelf)?.actorId;
  const mine = myVote(proposal, selfActorId);
  // A workflow proposal renders its stages; they name agents by id.
  const agents = useAgents(sessionId, { enabled: Boolean(proposal.workflow) });

  // Write the freshly-projected proposal straight into the cache so the card
  // reflects the new status/approvals the instant the vote returns — the old code
  // discarded this DTO and waited on a refetch, which is why the buttons "didn't
  // update after selection".
  const applyUpdated = (updated: ProposalDto | null) => {
    if (!updated) return;
    qc.setQueryData<ProposalDto[]>(qk.proposals(sessionId), (prev) =>
      prev ? prev.map((p) => (p.id === updated.id ? updated : p)) : prev,
    );
  };

  const vote = useMutation({
    mutationFn: (approved: boolean) => voteProposal(sessionId, proposal.id, approved),
    onSuccess: (updated) => {
      applyUpdated(updated);
      onChanged();
    },
    onError: (e) => toast.error(`Couldn't record your vote: ${errMsg(e)}`),
  });

  // An apply that didn't land on the chat's branch: what to do next.
  const [applyConflict, setApplyConflict] = useState<{ kind: ApplyConflictKind; message: string } | null>(null);
  const implement = useMutation({
    mutationFn: (target: string | null) => implementProposal(sessionId, proposal.id, target),
    onSuccess: () => {
      setApplyConflict(null);
      onChanged();
      toast.success(proposal.workflow ? "Workflow added." : proposal.argv ? "Command ran." : "Sent to the agent to implement.");
    },
    onError: (e) => {
      const kind = applyConflictKind(errMsg(e));
      if (kind) setApplyConflict({ kind, message: errMsg(e) });
      else toast.error(`Couldn't implement: ${errMsg(e)}`);
    },
  });
  const rebase = useMutation({
    mutationFn: () => askAgentToRebase(sessionId, proposal.id),
    onSuccess: () => {
      setApplyConflict(null);
      onChanged();
      toast.success("Asked the agent to rebase it.");
    },
    onError: (e) => toast.error(`Couldn't ask the agent: ${errMsg(e)}`),
  });
  const openEditor = useMutation({
    mutationFn: () => openChatCheckout(sessionId),
    onError: (e) => toast.error(`Couldn't open it: ${errMsg(e)}`),
  });
  // Apply on a host (Phase B): one named host applies it, once.
  const openRequest = proposal.applyRequests?.find((r) => r.state === "open");
  const hosts = useWorkspaceHosts({ enabled: Boolean(proposal.canRequestApply) });
  const applyHosts = (hosts.data ?? []).filter((h) => UUID_RE.test(h.id));
  const requestApply = useMutation({
    mutationFn: (hostId: string) => requestApplyOnHost(sessionId, proposal.id, hostId),
    onSuccess: (_r, hostId) => {
      toast.success(`Asked ${applyHosts.find((h) => h.id === hostId)?.label ?? "the host"} to apply it.`);
      onChanged();
    },
    onError: (e) => toast.error(`Couldn't ask the host: ${errMsg(e)}`),
  });
  const withdraw = useMutation({
    mutationFn: (requestId: string) => withdrawApplyRequest(sessionId, requestId),
    onSuccess: () => {
      toast.success("Withdrawn.");
      onChanged();
    },
    onError: (e) => toast.error(`Couldn't withdraw: ${errMsg(e)}`),
  });
  const hostName = (r: ApplyRequestDto) => r.hostLabel ?? r.hostDeviceId.slice(0, 8);

  // Implement shows exactly what will run first (Track D4).
  const [previewOpen, setPreviewOpen] = useState(false);

  // Full-width diff viewer — the per-file diff is cramped in this narrow pane.
  const [diffOpen, setDiffOpen] = useState(false);

  // Refinement thread: a note draft + whether it's a change request (vs. comment).
  const [note, setNote] = useState("");
  const [asChangeRequest, setAsChangeRequest] = useState(false);
  const refine = useMutation({
    mutationFn: () => refineProposal(sessionId, proposal.id, note.trim(), asChangeRequest),
    onSuccess: (updated) => {
      applyUpdated(updated);
      setNote("");
      setAsChangeRequest(false);
      onChanged();
    },
    onError: (e) => toast.error(`Couldn't add your note: ${errMsg(e)}`),
  });
  const sendBack = useMutation({
    mutationFn: () => requestProposalChanges(sessionId, proposal.id),
    onSuccess: () => {
      onChanged();
      toast.success("Sent back to the agent to revise.");
    },
    onError: (e) => toast.error(`Couldn't send it back: ${errMsg(e)}`),
  });

  const superseded = Boolean(proposal.supersededBy);
  const cantImplement = implementRefusal(proposal);
  const hasChangeRequests = proposal.refinements.some((r) => r.requestChanges);

  // Any in-flight action disables the others so a card can't be double-driven.
  const busy =
    vote.isPending ||
    implement.isPending ||
    rebase.isPending ||
    refine.isPending ||
    sendBack.isPending ||
    requestApply.isPending ||
    withdraw.isPending;

  const rowMenu = useRowMenu(`Actions for ${proposal.title}`, [
    ...(proposal.diff ? [{ label: "View full diff", onSelect: () => setDiffOpen(true) }] : []),
    ...(mine !== null && isVotable(proposal)
      ? [{ label: mine ? "Change vote to reject" : "Change vote to approve", onSelect: () => vote.mutate(!mine), disabled: busy }]
      : []),
    ...(proposal.canRequestApply
      ? applyHosts.map((h) => ({
          label: `Apply on ${h.label}${h.online ? "" : " (offline)"}`,
          title: "That host applies it once, on its checkout, and reports the result. Nobody else applies it meanwhile.",
          disabled: busy,
          onSelect: () => requestApply.mutate(h.id),
        }))
      : []),
    ...(proposal.canArchive
      ? [{ label: "Archive", title: "Takes it out of the inbox for everyone. Restore it from Archived proposals.", onSelect: () => onArchive(true) }]
      : []),
    ...(proposal.archived ? [{ label: "Restore", title: "Back in the inbox for everyone", onSelect: () => onArchive(false) }] : []),
    proposal.hidden
      ? { label: "Show again", title: "Back in your inbox on this device", onSelect: () => onHide(false) }
      : { label: "Hide for me", title: "Only on this device. Others still see it.", onSelect: () => onHide(true) },
  ]);
  return (
    <li className="px-1 py-2" {...rowMenu.rowProps} data-testid="proposal-row">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="-mx-1 flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-0.5 text-left transition-colors enabled:hover:bg-[color:var(--ligus-hover)]"
          onClick={() => hasDetail && setExpanded((v) => !v)}
          aria-expanded={hasDetail ? expanded : undefined}
          disabled={!hasDetail}
        >
          {hasDetail && (
            <span
              aria-hidden
              className="shrink-0 transition-transform"
              style={{ transform: expanded ? "rotate(0deg)" : "rotate(-90deg)", opacity: 0.5 }}
            >
              <IconChevronDown size={13} />
            </span>
          )}
          <span className="min-w-0 truncate text-[13px] font-medium">{proposal.title}</span>
          <span className="shrink-0 text-[11.5px] text-ink-soft">{relTime(proposal.createdAt)}</span>
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className="text-[11px] text-ink-soft"
            data-tip={`${proposal.qualifyingApprovals} of ${proposal.requiredApprovals} approvals needed`}
          >
            {proposal.qualifyingApprovals}/{proposal.requiredApprovals}
          </span>
          <StatusPill status={proposal.status} />
          {rowMenu.button}
        </div>
      </div>
      {rowMenu.menu}
      {expanded && <ProposalBadges proposal={proposal} />}

      {superseded && (
        <div
          className="mt-2 rounded-lg px-2.5 py-1.5 text-xs"
          style={{ background: "var(--ligus-mist)", color: "var(--ligus-ink-soft)" }}
        >
          Superseded by a newer revision.
        </div>
      )}

      {expanded && (
        <>
          {proposal.workflow ? (
            <>
              {proposal.workflow.description && (
                <Markdown content={proposal.workflow.description} size="sm" className="mt-2 text-ink-soft" />
              )}
              <div className="mt-2 text-xs text-ink-soft">
                Approving adds it to Workflows. It runs only when someone presses Run.
              </div>
              <WorkflowStages
                nodes={proposal.workflow.nodes}
                agentName={(id) => agents.data?.find((a) => a.id === id)?.name}
              />
            </>
          ) : (
            proposal.body && (
              <div data-testid="proposal-body">
                <Markdown content={proposal.body} size="sm" className="mt-2 text-ink-soft" />
              </div>
            )
          )}
          {/* Issue #118: an agent's file offer. The reviewer sees exactly
              what approving shares (its content was checked when offered; the
              host uploads only this file, by hash). */}
          {proposal.offeredFile && (
            <div
              data-testid="offered-file"
              className="mt-2 rounded-md border px-2 py-1.5 text-xs"
              style={{ borderColor: proposal.offeredFile.risky ? "var(--ligus-danger)" : "var(--ligus-line)" }}
            >
              <div className="font-medium">Shares the file “{proposal.offeredFile.name}” with this chat</div>
              <div className="text-ink-soft">
                {proposal.offeredFile.contentType} · {proposal.offeredFile.size} bytes · SHA-256 {proposal.offeredFile.sha256.slice(0, 16)}…
              </div>
              {proposal.offeredFile.risky && <div role="alert">Its type can run code when opened.</div>}
            </div>
          )}
          {/* A fileDiff proposal (from an agent's isolated worktree) carries a
              unified diff. It's cramped in this narrow pane, so offer opening it
              full-width in the Diff canvas; the inline per-file view stays as a
              quick glance. */}
          {proposal.diff && (
            <>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-xs text-ink-soft">
                  {(proposal.changedFiles?.length ?? 0)} file
                  {(proposal.changedFiles?.length ?? 0) === 1 ? "" : "s"} changed
                </span>
                <button
                  type="button"
                  className="ligus-press rounded-md px-2 py-0.5 text-xs font-medium hover:border-[color:var(--tint-cool-line)]"
                  style={{ border: "1px solid var(--ligus-line)", color: "var(--ligus-accent-ink)" }}
                  onClick={() => setDiffOpen(true)}
                >
                  View full diff ↗
                </button>
              </div>
              <ProposalDiff diff={proposal.diff} />
            </>
          )}

          {/* Refinement thread — comments + change requests from humans and
              role-qualified agents. */}
          <RefinementThread
            proposal={proposal}
            note={note}
            setNote={setNote}
            asChangeRequest={asChangeRequest}
            setAsChangeRequest={setAsChangeRequest}
            onSubmit={() => note.trim() && refine.mutate()}
            submitting={refine.isPending}
            disabled={busy || superseded}
          />
        </>
      )}

      {/* Who voted: one compact chip per voter (role in the tooltip). */}
      {proposal.approvals.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1" aria-label="Votes">
          {proposal.approvals.map((a) => (
            <span
              key={a.actorId}
              className="inline-flex items-center gap-1 rounded-full border px-1.5 text-[11px] leading-5"
              style={{ borderColor: "var(--ligus-line)" }}
              data-tip={`${a.displayName} ${a.approved ? "approved" : "rejected"} · ${a.role}`}
            >
              <span
                aria-hidden
                style={{ color: a.approved ? "var(--ligus-success-ink)" : "var(--ligus-danger-ink)" }}
              >
                {a.approved ? "✓" : "✕"}
              </span>
              <span className="font-medium">{a.displayName}</span>
              <span className="sr-only">{a.approved ? "approved" : "rejected"} · {a.role}</span>
            </span>
          ))}
        </div>
      )}

      {/* Your own vote, once cast: said plainly, with the other choice offered as
          a change (votes are latest-per-person, so changing one is allowed). */}
      {mine !== null && isVotable(proposal) && (
        <div
          data-testid="my-vote"
          className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
        >
          <span
            className="inline-flex items-center gap-1 font-medium"
            style={{ color: mine ? "var(--ligus-success-ink)" : "var(--ligus-danger-ink)" }}
          >
            <span aria-hidden>{mine ? "✓" : "✕"}</span>
            {mine ? "You approved" : "You rejected"}
          </span>
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {/* Vote buttons only while you haven't voted; once you have, the line
            above holds your vote and its change. When quorum is already met
            the vote is secondary, so it goes quiet beside Implement. */}
        {isVotable(proposal) && mine === null && (
          <>
            <Button
              size="md"
              variant={proposal.quorumMet ? "quiet" : "success"}
              disabled={busy}
              onClick={() => vote.mutate(true)}
            >
              {vote.isPending && vote.variables === true ? "Approving…" : "Approve"}
            </Button>
            <Button
              size="md"
              variant={proposal.quorumMet ? "quiet" : "danger"}
              disabled={busy}
              onClick={() => vote.mutate(false)}
            >
              {vote.isPending && vote.variables === false ? "Rejecting…" : "Reject"}
            </Button>
          </>
        )}
        {/* Agreement gate: an approved proposal only runs when a human explicitly
            implements it; the agent then carries it out. */}
        {proposal.quorumMet && proposal.status !== "applied" && !cantImplement && (
          <Button
            variant="primary"
            size="md"
            className="ml-auto"
            disabled={busy || Boolean(openRequest)}
            title={
              openRequest
                ? `${hostName(openRequest)} was asked to apply it. One applier per proposal: withdraw that request to implement it here.`
                : undefined
            }
            onClick={() => setPreviewOpen(true)}
          >
            {implement.isPending ? "Implementing…" : "Implement…"}
          </Button>
        )}
        {proposal.status === "applied" && (
          <span className="ml-auto self-center text-xs text-ink-soft">Implemented</span>
        )}
      </div>
      {proposal.quorumMet && proposal.status !== "applied" && !openRequest && (
        <div data-testid="next-step" className="mt-1.5 text-xs text-ink-soft">
          {cantImplement ??
            "Quorum met"}
        </div>
      )}

      {applyConflict && proposal.status !== "applied" && (
        <ApplyConflictActions
          conflict={applyConflict}
          busy={busy}
          onRebase={() => rebase.mutate()}
          onOpen={() => openEditor.mutate()}
          rebasing={rebase.isPending}
        />
      )}

      {/* Apply on a host: the requests a person filed, and how each ended. */}
      {(proposal.applyRequests?.length ?? 0) > 0 && (
        <div className="mt-2 flex flex-col gap-1 text-xs">
          {proposal.applyRequests!.map((r) => (
            <div key={r.id} className="flex items-center gap-2 text-ink-soft">
              {r.state === "open" && <span>Waiting for {hostName(r)} to apply it</span>}
              {r.state === "applied" && (
                <span style={{ color: "var(--ligus-success-ink)" }}>
                  Applied on {hostName(r)}
                  {r.commit ? ` (${r.commit.slice(0, 12)})` : ""}
                </span>
              )}
              {r.state === "failed" && (
                <span style={{ color: "var(--ligus-danger-ink)" }}>
                  {hostName(r)} couldn't apply it: {r.reason ?? "no reason given"}
                </span>
              )}
              {r.state === "withdrawn" && <span>Withdrawn</span>}
              {r.state === "open" && r.mine && (
                <LinkButton disabled={busy} onClick={() => withdraw.mutate(r.id)}>
                  Withdraw
                </LinkButton>
              )}
            </div>
          ))}
        </div>
      )}
      {/* Send-back-to-agent: available while the proposal is still live and there's
          feedback to act on. The agent produces a linked new version. */}
      {!superseded && proposal.status !== "applied" && hasChangeRequests && (
        <Button
          size="md"
          disabled={busy}
          className="mt-2 w-full border-dashed"
          onClick={() => sendBack.mutate()}
        >
          {sendBack.isPending ? "Sending to agent…" : "Send to agent to revise"}
        </Button>
      )}

      {previewOpen && (
        <ImplementPreview
          sessionId={sessionId}
          proposalId={proposal.id}
          title={proposal.title}
          onClose={() => setPreviewOpen(false)}
          onConfirm={(target) => {
            setPreviewOpen(false);
            implement.mutate(target);
          }}
        />
      )}
      {diffOpen && proposal.diff && (
        <ProposalDiffModal
          title={proposal.title}
          diff={proposal.diff}
          files={proposal.changedFiles?.length ?? 0}
          onClose={() => setDiffOpen(false)}
        />
      )}
    </li>
  );
}

/// A proposal's full diff in a wide sheet (Review card, proposal-set
/// alternatives).
export function ProposalDiffModal({
  title,
  diff,
  files,
  onClose,
}: {
  title: string;
  diff: string;
  files: number;
  onClose: () => void;
}) {
  return (
    <Modal
      onClose={onClose}
      panelClassName="flex max-h-[88vh] w-[min(96vw,1100px)] flex-col overflow-hidden rounded-2xl border"
      panelStyle={{ background: "var(--ligus-panel)", borderColor: "var(--ligus-line)", boxShadow: "var(--ligus-shadow-pop)" }}
    >
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3" style={{ borderColor: "var(--ligus-line)" }}>
        <div className="min-w-0">
          <div className="truncate font-semibold">{title}</div>
          <div className="text-xs text-ink-soft">
            {files} file{files === 1 ? "" : "s"} changed
          </div>
        </div>
        <IconButton label="Close" onClick={onClose}>
          <IconX size={14} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <ProposalDiff diff={diff} wide />
      </div>
    </Modal>
  );
}

/// The refinement discussion under a proposal: existing notes (tagged by author +
/// role, change requests flagged), and an input to add a comment or change request.
function RefinementThread({
  proposal,
  note,
  setNote,
  asChangeRequest,
  setAsChangeRequest,
  onSubmit,
  submitting,
  disabled,
}: {
  proposal: ProposalDto;
  note: string;
  setNote: (v: string) => void;
  asChangeRequest: boolean;
  setAsChangeRequest: (v: boolean) => void;
  onSubmit: () => void;
  submitting: boolean;
  disabled: boolean;
}) {
  return (
    <div className="mt-3 border-t pt-3" style={{ borderColor: "var(--ligus-line)" }}>
      <div className="text-xs font-medium text-ink-soft">Refinement</div>
      {proposal.refinements.length > 0 && (
        <div className="mt-2 flex flex-col gap-2">
          {proposal.refinements.map((r) => (
            <div key={r.id} className="text-xs">
              <div className="flex items-center gap-1.5">
                <span className="font-medium">{r.displayName}</span>
                <span className="text-ink-soft">{r.role}</span>
                {r.requestChanges && (
                  <span
                    className="rounded-full px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
                    style={{
                      color: "var(--ligus-warm-ink)",
                      background: "color-mix(in srgb, var(--ligus-accent-warm) 15%, transparent)",
                    }}
                  >
                    changes
                  </span>
                )}
                <span className="text-ink-soft">· {relTime(r.createdAt)}</span>
              </div>
              <div data-testid="refinement-text" className="mt-0.5 break-words text-ink-soft">
                <Markdown content={r.text} size="xs" />
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="mt-2 flex flex-col gap-1.5">
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Comment or request a change…"
          rows={2}
          disabled={disabled}
          className="w-full resize-y rounded-xl border px-3 py-2 text-sm outline-none focus:border-[color:var(--ligus-accent-cool)] disabled:opacity-50"
          style={fieldStyle}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") onSubmit();
          }}
        />
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-xs text-ink-soft">
            <input
              type="checkbox"
              checked={asChangeRequest}
              onChange={(e) => setAsChangeRequest(e.target.checked)}
              disabled={disabled}
            />
            Request changes
          </label>
          <Button
            variant="primary"
            disabled={disabled || submitting || !note.trim()}
            onClick={onSubmit}
          >
            {submitting ? "Adding…" : asChangeRequest ? "Request changes" : "Comment"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/// A colored status chip for a proposal, so state reads at a glance instead of as
/// dim uppercase text (open = neutral, approved = success, rejected = danger,
/// applied = accent).
function StatusPill({ status }: { status: string }) {
  const tone: Tone =
    status === "approved" || status === "applied"
      ? "success"
      : status === "rejected"
        ? "danger"
        : status === "open"
          ? "info"
          : "neutral";
  const icon =
    tone === "success" ? <IconCheck size={11} /> : tone === "danger" ? <IconX size={11} /> : undefined;
  return (
    <Badge tone={tone} icon={icon}>
      {status}
    </Badge>
  );
}
