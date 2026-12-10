import { describe, it, expect } from "vitest";
import { sessionStates, waitsForHost } from "./sessionState";
import type { QueuedWorkDto } from "@/bindings/QueuedWorkDto";

const item = (sessionId: string, hostStatus: string): QueuedWorkDto =>
  ({ sessionId, chatTitle: "c", agentId: "a", agentName: "agy", hostId: "h", hostLabel: "home-server", hostStatus, refusal: "" }) as QueuedWorkDto;

describe("queued work", () => {
  it("only work waiting for an offline, device or unknown host is queued", () => {
    expect(waitsForHost({ hostStatus: "offline" })).toBe(true);
    expect(waitsForHost({ hostStatus: "device" })).toBe(true);
    expect(waitsForHost({ hostStatus: "unknown" })).toBe(true);
    expect(waitsForHost({ hostStatus: "online" })).toBe(false);
  });
  it("an online host that refuses the agent is stuck, not just slow", () => {
    expect(waitsForHost({ hostStatus: "online", refusal: "needs the bubblewrap sandbox" })).toBe(true);
  });
  it("a chat whose agent's host is online isn't marked queued", () => {
    const s = sessionStates(["x", "y"], { queued: [item("x", "online"), item("y", "offline")] });
    expect(s.get("x")).toBeUndefined();
    expect(s.get("y")).toBe("queued");
  });
});
