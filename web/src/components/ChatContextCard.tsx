import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getAppSettings, getChat, getGitStatus, listAsks, presenceList, syncStatus } from "@/lib/ipc";
import { deriveParticipants, participantGroups, participantStateLabel, participantsSummary, type Participant } from "@/lib/participants";
import { Avatar } from "@/components/Avatar";
import { ChatRepoChip } from "@/components/ChatRepoChip";
import { IconBranch, IconChevronDown, IconChevronRight, IconDiffFile, IconGauge, IconX } from "@/lib/icons";
import { transcriptTurn, turnScrollBehavior } from "@/lib/nav";

/// A quiet column beside the chat: where its work lives (branch, changes,
/// context), what waits on you in it, and who is in it. Every number is one
/// the chat already has; the queries share their keys with ChatView, so
/// nothing is fetched twice.
export function ChatContextCard({
  sessionId,
  contextPct,
  onOpenDiff,
  onOpenContext,
}: {
  sessionId: string;
  contextPct: number | null;
  onOpenDiff: () => void;
  onOpenContext: () => void;
}) {
  const settings = useQuery({ queryKey: ["settings"], queryFn: getAppSettings });
  const chat = useQuery({ queryKey: ["chat", sessionId], queryFn: () => getChat(sessionId) });
  const asks = useQuery({ queryKey: ["asks", sessionId], queryFn: () => listAsks(sessionId), refetchInterval: 4000 });
  const sync = useQuery({ queryKey: ["sync-status"], queryFn: syncStatus });
  const relay = Boolean(sync.data?.relayConfigured);
  const presence = useQuery({
    queryKey: ["presence", sessionId],
    queryFn: presenceList,
    enabled: relay,
    refetchInterval: relay ? 3000 : false,
  });
  const root = settings.data?.workspaceRoot ?? "";
  const git = useQuery({
    queryKey: ["git-status", "chat", sessionId, root],
    queryFn: getGitStatus,
    enabled: root.trim().length > 0,
    staleTime: 15_000,
  });

  const waiting = (asks.data ?? []).filter((a) => a.open && a.eligible);
  const selfName = settings.data?.displayName?.trim() || "You";
  const people = useMemo(
    () =>
      deriveParticipants({
        sessionId,
        messages: chat.data?.messages ?? [],
        presence: presence.data ?? [],
        selfName,
        waitingOn: waiting.map((a) => a.agentName),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sessionId, chat.data, presence.data, selfName, waiting.map((a) => a.askId).join()],
  );
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);

  const branch = git.data?.branch ?? null;
  const dirty = git.data?.dirtyCount ?? 0;

  const scrollToAsk = (askId: string) => {
    const sel = `[data-ask-id="${CSS.escape(askId)}"]`;
    // A long transcript renders only turns near its view: bring the asking
    // turn in first when its card isn't rendered.
    if (!document.querySelector(sel)) {
      const turnId = waiting.find((a) => a.askId === askId)?.turnId;
      if (turnId) transcriptTurn(turnId);
    }
    const card = document.querySelector(sel);
    card?.scrollIntoView({ behavior: turnScrollBehavior(card), block: "center" });
  };
  const summary = participantsSummary(people);
  const groups = participantGroups(people);
  const askFor = (name: string) => waiting.find((a) => a.agentName.replace(/^@/, "").toLowerCase() === name.replace(/^@/, "").toLowerCase());

  return (
    <aside aria-label="Chat context" className="ctx-col" data-testid="chat-context-card">
      <div className="ctx-card">
        <ChatRepoChip sessionId={sessionId} variant="row" />
        {branch && (
          <div className="ctx-row ctx-branch" data-tip={`Branch ${branch}`}>
            <IconBranch size={13} />
            <span className="truncate">{branch}</span>
          </div>
        )}
        {root && (
          <button className="ctx-row" onClick={onOpenDiff}>
            <IconDiffFile size={13} />
            <span className="flex-1">Changes</span>
            <span className="ctx-val">{dirty === 0 ? "none" : dirty === 1 ? "1 file" : `${dirty} files`}</span>
          </button>
        )}
        {contextPct !== null && (
          <button className="ctx-row" onClick={onOpenContext} data-tip="Share of the model's context window in use">
            <IconGauge size={13} />
            <span className="flex-1">Context</span>
            <span className="ctx-val" style={contextPct >= 80 ? { color: "var(--ligus-warn-ink)" } : undefined}>
              {contextPct}%
            </span>
          </button>
        )}

        {waiting.map((a) => (
          <button key={a.askId} className="ctx-row ctx-wait" onClick={() => scrollToAsk(a.askId)}>
            <Avatar name={a.agentName} kind="agent" size={18} />
            <span className="min-w-0 flex-1 truncate">@{a.agentName.replace(/^@/, "")} is waiting on you</span>
            <IconChevronRight size={12} />
          </button>
        ))}

        {people.length > 0 && (
          <>
            <div className="ctx-rule" />
            <button
              ref={anchor}
              className="ctx-row"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
              data-testid="in-this-chat"
            >
              <span className="ctx-dots" aria-hidden>
                {people.slice(0, 3).map((p) => (
                  <span key={`${p.kind}:${p.name}`} className={`ctx-dot ${p.state}`} />
                ))}
              </span>
              <span className="flex-1">In this chat</span>
              <span className="ctx-val">{people.length}</span>
              {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
            </button>
          </>
        )}
      </div>

      {open && (
        <div role="dialog" aria-label="In this chat" className="ctx-card ctx-people">
          <div className="ctx-people-h">
            <span>{summary.heading}</span>
            <button aria-label="Close" onClick={() => setOpen(false)}>
              <IconX size={12} />
            </button>
          </div>
          {summary.line && <div className="ctx-people-sub">{summary.line}</div>}
          {groups.map((g) => (
            <div key={g.label} className="ctx-group">
              <div className="ctx-group-h">{g.label}</div>
              {g.people.map((p) => {
                const ask = p.state === "waiting" ? askFor(p.name) : undefined;
                return (
                  <PersonRow
                    key={`${p.kind}:${p.name}`}
                    p={p}
                    self={p.state === "you"}
                    onApprove={ask ? () => scrollToAsk(ask.askId) : undefined}
                  />
                );
              })}
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}

function PersonRow({ p, self, onApprove }: { p: Participant; self: boolean; onApprove?: () => void }) {
  const label = participantStateLabel(p);
  return (
    <div className={`ctx-person${onApprove ? " waiting" : ""}`}>
      <span className="ctx-av">
        <Avatar name={p.name} kind={p.kind === "agent" ? "agent" : "human"} size={22} />
        <span className={`ctx-dot ${p.state}`} aria-hidden />
      </span>
      <span className="min-w-0 flex-1 truncate">
        <b>{p.kind === "agent" ? `@${p.name.replace(/^@/, "")}` : p.name}</b>
        {p.runtime && <span className="ctx-soft"> {p.runtime}</span>}
        {self && <span className="ctx-soft"> you</span>}
      </span>
      {onApprove ? (
        <button className="ctx-approve" onClick={onApprove}>
          answer ›
        </button>
      ) : (
        <span className={`ctx-state ${p.state}`}>{label}</span>
      )}
    </div>
  );
}
