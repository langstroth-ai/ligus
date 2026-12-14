import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RightRail } from "./RightRail";
import { reviewBadge } from "@/lib/needsYou";
import type { UtilityPane } from "@/lib/panes";

// What the backend has for chat s1: three active proposals, one waiting on
// your vote, and two open questions, one of which you may answer.
const ipc = vi.hoisted(() => ({ full: false }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (ipc.full && cmd === "list_chat_attention")
      return [
        {
          sessionId: "s1",
          openAsks: 1,
          paused: false,
          proposals: [
            { id: "p1", title: "a", status: "pending", needsMe: true },
            { id: "p2", title: "b", status: "pending", needsMe: false },
            { id: "p3", title: "c", status: "pending", needsMe: false },
          ],
        },
      ];
    if (ipc.full && cmd === "list_proposals")
      return ["p1", "p2", "p3"].map((id) => ({ id, status: "pending", title: id, files: [], approvals: [], createdAt: new Date(0).toISOString() }));
    if (ipc.full && cmd === "list_asks") return [{ askId: "q1", live: true, eligible: true }, { askId: "q2", live: true, eligible: false }];
    return cmd.startsWith("list_") ? [] : null;
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

function rail(pane: UtilityPane, extra: { showPaneRail?: boolean } = {}) {
  const onChangePane = vi.fn();
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RightRail width={400} workspaceId="w1" sessionId="s1" pane={pane} activeRuntimeId="" onChangePane={onChangePane} onClose={onClose} {...extra} />
    </QueryClientProvider>,
  );
  return { onChangePane, onClose };
}

describe("the inspector's tabs", () => {
  it("are four text tabs, one selected, with its panel", () => {
    rail("review");
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Session", "Review", "People & hosts", "Agents & tools"]);
    const review = screen.getByRole("tab", { name: "Review" });
    expect(review).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", review.id);
    expect(screen.queryByTestId("pane-rail")).toBeNull();
  });

  it("move with the arrow keys, Home and End", () => {
    const { onChangePane } = rail("session");
    const session = screen.getByRole("tab", { name: "Session" });
    fireEvent.keyDown(session, { key: "ArrowRight" });
    expect(onChangePane).toHaveBeenLastCalledWith("review");
    fireEvent.keyDown(session, { key: "ArrowLeft" });
    expect(onChangePane).toHaveBeenLastCalledWith("tools");
    fireEvent.keyDown(session, { key: "End" });
    expect(onChangePane).toHaveBeenLastCalledWith("tools");
  });

  it("show the icon rail only when asked (the sidebar is collapsed)", () => {
    rail("tools", { showPaneRail: true });
    expect(screen.getByTestId("pane-rail")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Agents & tools pane" })).toHaveAttribute("aria-pressed", "true");
  });

  it("close with Esc, unless a menu or dialog owns it", () => {
    const { onClose } = rail("people");
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    menu.remove();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("the Review count", () => {
  it("is the sidebar's count: proposals waiting on you plus questions you may answer", async () => {
    ipc.full = true;
    try {
      rail("session");
      const tab = screen.getByRole("tab", { name: /Review/ });
      await waitFor(() => expect(tab).toHaveTextContent("Review2 waiting"));
      expect(reviewBadge([{ sessionId: "s1", openAsks: 1, paused: false, proposals: [{ id: "p1", title: "a", status: "pending", needsMe: true }] }], "s1")).toBe(2);
    } finally {
      ipc.full = false;
    }
  });
});
