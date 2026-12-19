import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { TaskChecklist } from "./TaskChecklist";

const items = [
  { content: "Check presets", status: "completed" as const },
  { content: "Export parts", status: "in_progress" as const, activeForm: "Exporting parts" },
  { content: "Slice it", status: "pending" as const },
];

describe("TaskChecklist", () => {
  it("shows each task with its state, and the running one's present-tense label while live", () => {
    render(<TaskChecklist items={items} live />);
    const list = screen.getByTestId("task-checklist");
    expect(list.getAttribute("aria-label")).toBe("Tasks, 1 of 3 done");
    expect(screen.getByText("Exporting parts")).toBeTruthy();
    expect(list.querySelector(".plan-i.in_progress .spin")).toBeTruthy();
    expect(screen.getByText("Slice it").closest("li")?.className).toContain("pending");
  });

  it("uses the task's own name and stops spinning once the turn is over", () => {
    render(<TaskChecklist items={items} />);
    expect(screen.getByText("Export parts")).toBeTruthy();
    expect(screen.getByTestId("task-checklist").querySelector(".spin")).toBeNull();
  });
});
