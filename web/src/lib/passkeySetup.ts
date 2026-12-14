// Setting up a passkey at the moment something needs one.
//
// A person who skipped the passkey at first run meets it later, when an
// action asks for it (adding or changing an agent, adding a device). Instead
// of a dead end, the app says what a passkey is and runs the same setup as
// the first run and Settings → Passkeys & keys: a passkey, then a recovery
// key. When the setup was started from a passkey request, the command that
// asked is stopped and waits; once the setup is done it runs again.
//
// This only changes what the person sees and when a command is tried again.
// What needs a passkey, and what a passkey allows, is up to the workspace's
// rules, unchanged.

import { useSyncExternalStore } from "react";
import { passkeyRegister, recoveryKeyCreate, securityStatus, setCommandFailureHook } from "@/lib/ipc";

/// The one explanation, wherever a passkey is missing.
export const PASSKEY_NEEDED =
  "This needs a passkey: a sign-in your computer or phone keeps for you. On Windows, set up Windows Hello (a PIN is enough) in Windows Settings → Accounts → Sign-in options, or use your phone or a security key.";

/// Errors that mean "this account has no passkey here yet".
export function isNoPasskeyError(message: string): boolean {
  return /add a passkey first|no passkey or recovery key/i.test(message);
}

export type PasskeySetupState =
  | { step: "closed" }
  | { step: "working"; doing: "passkey" | "recovery" }
  | { step: "words"; words: string }
  | { step: "failed"; error: string };

const CLOSED: PasskeySetupState = { step: "closed" };
let state: PasskeySetupState = CLOSED;
const listeners = new Set<() => void>();

function set(next: PasskeySetupState) {
  state = next;
  listeners.forEach((l) => l());
}

export function passkeySetupState(): PasskeySetupState {
  return state;
}

export function usePasskeySetup(): PasskeySetupState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

/// How long to wait for the stopped command to fail before setting up anyway.
export const CATCH_MS = 3_000;

// The stopped command: caught once (its failure), then it waits here for the
// setup's end (true: run it again).
let catching: (() => void) | null = null;
let waiting: ((again: boolean) => void) | null = null;
let after: (() => void) | null = null;

function hold(error: unknown): Promise<boolean> | null {
  if (!catching || !/passkey|cancel/i.test(String(error instanceof Error ? error.message : error))) return null;
  const caught = catching;
  catching = null;
  caught();
  return new Promise((resolve) => {
    waiting = resolve;
  });
}

function release(again: boolean) {
  const w = waiting;
  waiting = null;
  setCommandFailureHook(null);
  w?.(again);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : typeof e === "string" ? e : String(e);
}

async function run() {
  try {
    const st = await securityStatus();
    if (!st.passkeys.some((p) => !p.recovery)) {
      set({ step: "working", doing: "passkey" });
      await passkeyRegister("Passkey");
    }
    if (st.passkeys.some((p) => p.recovery)) {
      finishPasskeySetup();
      return;
    }
    set({ step: "working", doing: "recovery" });
    set({ step: "words", words: await recoveryKeyCreate() });
  } catch (e) {
    set({ step: "failed", error: message(e) });
  }
}

/// Start the setup. `stoppedCommand`: it was started from a passkey request
/// (call `presenceCancel()` right after); the command that asked waits and
/// runs again when the setup is done. `then`: what to do after a setup that
/// finished (check again, retry an action).
export async function startPasskeySetup(opts: { stoppedCommand?: boolean; then?: () => void } = {}) {
  if (state.step !== "closed") return;
  after = opts.then ?? null;
  set({ step: "working", doing: "passkey" });
  if (opts.stoppedCommand) {
    setCommandFailureHook(hold);
    // The stopped command fails first and releases the app; then the setup.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        catching = null;
        resolve();
      }, CATCH_MS);
      catching = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
  await run();
}

/// "Try again" after a failed setup.
export function retryPasskeySetup() {
  if (state.step !== "failed") return;
  set({ step: "working", doing: "passkey" });
  void run();
}

/// Done (the recovery key's words written down): close, and run what waited.
export function finishPasskeySetup() {
  const then = after;
  after = null;
  set(CLOSED);
  release(true);
  then?.();
}

/// Closed without finishing: what waited fails as it did.
export function closePasskeySetup() {
  if (state.step === "working") return;
  after = null;
  catching = null;
  set(CLOSED);
  release(false);
}
