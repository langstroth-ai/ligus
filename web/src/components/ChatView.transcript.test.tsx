import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { enablePerfProbe, probeGet, probeSum, resetPerfProbe } from "@/lib/perfProbe";
import { flashMessage } from "@/lib/nav";

// The transcript of a long chat: windowed rendering, and what a streamed
// token re-renders.
type Msg = { id: string; role: string; author: string; body: string };
const state: { messages: Msg[] } = { messages: [] };
const listeners = new Map<string, (evt: { payload: unknown }) => void>();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case "get_chat":
        return {
          id: args.sessionId,
          title: "Chat",
          runtimeId: "r1",
          messages: state.messages.map((m) => ({
            reactions: [],
            toolCalls: [],
            toolResults: [],
            isStreaming: false,
            createdAt: new Date(0).toISOString(),
            ...m,
          })),
        };
      default:
        return cmd.startsWith("list_") ? [] : null;
    }
  }),
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (evt: { payload: unknown }) => void) => {
    listeners.set(name, cb);
    return () => listeners.delete(name);
  }),
}));

import { ChatView } from "./ChatView";

const runtimes = [{ id: "r1", label: "gateway", provider: "gateway", model: "m", location: "local" }];

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <ChatView sessionId="c1" runtimes={runtimes as any} currentRuntimeId="r1" />
    </QueryClientProvider>,
  );
  return { qc, ...view };
}

function longChat(n: number): Msg[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 ? "assistant" : "user",
    author: i % 2 ? "Ligus" : "Mike",
    body: `Message number ${i}\n\nWith a **second** paragraph.`,
  }));
}

/// Deliver a stream event and let the frame that applies it run.
async function stream(payload: Record<string, unknown>) {
  await act(async () => {
    listeners.get("chat://stream")?.({ payload: { sessionId: "c1", ...payload } });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
  });
}

beforeEach(() => {
  // jsdom has no layout, so no scrollIntoView.
  Element.prototype.scrollIntoView = vi.fn();
  state.messages = [];
  listeners.clear();
  resetPerfProbe();
  enablePerfProbe();
});
afterEach(() => enablePerfProbe(false));

describe("a long transcript", () => {
  it("renders a bounded number of turns for 2,000 messages", async () => {
    state.messages = longChat(2000);
    const { container } = mount();
    await waitFor(() => expect(container.querySelectorAll(".tt[data-message-id]").length).toBeGreaterThan(0));
    const rendered = container.querySelectorAll("[data-vrow]").length;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(40);
    expect(container.querySelectorAll(".tt[data-message-id]").length).toBeLessThan(40);
  });

  it("renders a short chat whole", async () => {
    state.messages = longChat(20);
    const { container } = mount();
    await waitFor(() => expect(container.querySelectorAll(".tt[data-message-id]").length).toBe(20));
  });

  it("brings a turn outside the window in to jump to it", async () => {
    state.messages = longChat(2000);
    const { container } = mount();
    await waitFor(() => expect(container.querySelectorAll(".tt[data-message-id]").length).toBeGreaterThan(0));
    expect(container.querySelector('.tt[data-message-id="m1500"]')).toBeNull();
    act(() => flashMessage("m1500", 0));
    const el = container.querySelector('.tt[data-message-id="m1500"]');
    expect(el).not.toBeNull();
    expect(el?.classList.contains("ligus-flash")).toBe(true);
  });
});

describe("streaming into a chat", () => {
  it("doesn't re-render finished turns as tokens arrive", async () => {
    state.messages = longChat(10);
    mount();
    await screen.findByText("Message number 9");
    await stream({ messageId: "live", phase: "delta", text: "Hello" });
    await screen.findByText("Hello");
    const finished = () => probeSum("bubble:m");
    const live = () => probeGet("bubble:live");
    const before = finished();
    const liveBefore = live();
    for (const t of [" there", ", how", " are", " you?"]) await stream({ messageId: "live", phase: "delta", text: t });
    await screen.findByText("Hello there, how are you?");
    expect(live()).toBeGreaterThan(liveBefore);
    expect(finished()).toBe(before);
  });

  it("applies a burst of tokens in one update", async () => {
    state.messages = longChat(4);
    mount();
    await screen.findByText("Message number 3");
    await act(async () => {
      const send = listeners.get("chat://stream");
      for (const t of ["a", "b", "c", "d", "e", "f"]) send?.({ payload: { sessionId: "c1", messageId: "live", phase: "delta", text: t } });
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    await screen.findByText("abcdef");
    // One render for the burst (plus at most one for its layout), not six.
    expect(probeGet("bubble:live")).toBeLessThanOrEqual(2);
  });
});
