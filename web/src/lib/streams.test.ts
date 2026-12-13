import { describe, it, expect } from "vitest";
import { applyStreamDelta, applyStreamDeltas, createDeltaBatcher, retireStream, handleTerminal, turnSince } from "./streams";

describe("stream accumulation", () => {
  it("accumulates interleaved deltas per message id independently", () => {
    let m = new Map<string, string>();
    m = applyStreamDelta(m, "a", "Hello");
    m = applyStreamDelta(m, "b", "Bonjour");
    m = applyStreamDelta(m, "a", " world");
    m = applyStreamDelta(m, "b", " le monde");
    expect(m.get("a")).toBe("Hello world");
    expect(m.get("b")).toBe("Bonjour le monde");
  });

  it("retiring one stream leaves the others in flight", () => {
    let m = new Map<string, string>();
    m = applyStreamDelta(m, "a", "one");
    m = applyStreamDelta(m, "b", "two");
    m = retireStream(m, "a");
    expect(m.has("a")).toBe(false);
    expect(m.get("b")).toBe("two");
    expect(m.size).toBe(1);
  });

  it("does not mutate the previous map (safe for React state updaters)", () => {
    const first = applyStreamDelta(new Map(), "a", "x");
    const second = applyStreamDelta(first, "a", "y");
    expect(first.get("a")).toBe("x");
    expect(second.get("a")).toBe("xy");
  });
});

describe("terminal handling (the 'thinking' lifecycle contract — P2-10/P2-11)", () => {
  it("retiring the last live stream signals clear (single turn)", () => {
    const streams = applyStreamDelta(new Map(), "a", "hi");
    const r = handleTerminal(streams, new Set(), "a");
    expect(r.duplicate).toBe(false);
    expect(r.cleared).toBe(true);
    expect(r.streams.has("a")).toBe(false);
    expect(r.retired.has("a")).toBe(true);
  });

  it("a sibling still in flight does NOT clear (fan-out)", () => {
    let streams = applyStreamDelta(new Map(), "a", "one");
    streams = applyStreamDelta(streams, "b", "two");
    const r = handleTerminal(streams, new Set(), "a");
    expect(r.cleared).toBe(false); // b is still streaming
    expect(r.streams.has("b")).toBe(true);
  });

  it("a zero-delta completion (message never streamed) still clears when it's the only turn", () => {
    const r = handleTerminal(new Map(), new Set(), "a");
    expect(r.duplicate).toBe(false);
    expect(r.cleared).toBe(true);
  });

  it("a DUPLICATE terminal is a no-op — can't collapse a sibling's state", () => {
    // 'a' already retired; 'b' is now the live turn.
    const streams = applyStreamDelta(new Map(), "b", "live");
    const dup = handleTerminal(streams, new Set(["a"]), "a");
    expect(dup.duplicate).toBe(true);
    expect(dup.cleared).toBe(false); // must NOT clear while b is in flight
    expect(dup.streams.has("b")).toBe(true);
  });

  it("does not mutate the input streams/retired sets", () => {
    const streams = applyStreamDelta(new Map(), "a", "x");
    const retired = new Set<string>();
    handleTerminal(streams, retired, "a");
    expect(streams.has("a")).toBe(true);
    expect(retired.size).toBe(0);
  });
});

