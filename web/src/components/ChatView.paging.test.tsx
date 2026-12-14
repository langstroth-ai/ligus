import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChatSessionDto } from "@/bindings/ChatSessionDto";
import { flashMessage } from "@/lib/nav";

// A long chat opens on its latest page and loads older pages as the reader
// scrolls up: the view stays put as a page goes on top, live messages keep
// arriving at the end meanwhile, and jumps reach messages further back.
type Msg = { id: string; role: string; author: string; body: string };
const state: { messages: Msg[]; calls: Record<string, unknown>[]; hold: Promise<void> | null } = { messages: [], calls: [], hold: null };

const dto = (m: Msg) => ({ reactions: [], toolCalls: [], toolResults: [], isStreaming: false, createdAt: new Date(0).toISOString(), ...m });

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case "get_chat": {
        state.calls.push(args);
        const all = state.messages;
        const limit = typeof args.limit === "number" ? args.limit : null;
        const before = typeof args.before === "string" ? args.before : null;
        // An older page can be held back, to deliver something else first.
        if (before && state.hold) await state.hold;
        const end = before ? all.findIndex((m) => m.id === before) : all.length;
        const start = limit == null ? 0 : Math.max(0, end - limit);
        const messages = all.slice(start, end).map(dto);
        return { id: args.sessionId, title: "Chat", runtimeId: "r1", messages, olderCursor: start > 0 ? messages[0].id : undefined };
      }
      default:
        return cmd.startsWith("list_") ? [] : null;
    }
  }),
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { ChatView } from "./ChatView";

const runtimes = [{ id: "r1", label: "gateway", provider: "gateway", model: "m", location: "local" }];

function mount(sessionId: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <ChatView sessionId={sessionId} runtimes={runtimes as any} currentRuntimeId="r1" />
    </QueryClientProvider>,
  );
  return { qc, ...view };
}

const msg = (i: number): Msg => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", author: i % 2 ? "Ligus" : "Mike", body: `Message ${i}` });
const chat = (n: number) => Array.from({ length: n }, (_, i) => msg(i));
const loaded = (qc: QueryClient, sid: string) => (qc.getQueryData<ChatSessionDto>(["chat", sid])?.messages ?? []).map((m) => m.id);
const olderCalls = () => state.calls.filter((c) => c.before);

// jsdom has no layout: every turn is 100px, the chat's scroller a 600px view
// whose content is the transcript list (plus the line above it).
const ROW = 100;
const restore: (() => void)[] = [];
const scroller = (el: Element) => el.classList.contains("chat-scroll");
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  state.messages = [];
  state.calls = [];
  state.hold = null;
  for (const key of ["clientHeight", "scrollHeight"] as const) {
    const prev = Object.getOwnPropertyDescriptor(Element.prototype, key)!;
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      get(this: HTMLElement) {
        if (!scroller(this)) return prev.get!.call(this);
        if (key === "clientHeight") return 600;
        const list = parseFloat(this.querySelector<HTMLElement>(".vlist")?.style.height ?? "") || 0;
        return list + (this.querySelector(".chat-older") ? 30 : 0);
      },
    });
    restore.push(() => delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]);
  }
  const rect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const box = (top: number, height: number) => ({ top, left: 0, right: 0, bottom: top + height, width: 0, height, x: 0, y: top, toJSON() {} }) as DOMRect;
    if (this.hasAttribute("data-vrow")) return box(0, ROW);
    if (this.classList.contains("vlist")) {
      const el = this.closest(".chat-scroll");
      return box((el?.querySelector(".chat-older") ? 30 : 0) - (el?.scrollTop ?? 0), 0);
    }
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

/// Open the chat at its end, then scroll up to `top`.
async function openAndScrollTo(sid: string, top: number) {
  const view = mount(sid);
  await waitFor(() => expect(view.container.querySelectorAll(".tt[data-message-id]").length).toBeGreaterThan(0));
  await frames(4);
  const el = view.container.querySelector<HTMLElement>(".chat-scroll")!;
  // The scroll event the pin to the end fires in a browser.
  act(() => {
    el.dispatchEvent(new Event("scroll"));
  });
  act(() => {
    el.scrollTop = top;
    el.dispatchEvent(new Event("scroll"));
  });
  return { ...view, el };
}

