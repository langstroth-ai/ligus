import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AskDto } from "@/lib/ipc";

// A fan-out worker's reply is drawn in its coordinator's strip, not in line:
// a live question on that worker's turn still shows its card.
const messages = [
  { id: "m1", role: "user", author: "Mike", body: "@lead split it" },
  {
    id: "a1",
    role: "agent",
    author: "lead",
    body: "Splitting this.",
    fanOut: {
      expected: 2,
      workers: [
        { agentName: "w", task: "part one", status: "done", replyId: "w1" },
        { agentName: "v", task: "part two", status: "working", replyId: null },
      ],
    },
  },
  { id: "w1", role: "agent", author: "w", body: "worker reply", threadOf: "a1" },
];
const ask = {
  askId: "q1", chatId: "c1", turnId: "w1", agentName: "w", kind: "question", v: 2, question: "Which one?",
  options: ["A", "B"], allowText: true, audience: { kind: "people", memberIds: ["me"], names: ["Mike"] }, quorum: 1,
  eligible: true, effect: null, origin: null, tally: [0, 0], expiresAtMs: Date.now() + 600_000, open: true, live: true,
  declined: false, answer: null, answerText: null, answeredBy: [], olderAnswerUncounted: false, postedBy: null, atMs: Date.now(),
} as AskDto;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case "get_chat":
        return {
          id: args.sessionId,
          title: "Chat",
          runtimeId: "r1",
          messages: messages.map((m) => ({ reactions: [], toolCalls: [], toolResults: [], isStreaming: false, createdAt: new Date(0).toISOString(), ...m })),
        };
      case "list_asks":
        return [ask];
      default:
        return cmd.startsWith("list_") ? [] : null;
    }
  }),
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { ChatView } from "./ChatView";

const runtimes = [{ id: "r1", label: "gateway", provider: "gateway", model: "auto", location: "local" }];

describe("a fan-out worker's turn", () => {
  it("shows a live question on it, though its reply is in the strip", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
        <ChatView sessionId="c1" runtimes={runtimes as any} currentRuntimeId="r1" />
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("worker-strip")).toBeTruthy();
    expect(screen.queryByText("worker reply")).toBeNull();
    expect(await screen.findByRole("button", { name: "A" })).toBeTruthy();
  });
});
