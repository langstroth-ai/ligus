import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  chatWorkspaceRepo,
  createScratchRepo,
  getAppSettings,
  getGitStatus,
  listWorkspaceRepos,
  repinChatBase,
  setChatWorkspaceRepo,
  type ChatWorkspaceRepoDto,
  type PinnedElsewhere,
  type RuntimeSummaryDto,
} from "@/lib/ipc";
import { runtimeLabelWithModel, useChatModel } from "@/components/ModelPicker";
import { toast, errMsg } from "@/components/Toast";
import { REPOS_KEY } from "@/components/settings/RepositoriesSection";
import { KeepScratchDialog, ScratchNotice, ScratchTag, refreshScratch } from "@/components/ScratchRepo";
import { IconBranch, IconChevronDown } from "@/lib/icons";

/// The warning a chat shows when this device can't run a turn in its repo.
export function repoWarning(r: ChatWorkspaceRepoDto | null | undefined, hostLabel: string): string | null {
  if (!r) return null;
  if (r.removed) return `${r.name ?? "This repository"} was removed from this workspace.`;
  switch (r.here.state) {
    case "present":
      return null;
    case "cloning":
      return `${r.name} is still cloning on ${hostLabel}.`;
    default:
      return r.here.reason || `${r.name} isn't checked out on ${hostLabel}.`;
  }
}

