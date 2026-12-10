import { describe, it, expect } from "vitest";
import { deriveParticipants, participantGroups, participantStateLabel, participantsSummary } from "./participants";

const msg = (role: string, author: string, createdAt: string, isStreaming = false) => ({ role, author, createdAt, isStreaming });

describe("deriveParticipants", () => {
  const messages = [
    msg("user", "Zaz", "2026-12-09T10:00:00Z"),
    msg("assistant", "scout", "2026-12-09T10:01:00Z"),
    msg("user", "Maya", "2026-12-09T10:02:00Z"),
    msg("assistant", "builder", "2026-12-09T10:03:00Z"),
    msg("assistant", "builder", "2026-12-09T10:05:00Z", true),
    msg("system", "", "2026-12-09T10:06:00Z"),
  ];

  it("lists everyone who wrote, once, with derived states in a useful order", () => {
    const ps = deriveParticipants({
      sessionId: "s1",
      messages,
      presence: [{ name: "Maya", typing: false, sessionId: "s2" }],
      selfName: "Zaz",
      waitingOn: ["@scout"],
    });
    expect(ps.map((p) => [p.name, p.kind, p.state])).toEqual([
      ["scout", "agent", "waiting"],
      ["builder", "agent", "working"],
      ["Maya", "person", "online"],
      ["Zaz", "person", "you"],
    ]);
    expect(ps[1].lastAt).toBe("2026-12-09T10:05:00Z");
  });

  it("typing only counts in this chat; no presence is offline", () => {
    const base = { sessionId: "s1", messages, selfName: "Zaz" };
    const maya = (presence: { name: string; typing: boolean; sessionId: string }[]) =>
      deriveParticipants({ ...base, presence }).find((p) => p.name === "Maya")!.state;
    expect(maya([{ name: "Maya", typing: true, sessionId: "s1" }])).toBe("typing");
    expect(maya([{ name: "Maya", typing: true, sessionId: "s2" }])).toBe("online");
    expect(maya([])).toBe("offline");
  });

  it("a working agent isn't also shown as waiting", () => {
    const ps = deriveParticipants({ sessionId: "s1", messages, presence: [], selfName: "Zaz", waitingOn: ["builder"] });
    expect(ps.find((p) => p.name === "builder")!.state).toBe("working");
  });
});

describe("labels", () => {
  it("says how long ago an agent finished", () => {
    const now = new Date("2026-12-09T10:10:00Z").getTime();
    const p = { name: "scout", kind: "agent" as const, state: "done" as const, lastAt: "2026-12-09T10:06:00Z" };
    expect(participantStateLabel(p, now)).toBe("done · 4m");
    expect(participantStateLabel({ ...p, lastAt: "2026-12-09T07:10:00Z" }, now)).toBe("idle");
    expect(participantStateLabel({ ...p, state: "waiting" }, now)).toBe("waiting on you");
  });

  it("sums up and groups the list as in the design", () => {
    const ps = deriveParticipants({
      sessionId: "s1",
      messages: [
        msg("user", "Zaz", "2026-12-09T10:00:00Z"),
        { ...msg("assistant", "scout", "2026-12-09T10:01:00Z"), runtimeLabel: "claude-code" },
        { ...msg("assistant", "builder", "2026-12-09T10:02:00Z", true), runtimeLabel: "codex" },
        msg("user", "Maya", "2026-12-09T10:03:00Z"),
      ],
      presence: [{ name: "Maya", typing: false, sessionId: "s1" }],
      selfName: "Zaz",
      waitingOn: ["scout"],
    });
    expect(participantsSummary(ps)).toEqual({ heading: "In this chat · 4", line: "1 agent working · 2 people online" });
    expect(participantGroups(ps).map((g) => [g.label, g.people.map((p) => p.name)])).toEqual([
      ["Waiting on you", ["scout"]],
      ["Agents · 1", ["builder"]],
      ["People · 2", ["Maya", "Zaz"]],
    ]);
    expect(ps.find((p) => p.name === "builder")!.runtime).toBe("codex");
  });
});
