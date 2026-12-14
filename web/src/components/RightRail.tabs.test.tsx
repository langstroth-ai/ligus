import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RightRail, reviewCount } from "./RightRail";
import type { UtilityPane } from "@/lib/panes";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => (cmd.startsWith("list_") ? [] : null)),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

function rail(pane: UtilityPane, extra: { showPaneRail?: boolean } = {}) {
  const onChangePane = vi.fn();
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RightRail width={400} sessionId="s1" pane={pane} activeRuntimeId="" onChangePane={onChangePane} onClose={onClose} {...extra} />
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

describe("reviewCount", () => {
  it("adds this chat's open questions to its active proposals", () => {
    expect(reviewCount([], [{ live: true }, { live: false }])).toBe(1);
    expect(reviewCount([], [])).toBe(0);
  });
});