/// The chat's repo chip: "WeFit · main" (or "No repository"), a picker of
/// the workspace's repos, and a warning when this device has no checkout of
/// the chat's repo. Hidden while the workspace has no repos and the chat
/// names none, unless this person can start a scratch repo (an Admin).
export function ChatRepoChip({ sessionId, variant = "chip" }: { sessionId: string; variant?: "chip" | "row" }) {
  const qc = useQueryClient();
  const repos = useQuery({ queryKey: REPOS_KEY, queryFn: listWorkspaceRepos });
  const mine = useQuery({ queryKey: ["chat-repo", sessionId], queryFn: () => chatWorkspaceRepo(sessionId) });
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [scratchErr, setScratchErr] = useState<string | null>(null);
  const [keeping, setKeeping] = useState(false);
  const live = (repos.data?.repos ?? []).filter((r) => !r.removed);
  const current = mine.data ?? null;
  if (!current && live.length === 0 && !repos.data?.canAdmin) return null;
  const hostLabel = repos.data?.hostLabel ?? "this device";
  const warning = repoWarning(current, hostLabel);
  const pick = async (repoId: string | null) => {
    setOpen(false);
    try {
      await setChatWorkspaceRepo(sessionId, repoId);
      await qc.invalidateQueries({ queryKey: ["chat-repo", sessionId] });
    } catch (e) {
      toast.error(`Couldn't change the chat's repository: ${errMsg(e)}`);
    }
  };
  const repin = async () => {
    setOpen(false);
    try {
      const to = await repinChatBase(sessionId);
      toast.info(`Moved this chat's base to ${to.slice(0, 12)}. Each host rebuilds the chat's branch there on its next turn.`);
      await qc.invalidateQueries({ queryKey: ["chat-repo", sessionId] });
    } catch (e) {
      toast.error(`Couldn't move the chat's base: ${errMsg(e)}`);
    }
  };
  const newScratch = async () => {
    setScratchErr(null);
    setCreating(true);
    try {
      await createScratchRepo(sessionId);
      setOpen(false);
      refreshScratch(qc);
    } catch (e) {
      setOpen(false);
      setScratchErr(`Couldn't make a scratch repo: ${errMsg(e)}`);
    } finally {
      setCreating(false);
    }
  };
  const scratchInfo = current && !current.removed ? (current.scratchInfo ?? null) : null;
  const label = current ? `${current.name ?? "Unknown repository"}${current.baseBranch ? ` · ${current.baseBranch}` : ""}` : "No repository";
  const row = variant === "row";
  return (
    <div
      className={row ? "relative flex flex-col" : "relative flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-xs"}
      style={row ? undefined : { borderColor: "var(--ligus-line)" }}
    >
      {row ? (
        // The context card's first row, styled like Changes and Context.
        <button type="button" aria-label="Chat repository" className="ctx-row w-full" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <IconBranch size={13} />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {current?.scratch && !current.removed && <ScratchTag />}
          {warning && <span aria-hidden style={{ color: "var(--ligus-accent-warm, orange)" }}>●</span>}
          <IconChevronDown size={12} />
        </button>
      ) : (
        <button
          type="button"
          aria-label="Chat repository"
          className="flex items-center gap-1 rounded-full border px-2 py-0.5"
          style={{ borderColor: "var(--ligus-line)" }}
          onClick={() => setOpen((o) => !o)}
        >
          {warning && <span aria-hidden style={{ color: "var(--ligus-accent-warm, orange)" }}>●</span>}
          {label}
          {current?.scratch && !current.removed && <ScratchTag />}
        </button>
      )}
      {warning && <span className={row ? "ctx-note" : "text-ink-soft"}>{warning}</span>}
      {scratchInfo && <ScratchNotice entry={scratchInfo} onKeep={() => setKeeping(true)} />}
      {scratchErr && (
        <span role="alert" className="inline-flex items-center gap-1.5 text-ink-soft">
          {scratchErr}
          <button type="button" className="underline" onClick={() => setScratchErr(null)}>
            Dismiss
          </button>
        </span>
      )}
      {keeping && scratchInfo && <KeepScratchDialog entry={scratchInfo} onClose={() => setKeeping(false)} />}
      {open && (
        <div
          role="menu"
          className="absolute left-3 top-8 z-20 min-w-56 rounded-xl border p-1 shadow"
          style={{ borderColor: "var(--ligus-line)", background: "var(--ligus-panel)" }}
        >
          <button
            role="menuitem"
            type="button"
            className="mb-1 block w-full rounded-lg border-b px-2 py-1 text-left hover:bg-black/5 disabled:opacity-50"
            style={{ borderColor: "var(--ligus-line)" }}
            disabled={creating}
            data-tip="An empty repository on this device for this chat; removed after a while without activity unless you keep it"
            onClick={() => void newScratch()}
          >
            {creating ? "Making a scratch repo…" : "New scratch repo"}
          </button>
          {live.map((r) => (
            <button key={r.id} role="menuitem" type="button" className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left hover:bg-black/5" onClick={() => void pick(r.id)}>
              <span>{r.name}</span>
              {r.scratch ? <ScratchTag /> : <span className="truncate text-ink-soft">{r.canonical}</span>}
            </button>
          ))}
          <button role="menuitem" type="button" className="block w-full rounded-lg px-2 py-1 text-left hover:bg-black/5" onClick={() => void pick(null)}>
            No repository
          </button>
          {scratchInfo?.state === "live" && (
            <button
              role="menuitem"
              type="button"
              className="mt-1 block w-full rounded-lg border-t px-2 py-1 text-left hover:bg-black/5"
              style={{ borderColor: "var(--ligus-line)" }}
              onClick={() => {
                setOpen(false);
                setKeeping(true);
              }}
            >
              Keep it as a repo…
            </button>
          )}
          {current?.canRepin && !current.removed && (
            <button
              role="menuitem"
              type="button"
              className="mt-1 block w-full rounded-lg border-t px-2 py-1 text-left hover:bg-black/5"
              style={{ borderColor: "var(--ligus-line)" }}
              data-tip={current.baseCommit ? `Pinned at ${current.baseCommit.slice(0, 12)}` : undefined}
              onClick={() => void repin()}
            >
              Move the base to the latest {current.baseBranch || "default branch"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/// The pinned agent a draft addressed to `routeHandle` goes to, when its
/// host says it has no checkout of the chat's repo; else null.
export function pinnedWarning(r: ChatWorkspaceRepoDto | null | undefined, routeHandle: string): PinnedElsewhere | null {
  if (!r || r.removed || !routeHandle) return null;
  const h = routeHandle.toLowerCase();
  return (r.pinnedElsewhere ?? []).find((p) => p.agentName.toLowerCase() === h) ?? null;
}

/// The composer's warning (repos-and-checkouts 6.1, 6.3): "ScoutBee runs on
/// mac-test, which has no WeFit. Clone there · Run here this time". Asking
/// another host to clone is done from the phone connected to it (review Q9),
/// so "Clone there" says how; "Run here this time" sends the next message's
/// turn to this device instead, once.
export function PinnedHostWarning({
  sessionId,
  routeHandle,
  runHere,
  onRunHere,
}: {
  sessionId: string;
  routeHandle: string;
  runHere: boolean;
  /// The agent whose turn runs here (its id), or `null` to undo.
  onRunHere: (agentId: string | null) => void;
}) {
  const mine = useQuery({ queryKey: ["chat-repo", sessionId], queryFn: () => chatWorkspaceRepo(sessionId) });
  const [howTo, setHowTo] = useState(false);
  const r = mine.data ?? null;
  const p = pinnedWarning(r, routeHandle);
  if (!p || !r) return null;
  const repo = r.name ?? "this repository";
  if (runHere) {
    return (
      <div role="status" className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <span>
          {p.agentName} runs here this time, in this device&rsquo;s {repo}.
        </span>
        <button type="button" className="underline" onClick={() => onRunHere(null)}>
          Undo
        </button>
      </div>
    );
  }
  return (
    <div role="alert" className="mb-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span aria-hidden style={{ color: "var(--ligus-accent-warm, orange)" }}>
          ●
        </span>
        <span>
          {p.agentName} runs on {p.hostLabel}, which has no {repo}.
        </span>
        <button type="button" className="underline" aria-expanded={howTo} onClick={() => setHowTo((o) => !o)}>
          Clone there
        </button>
        <span aria-hidden>·</span>
        <button
          type="button"
          className="underline disabled:no-underline disabled:opacity-50"
          disabled={!p.canRunHere}
          data-tip={p.canRunHere ? undefined : `This device needs ${repo} checked out and ${p.agentName}'s runtime, and ${p.agentName} must be yours`}
          onClick={() => onRunHere(p.agentId)}
        >
          Run here this time
        </button>
      </div>
      {howTo && (
        <div className="mt-1 text-ink-soft">
          Clone it on {p.hostLabel} from the Ligus phone app connected to it (Repositories, then Clone here). This
          desktop doesn&rsquo;t ask other hosts to clone.
        </div>
      )}
    </div>
  );
}

/// A chat worktree branch ("ligus/chat/<uuid>") shortened to "chat/7f3a1c2e";
/// any other branch name is kept as is.
export function shortBranch(branch: string): string {
  const m = branch.match(/(?:^|\/)chat\/([0-9a-f]{8})[0-9a-f-]{28}$/i);
  return m ? `chat/${m[1]}` : branch;
}

/// The pieces of the "runs on" line, in reading order: host, runtime, branch.
/// Missing pieces are left out rather than guessed.
export function runsOnParts(p: { host: string; runtime: string | null; branch: string | null }): string[] {
  const parts = [`Runs on ${p.host.trim() || "this device"}`];
  if (p.runtime?.trim()) parts.push(p.runtime.trim());
  if (p.branch?.trim()) parts.push(shortBranch(p.branch.trim()));
  return parts;
}

/// One quiet line under the chat title: where this chat's turns run (this
/// device), with which runtime, on which branch (the chat's own worktree
/// branch when it has one).
export function ChatRunsOn({
  sessionId,
  runtime: runtimeText,
  runtimeDto,
  hideBranch = false,
}: {
  sessionId: string;
  runtime: string | null;
  /// The branch is shown elsewhere (the context card's own row).
  hideBranch?: boolean;
  /// The chat's runtime: its label then shows this device's model choice.
  runtimeDto?: RuntimeSummaryDto | null;
}) {
  const settings = useQuery({ queryKey: ["settings"], queryFn: getAppSettings });
  const chatModel = useChatModel(sessionId);
  const runtime = runtimeDto ? runtimeLabelWithModel(runtimeDto, chatModel.data?.choices?.[runtimeDto.id]) : runtimeText;
  // The backend points git at the open chat's worktree; keying on that root
  // refetches once the switch lands instead of showing the last chat's branch.
  const root = settings.data?.workspaceRoot ?? "";
  const git = useQuery({
    queryKey: ["git-status", "chat", sessionId, root],
    queryFn: getGitStatus,
    enabled: root.trim().length > 0,
    staleTime: 15_000,
  });
  const branch = hideBranch ? null : git.data?.branch ?? null;
  const parts = runsOnParts({ host: settings.data?.deviceName ?? "", runtime, branch });
  return (
    <div
      data-testid="chat-runs-on"
      className="flex min-w-0 items-center gap-1.5 truncate text-[11px] leading-4"
      style={{ color: "var(--ligus-ink-soft)" }}
      data-tip={branch && branch !== shortBranch(branch) ? `Branch ${branch}` : undefined}
    >
      {parts.map((p, i) => (
        <span key={i} className={i === 0 ? "shrink-0" : "min-w-0 truncate"}>
          {i > 0 && (
            <span aria-hidden className="mr-1.5 text-ink-soft">
              ·
            </span>
          )}
          {i === parts.length - 1 && branch && parts.length > 1 ? (
            <>
              <span aria-hidden className="mr-0.5">⎇</span>
              <span className="sr-only">branch </span>
              {p}
            </>
          ) : (
            p
          )}
        </span>
      ))}
    </div>
  );
}
