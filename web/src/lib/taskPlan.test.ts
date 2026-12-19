import { describe, expect, it } from "vitest";
import { isPlanCall, latestPlan, MAX_PLAN_ITEMS } from "./taskPlan";

const todo = (todos: unknown) => ({ name: "TodoWrite", inputJson: JSON.stringify({ todos }) });

describe("latestPlan", () => {
  it("reads Claude Code's TodoWrite, latest call wins", () => {
    const calls = [
      todo([{ content: "Check presets", status: "in_progress", activeForm: "Checking presets" }]),
      { name: "Bash", inputJson: '{"command":"ls"}' },
      todo([
        { content: "Check presets", status: "completed", activeForm: "Checking presets" },
        { content: "Export parts", status: "in_progress", activeForm: "Exporting parts" },
        { content: "Slice", status: "pending" },
      ]),
    ];
    expect(latestPlan(calls)).toEqual([
      { content: "Check presets", status: "completed", activeForm: "Checking presets" },
      { content: "Export parts", status: "in_progress", activeForm: "Exporting parts" },
      { content: "Slice", status: "pending" },
    ]);
  });

  it("reads an ACP plan update (a bare array of entries)", () => {
    const calls = [{ name: "plan", inputJson: JSON.stringify([{ content: "Read the spec", status: "completed", priority: "high" }, { content: "Write it", status: "pending", priority: "medium" }]) }];
    expect(latestPlan(calls)?.map((i) => i.status)).toEqual(["completed", "pending"]);
  });

  it("keeps the last complete list while a newer one is still filling in", () => {
    const calls = [todo([{ content: "A", status: "pending" }]), { name: "TodoWrite", inputJson: '{"todos":[{"content":"A","sta' }];
    expect(latestPlan(calls)).toEqual([{ content: "A", status: "pending" }]);
  });

  it("shows nothing without a plan, or when the latest is empty", () => {
    expect(latestPlan(undefined)).toBeNull();
    expect(latestPlan([{ name: "Read", inputJson: "{}" }])).toBeNull();
    expect(latestPlan([todo([{ content: "A", status: "pending" }]), todo([])])).toBeNull();
  });

  it("drops malformed items, reads unknown statuses as pending, and caps the list", () => {
    const items = latestPlan([todo([null, 3, { status: "completed" }, { content: "  spaced\n out ", status: "weird" }])]);
    expect(items).toEqual([{ content: "spaced out", status: "pending" }]);
    const many = latestPlan([todo(Array.from({ length: 80 }, (_, i) => ({ content: `t${i}`, status: "pending" })))]);
    expect(many).toHaveLength(MAX_PLAN_ITEMS);
  });

  it("knows which calls are plan updates", () => {
    expect(isPlanCall("TodoWrite") && isPlanCall("plan")).toBe(true);
    expect(isPlanCall("Bash")).toBe(false);
  });
});
