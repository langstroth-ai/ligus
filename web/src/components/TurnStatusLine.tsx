// The one turn status line: above the composer, one line per chat that says
// who is working, where and for how long, or that the agent waits for an
// answer, or that the turn was interrupted, with the single next action.
// Nothing when idle. It isn't a banner: it never takes the top of the window.
import { useEffect, useRef, useState } from "react";
import { LinkButton } from "@/components/ui";

export type TurnStatus =
  | { kind: "working"; handle: string; host: string | null }
  | { kind: "waiting"; handle: string }
  | { kind: "interrupted"; detail: string }
  | null;

/// Which line a chat shows. A question waiting on a person wins over
/// "working" (the turn is paused on it); an interruption shows only once
/// nothing runs.
export function turnStatus(s: {
  busy: boolean;
  waitingOnPerson: boolean;
  handle: string;
  host: string | null;
  interrupted: string | null;
}): TurnStatus {
  if (s.busy && s.waitingOnPerson) return { kind: "waiting", handle: s.handle };
  if (s.busy) return { kind: "working", handle: s.handle, host: s.host };
  if (s.interrupted) return { kind: "interrupted", detail: s.interrupted };
  return null;
}

/// "on home-server" or "on a worker" (how the composer names a host) to the
/// bare name the line uses.
export function hostName(where: string | null | undefined): string | null {
  if (!where) return null;
  return where.replace(/^on /, "");
}

/// 0:42, 12:03, 1:02:09.
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/// Scrolls the first open question card inside `container` into view and
/// marks it briefly. False when there's none to show.
export function revealAsk(container: HTMLElement | null): boolean {
  const card = container?.querySelector<HTMLElement>('[data-testid="ask-card"]');
  if (!card) return false;
  card.scrollIntoView({ block: "center", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  card.classList.remove("ligus-flash");
  void card.offsetWidth;
  card.classList.add("ligus-flash");
  card.querySelector<HTMLElement>("button, [tabindex]")?.focus({ preventScroll: true });
  return true;
}

export function TurnStatusLine({
  status,
  onStop,
  onAnswer,
  onRetry,
}: {
  status: TurnStatus;
  onStop: () => void;
  onAnswer: () => void;
  onRetry: () => void;
}) {
  // When this turn started working, for the timer. The line can't see the
  // turn's own start, so it counts from when it first saw it working.
  const since = useRef<number | null>(null);
  const working = status?.kind === "working" || status?.kind === "waiting";
  if (working && since.current === null) since.current = Date.now();
  if (!working) since.current = null;
  const [, tick] = useState(0);
  useEffect(() => {
    if (status?.kind !== "working") return;
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [status?.kind]);

  if (!status) return null;
  return (
    <div
      className="mb-2 flex min-h-[22px] items-center gap-2 px-1 text-[12.5px] text-ink-soft"
      data-testid="turn-status"
      data-state={status.kind}
    >
      {/* The live region carries the state words, not the ticking timer. */}
      <span
        aria-hidden
        className={`chat-dot ${status.kind === "working" ? "working" : status.kind === "waiting" ? "needsYou" : "failed"}`}
      />
      <span className="min-w-0 truncate" role="status" aria-live="polite">
        {status.kind === "working" && (
          <>
            <b className="font-semibold text-ink">@{status.handle}</b> is working{status.host ? ` on ${status.host}` : ""}
          </>
        )}
        {status.kind === "waiting" && (
          <>
            <b className="font-semibold text-ink">@{status.handle}</b> is waiting for your answer
          </>
        )}
        {status.kind === "interrupted" && <>Interrupted · {status.detail}</>}
      </span>
      {status.kind === "working" && since.current !== null && (
        <span className="shrink-0 tabular-nums" aria-label={`for ${elapsed(Date.now() - since.current)}`}>
          · {elapsed(Date.now() - since.current)}
        </span>
      )}
      <span className="ml-auto shrink-0">
        {status.kind === "working" && <LinkButton onClick={onStop}>Stop</LinkButton>}
        {status.kind === "waiting" && <LinkButton onClick={onAnswer}>Answer</LinkButton>}
        {status.kind === "interrupted" && <LinkButton onClick={onRetry}>Retry</LinkButton>}
      </span>
    </div>
  );
}
