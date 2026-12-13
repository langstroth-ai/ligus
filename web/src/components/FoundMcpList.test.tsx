import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DetectedMcpDto } from "@/lib/ipc";

const found = (over: Partial<DetectedMcpDto>): DetectedMcpDto => ({
  id: "memory",
  name: "memory",
  kind: "command",
  target: "npx -y @modelcontextprotocol/server-memory",
  source: "Claude Code",
  path: "~/.claude.json",
  alreadyAdded: false,
  envKeys: [],
  hasHeaders: false,
  needsToken: false,
  problem: null,
  ...over,
});

vi.mock("@/lib/ipc", () => ({
  detectMcpServers: vi.fn(async () => [
    found({}),
    found({ id: "fs", source: "Cursor", target: "npx fs", alreadyAdded: true }),
    found({ id: "weather", source: "Claude Desktop", target: "uvx weather-mcp", envKeys: ["WEATHER_API_KEY"], problem: "needs environment variable WEATHER_API_KEY: add it by hand" }),
    found({ id: "linear", kind: "url", source: ".mcp.json", target: "https://mcp.linear.app/mcp", hasHeaders: true, needsToken: true }),
  ]),
  setupRun: vi.fn(async () => ({ schema: "ligus.checks.v1", command: "setup tool", ok: true, exitCode: 0, checks: [], next: [], flow: "tool", done: true, dryRun: false, results: { serverId: "memory" } })),
}));
vi.mock("@/lib/nav", () => ({ openSetup: vi.fn() }));
vi.mock("@/components/Toast", () => ({ toast: { success: vi.fn(), error: vi.fn() }, errMsg: (e: unknown) => String(e) }));

import * as ipc from "@/lib/ipc";
import * as nav from "@/lib/nav";
import { FoundMcpList } from "./FoundMcpList";

function renderList() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <FoundMcpList />
    </QueryClientProvider>,
  );
}

describe("Found on this device", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists each server with its source and command, and adds one through the Connect a tool flow", async () => {
    renderList();
    const row = await screen.findByTestId("found-memory");
    expect(screen.getByText("Found on this device")).toBeTruthy();
    expect(row.textContent).toContain("Claude Code · npx -y @modelcontextprotocol/server-memory");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(ipc.setupRun).toHaveBeenCalledWith(
        "tool",
        { id: "memory", kind: "command", command: "npx -y @modelcontextprotocol/server-memory", reach: "all" },
        {},
      ),
    );
  });

  it("marks what is added, disables what can't be added with why, and opens the wizard for a token", async () => {
    renderList();
    const fs = await screen.findByTestId("found-fs");
    expect(fs.textContent).toContain("Added");
    expect(fs.querySelector("button")).toBeNull();
    const weather = screen.getByTestId("found-weather");
    const blocked = screen.getByRole("button", { name: /Add weather: needs environment variable WEATHER_API_KEY/ }) as HTMLButtonElement;
    expect(blocked.disabled).toBe(true);
    expect(weather.textContent).toContain("add it by hand");
    await userEvent.click(screen.getByRole("button", { name: "Add…" }));
    expect(nav.openSetup).toHaveBeenCalledWith("tool", { id: "linear", kind: "url", url: "https://mcp.linear.app/mcp", reach: "all" });
    expect(ipc.setupRun).not.toHaveBeenCalled();
  });

  it("shows nothing when nothing is found", async () => {
    vi.mocked(ipc.detectMcpServers).mockResolvedValueOnce([]);
    renderList();
    await waitFor(() => expect(ipc.detectMcpServers).toHaveBeenCalled());
    expect(screen.queryByTestId("found-mcp")).toBeNull();
  });
});
