// Setting up a passkey at the moment something needs one.
//
// A person who skipped the passkey at first run meets it later, when an
// action asks for it (adding or changing an agent, adding a device). Instead
// of a dead end, the app says what a passkey is and runs the same setup as
// the first run and Settings → Passkeys & keys: a passkey, then a recovery
// key. When the setup was started from a passkey request, the action that
// asked is stopped (it fails as a cancelled confirmation does); once the
// setup is done, the sheet asks the person to do it again. It is never run
// again for them: an action may have done part of its work before it asked.
//
// This only changes what the person sees.
// What needs a passkey, and what a passkey allows, is up to the workspace's
// rules, unchanged.

import { useSyncExternalStore } from "react";
import { onPresenceDone, passkeyRegister, recoveryKeyCreate, securityStatus } from "@/lib/ipc";

/// The one explanation, wherever a passkey is missing.
export const PASSKEY_NEEDED =
  "This needs a passkey: a sign-in your computer or phone keeps for you. On Windows, set up Windows Hello (a PIN is enough) in Windows Settings → Accounts → Sign-in options, or use your phone or a security key.";

/// Steps that are the person's own: nobody else's passkey can do them
/// (their vote, their own devices, keys and membership).
const OWN_STEPS = new Set([
  "proposalVoteCast",
  "passkeyRegistered",
  "passkeyRemoved",
  "accountKeyRegistered",
  "accountKeyRotated",
  "deviceCertificateAdded",
  "deviceRevoked",
  "deviceLabelSet",
  "memberLeft",
  "profileUpdated",
  "identityLinkPublished",
  "identityLinkRemoved",
  "localModeEnded",
]);

/// Who else could do the step a passkey request is for (`kind`, the event
/// kind), or null when it is the person's own.
export function whoElseCan(kind: string): string | null {
  if (OWN_STEPS.has(kind)) return null;
  return "Someone else in this workspace who has a passkey and may make this change, such as an Admin, can also do it.";
}

/// Errors that mean "this account has no passkey here yet".
export function isNoPasskeyError(message: string): boolean {
  return /add a passkey first|no passkey or recovery key/i.test(message);
}

export type PasskeySetupState =
  | { step: "closed" }
  | { step: "working"; doing: "passkey" | "recovery" }
  | { step: "words"; words: string }
  | { step: "failed"; error: string }
  /// Set up after a stopped request: do `again` (its summary) once more.
  | { step: "done"; again: string };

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

/// How long to wait for the stopped request to end before setting up anyway.
export const CATCH_MS = 3_000;

// What to do after a finished setup: check again or retry (`then`, the
// caller's own, safe), or ask for the stopped action again (`again`).
let after: (() => void) | null = null;
let again: string | null = null;

/// Resolves when the passkey request in progress has ended (or after
/// CATCH_MS), so the setup's own passkey dialog doesn't start under it.
function requestEnded(): Promise<void> {
  return new Promise((resolve) => {
    let un: (() => void) | null = null;
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      un?.();
      resolve();
    };
    const timer = setTimeout(end, CATCH_MS);
    onPresenceDone(end)
      .then((u) => (over ? u() : (un = u)))
      .catch(() => {});
  });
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

/// Start the setup. `stopped`: it was started from the passkey request for
/// this action (its summary; call `presenceCancel()` right after): the action
/// fails, and once the setup is done the person is asked to do it again.
/// `then`: what to do after a setup that finished (check again, or retry an
/// action that was refused before it did anything).
export async function startPasskeySetup(opts: { stopped?: string; then?: () => void } = {}) {
  if (state.step !== "closed") return;
  after = opts.then ?? null;
  again = opts.stopped ?? null;
  set({ step: "working", doing: "passkey" });
  if (opts.stopped !== undefined) await requestEnded();
  await run();
}

/// "Try again" after a failed setup.
export function retryPasskeySetup() {
  if (state.step !== "failed") return;
  set({ step: "working", doing: "passkey" });
  void run();
}

/// Done (the recovery key's words written down): close and run `then`, or
/// say to do the stopped action again.
export function finishPasskeySetup() {
  const then = after;
  after = null;
  if (again !== null) {
    const what = again;
    again = null;
    set({ step: "done", again: what });
    return;
  }
  set(CLOSED);
  then?.();
}

/// Closed without finishing (or after "do it again"): nothing runs.
export function closePasskeySetup() {
  if (state.step === "working") return;
  after = null;
  again = null;
  set(CLOSED);
}
