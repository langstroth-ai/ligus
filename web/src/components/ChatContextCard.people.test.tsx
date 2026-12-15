import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// "In this chat" counts everyone who wrote in the chat, not only those in the
// pages loaded: a long chat opens on its latest page, and that page names who
// wrote above it.
type Msg = { id: string; role: string; author: string; createdAt: string; isStreaming: boolean };
const state: { messages: Msg[] } = { messages: [] };

const at = (i: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, i)).toISOString();
const msg = (i: number, role: string, author: string): Msg => ({ id: `m${i}`, role, author, createdAt: at(i), isStreaming: false });
const dto = (m: Msg) => ({ reactions: [], toolCalls: [], toolResults: [], body: m.id, ...m });

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case "get_chat": {
        // As the backend pages: the latest `limit`, and who wrote above them.
        const all = state.messages;
        const limit = typeof args.limit === "number" ? args.limit : all.length;
        const start = Math.max(0, all.length - limit);
        const above = new Map<string, Msg>();
        for (const m of all.slice(0, start)) above.set(`${m.role}:${m.author}`, m);
        const olderAuthors = [...above.values()].map(({ role, author, createdAt, isStreaming }) => ({ role, author, createdAt, isStreaming }));
        const messages = all.slice(start).map(dto);
        return {
          id: args.sessionId,
          title: "Chat",
          runtimeId: "r1",
          messages,
          ...(start > 0 ? { olderCursor: messages[0].id, olderAuthors } : {}),
        };
      }
      case "get_app_settings":
        return { displayName: "Zaz", workspaceRoot: "" };
      default:
        return cmd.startsWith("list_") ? [] : null;
    }
  }),
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { ChatContextCard } from "./ChatContextCard";

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ChatContextCard sessionId="s1" contextPct={null} onOpenDiff={() => {}} onOpenContext={() => {}} />
    </QueryClientProvider>,
  );
}

describe("In this chat", () => {
  beforeEach(() => {
    // Maya and @scout wrote only early on; the latest 100 messages are Zaz
    // and @builder's.
    state.messages = [
      msg(0, "user", "Maya"),
      msg(1, "assistant", "scout"),
      ...Array.from({ length: 150 }, (_, i) => msg(i + 2, i % 2 ? "assistant" : "user", i % 2 ? "builder" : "Zaz")),
    ];
  });

  it("lists someone who only wrote above the loaded page", async () => {
    mount();
    const row = await screen.findByTestId("in-this-chat");
    await waitFor(() => expect(within(row).getByText("4")).toBeTruthy());
    fireEvent.click(row);
    const list = screen.getByRole("dialog", { name: "In this chat" });
    expect(within(list).getByText("In this chat · 4")).toBeTruthy();
    const names = [...list.querySelectorAll(".ctx-person b")].map((b) => b.textContent).sort();
    expect(names).toEqual(["@builder", "@scout", "Maya", "Zaz"]);
  });
});
