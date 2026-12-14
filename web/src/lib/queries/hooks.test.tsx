import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as ipc from "@/lib/ipc";
import { useAgents, useChats, useWorkspaceHosts } from "./index";

vi.mock("@/lib/ipc", () => ({
  listAgents: vi.fn(async (sid: string) => [{ id: `a-${sid}` }]),
  listChats: vi.fn(async () => []),
  listWorkspaceHosts: vi.fn(async () => []),
}));

function wrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrap = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { qc, Wrap };
}

describe("shared query hooks", () => {
  it("cache under the factory key and fetch with the chat id", async () => {
    const { qc, Wrap } = wrapper();
    const { result } = renderHook(() => useAgents("s1"), { wrapper: Wrap });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(ipc.listAgents).toHaveBeenCalledWith("s1");
    expect(qc.getQueryData(["agents", "s1"])).toEqual([{ id: "a-s1" }]);
  });

  it("pass the call site's options through", async () => {
    const { Wrap } = wrapper();
    vi.mocked(ipc.listAgents).mockClear();
    const { result } = renderHook(() => useAgents("s1", { enabled: false }), { wrapper: Wrap });
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current.fetchStatus).toBe("idle");
    expect(ipc.listAgents).not.toHaveBeenCalled();
  });

  it("share one cache entry between views", async () => {
    const { qc, Wrap } = wrapper();
    renderHook(() => [useWorkspaceHosts(), useWorkspaceHosts({ staleTime: 30_000 })], { wrapper: Wrap });
    await waitFor(() => expect(qc.getQueryData(["workspace-hosts"])).toEqual([]));
    expect(qc.getQueryCache().findAll({ queryKey: ["workspace-hosts"] })).toHaveLength(1);
  });

  it("key the chat list by workspace", async () => {
    const { qc, Wrap } = wrapper();
    renderHook(() => useChats("ws1"), { wrapper: Wrap });
    await waitFor(() => expect(qc.getQueryData(["chats", "ws1"])).toEqual([]));
  });
});
