// Live-stream accumulation for chat bubbles: messageId → text so far.
// A Map rather than a single slot because workflow fan-out runs several
// assistant turns concurrently and their deltas interleave.

export function applyStreamDelta(
  prev: Map<string, string>,
  messageId: string,
  text: string,
): Map<string, string> {
  const next = new Map(prev);
  next.set(messageId, (prev.get(messageId) ?? "") + text);
  return next;
}

/// Append a batch of deltas (messageId → text, in arrival order per message).
export function applyStreamDeltas(prev: Map<string, string>, batch: Map<string, string>): Map<string, string> {
  if (batch.size === 0) return prev;
  const next = new Map(prev);
  for (const [id, text] of batch) next.set(id, (prev.get(id) ?? "") + text);
  return next;
}

/// Coalesces stream deltas so the transcript updates at most once per frame,
/// however fast tokens arrive. `push` queues text; the queued batch is handed to
/// `apply` on the next animation frame, or at once by `flush` (before a
/// terminal event, so the last tokens are in place when the turn retires).
/// `clear` drops anything queued (a session switch, a stop).
export interface DeltaBatcher {
  push(messageId: string, text: string): void;
  flush(): void;
  /// Drop what is queued. Returns the ids it held, so a caller retiring the
  /// live turns (Stop) can retire one whose first text hadn't landed yet.
  clear(): string[];
}

export function createDeltaBatcher(
  apply: (batch: Map<string, string>) => void,
  opts: { raf?: (cb: () => void) => number; cancelRaf?: (handle: number) => void } = {},
): DeltaBatcher {
  const raf =
    opts.raf ??
    (typeof requestAnimationFrame === "function"
      ? (cb: () => void) => requestAnimationFrame(cb)
      : (cb: () => void) => setTimeout(cb, 16) as unknown as number);
  const cancelRaf =
    opts.cancelRaf ??
    (typeof cancelAnimationFrame === "function"
      ? (h: number) => cancelAnimationFrame(h)
      : (h: number) => clearTimeout(h as unknown as ReturnType<typeof setTimeout>));
  let pending = new Map<string, string>();
  let handle: number | null = null;
  const run = () => {
    handle = null;
    if (pending.size === 0) return;
    const batch = pending;
    pending = new Map();
    apply(batch);
  };
  return {
    push(messageId, text) {
      pending.set(messageId, (pending.get(messageId) ?? "") + text);
      if (handle === null) handle = raf(run);
    },
    flush() {
      if (handle !== null) cancelRaf(handle);
      run();
    },
    clear() {
      if (handle !== null) cancelRaf(handle);
      handle = null;
      const ids = [...pending.keys()];
      pending = new Map();
      return ids;
    },
  };
}

export function retireStream(prev: Map<string, string>, messageId: string): Map<string, string> {
  const next = new Map(prev);
  next.delete(messageId);
  return next;
}

export interface TerminalResult {
  streams: Map<string, string>;
  retired: Set<string>;
  /** The message was already retired — caller should no-op (duplicate terminal). */
  duplicate: boolean;
  /** No live streams remain — caller clears the shared sending/optimistic state. */
  cleared: boolean;
}

/// Handle a terminal (completed/error) stream event idempotently — the contract
/// behind the chat's "thinking" lifecycle:
///   - a DUPLICATE terminal for an already-retired message is a no-op, so it can't
///     collapse a sibling turn's state (P2-11);
///   - otherwise retire the message's live stream and report whether the LAST one
///     is now gone, i.e. whether the shared sending/optimistic state should clear
///     (a sibling parallel workflow stage may still be live → keep "thinking").
/// A completion with no prior delta (message never in `streams`) still clears when
/// it's the only in-flight turn — the zero-delta path.
export function handleTerminal(
  streams: Map<string, string>,
  retired: Set<string>,
  messageId: string,
): TerminalResult {
  if (retired.has(messageId)) {
    return { streams, retired, duplicate: true, cleared: false };
  }
  const nextRetired = new Set(retired);
  nextRetired.add(messageId);
  const nextStreams = retireStream(streams, messageId);
  return { streams: nextStreams, retired: nextRetired, duplicate: false, cleared: nextStreams.size === 0 };
}

/** A transcript message, as far as `turnSince` reads it. */
export interface TurnMessage {
  id: string;
  role: string;
  author?: string;
  body: string;
  isStreaming: boolean;
  /** The message a reply answers (absent from older hosts' DTOs). */
  replyToId?: string | null;
}

/** The turn this composer started: what was sent, by whom, and the
 *  transcript's message ids just before. */
export interface SentTurn {
  body: string;
  author?: string;
  before: ReadonlySet<string>;
}

export interface TurnProgress {
  /** The sent message, once it has landed in the transcript. */
  echoId: string | null;
  /** A reply to it is still streaming. */
  streaming: boolean;
  /** A reply to it has finished (or a note ended it). */
  replyDelivered: boolean;
  /** Who is answering it, while a reply streams. */
  responder: string | null;
}

const NONE: TurnProgress = { echoId: null, streaming: false, replyDelivered: false, responder: null };

/// Where the turn started by `sent` stands. Only messages that weren't in the
/// transcript before the send count, and a reply counts only when it answers
/// the sent message (`replyToId`): an older reply left streaming (drawn last),
/// a teammate's turn, or another agent finishing says nothing about this one.
/// Without `replyToId` (an older DTO) any new reply counts, as before.
export function turnSince(messages: readonly TurnMessage[], sent: SentTurn | null): TurnProgress {
  if (!sent) return NONE;
  const fresh = messages.filter((m) => !sent.before.has(m.id));
  const body = sent.body.trim();
  const echo = fresh.find((m) => m.role === "user" && m.body.trim() === body && (sent.author == null || m.author == null || m.author === sent.author));
  const linked = fresh.some((m) => m.replyToId !== undefined);
  const replies = fresh.filter((m) =>
    m.role !== "user" && (linked ? echo != null && m.replyToId === echo.id : m.role === "assistant" || m.role === "agent"),
  );
  const live = replies.find((m) => m.isStreaming);
  return {
    echoId: echo?.id ?? null,
    streaming: live != null,
    replyDelivered: replies.some((m) => !m.isStreaming),
    responder: live?.author ?? null,
  };
}
