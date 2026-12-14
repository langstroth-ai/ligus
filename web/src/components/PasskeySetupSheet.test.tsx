import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const handlers: Record<string, ((e: { payload: unknown }) => void)[]> = {};
const emit = (name: string, payload: unknown) => (handlers[name] ?? []).slice().forEach((cb) => cb({ payload }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (e: { payload: unknown }) => void) => {
    (handlers[name] ??= []).push(cb);
    return Promise.resolve(() => {
      handlers[name] = handlers[name].filter((c) => c !== cb);
    });
  }),
}));

// A small backend. `implement_proposal` does its work first (a side effect:
// a patch applied, a command run) and then waits for a passkey confirmation
// while the account has none; the sheet's Cancel stops it. `send_message` is
// another command in flight (a message's run) that fails when a run is cancelled.
const backend = {
  hasPasskey: false,
  hasRecovery: false,
  attempts: 0,
  other: 0,
  stop: null as ((e: unknown) => void) | null,
  stopOther: null as ((e: unknown) => void) | null,
  registerFails: false,
  // The registration itself asks for a passkey (an account with only a
  // recovery key confirms it with that key).
  registerAsks: false,
};
const ask = (hasPasskey: boolean, summary = "Add agent coder") =>
  act(async () => {
    emit("presence://requested", { kind: "agentUpserted", summary, digestShort: "1a2b", op: "get", via: "native", hasPasskey });
  });