describe("turnSince", () => {
  type M = { id: string; role: string; body: string; isStreaming: boolean; author?: string; replyToId?: string | null };
  const msg = (id: string, role: string, body: string, extra: Partial<M> = {}): M => ({ id, role, body, isStreaming: false, ...extra });
  // An older reply left streaming is drawn last, after the new message.
  const stale = msg("old-reply", "assistant", "", { isStreaming: true, replyToId: "u-old" });
  const before = new Set(["u0", "old-reply"]);
  const sent = (body: string, b: ReadonlySet<string> = before) => ({ body, author: "Ana", before: b });

  it("is idle with no turn of ours", () => {
    expect(turnSince([stale], null)).toEqual({ echoId: null, streaming: false, replyDelivered: false, responder: null });
  });

  it("finds the echo even when a stale streaming reply is drawn after it", () => {
    const t = turnSince([msg("u0", "user", "earlier"), msg("u1", "user", "find the version ", { author: "Ana", replyToId: null }), stale], sent("find the version"));
    expect(t.echoId).toBe("u1");
    expect(t.streaming).toBe(false);
    expect(t.replyDelivered).toBe(false);
  });

  it("counts only replies to the sent message", () => {
    const ms = [
      msg("u1", "user", "q", { author: "Ana", replyToId: null }),
      msg("u2", "user", "other", { author: "Ben", replyToId: null }),
      msg("r2", "assistant", "for Ben", { author: "scout", replyToId: "u2" }),
      msg("r1", "assistant", "partial", { author: "lab", isStreaming: true, replyToId: "u1" }),
      stale,
    ];
    expect(turnSince(ms, sent("q"))).toEqual({ echoId: "u1", streaming: true, replyDelivered: false, responder: "lab" });
  });

  it("a note that ends the turn counts as delivered", () => {
    const ms = [msg("u1", "user", "q", { replyToId: null }), msg("n1", "system", "@lab did not run", { replyToId: "u1" })];
    expect(turnSince(ms, sent("q")).replyDelivered).toBe(true);
  });

  it("a reply that was already there before the send is not this turn's", () => {
    // The cache behind `before` can lag: an old reply that lands late still
    // doesn't answer the new message.
    const ms = [msg("u0", "user", "q", { replyToId: null }), msg("r0", "assistant", "old", { replyToId: "u0" }), msg("u1", "user", "q", { replyToId: null })];
    const t = turnSince(ms, sent("q", new Set(["u0"])));
    expect(t.echoId).toBe("u1");
    expect(t.replyDelivered).toBe(false);
  });

  it("a teammate's message with the same text is not the echo", () => {
    const t = turnSince([msg("u9", "user", "thanks", { author: "Ben", replyToId: null })], { body: "thanks", author: "Ana", before: new Set() });
    expect(t.echoId).toBe(null);
  });

  it("without replyToId, any new reply counts (older DTOs)", () => {
    const t = turnSince([msg("u1", "user", "q"), msg("r1", "assistant", "v1.1.0")], sent("q"));
    expect(t.replyDelivered).toBe(true);
  });
});

describe("createDeltaBatcher", () => {
  function fakeRaf() {
    const queue = new Map<number, () => void>();
    let next = 1;
    return {
      raf: (cb: () => void) => {
        queue.set(next, cb);
        return next++;
      },
      cancelRaf: (h: number) => void queue.delete(h),
      frame: () => {
        const cbs = [...queue.values()];
        queue.clear();
        for (const cb of cbs) cb();
      },
      size: () => queue.size,
    };
  }

  it("applies every delta of a frame in one update, in order", () => {
    const f = fakeRaf();
    const applied: Map<string, string>[] = [];
    const b = createDeltaBatcher((batch) => applied.push(batch), f);
    b.push("a", "Hel");
    b.push("b", "Bon");
    b.push("a", "lo");
    expect(applied).toHaveLength(0);
    expect(f.size()).toBe(1);
    f.frame();
    expect(applied).toHaveLength(1);
    expect(Object.fromEntries(applied[0])).toEqual({ a: "Hello", b: "Bon" });
    let streams = new Map<string, string>([["a", "> "]]);
    streams = applyStreamDeltas(streams, applied[0]);
    expect(streams.get("a")).toBe("> Hello");
  });

  it("flush applies at once and clear drops what was queued", () => {
    const f = fakeRaf();
    const applied: Map<string, string>[] = [];
    const b = createDeltaBatcher((batch) => applied.push(batch), f);
    b.push("a", "x");
    b.flush();
    expect(applied).toHaveLength(1);
    expect(f.size()).toBe(0);
    b.push("a", "late");
    b.push("b", "first");
    // It says which messages it dropped, so a Stop can retire them too.
    expect(b.clear().sort()).toEqual(["a", "b"]);
    expect(b.clear()).toEqual([]);
    f.frame();
    b.flush();
    expect(applied).toHaveLength(1);
  });
});
