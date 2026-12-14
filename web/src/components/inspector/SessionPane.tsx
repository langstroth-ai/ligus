// Session: this chat. What is running here now (the turn, work waiting for
// its host, this chat's workflow runs), how full the context is (the meter,
// its breakdown on demand), and the workspace memory agents read.
import { useState } from "react";
import { useChat, useContextTelemetry, useQueuedWork, useWorkflowRuns } from "@/lib/queries";
import type { ChatMessageDto, WorkflowRunDto } from "@/lib/ipc";
import { PANE_DOCS } from "@/lib/docs";
import { relTime } from "@/lib/time";
import { PRIMARY_HANDLE, PRIMARY_NAME } from "@/lib/agent";
import { useLiveTurns } from "@/state/liveTurns";
import { EmptyHint, LinkButton, ListRow, RowList, Section } from "@/components/ui";
import { IconStateQueued, IconStateWorking } from "@/lib/icons";
import { MemorySection } from "@/components/MemoryPane";
import { WorkflowRunRows, runIsLive } from "@/components/WorkflowsPane";
import type { UtilityPane } from "@/lib/panes";
import { RailFrame } from "./RailFrame";
import { Disclosure } from "./Disclosure";
import { fmtTokens } from "./agentRows";

export function SessionPane({
  sessionId,
  activeRuntimeId,
  onOpenPane,
}: {
  sessionId: string;
  activeRuntimeId: string;
  onOpenPane?: (pane: UtilityPane) => void;
}) {
  return (
    <RailFrame
      title="Session"
      about="This chat: where its work stands, how full the agent's context is, and the notes agents read."
      docs={PANE_DOCS.session}
    >
      <TaskSection sessionId={sessionId} />
      <ContextSection sessionId={sessionId} activeRuntimeId={activeRuntimeId} onOpenPane={onOpenPane} />
      <MemorySection sessionId={sessionId} />
    </RailFrame>
  );
}

/// The reply streaming in this chat right now, if any: the newest message
/// still streaming.
export function streamingReply(messages: readonly ChatMessageDto[]): ChatMessageDto | undefined {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].isStreaming) return messages[i];
  return undefined;
}

/// A reply's author as a handle: the default agent's replies are authored
/// "Ligus" and answer to @ligus.
function handleOf(author: string): string {
  if (!author || author === PRIMARY_NAME) return PRIMARY_HANDLE;
  return author;
}

/// Session > Task: the running turn, mentions waiting for their host, and
/// this chat's workflow runs (live ones listed, finished ones behind a line).
function TaskSection({ sessionId }: { sessionId: string }) {
  // All three read caches other views already keep warm (the transcript,
  // the status bar's queue, the run events), so opening the pane adds no
  // polling.
  const chat = useChat(sessionId, { enabled: Boolean(sessionId) });
  const live = useLiveTurns().get(sessionId);
  const queued = useQueuedWork();
  const runs = useWorkflowRuns(sessionId, { enabled: Boolean(sessionId) });
  const [showPast, setShowPast] = useState(false);

  const reply = streamingReply(chat.data?.messages ?? []);
  const working = Boolean(reply) || Boolean(live?.live);
  const waiting = (queued.data ?? []).filter((q) => q.sessionId === sessionId);
  const allRuns: WorkflowRunDto[] = runs.data ?? [];
  const liveRuns = allRuns.filter(runIsLive);
  const pastRuns = allRuns.filter((r) => !runIsLive(r));
  const nothing = !working && waiting.length === 0 && liveRuns.length === 0;

  return (
    <Section title="Task" id="session-task">
      {(working || waiting.length > 0) && (
        <RowList label="This chat's turns">
          {working && (
            <ListRow
              leading={<IconStateWorking size={13} />}
              title={reply ? `@${handleOf(reply.author)} is working` : "An agent is working"}
              meta={[reply?.runtimeLabel, reply ? `started ${relTime(reply.createdAt) || "now"}` : null].filter(Boolean).join(" · ")}
            />
          )}
          {waiting.map((w) => (
            <ListRow
              key={w.agentId}
              leading={<IconStateQueued size={13} />}
              title={`@${w.agentName} waits`}
              meta={w.refusal ? `${w.hostLabel || "its host"} won't run it` : w.hostLabel ? `for ${w.hostLabel}` : "for its host"}
              tip={w.refusal ?? undefined}
            />
          ))}
        </RowList>
      )}
      <WorkflowRunRows sessionId={sessionId} runs={liveRuns} />
      {nothing && <EmptyHint text="Nothing running in this chat" />}
      {pastRuns.length > 0 && (
        <Disclosure
          label={`${pastRuns.length} past workflow run${pastRuns.length === 1 ? "" : "s"}`}
          open={showPast}
          onToggle={() => setShowPast((v) => !v)}
          testId="past-runs"
        >
          <WorkflowRunRows sessionId={sessionId} runs={pastRuns} />
        </Disclosure>
      )}
    </Section>
  );
}

