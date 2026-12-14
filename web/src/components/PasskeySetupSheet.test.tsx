import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const handlers: Record<string, (e: { payload: unknown }) => void> = {};
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (e: { payload: unknown }) => void) => {
    handlers[name] = cb;
    return Promise.resolve(() => {});
  }),
}));

// A small backend: `agent_add` waits for a passkey confirmation while the
// account has none (the sheet's Cancel stops it), and succeeds once it has one.
const backend = {
  hasPasskey: false,
  hasRecovery: false,
  attempts: 0,
  stop: null as ((e: unknown) => void) | null,
  registerFails: false,
};
const invoke = vi.fn(async (cmd: string) => {
  switch (cmd) {
    case "agent_add":
      backend.attempts++;
      if (backend.hasPasskey) return "added";
      return new Promise((_, reject) => {
        backend.stop = reject;
      });
    case "presence_cancel":
      backend.stop?.("unauthorized: passkey confirmation: cancelled");
      backend.stop = null;
      return null;
    case "security_status":
      return {
        passkeys: [
          ...(backend.hasPasskey ? [{ credentialId: "pk1", recovery: false }] : []),
          ...(backend.hasRecovery ? [{ credentialId: "rk1", recovery: true }] : []),
        ],
      };
    case "passkey_register":
      if (backend.registerFails) throw "Windows Hello isn't set up on this device";
      backend.hasPasskey = true;
      return null;
    case "recovery_key_create":
      backend.hasRecovery = true;
      return "orbit maple harbor velvet";
    default:
      throw `unexpected ${cmd}`;
  }
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...(a as [string])) }));

import { invoke as ipcInvoke } from "@/lib/ipc";
import { PresenceSheet } from "./PresenceSheet";
import { PasskeyNeeded, PasskeySetupSheet } from "./PasskeySetupSheet";
import { PASSKEY_NEEDED, isNoPasskeyError, passkeySetupState } from "@/lib/passkeySetup";

const ask = (hasPasskey: boolean) =>
  act(async () => {
    handlers["presence://requested"]({
      payload: { kind: "agentUpserted", summary: "Add agent coder", digestShort: "1a2b", op: "get", via: "native", hasPasskey },
    });
  });

describe("a passkey asked for when the account has none", () => {
  beforeEach(() => {
    Object.assign(backend, { hasPasskey: false, hasRecovery: false, attempts: 0, stop: null, registerFails: false });
    invoke.mockClear();
  });

  it("explains it, sets one up in place and runs the action again", async () => {
    render(
      <>
        <PresenceSheet />
        <PasskeySetupSheet />
      </>,
    );
    const action = ipcInvoke<string>("agent_add", { name: "coder" });
    await ask(false);
    const sheet = screen.getByTestId("presence-no-passkey");
    expect(sheet).toHaveTextContent(PASSKEY_NEEDED);
    expect(sheet).toHaveTextContent("Add agent coder");
    // No digest or event details: the person has nothing to match yet.
    expect(screen.queryByTestId("presence-digest")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Set up passkey" }));
    expect(invoke).toHaveBeenCalledWith("presence_cancel");
    // The passkey, then the recovery key, then its words.
    expect(await screen.findByTestId("passkey-setup-words")).toHaveTextContent("orbit maple harbor velvet");
    expect(invoke).toHaveBeenCalledWith("passkey_register", { label: "Passkey" });
    expect(invoke).toHaveBeenCalledWith("recovery_key_create");
    expect(backend.attempts).toBe(1);

    await userEvent.click(screen.getByRole("button", { name: "I wrote them down" }));
    // The stopped action ran again, now with a passkey, and succeeded.
    await expect(action).resolves.toBe("added");
    expect(backend.attempts).toBe(2);
    expect(screen.queryByTestId("passkey-setup")).toBeNull();
    expect(passkeySetupState().step).toBe("closed");
  });

  it("lets the action fail as before when the setup is closed", async () => {
    backend.registerFails = true;
    render(
      <>
        <PresenceSheet />
        <PasskeySetupSheet />
      </>,
    );
    const action = ipcInvoke<string>("agent_add").catch((e) => `failed: ${e}`);
    await ask(false);
    await userEvent.click(screen.getByRole("button", { name: "Set up passkey" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Windows Hello isn't set up on this device");
    // What a passkey is, again, where it failed.
    expect(screen.getByTestId("passkey-setup")).toHaveTextContent("Windows Settings → Accounts → Sign-in options");
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await expect(action).resolves.toBe("failed: unauthorized: passkey confirmation: cancelled");
    expect(backend.attempts).toBe(1);
  });

  it("tries the setup again after a failure", async () => {
    backend.registerFails = true;
    render(<PasskeySetupSheet />);
    const ready = vi.fn();
    render(<PasskeyNeeded onReady={ready} />);
    await userEvent.click(screen.getByRole("button", { name: "Set up passkey" }));
    await screen.findByRole("alert");
    backend.registerFails = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByTestId("passkey-setup-words");
    await userEvent.click(screen.getByRole("button", { name: "I wrote them down" }));
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it("keeps the usual sheet for an account with a passkey", async () => {
    render(<PresenceSheet />);
    await ask(true);
    expect(screen.queryByTestId("presence-no-passkey")).toBeNull();
    expect(screen.getByTestId("presence-digest")).toHaveTextContent("1a2b");
    await act(async () => {
      screen.getByText("Cancel").click();
    });
  });

  it("runs the inline action's retry after the setup, skipping a recovery key already made", async () => {
    backend.hasRecovery = true;
    render(<PasskeySetupSheet />);
    const ready = vi.fn();
    render(<PasskeyNeeded onReady={ready} />);
    expect(screen.getByTestId("passkey-needed")).toHaveTextContent(PASSKEY_NEEDED);
    await userEvent.click(screen.getByRole("button", { name: "Set up passkey" }));
    await waitFor(() => expect(ready).toHaveBeenCalledTimes(1));
    expect(invoke).not.toHaveBeenCalledWith("recovery_key_create");
    expect(screen.queryByTestId("passkey-setup")).toBeNull();
  });

  it("lets other failures through untouched", async () => {
    await expect(ipcInvoke("nope")).rejects.toBe("unexpected nope");
  });

  it("recognises the refusals that mean no passkey yet", () => {
    expect(isNoPasskeyError("Refused: add a passkey first (Settings > Passkeys & keys): adding a computer is confirmed with it")).toBe(true);
    expect(isNoPasskeyError("No passkey or recovery key for your account here.")).toBe(true);
    expect(isNoPasskeyError("the relay is unreachable")).toBe(false);
  });
});