describe("a long chat's older pages", () => {
  it("opens on the latest page with one quiet line above it", async () => {
    state.messages = chat(2000);
    const { qc, container } = mount("open");
    await waitFor(() => expect(loaded(qc, "open").length).toBe(100));
    await frames(4);
    expect(loaded(qc, "open")[0]).toBe("m1900");
    expect(screen.getByTestId("older-messages")).toHaveTextContent("Older messages");
    // Following the end: no older page is asked for.
    expect(olderCalls()).toHaveLength(0);
    expect(state.calls[0]).toMatchObject({ limit: 100 });
    expect(container.querySelectorAll("[data-vrow]").length).toBeLessThan(40);
  });

  it("loads the page above near the top without moving the view", async () => {
    state.messages = chat(250);
    const { qc, el, container } = await openAndScrollTo("prepend", 3 * ROW);
    const visible = () => [...container.querySelectorAll<HTMLElement>("[data-vrow]")].filter((r) => {
      const top = parseFloat(r.style.top) + 30;
      return top >= el.scrollTop && top < el.scrollTop + 600;
    });
    await waitFor(() => expect(loaded(qc, "prepend").length).toBe(200));
    await frames(4);
    expect(olderCalls()).toEqual([expect.objectContaining({ before: "m150", limit: 100 })]);
    // The 100 rows that went on top moved the view down by exactly their height.
    expect(el.scrollTop).toBe(3 * ROW + 100 * ROW);
    // The scroll event a browser fires for that.
    act(() => {
      el.dispatchEvent(new Event("scroll"));
    });
    expect(visible()[0]?.querySelector(".tt")?.getAttribute("data-message-id")).toBe("m153");
    // Not "new messages": nothing arrived at the end.
    expect(screen.queryByText(/new message/i)).toBeNull();
    // Back near the top: the last page, then the line goes.
    act(() => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() => expect(loaded(qc, "prepend").length).toBe(250));
    await frames(2);
    expect(loaded(qc, "prepend")).toEqual(chat(250).map((m) => m.id));
    expect(screen.queryByTestId("older-messages")).toBeNull();
    // Nothing older: no more asking.
    act(() => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event("scroll"));
    });
    await frames(2);
    expect(olderCalls()).toHaveLength(2);
  });

  it("keeps a live message that arrives while a page loads, and keeps older pages through a reload", async () => {
    state.messages = chat(300);
    let release!: () => void;
    state.hold = new Promise<void>((r) => (release = r));
    const { qc, el } = await openAndScrollTo("live", 2 * ROW);
    await waitFor(() => expect(screen.getByTestId("older-messages")).toHaveTextContent("Loading older messages…"));
    // One request at a time, however much the reader scrolls.
    act(() => {
      el.scrollTop = ROW;
      el.dispatchEvent(new Event("scroll"));
    });
    expect(olderCalls()).toHaveLength(1);
    // A reply lands meanwhile (a refetch after `message.done`).
    state.messages = chat(301);
    await act(() => qc.invalidateQueries({ queryKey: ["chat", "live"] }));
    expect(loaded(qc, "live").at(-1)).toBe("m300");
    await act(async () => {
      release();
      await state.hold;
    });
    await waitFor(() => expect(loaded(qc, "live").length).toBe(201));
    expect(loaded(qc, "live")).toEqual(chat(301).slice(100).map((m) => m.id));
    // Another reload keeps the pages above.
    state.messages = chat(302);
    await act(() => qc.invalidateQueries({ queryKey: ["chat", "live"] }));
    expect(loaded(qc, "live")).toEqual(chat(302).slice(100).map((m) => m.id));
    expect(qc.getQueryData<ChatSessionDto>(["chat", "live"])?.olderCursor).toBe("m100");
  });

  it("loads older pages until a message it is asked to jump to is there", async () => {
    state.messages = chat(2000);
    const { qc, container } = mount("seek");
    await waitFor(() => expect(loaded(qc, "seek").length).toBe(100));
    await frames(2);
    act(() => flashMessage("m40", 20, "seek"));
    await waitFor(() => expect(loaded(qc, "seek")).toContain("m40"));
    await waitFor(() => expect(container.querySelector('.tt[data-message-id="m40"]')?.classList.contains("ligus-flash")).toBe(true));
    // Pages of 500 while looking, not one page at a time.
    expect(olderCalls().every((c) => c.limit === 500)).toBe(true);
    // Asked for another chat: this one loads nothing.
    const before = olderCalls().length;
    act(() => flashMessage("m1", 0, "elsewhere"));
    await frames(2);
    expect(olderCalls()).toHaveLength(before);
  });
});
