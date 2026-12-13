import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as ipc from "@/lib/ipc";
import type { ChatStreamEvent } from "@/bindings/ChatStreamEvent";

const SESSION = "00000000-0000-4000-8000-000000000001";
const streamListeners: Array<(e: ChatStreamEvent) => void> = [];

vi.mock("@/lib/ipc", async (orig) => ({
  ...(await orig<typeof import("@/lib/ipc")>()),
  getContextTelemetry: vi.fn(async () => null),
  listSkills: vi.fn(async () => []),
  listVaults: vi.fn(async () => []),
  onChatStream: vi.fn(async (cb: (e: ChatStreamEvent) => void) => {
    streamListeners.push(cb);
    return () => {
      const i = streamListeners.indexOf(cb);
      if (i >= 0) streamListeners.splice(i, 1);
    };
  }),
}));

import { ContextPane } from "./RightRail";

function emit(phase: string, sessionId = SESSION) {
  act(() => {
    for (const cb of [...streamListeners]) cb({ sessionId, messageId: "m1", phase, text: "x" });
  });
}

describe("ContextPane telemetry refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    streamListeners.length = 0;
  });

  it("refetches when a turn ends, not on every streamed delta", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ContextPane sessionId={SESSION} activeRuntimeId="" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(ipc.getContextTelemetry).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(streamListeners.length).toBe(1));

    for (let i = 0; i < 20; i++) emit("delta");
    emit("completed", "00000000-0000-4000-8000-000000000002");
    // Give any refetch a chance to run before asserting none did.
    await new Promise((r) => setTimeout(r, 20));
    expect(ipc.getContextTelemetry).toHaveBeenCalledTimes(1);

    emit("completed");
    await waitFor(() => expect(ipc.getContextTelemetry).toHaveBeenCalledTimes(2));

    emit("error");
    await waitFor(() => expect(ipc.getContextTelemetry).toHaveBeenCalledTimes(3));
  });
});
