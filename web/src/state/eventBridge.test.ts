import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import * as ipc from "@/lib/ipc";
import {
  SYNC_REFRESHES,
  UNSCOPED,
  handleWorkspaceSynced,
  parseSyncScope,
  refreshesFor,
  startEventBridge,
} from "./eventBridge";

let syncedCb: ((payload: unknown) => void) | undefined;
let resolveListen: (() => void) | undefined;
const unlisten = vi.fn();

vi.mock("@/lib/ipc", () => ({
  maybeRespond: vi.fn(async () => {}),
  notifyMentions: vi.fn(async () => {}),
  onWorkspaceSynced: vi.fn((cb: (payload: unknown) => void) => {
    syncedCb = cb;
    return new Promise<() => void>((resolve) => {
      resolveListen = () => resolve(unlisten);
    });
  }),
}));

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("parseSyncScope", () => {
  it("reads today's bare payload and anything malformed as unscoped", () => {
    for (const p of [1, null, undefined, "x", [], { kinds: "chat" }, { kinds: [1] }]) {
      expect(parseSyncScope(p)).toEqual(UNSCOPED);
    }
  });

  it("reads a scoped payload", () => {
    expect(parseSyncScope({ kinds: ["chat", "agents"], sessionIds: ["s1"] })).toEqual({
      kinds: ["chat", "agents"],
      sessionIds: ["s1"],
    });
    expect(parseSyncScope({ kinds: ["chat"] })).toEqual({ kinds: ["chat"], sessionIds: null });
  });
});

describe("refreshesFor", () => {
  it("refreshes the same queries a sync always refreshed, whatever the scope", () => {
    const labels = (rs: readonly { key: readonly unknown[]; scope: string }[]) =>
      rs.map((r) => `${r.scope}:${r.key.join("/")}`).sort();
    const expected = [
      "all:all-mention-states",
      "all:agents",
      "all:channels",
      "all:chat",
      "all:chat-lockdown",
      "all:chats",
      "all:context-telemetry",
      "all:dearth-state",
      "all:members",
      "all:mention-states",
      "all:proposals",
      "all:queued-work",
      "all:skills",
      "all:sync-status",
      "all:vaults",
      "shown:flow-board",
      "shown:flow-marks",
      "shown:flow-queue",
      "shown:flow-routing",
      "shown:memory",
      "shown:task-state",
      "shown:workflow-runs",
      "shown:workflows",
    ].sort();
    expect(labels(SYNC_REFRESHES)).toEqual(expected);
    expect(labels(refreshesFor(UNSCOPED))).toEqual(expected);
    expect(labels(refreshesFor({ kinds: ["chat"], sessionIds: ["s1"] }))).toEqual(expected);
  });
});

describe("handleWorkspaceSynced", () => {
  let qc: QueryClient;
  beforeEach(() => {
    vi.clearAllMocks();
    qc = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  });
  afterEach(() => qc.clear());

  it("invalidates every cached chat-level query, shown or not", () => {
    qc.setQueryData(["agents", "s1"], []);
    qc.setQueryData(["agents", "s2"], []);
    qc.setQueryData(["chat", "s1"], null);
    qc.setQueryData(["sync-status"], {});
    handleWorkspaceSynced(qc, 1, null);
    for (const key of [["agents", "s1"], ["agents", "s2"], ["chat", "s1"], ["sync-status"]]) {
      expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
    }
  });

  it("leaves queries off the list alone", () => {
    qc.setQueryData(["settings"], {});
    qc.setQueryData(["workspace-hosts"], []);
    handleWorkspaceSynced(qc, 1, null);
    expect(qc.getQueryState(["settings"])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(["workspace-hosts"])?.isInvalidated).toBe(false);
  });

  it("refetches a shown pane's query and leaves hidden cached ones alone", async () => {
    const shownFn = vi.fn(async () => ["fresh"]);
    qc.setQueryData(["memory", "a"], ["old"]);
    qc.setQueryData(["memory", "b"], ["old"]);
    const observer = new QueryObserver(qc, { queryKey: ["memory", "a"], queryFn: shownFn });
    const stop = observer.subscribe(() => {});
    await flush();
    expect(shownFn).not.toHaveBeenCalled(); // fresh: no fetch on mount

    handleWorkspaceSynced(qc, 1, null);
    await flush();
    expect(shownFn).toHaveBeenCalledTimes(1);
    expect(qc.getQueryData(["memory", "a"])).toEqual(["fresh"]);
    expect(qc.getQueryState(["memory", "b"])?.isInvalidated).toBe(false);
    stop();
  });

  it("follows up on the open chat only", () => {
    handleWorkspaceSynced(qc, 1, "s1");
    expect(ipc.maybeRespond).toHaveBeenCalledWith("s1");
    expect(ipc.notifyMentions).toHaveBeenCalledWith("s1");
    vi.clearAllMocks();
    handleWorkspaceSynced(qc, 1, null);
    expect(ipc.maybeRespond).not.toHaveBeenCalled();
    expect(ipc.notifyMentions).not.toHaveBeenCalled();
  });

  it("logs a failed follow-up instead of throwing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(ipc.maybeRespond).mockRejectedValueOnce(new Error("offline"));
    handleWorkspaceSynced(qc, 1, "s1");
    await flush();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("startEventBridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    syncedCb = undefined;
  });

  it("handles each event with the chat open at that moment, until stopped", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["chats", "w"], []);
    let open: string | null = "s1";
    const stop = startEventBridge(qc, () => open);
    resolveListen?.();
    await flush();

    syncedCb?.(1);
    expect(qc.getQueryState(["chats", "w"])?.isInvalidated).toBe(true);
    expect(ipc.maybeRespond).toHaveBeenLastCalledWith("s1");
    open = "s2";
    syncedCb?.({ kinds: ["chat"], sessionIds: ["s2"] });
    expect(ipc.maybeRespond).toHaveBeenLastCalledWith("s2");

    stop();
    expect(unlisten).toHaveBeenCalledTimes(1);
    vi.mocked(ipc.maybeRespond).mockClear();
    syncedCb?.(1);
    expect(ipc.maybeRespond).not.toHaveBeenCalled();
    qc.clear();
  });

  it("unsubscribes when stopped before the listener is registered", async () => {
    const stop = startEventBridge(new QueryClient(), () => null);
    stop();
    expect(unlisten).not.toHaveBeenCalled();
    resolveListen?.();
    await flush();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
