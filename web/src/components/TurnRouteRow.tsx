// The dispatch outcome under a person's own message (workspace model v3,
// 5.4): one quiet line when its turn doesn't run yet — queued for a host
// that is offline, the host offline or gone, or can't run and why — with
// "Run here this time" as the one visible action when this device may run
// it. Anything else ("Use Claude Code instead" for this one turn) is behind
// the row's ⋯ menu. Nothing runs anywhere else on its own.

import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { TurnRouteDto } from "@/bindings/TurnRouteDto";
import type { ReplyOutcomeDto } from "@/bindings/ReplyOutcomeDto";
import { runTurnHere } from "@/lib/ipc";
import { useRowMenu, type RowAction } from "@/components/RowMenu";
import { LinkButton } from "@/components/ui";
import { toast, errMsg } from "@/components/Toast";

export function TurnRouteRow({
  sessionId,
  messageId,
  route,
}: {
  sessionId: string;
  messageId: string;
  route: TurnRouteDto;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  // The claim this device took didn't settle (no relay round trip said the
  // host hadn't claimed the turn first): nothing ran. Asked here at once;
  // the backend's "unconfirmed" row asks the same after a refresh.
  const [unconfirmed, setUnconfirmed] = useState<boolean | null>(null);
  const asking = route.state === "unconfirmed" || unconfirmed !== null;
  // One run at a time from this row: "Run here this time" and the menu's
  // "Use Claude Code instead" are both off while one waits or runs.
  const busyRef = useRef(false);
  const run = async (useClaudeCode: boolean, runAnyway = false) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const outcome = await runTurnHere(sessionId, messageId, useClaudeCode, runAnyway);
      setUnconfirmed(outcome === "unconfirmed" ? useClaudeCode : null);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ["chat", sessionId] });
    }
  };
  const actions: RowAction[] =
    route.useClaudeCode && !asking
      ? [{ label: "Use Claude Code instead", title: "Runs this one turn on Claude Code on this device", disabled: busy, onSelect: () => void run(true) }]
      : [];
  const { rowProps, button, menu } = useRowMenu("Turn actions", actions);
  const dot = route.state === "queued" ? "var(--ligus-ink-soft)" : "var(--ligus-accent-warm, orange)";
  return (
    <div
      role="status"
      data-route-state={asking ? "unconfirmed" : route.state}
      data-route-reason={route.reason}
      className="group flex items-center justify-end gap-2 py-0.5 pr-1 text-xs text-ink-soft"
      {...rowProps}
    >
      <span aria-hidden style={{ color: dot }}>
        ●
      </span>
      {asking ? (
        <>
          <span className="min-w-0">Couldn&rsquo;t confirm the host isn&rsquo;t already running this.</span>
          <span aria-hidden>·</span>
          <LinkButton
            disabled={busy}
            onClick={() => void run(unconfirmed ?? false, true)}
            title="Runs it on this device anyway; if the host runs it too, only one answer is kept"
          >
            Run anyway
          </LinkButton>
        </>
      ) : (
        <>
          <span className="min-w-0">{route.text}</span>
          {route.runHere && (
            <>
              <span aria-hidden>·</span>
              <LinkButton disabled={busy} onClick={() => void run(false)} title="Runs this one turn on this device">
                Run here this time
              </LinkButton>
            </>
          )}
        </>
      )}
      {button}
      {menu}
    </div>
  );
}

/// How a finished reply ended, when it didn't post normally: one muted line
/// ("Canceled", "Failed"). A posted reply shows nothing extra; which model
/// answered rides the reply's own provenance.
/// "Ran unsandboxed on Ana's mbp": the host reports this reply's turn ran
/// without its sandbox (its person's switch). Self-reported by that host.
export function unsandboxedLine(outcome: ReplyOutcomeDto): string | null {
  if (!outcome.sandbox) return null;
  const how = outcome.sandbox === "data-dir-guard" ? "Ran unsandboxed (Ligus data guarded)" : "Ran unsandboxed";
  return outcome.host ? `${how} on ${outcome.host}` : how;
}

export function ReplyOutcomeLine({ outcome, interrupted }: { outcome: ReplyOutcomeDto | null | undefined; interrupted?: boolean }) {
  // A reply whose device went silent mid-stream for longer than a turn may
  // last: it stopped somewhere we can't see, so it isn't shown as live.
  if (interrupted) {
    return (
      <div role="note" data-outcome="interrupted" className="py-0.5 pl-11 text-xs text-ink-soft">
        Interrupted · nothing more came from the device that was writing it
      </div>
    );
  }
  if (!outcome) return null;
  const unsandboxed = unsandboxedLine(outcome);
  if (outcome.status === "ok") {
    return unsandboxed ? (
      <div role="note" data-outcome="unsandboxed" className="py-0.5 pl-11 text-xs text-ink-soft">
        {unsandboxed}
      </div>
    ) : null;
  }
  const label = outcome.status === "canceled" ? "Canceled" : "Failed";
  const where = [outcome.model, outcome.host].filter(Boolean).join(" on ");
  return (
    <div role="note" data-outcome={outcome.status} className="py-0.5 pl-11 text-xs text-ink-soft">
      {label}
      {where ? ` · ${where}` : ""}
      {unsandboxed ? ` · ${unsandboxed.charAt(0).toLowerCase()}${unsandboxed.slice(1)}` : ""}
    </div>
  );
}
