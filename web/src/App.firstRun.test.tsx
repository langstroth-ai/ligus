import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The backend's view of THIS data dir (settings.json). The webview's
// localStorage outlives a deleted data dir, so App must gate on this alone.
const backend = { onboarded: false, tourSeen: false, displayName: "You" };
const calls: string[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    calls.push(cmd);
    switch (cmd) {
      case "get_app_settings":
        return {
          displayName: backend.displayName,
          gitEmail: "",
          deviceName: "This device",
          workspaceRoot: "",
          workspaceFolder: "",
          knownWorkspaces: [],
          model: "",
          gitBranch: null,
          gitDirtyCount: 0,
          avatarUrl: null,
          onboarded: backend.onboarded,
          tourSeen: backend.tourSeen,
        };
      case "mark_onboarded":
        backend.onboarded = true;
        return null;
      case "mark_tour_seen":
        backend.tourSeen = true;
        return null;
      case "list_workspaces":
      case "list_runtimes":
      case "list_chats":
      case "list_channels":
        return [];
      default:
        return null;
    }
  }),
  convertFileSrc: (p: string) => p,
}));
// Backend events App listens for, so a test can send one.
const listeners = new Map<string, (e: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    listeners.set(name, cb);
    return () => {};
  }),
}));
vi.mock("@/components/Onboarding", () => ({
  Onboarding: ({ onComplete }: { onComplete: () => Promise<void> | void }) => (
    <button onClick={() => void onComplete()}>finish onboarding</button>
  ),
}));
vi.mock("@/components/Tour", () => ({
  Tour: ({ onClose }: { onClose: () => void }) => <button onClick={onClose}>close tour</button>,
}));

import { App } from "./App";

function renderApp() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <App />
    </QueryClientProvider>,
  );
}

describe("App first-run gate", () => {
  beforeEach(() => {
    Object.assign(backend, { onboarded: false, tourSeen: false, displayName: "You" });
    calls.length = 0;
  });

  it("a fresh data dir shows onboarding even when localStorage says onboarded", async () => {
    window.localStorage.setItem("ligus.onboarded", "1");
    window.localStorage.setItem("ligus.tourSeen", "1");
    backend.displayName = "Ana"; // a leftover name doesn't skip it either
    renderApp();
    expect(await screen.findByText("finish onboarding")).toBeInTheDocument();
  });

  it("completing onboarding records it in the backend", async () => {
    renderApp();
    fireEvent.click(await screen.findByText("finish onboarding"));
    await waitFor(() => expect(screen.queryByText("finish onboarding")).not.toBeInTheDocument());
    expect(calls).toContain("mark_onboarded");
    // The tour auto-runs once, and closing it is recorded in the backend.
    fireEvent.click(await screen.findByText("close tour", {}, { timeout: 3000 }));
    await waitFor(() => expect(calls).toContain("mark_tour_seen"));
  });

  it("a completed data dir shows no onboarding and no tour", async () => {
    Object.assign(backend, { onboarded: true, tourSeen: true });
    renderApp();
    await waitFor(() => expect(calls).toContain("get_app_settings"));
    await new Promise((r) => setTimeout(r, 700));
    expect(screen.queryByText("finish onboarding")).not.toBeInTheDocument();
    expect(screen.queryByText("close tour")).not.toBeInTheDocument();
  });

  // Windows Hello closed during the first run's Security step: the ceremony
  // waits on the passkey sheet (browser, or Cancel). The sheet must be up on
  // the first-run screen too, or nothing can end the wait.
  it("the passkey sheet is there during the first run, and its Cancel ends the ceremony", async () => {
    renderApp();
    expect(await screen.findByText("finish onboarding")).toBeInTheDocument();
    await waitFor(() => expect(listeners.has("presence://requested")).toBe(true));
    act(() =>
      listeners.get("presence://requested")!({
        payload: { kind: "passkeyRegistered", summary: "Create a Ligus passkey", digestShort: "ab12", op: "create", via: "dismissed" },
      }),
    );
    expect(await screen.findByRole("dialog", { name: "Confirm with passkey" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls).toContain("presence_cancel"));
    expect(screen.queryByRole("dialog", { name: "Confirm with passkey" })).not.toBeInTheDocument();
    expect(screen.getByText("finish onboarding")).toBeInTheDocument();
  });
});
