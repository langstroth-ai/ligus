import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AskDto } from "@/lib/ipc";

// A turn in flight to an agent other than the default one: what the chat
// says while it runs, and while it waits on the person.
type Msg = { id: string; role: string; author: string; body: string; isStreaming?: boolean; responderName?: string | null; runtimeId?: string | null };
const state: { sends: (() => void)[]; messages: Msg[]; asks: AskDto[]; stops: number } = { sends: [], messages: [], asks: [], stops: 0 };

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
      case "send_message":
        state.messages.push({ id: `m${state.messages.length + 1}`, role: "user", author: "Mike", body: args.body as string });
        return new Promise<void>((resolve) => state.sends.push(resolve));
      case "list_agents":
        return [{ name: "lab", available: true, hostId: "", ownerActorId: "", avatarColorHex: null }];
      case "list_asks":
        return state.asks;
      case "stop_turn":
        state.stops += 1;
        return null;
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
  return qc;
}

const composer = () => screen.getByRole("textbox", { name: "Message the room" }) as HTMLTextAreaElement;

beforeEach(() => {
  state.sends = [];
  state.messages = [];
  state.asks = [];
  state.stops = 0;
});

describe("a turn in flight to @lab", () => {
  it("names @lab, not the default agent, once, with one Stop", async () => {
    mount();
    await screen.findByRole("textbox", { name: "Message the room" });
    await waitFor(() => expect(screen.queryByText("Not available")).toBeNull());
    await userEvent.type(composer(), "@lab which model is being used?{Enter}");
    await waitFor(() => expect(state.sends).toHaveLength(1));
    // One indicator: the status line names @lab; no second "is thinking" row.
    await waitFor(() => expect(screen.getByTestId("turn-status")).toHaveTextContent("@lab is working"));
    expect(screen.queryByText(/is thinking/)).toBeNull();
    // One Stop: the composer's button; the status line has none.
    expect(screen.getByRole("button", { name: "Stop generating" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("says no stall and no thinking while @lab waits on the person, and shows no 'auto' model", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const qc = mount();
      await screen.findByRole("textbox", { name: "Message the room" });
      await userEvent.type(composer(), "@lab which model is being used?{Enter}");
      await waitFor(() => expect(state.sends).toHaveLength(1));
      state.messages.push({ id: "r", role: "assistant", author: "lab", body: "", isStreaming: true, responderName: "lab", runtimeId: "r1" });
      state.asks = [
        {
          askId: "q1", chatId: "c1", turnId: "r", agentName: "lab", kind: "question", v: 2, question: "Which one?",
          options: ["A", "B"], allowText: true, audience: { kind: "people", memberIds: ["me"], names: ["Mike"] }, quorum: 1,
          eligible: true, effect: null, origin: null, tally: [0, 0], expiresAtMs: Date.now() + 600_000, open: true, live: true,
          declined: false, answer: null, answerText: null, answeredBy: [], olderAnswerUncounted: false, postedBy: null, atMs: Date.now(),
        } as AskDto,
      ];
      await act(async () => {
        await qc.invalidateQueries({ queryKey: ["chat", "c1"] });
        await qc.invalidateQueries({ queryKey: ["asks", "c1"] });
      });
      await screen.findByRole("button", { name: "A" });
      // Past the 40 s stall threshold with no tokens: the agent is waiting on a person.
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.queryByText("Still working…")).toBeNull();
      expect(screen.queryByText(/is thinking/)).toBeNull();
      expect(screen.queryByText("auto")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a message queued behind a running turn", () => {
  it("Send now stops the turn and sends it, instead of waiting", async () => {
    mount();
    await screen.findByRole("textbox", { name: "Message the room" });
    await userEvent.type(composer(), "first{Enter}");
    await waitFor(() => expect(state.sends).toHaveLength(1));
    await userEvent.type(composer(), "use the other cable{Enter}");
    expect(await screen.findByText("use the other cable")).toBeTruthy();
    expect(state.sends).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Send now" }));
    await waitFor(() => expect(state.sends).toHaveLength(2));
    expect(state.stops).toBe(1);
    expect(state.messages.at(-1)?.body).toContain("use the other cable");
    expect(screen.queryByText(/Queued — sends after this turn/)).toBeNull();
    // It went out, so it isn't put back in the composer.
    expect(composer()).toHaveValue("");
  });
});
