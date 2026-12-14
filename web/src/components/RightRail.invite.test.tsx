import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RightRail } from "./RightRail";

// People → Invite while security is off (local mode): "Turn on security
// first" with Set up, never a bare error toast; and a refusal that slips
// past the check (the status was stale) shows the same gate.

const SECURITY_OFF = "security is off in this workspace (local only): turn it on first (a passkey and a recovery key)";
let localMode = true;
const calls: string[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    calls.push(cmd);
    switch (cmd) {
      case "my_profile":
        return { accountId: "acct", displayName: "Mike", avatarUrl: null, safetyCode: null, gitEmail: "" };
      case "security_status":
        return { passkeys: [], rules: 6, keyVersion: 0, secretBackend: "file", deviceConfirmed: true, isOwner: true, localMode };
      case "sync_status":
        return { relayConfigured: false };
      case "list_workspaces":
        return [{ id: "w1", name: "Bees", active: true, kind: "room" }];
      case "workspace_invite":
        throw `Only a workspace Admin can invite people (unauthorized: ${SECURITY_OFF}).`;
      default:
        return cmd.startsWith("list_") ? [] : null;
    }
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

function people() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RightRail width={400} sessionId="s1" pane="people" activeRuntimeId="" onChangePane={() => {}} onClose={() => {}} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localMode = true;
  calls.length = 0;
  localStorage.clear();
});

describe("People → Invite with security off", () => {
  it("asks to turn security on first, before any invite is made", async () => {
    people();
    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    const gate = await screen.findByTestId("security-gate");
    expect(within(gate).getByText("Turn on security first")).toBeTruthy();
    expect(within(gate).getByRole("button", { name: "Set up" })).toBeTruthy();
    expect(screen.queryByText("Create invite link")).toBeNull();
    expect(calls).not.toContain("workspace_invite");
  });

  it("shows the gate, not an error, when the backend refuses with security off", async () => {
    localMode = false;
    people();
    await userEvent.click(await screen.findByRole("button", { name: "Invite" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create invite link" }));
    await waitFor(() => expect(calls).toContain("workspace_invite"));
    expect(await screen.findByTestId("security-gate")).toBeTruthy();
    expect(screen.queryByText(/Couldn't create an invite/)).toBeNull();
  });
});
