import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { enablePerfProbe, probeGet, probeSum, resetPerfProbe } from "@/lib/perfProbe";
import { flashMessage, nextTranscriptTurnBy } from "@/lib/nav";
import { revealHandoffReply } from "@/components/work/HandoffLine";
import type { HandoffCard } from "@/lib/flow";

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

function mount(sessionId = "c1") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <ChatView sessionId={sessionId} runtimes={runtimes as any} currentRuntimeId="r1" />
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

describe("jumping in a long transcript", () => {
  // jsdom has no layout: give every turn 100px and the chat's scroller a 600px
  // view over the list, so measuring, following the end and anchoring run.
  const ROW = 100;
  const restore: (() => void)[] = [];
  const scroller = (el: Element) => el.classList.contains("chat-scroll");
  beforeEach(() => {
    for (const key of ["clientHeight", "scrollHeight"] as const) {
      const prev = Object.getOwnPropertyDescriptor(Element.prototype, key)!;
      Object.defineProperty(HTMLElement.prototype, key, {
        configurable: true,
        get(this: HTMLElement) {
          if (!scroller(this)) return prev.get!.call(this);
          if (key === "clientHeight") return 600;
          return parseFloat(this.querySelector<HTMLElement>(".vlist")?.style.height ?? "") || 0;
        },
      });
      restore.push(() => delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]);
    }
    const rect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const box = (top: number, height: number) => ({ top, left: 0, right: 0, bottom: top + height, width: 0, height, x: 0, y: top, toJSON() {} }) as DOMRect;
      if (this.hasAttribute("data-vrow")) return box(0, ROW);
      if (this.classList.contains("vlist")) return box(-(this.closest(".chat-scroll")?.scrollTop ?? 0), 0);
      return rect.call(this);
    };
    restore.push(() => {
      Element.prototype.getBoundingClientRect = rect;
    });
    window.matchMedia = ((q: string) => ({ matches: false, media: q })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    while (restore.length) restore.pop()!();
  });

  async function frames(n: number) {
    for (let i = 0; i < n; i++) await act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
  }

  it("lands on a turn outside the window while following the end, and stays there", async () => {
    state.messages = longChat(2000);
    // A chat of its own: another test's saved reading position doesn't apply.
    const { container } = mount("jump-pinned");
    await waitFor(() => expect(container.querySelectorAll(".tt[data-message-id]").length).toBeGreaterThan(0));
    const el = container.querySelector<HTMLElement>(".chat-scroll")!;
    await frames(4);
    // Following the end.
    expect(el.scrollTop + 600).toBeGreaterThanOrEqual(el.scrollHeight);
    const spy = vi.mocked(Element.prototype.scrollIntoView);
    spy.mockClear();
    act(() => flashMessage("m1500", 0));
    await frames(4);
    const row = container.querySelector('.tt[data-message-id="m1500"]')!.closest<HTMLElement>("[data-vrow]")!;
    const top = parseFloat(row.style.top);
    // In view, not pulled back to the end by the rows the jump measured.
    expect(top).toBeGreaterThanOrEqual(el.scrollTop);
    expect(top + ROW).toBeLessThanOrEqual(el.scrollTop + 600);
    // The jump already centred it: the flash's scroll is instant, not a smooth
    // scroll that the rows' corrections would cut short.
    expect(spy).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
  });

  it("comes back to where the reader was when the chat is opened again", async () => {
    state.messages = longChat(2000);
    const first = mount("restore");
    await waitFor(() => expect(first.container.querySelectorAll(".tt[data-message-id]").length).toBeGreaterThan(0));
    await frames(4);
    const el = first.container.querySelector<HTMLElement>(".chat-scroll")!;
    // The scroll event the pin to the end fires in a browser, then the reader
    // scrolls up to turn 700.
    act(() => {
      el.dispatchEvent(new Event("scroll"));
    });
    act(() => {
      el.scrollTop = 700 * ROW;
      el.dispatchEvent(new Event("scroll"));
    });
    await frames(2);
    expect(first.container.querySelector('.tt[data-message-id="m700"]')).not.toBeNull();
    first.unmount();
    const again = mount("restore");
    await waitFor(() => expect(again.container.querySelectorAll(".tt[data-message-id]").length).toBeGreaterThan(0));
    await frames(4);
    const el2 = again.container.querySelector<HTMLElement>(".chat-scroll")!;
    expect(el2.scrollTop).toBe(700 * ROW);
    // The scroll event a browser fires for that restore brings the rows there in.
    act(() => {
      el2.dispatchEvent(new Event("scroll"));
    });
    expect(again.container.querySelector('.tt[data-message-id="m700"]')).not.toBeNull();
  });

  it("finds a hand-off's reply that is outside the window", async () => {
    state.messages = longChat(2000);
    const { container } = mount();
    await waitFor(() => expect(container.querySelectorAll(".tt[data-message-id]").length).toBeGreaterThan(0));
    expect(nextTranscriptTurnBy("m1500", "Ligus")).toBe("m1501");
    const card = { id: "h1", toName: "Ligus", messageId: "m1500", quality: {} } as unknown as HandoffCard;
    act(() => {
      expect(revealHandoffReply(card)).toBe(true);
    });
    const flashed = container.querySelector(".ligus-flash");
    expect(flashed?.getAttribute("data-message-id")).toBe("m1501");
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

  it("keeps a reply stopped whose first token hadn't been drawn yet", async () => {
    state.messages = longChat(4);
    mount("stop-queued");
    await screen.findByText("Message number 3");
    const send = (text: string) =>
      listeners.get("chat://stream")?.({ payload: { sessionId: "stop-queued", messageId: "live", phase: "delta", text } });
    const box = document.querySelector<HTMLTextAreaElement>("textarea[data-composer]")!;
    fireEvent.change(box, { target: { value: "go" } });
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    const stop = await screen.findByRole("button", { name: "Stop generating" });
    // The first token is queued for the next frame when Stop is clicked.
    await act(async () => {
      send("first");
      fireEvent.click(stop);
    });
    await stream({ sessionId: "stop-queued", messageId: "live", phase: "delta", text: "tail" });
    expect(screen.queryByText(/tail/)).not.toBeInTheDocument();
    expect(screen.queryByText(/first/)).not.toBeInTheDocument();
  });
});
