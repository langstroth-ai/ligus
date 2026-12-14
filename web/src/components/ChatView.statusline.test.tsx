import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AskDto } from "@/lib/ipc";
import { liveTurns } from "@/state/liveTurns";

// The turn status line when you open a chat whose turn was already running
// (or already waiting on you): this view saw no stream of its own, so the
// line must come from the chat's state, not the composer's.
type Msg = { id: string; role: string; author: string; body: string; isStreaming?: boolean; createdAt?: string };
const state: { messages: Msg[]; asks: AskDto[] } = { messages: [], asks: [] };

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case "get_chat":
        return {
          id: args.sessionId,
          title: "Chat",
          runtimeId: "r1",
          messages: state.messages.map((m) => ({ reactions: [], toolCalls: [], toolResults: [], isStreaming: false, createdAt: new Date(0).toISOString(), ...m })),
        };
      case "list_agents":
        return [{ name: "lab", available: true, hostId: "", ownerActorId: "", avatarColorHex: null }];
      case "list_asks":
        return state.asks;
      default:
        return cmd.startsWith("list_") ? [] : null;
    }
  }),
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { ChatView } from "./ChatView";

const runtimes = [{ id: "r1", label: "gateway", provider: "gateway", model: "auto", location: "local" }];

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <ChatView sessionId="c1" runtimes={runtimes as any} currentRuntimeId="r1" />
    </QueryClientProvider>,
  );
}

const ask = (over: Partial<AskDto> = {}): AskDto =>
  ({
    askId: "q1", chatId: "c1", turnId: "r", agentName: "lab", kind: "question", v: 2, question: "Which one?",
    options: ["A", "B"], allowText: true, audience: { kind: "people", memberIds: ["me"], names: ["Mike"] }, quorum: 1,
    eligible: true, effect: null, origin: null, tally: [0, 0], expiresAtMs: Date.now() + 600_000, open: true, live: true,
    declined: false, answer: null, answerText: null, answeredBy: [], olderAnswerUncounted: false, postedBy: null, atMs: Date.now(),
    ...over,
  }) as AskDto;

beforeEach(() => {
  state.messages = [];
  state.asks = [];
  liveTurns._reset();
});

describe("the turn status line on opening a chat", () => {
  it("points to an open question you can answer", async () => {
    state.messages = [
      { id: "u", role: "user", author: "Mike", body: "@lab go" },
      { id: "r", role: "assistant", author: "lab", body: "", isStreaming: true },
    ];
    state.asks = [ask()];
    mount();
    await waitFor(() => expect(screen.getByTestId("turn-status")).toHaveAttribute("data-state", "waiting"));
    expect(screen.getByRole("status")).toHaveTextContent("@lab is waiting for your answer");
    expect(screen.getByRole("button", { name: "Answer" })).toBeInTheDocument();
  });

  it("doesn't say 'your answer' for a question someone else must answer", async () => {
    state.asks = [ask({ eligible: false })];
    mount();
    await screen.findByRole("textbox", { name: "Message the room" });
    expect(screen.queryByText(/waiting for your answer/)).toBeNull();
  });

  it("shows a turn still running, timed from its real start", async () => {
    const started = new Date(Date.now() - 65_000).toISOString();
    state.messages = [
      { id: "u", role: "user", author: "Mike", body: "@lab go", createdAt: started },
      { id: "r", role: "assistant", author: "lab", body: "", isStreaming: true, createdAt: started },
    ];
    act(() => liveTurns.onStream({ sessionId: "c1", messageId: "r", phase: "delta", text: "x" }));
    mount();
    await waitFor(() => expect(screen.getByTestId("turn-status")).toHaveAttribute("data-state", "working"));
    expect(screen.getByRole("status")).toHaveTextContent("@lab is working");
    await waitFor(() => expect(screen.getByTestId("turn-status")).toHaveTextContent(/· 1:0[5-9]/));
  });
});