const invoke = vi.fn(async (cmd: string) => {
  switch (cmd) {
    case "implement_proposal":
      backend.attempts++;
      if (backend.hasPasskey) return "added";
      return new Promise((_, reject) => {
        backend.stop = reject;
      });
    case "send_message":
      backend.other++;
      return new Promise((_, reject) => {
        backend.stopOther = reject;
      });
    case "presence_cancel": {
      // Another command fails first, with "cancelled" in its message.
      backend.stopOther?.("the run was cancelled");
      backend.stopOther = null;
      const stop = backend.stop;
      backend.stop = null;
      setTimeout(() => {
        stop?.("unauthorized: passkey confirmation: cancelled");
        emit("presence://done", false);
      }, 0);
      return null;
    }
    case "presence_use_recovery": {
      const stop = backend.stop;
      backend.stop = null;
      stop?.(null);
      emit("presence://done", true);
      return null;
    }
    case "security_status":
      return {
        passkeys: [
          ...(backend.hasPasskey ? [{ credentialId: "pk1", recovery: false }] : []),
          ...(backend.hasRecovery ? [{ credentialId: "rk1", recovery: true }] : []),
        ],
      };
    case "passkey_register":
      if (backend.registerFails) throw "Windows Hello isn't set up on this device";
      if (backend.registerAsks)
        return new Promise((resolve, reject) => {
          backend.stop = (v: unknown) => {
            if (v === null) {
              backend.hasPasskey = true;
              resolve(null);
            } else reject(v);
          };
          emit("presence://requested", { kind: "passkeyRegistered", summary: "Register a passkey", digestShort: "3c4d", op: "get", via: "native", hasPasskey: false });
        });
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

import { implementProposal, sendMessage } from "@/lib/ipc";
import { NEEDS_SECURITY_ON, PresenceSheet } from "./PresenceSheet";
import { PasskeyNeeded, PasskeySetupSheet } from "./PasskeySetupSheet";
import { PASSKEY_NEEDED, closePasskeySetup, isNoPasskeyError, passkeySetupState, whoElseCan } from "@/lib/passkeySetup";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SECURITY_STATUS_KEY } from "@/lib/securityGate";

const sheets = () =>
  render(
    <>
      <PresenceSheet />
      <PasskeySetupSheet />
    </>,
  );

describe("a passkey asked for when the account has none", () => {
  beforeEach(() => {
    Object.assign(backend, {
      hasPasskey: false,
      hasRecovery: false,
      attempts: 0,
      other: 0,
      stop: null,
      stopOther: null,
      registerFails: false,
      registerAsks: false,
    });
    invoke.mockClear();
    act(() => closePasskeySetup());
  });

  it("explains it, sets one up in place and asks for the action again, without running it again", async () => {
    sheets();
    const action = implementProposal("s1", "p1").catch((e) => `failed: ${e}`);
    await ask(false);
    const sheet = screen.getByTestId("presence-no-passkey");
    expect(sheet).toHaveTextContent(PASSKEY_NEEDED);
    expect(sheet).toHaveTextContent("Add agent coder");
    // No digest or event details: the person has nothing to match yet.
    expect(screen.queryByTestId("presence-digest")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Set up passkey" }));
    expect(invoke).toHaveBeenCalledWith("presence_cancel");
    // The action fails as a cancelled confirmation does.
    await expect(action).resolves.toBe("failed: unauthorized: passkey confirmation: cancelled");
    // The passkey, then the recovery key, then its words.
    expect(await screen.findByTestId("passkey-setup-words")).toHaveTextContent("orbit maple harbor velvet");
    expect(invoke).toHaveBeenCalledWith("passkey_register", { label: "Passkey" });
    expect(invoke).toHaveBeenCalledWith("recovery_key_create");

    await userEvent.click(screen.getByRole("button", { name: "I wrote them down" }));
    // It may have done part of its work before it asked: never run it again
    // for the person; ask them to.
    expect(screen.getByTestId("passkey-setup-again")).toHaveTextContent("do what you were doing again: Add agent coder");
    expect(backend.attempts).toBe(1);
    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(screen.queryByTestId("passkey-setup")).toBeNull();
    expect(passkeySetupState().step).toBe("closed");
    expect(backend.attempts).toBe(1);
  });

  it("leaves other commands that fail meanwhile alone", async () => {
    sheets();
    const other = sendMessage("s2", "hello").catch((e) => `other failed: ${e}`);
    const action = implementProposal("s1", "p1").catch((e) => `failed: ${e}`);
    await ask(false);
    await userEvent.click(screen.getByRole("button", { name: "Set up passkey" }));
    await expect(other).resolves.toBe("other failed: the run was cancelled");
    await expect(action).resolves.toMatch(/^failed:/);
    await screen.findByTestId("passkey-setup-words");
    await userEvent.click(screen.getByRole("button", { name: "I wrote them down" }));
    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(backend.other).toBe(1);
    expect(backend.attempts).toBe(1);
  });

  it("an account with only a recovery key confirms the new passkey with it", async () => {
    backend.hasRecovery = true;
    backend.registerAsks = true;
    sheets();
    const action = implementProposal("s1", "p1").catch((e) => `failed: ${e}`);
    await ask(false);
    await userEvent.click(screen.getByRole("button", { name: "Set up passkey" }));
    await action;
    // The registration's own request: the recovery key, no second setup.
    await waitFor(() => expect(screen.getByTestId("presence-no-passkey")).toHaveTextContent("Register a passkey"));
    const sheet = screen.getByTestId("presence-no-passkey");
    expect(sheet).toHaveTextContent("Confirm the new passkey with your recovery key");
    expect(screen.queryByRole("button", { name: "Set up passkey" })).toBeNull();
    await userEvent.type(screen.getByLabelText("Recovery key words"), "orbit maple");
    await userEvent.click(screen.getByRole("button", { name: "Confirm with recovery key" }));
    expect(await screen.findByTestId("passkey-setup-again")).toHaveTextContent("Add agent coder");
    expect(backend.hasPasskey).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith("recovery_key_create");
    await userEvent.click(screen.getByRole("button", { name: "OK" }));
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

  it("says who else could do a shared step, but not the person's own vote", async () => {
    render(<PresenceSheet />);
    await ask(false);
    expect(screen.getByTestId("presence-who-else")).toHaveTextContent("Someone else in this workspace who has a passkey");
    await act(async () => {
      screen.getByText("Cancel").click();
      // The cancelled request ends (presence://done) before the next one.
      await new Promise((r) => setTimeout(r, 5));
    });
    await act(async () => {
      emit("presence://requested", { kind: "proposalVoteCast", summary: "Approve the proposal", digestShort: "5e6f", op: "get", via: "native", hasPasskey: false });
    });
    expect(screen.getByTestId("presence-no-passkey")).toHaveTextContent(PASSKEY_NEEDED);
    expect(screen.queryByTestId("presence-who-else")).toBeNull();
    expect(whoElseCan("deviceCertificateAdded")).toBeNull();
    await act(async () => {
      screen.getByText("Cancel").click();
      await new Promise((r) => setTimeout(r, 5));
    });
  });

  it("in local mode, says nothing about setting up a passkey", async () => {
    const qc = new QueryClient();
    qc.setQueryData(SECURITY_STATUS_KEY, { passkeys: [], localMode: true });
    render(
      <QueryClientProvider client={qc}>
        <PresenceSheet />
        <PasskeySetupSheet />
      </QueryClientProvider>,
    );
    // What local mode stands in for asks for a click, with no passkey talk.
    await act(async () => {
      emit("presence://requested", { kind: "agentUpserted", summary: "Add agent coder", digestShort: "1a2b", op: "confirm", via: "local" });
    });
    expect(screen.getByRole("dialog", { name: "Confirm" })).toBeInTheDocument();
    expect(screen.queryByText(PASSKEY_NEEDED)).toBeNull();
    expect(screen.queryByRole("button", { name: "Set up passkey" })).toBeNull();
    await act(async () => {
      screen.getByText("Cancel").click();
      await new Promise((r) => setTimeout(r, 5));
    });
    // Even a passkey request there doesn't offer the passkey setup or its
    // explanation: it says the step needs security on.
    await ask(false);
    expect(screen.queryByTestId("presence-no-passkey")).toBeNull();
    expect(screen.queryByText(PASSKEY_NEEDED)).toBeNull();
    expect(screen.queryByRole("button", { name: "Set up passkey" })).toBeNull();
    expect(screen.getByTestId("presence-security-off")).toHaveTextContent(NEEDS_SECURITY_ON);
    await act(async () => {
      screen.getByText("Cancel").click();
      await new Promise((r) => setTimeout(r, 5));
    });
  });

  it("a step that needs security on offers Turn on security, then asks for the step again", async () => {
    sheets();
    const action = implementProposal("s1", "p1").catch((e) => `failed: ${e}`);
    await act(async () => {
      emit("presence://requested", { kind: "memberRemoved", summary: "Remove Bea", digestShort: "1a2b", op: "get", via: "securityOff", hasPasskey: false, securityOff: true });
    });
    const sheet = screen.getByTestId("presence-security-off");
    expect(sheet).toHaveTextContent(NEEDS_SECURITY_ON);
    // No passkey prompt, digest, recovery key or passkey setup: nothing here can confirm it.
    expect(screen.queryByTestId("presence-digest")).toBeNull();
    expect(screen.queryByRole("button", { name: "Use recovery key" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Set up passkey" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Turn on security" }));
    expect(invoke).toHaveBeenCalledWith("presence_cancel");
    await expect(action).resolves.toBe("failed: unauthorized: passkey confirmation: cancelled");
    // The usual turn-on sheet: a passkey, then the recovery key.
    await userEvent.click(await screen.findByRole("button", { name: "Create a passkey" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create the recovery key" }));
    expect(await screen.findByTestId("turn-on-recovery-words")).toHaveTextContent("orbit maple harbor velvet");
    await userEvent.click(screen.getByRole("button", { name: "I wrote them down" }));
    await userEvent.click(await screen.findByRole("button", { name: "Continue" }));
    // Never run again for the person: they're asked to.
    expect(screen.getByTestId("presence-security-on-again")).toHaveTextContent("do what you were doing again: Remove Bea");
    expect(backend.attempts).toBe(1);
    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(screen.queryByTestId("presence-security-on-again")).toBeNull();
    expect(screen.queryByTestId("turn-on-security")).toBeNull();
    expect(backend.attempts).toBe(1);
  });

  it("Cancel on the security-off sheet refuses the step and opens nothing", async () => {
    sheets();
    const action = implementProposal("s1", "p1").catch((e) => `failed: ${e}`);
    await act(async () => {
      emit("presence://requested", { kind: "memberRemoved", summary: "Remove Bea", digestShort: "1a2b", op: "get", via: "securityOff", hasPasskey: false, securityOff: true });
    });
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect(action).resolves.toMatch(/^failed:/);
    expect(screen.queryByTestId("turn-on-security")).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith("passkey_register", expect.anything());
  });

  it("recognises the refusals that mean no passkey yet", () => {
    expect(isNoPasskeyError("Refused: add a passkey first (Settings > Passkeys & keys): adding a computer is confirmed with it")).toBe(true);
    expect(isNoPasskeyError("No passkey or recovery key for your account here.")).toBe(true);
    expect(isNoPasskeyError("the relay is unreachable")).toBe(false);
  });
});
