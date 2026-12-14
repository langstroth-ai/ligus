import { describe, expect, it } from "vitest";
import { PANES, knownPane } from "./panes";

describe("inspector panes", () => {
  it("are four, in tab order", () => {
    expect(PANES.map((p) => [p.id, p.label])).toEqual([
      ["session", "Session"],
      ["review", "Review"],
      ["people", "People & hosts"],
      ["tools", "Agents & tools"],
    ]);
  });

  it("send a retired pane id to the pane that holds its sections now", () => {
    expect(knownPane("context")).toBe("session");
    expect(knownPane("memory")).toBe("session");
    expect(knownPane("workflows")).toBe("tools");
    expect(knownPane("skills")).toBe("tools");
    expect(knownPane("vaults")).toBe("tools");
    expect(knownPane("flow")).toBe("review");
    expect(knownPane("activity")).toBe("session");
  });

  it("keep the current ids and send unknown ones to Agents & tools", () => {
    for (const p of PANES) expect(knownPane(p.id)).toBe(p.id);
    expect(knownPane("nonsense")).toBe("tools");
  });
});
