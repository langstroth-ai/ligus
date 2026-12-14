import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

// The backend: local mode until a passkey is registered.
const state = { local: true, passkeys: [] as { credentialId: string; recovery: boolean }[], rules: 6 };
const calls: string[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    calls.push(cmd);
    switch (cmd) {
      case "security_status":
        return { passkeys: state.passkeys, rules: state.rules, keyVersion: 0, secretBackend: "file", deviceConfirmed: true, isOwner: true, localMode: state.local, rulesUpgradeNeeded: !state.local && state.rules < 6 };
      case "passkey_register":
        state.local = false;
        state.passkeys = [{ credentialId: "p", recovery: false }];
        return null;
      case "recovery_key_create":
        state.passkeys = [...state.passkeys, { credentialId: "r", recovery: true }];
        return "alpha bravo";
      case "workspace_rules_set":
        state.rules = 6;
        return null;
      case "phone_enroll_precheck":
        return { ready: true, missing: [] };
      default:
        return null;
    }
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/components/Toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() }, errMsg: (e: unknown) => String(e) }));

import { useSecurityGate } from "@/lib/securityGate";
import { AdmitBoxModal } from "./AdmitBoxModal";
import { AddPhonePanel } from "./settings/AddPhonePanel";
import { setShownWorkspace } from "@/lib/shownWorkspace";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
);

function InviteButton({ run, cancel }: { run: () => void; cancel?: () => void }) {
  const gate = useSecurityGate("invite");
  return (
    <>
      <button onClick={() => gate.guard(run, cancel)}>Invite</button>
      {gate.sheet}
    </>
  );
}

describe("useSecurityGate", () => {
  beforeEach(() => {
    state.local = true;
    state.passkeys = [];
    state.rules = 6;
    calls.length = 0;
  });

  it("runs at once when security is on", async () => {
    state.local = false;
    const run = vi.fn();
    render(<InviteButton run={run} />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(screen.queryByText("Turn on security first")).toBeNull();
  });

  it("while security is off, says why and Not now does nothing", async () => {
    const run = vi.fn();
    const cancel = vi.fn();
    render(<InviteButton run={run} cancel={cancel} />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    expect(await screen.findByRole("dialog", { name: "Turn on security first" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Inviting someone lets someone or something else into this workspace, so it needs a passkey and a recovery key first. It takes about a minute.",
      ),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(run).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
    expect(calls).not.toContain("passkey_register");
  });

  it("Set up turns security on, then carries on with the invite", async () => {
    const run = vi.fn();
    render(<InviteButton run={run} />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await userEvent.click(await screen.findByRole("button", { name: "Set up" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create a passkey" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create the recovery key" }));
    await userEvent.click(await screen.findByRole("button", { name: "I wrote them down" }));
    expect(await screen.findByText("Security is on.")).toBeInTheDocument();
    expect(run).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(run).toHaveBeenCalledOnce();
    expect(calls).toEqual(expect.arrayContaining(["passkey_register", "recovery_key_create"]));
    expect(calls).not.toContain("workspace_rules_set");
  });

  it("an older workspace also moves to the current rules", async () => {
    state.rules = 5;
    const run = vi.fn();
    render(<InviteButton run={run} />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await userEvent.click(await screen.findByRole("button", { name: "Set up" }));
    expect(await screen.findByText("3. Move this workspace to the current rules")).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Create a passkey" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create the recovery key" }));
    await userEvent.click(await screen.findByRole("button", { name: "I wrote them down" }));
    await userEvent.click(await screen.findByRole("button", { name: "Move to the current rules" }));
    await userEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(calls).toContain("workspace_rules_set");
    expect(run).toHaveBeenCalledOnce();
  });
});

describe("gated panels while security is off", () => {
  beforeEach(() => {
    state.local = true;
    state.passkeys = [];
    calls.length = 0;
    setShownWorkspace("w1");
  });

  it("Admit a box asks to turn security on first", async () => {
    const onClose = vi.fn();
    render(<AdmitBoxModal workspaceId="w1" workspaceName="Acme" onClose={onClose} />, { wrapper });
    expect(await screen.findByText("Turn on security first")).toBeInTheDocument();
    expect(screen.getByText(/^Admitting a box lets someone or something else in/)).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Paste a join request" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("Admit a box opens after Set up", async () => {
    render(<AdmitBoxModal workspaceId="w1" workspaceName="Acme" onClose={() => {}} />, { wrapper });
    await userEvent.click(await screen.findByRole("button", { name: "Set up" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create a passkey" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create the recovery key" }));
    await userEvent.click(await screen.findByRole("button", { name: "I wrote them down" }));
    await userEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("tab", { name: "Paste a join request" })).toBeInTheDocument();
  });

  it("Add a phone asks first, and checks nothing before", async () => {
    render(<AddPhonePanel onDone={() => {}} onCancel={() => {}} />, { wrapper });
    expect(await screen.findByText("Turn on security first")).toBeInTheDocument();
    expect(screen.getByText(/^Adding a phone lets someone or something else in/)).toBeInTheDocument();
    expect(calls).not.toContain("phone_enroll_precheck");
  });
});

describe("turning security on says it is for good", () => {
  beforeEach(() => {
    state.local = true;
    state.passkeys = [];
    state.rules = 6;
    calls.length = 0;
    setShownWorkspace("w1");
  });

  it("says it can't be turned off before the passkey, and after it offers Finish later with the risk", async () => {
    render(<InviteButton run={() => {}} />, { wrapper });
    await userEvent.click(screen.getByRole("button", { name: "Invite" }));
    await userEvent.click(await screen.findByRole("button", { name: "Set up" }));
    expect(await screen.findByTestId("turn-on-one-way")).toHaveTextContent("It can't be turned off again.");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Create a passkey" }));
    await screen.findByRole("button", { name: "Create the recovery key" });
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByRole("button", { name: "Finish later" })).toBeInTheDocument();
    expect(screen.getByTestId("turn-on-finish-later-warning")).toHaveTextContent("Until you save a recovery key, a lost passkey can't be replaced");
    expect(screen.queryByTestId("turn-on-one-way")).toBeNull();
  });

  it("a gated panel left half way opens, instead of asking to turn security on again", async () => {
    render(<AdmitBoxModal workspaceId="w1" workspaceName="Acme" onClose={() => {}} />, { wrapper });
    await userEvent.click(await screen.findByRole("button", { name: "Set up" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create a passkey" }));
    await userEvent.click(await screen.findByRole("button", { name: "Finish later" }));
    expect(await screen.findByRole("tab", { name: "Paste a join request" })).toBeInTheDocument();
    expect(screen.queryByText("Turn on security first")).toBeNull();
  });
});