/// The context budget in numbers: what's planned into the prompt, as a share
/// of the window.
export function contextBudget(d: { systemPromptTokens: number; keptTokens: number; contextWindowTokens: number }) {
  const inPrompt = d.systemPromptTokens + d.keptTokens;
  const pct = Math.min(100, Math.round((inPrompt / Math.max(1, d.contextWindowTokens)) * 100));
  return { inPrompt, pct };
}

/// Session > Context: one meter and two numbers; the breakdown, the
/// compaction state and the counts are one click away.
function ContextSection({
  sessionId,
  activeRuntimeId,
  onOpenPane,
}: {
  sessionId: string;
  activeRuntimeId: string;
  onOpenPane?: (pane: UtilityPane) => void;
}) {
  // The same query the chat header's context pill reads; App refreshes it
  // when a turn lands.
  const telemetry = useContextTelemetry(sessionId, activeRuntimeId, { enabled: Boolean(sessionId) });
  const [open, setOpen] = useState(false);
  const data = telemetry.data;

  if (telemetry.isError) {
    return (
      <Section title="Context">
        <EmptyHint text="Context unavailable right now" />
      </Section>
    );
  }
  const { inPrompt, pct } = data ? contextBudget(data) : { inPrompt: 0, pct: 0 };
  const color = pct >= 90 ? "var(--ligus-danger)" : pct >= 70 ? "var(--ligus-accent-warm)" : "var(--ligus-accent-cool)";
  const ink = pct >= 90 ? "var(--ligus-danger-ink)" : pct >= 70 ? "var(--ligus-warm-ink)" : "var(--ligus-ink-soft)";
  const compacting = (data?.overflowMessageCount ?? 0) > 0;
  const summaryLabel =
    data?.summaryStrategy === "cached"
      ? "Using cached summary"
      : data?.summaryStrategy === "incremental"
        ? "Refreshing summary incrementally"
        : data?.summaryStrategy === "fresh"
          ? "Creating fresh summary"
          : "No compaction active";

  return (
    <Section
      title="Context"
      id="session-context"
      help="pane.context"
      info="How much of the model's context window this chat's next prompt uses. Older messages are condensed when it fills."
      action={
        data ? (
          <span className="text-[11.5px] font-medium" style={{ color: ink }}>
            {pct}%
          </span>
        ) : undefined
      }
    >
      <div
        className="h-1.5 overflow-hidden rounded-full"
        style={{ background: "var(--ligus-mist)" }}
        role="meter"
        aria-label="Context used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={data ? `${pct}% of the context window` : "Loading"}
      >
        <div className="h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${pct}%`, background: color }} />
      </div>
      <div className="flex justify-between text-[11.5px] text-ink-soft">
        <span>{data ? `${fmtTokens(inPrompt)} in prompt` : "Loading…"}</span>
        <span>{data ? `${fmtTokens(data.contextWindowTokens)} window` : ""}</span>
      </div>
      {compacting && data && (
        <div className="text-[11.5px]" style={{ color: "var(--ligus-warm-ink)" }} data-testid="context-compaction">
          {data.overflowMessageCount} earlier messages are condensed to fit. {summaryLabel}.
        </div>
      )}
      {pct >= 70 && (
        <div className="flex flex-wrap items-center gap-x-1.5 text-[11.5px]" style={{ color: ink }} data-testid="context-full">
          <span>Context is getting full. Remove unused skills or vaults.</span>
          {onOpenPane && <LinkButton onClick={() => onOpenPane("tools")}>Skills and vaults</LinkButton>}
        </div>
      )}
      {data && (
        <Disclosure label="Breakdown" open={open} onToggle={() => setOpen((v) => !v)} testId="context-breakdown">
          <div className="grid grid-cols-2 gap-1.5 px-1 text-[11.5px] text-ink-soft">
            <span>System {fmtTokens(data.systemPromptTokens)}</span>
            <span className="text-right">History budget {fmtTokens(data.historyBudgetTokens)}</span>
            <span>Reserved output {fmtTokens(data.reservedOutputTokens)}</span>
            <span className="text-right">Summary reserve {fmtTokens(data.summaryReserveTokens)}</span>
            <span>{compacting ? `${data.overflowMessageCount} condensed` : summaryLabel}</span>
            <span className="text-right">
              {data.messageCount} messages · {data.skillCount} skills · {data.vaultCount} vaults
            </span>
          </div>
        </Disclosure>
      )}
    </Section>
  );
}
