import { describe, expect, it } from "vitest";
import { fanOutSummary, threadedIds } from "./threads";

describe("worker threads", () => {
  it("keeps a worker reply out of the transcript only when its anchor is here", () => {
    const worker = (replyId: string | null) => ({ agentName: "x", task: "t", status: "done", replyId });
    const ms = [
      { id: "a", threadOf: null, fanOut: { expected: 1, workers: [worker("w1")] } },
      { id: "w1", threadOf: "a", fanOut: null },
      { id: "w2", threadOf: "missing", fanOut: null },
      // Its anchor's strip doesn't list it: it stays in the transcript.
      { id: "w3", threadOf: "a", fanOut: null },
    ];
    expect([...threadedIds(ms)]).toEqual(["w1"]);
  });
  it("summarises progress", () => {
    expect(fanOutSummary([{ status: "done" }, { status: "working" }], 2)).toBe("1 of 2 answered");
    expect(fanOutSummary([{ status: "done" }], 3)).toBe("1 of 3 answered");
    expect(fanOutSummary([{ status: "done" }, { status: "done" }], 2)).toBe("all 2 done");
    expect(fanOutSummary([{ status: "done" }, { status: "failed" }], 2)).toBe("all 2 answered · 1 failed");
  });
});
