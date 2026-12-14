import { useContext, useEffect, useState, type ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { Button, Modal } from "@/components/ui";
import { errMsg } from "@/components/Toast";
import { passkeyRegister, recoveryKeyCreate, securityStatus, workspaceRulesSet, type SecurityStatusDto } from "@/lib/ipc";

/// The rules a workspace moves to when security is turned on below them.
export const CURRENT_RULES = 6;

type Step = "loading" | "passkey" | "recovery" | "words" | "rules" | "done";

/// Which step comes first for a status: a step already done (a passkey
/// registered, a recovery key made) is skipped, so a turn-on left half way
/// picks up where it stopped.
export function firstStep(st: SecurityStatusDto | null | undefined): Exclude<Step, "loading" | "words"> {
  const passkeys = st?.passkeys ?? [];
  if (!passkeys.some((p) => !p.recovery)) return "passkey";
  if (!passkeys.some((p) => p.recovery)) return "recovery";
  if (st?.rulesUpgradeNeeded) return "rules";
  return "done";
}

/// Whether the sheet lists step 3 (move to the current rules). While security
/// is off the backend can't say yet (it needs the end on the log), so an older
/// workspace's rules decide.
export function needsRulesStep(st: SecurityStatusDto | null | undefined): boolean {
  if (!st) return false;
  return Boolean(st.rulesUpgradeNeeded) || (Boolean(st.localMode) && st.rules < CURRENT_RULES);
}

export const STEP_PASSKEY = "1. Create a passkey";
export const STEP_RECOVERY = "2. Save your recovery key";
export const STEP_RULES = "3. Move this workspace to the current rules";
export const TURN_ON_FAILED = "No passkey was created, so nothing changed. Security is still off.";
/** Said before the passkey: the step that can't be taken back. */
export const ONE_WAY = "Once your passkey is created, security stays on for this workspace. It can't be turned off again.";
/** Said when leaving after the passkey but before the recovery key. */
export const FINISH_LATER_WARNING =
  "Security is on now. Until you save a recovery key, a lost passkey can't be replaced, and the changes that need it stay locked. Finish any time in Settings → Passkeys & keys.";

/// "Turn on security": a passkey, the recovery key's words (shown once), and
/// for an older workspace the move to the current rules. Each is one
/// confirmation in the system passkey dialog. If the passkey isn't created,
/// nothing is written and security stays off. Once it is, security stays on:
/// the sheet says so before, and after it Cancel becomes "Finish later" with
/// what a missing recovery key risks. `onDone` runs after "Security is on."
/// in place of `onClose` (the action that asked for it carries on).
/// `above`: opened from the passkey sheet, which a step inside Settings or
/// its dialogs (z-[990]) may have asked for, so it goes over those too.
export function TurnOnSecuritySheet({ onClose, onDone, above = false }: { onClose: () => void; onDone?: () => void; above?: boolean }) {
  const qc = useContext(QueryClientContext);
  const [step, setStep] = useState<Step>("loading");
  const [rulesStep, setRulesStep] = useState(false);
  const [words, setWords] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    void qc?.invalidateQueries({ queryKey: ["security-status"] });
    void qc?.invalidateQueries({ queryKey: ["setup-checklist"] });
  };

  useEffect(() => {
    let live = true;
    securityStatus()
      .then((st) => {
        if (!live) return;
        setRulesStep(needsRulesStep(st));
        setStep(firstStep(st));
      })
      .catch(() => live && setStep("passkey"));
    return () => {
      live = false;
    };
  }, []);

  const run = async (f: () => Promise<void>, failed?: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(failed ?? errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const createPasskey = () =>
    run(async () => {
      await passkeyRegister("Passkey");
      refresh();
      setStep("recovery");
    }, TURN_ON_FAILED);

  const createRecovery = () =>
    run(async () => {
      setWords(await recoveryKeyCreate());
      refresh();
      setStep("words");
    });

  // After the words: the backend now knows whether the rules must move.
  const wroteThemDown = () =>
    run(async () => {
      setWords(null);
      let next: Step = "done";
      try {
        const st = await securityStatus();
        if (st.rulesUpgradeNeeded) next = "rules";
      } catch {
        if (rulesStep) next = "rules";
      }
      setRulesStep((cur) => cur || next === "rules");
      setStep(next);
    });

  const moveRules = () =>
    run(async () => {
      await workspaceRulesSet(CURRENT_RULES);
      refresh();
      setStep("done");
    });

  // Done: the action that asked carries on (it closes the sheet), or the
  // sheet just closes.
  const finish = () => {
    refresh();
    if (onDone) onDone();
    else onClose();
  };

  // The words are shown once: the sheet doesn't close on them by accident.
  const close = () => {
    if (step === "words") return;
    if (step === "done") finish();
    else onClose();
  };

  const order: Step[] = ["passkey", "recovery", "rules", "done"];
  const at = order.indexOf(step === "words" ? "recovery" : step);
  const mark = (s: Step) => (step !== "loading" && order.indexOf(s) < at ? "✓" : "");
  const item = (s: Step, text: string) => (
    <li className="flex items-center gap-2" aria-current={(step === s || (s === "recovery" && step === "words")) ? "step" : undefined}>
      <span aria-hidden className="w-3" style={{ color: "var(--ligus-success-ink)" }}>
        {mark(s)}
      </span>
      {text}
    </li>
  );

  let action: ReactNode = null;
  if (step === "passkey")
    action = (
      <Button variant="primary" size="md" disabled={busy} onClick={() => void createPasskey()}>
        Create a passkey
      </Button>
    );
  else if (step === "recovery")
    action = (
      <Button variant="primary" size="md" disabled={busy} onClick={() => void createRecovery()}>
        Create the recovery key
      </Button>
    );
  else if (step === "words")
    action = (
      <Button variant="primary" size="md" disabled={busy} onClick={() => void wroteThemDown()}>
        I wrote them down
      </Button>
    );
  else if (step === "rules")
    action = (
      <Button variant="primary" size="md" disabled={busy} onClick={() => void moveRules()}>
        Move to the current rules
      </Button>
    );
  else if (step === "done")
    action = (
      <Button variant="primary" size="md" onClick={finish}>
        {onDone ? "Continue" : "Done"}
      </Button>
    );

  return (
    // Above Settings and the sheets that ask for it (z-[900]); below the
    // passkey sheet (z-[995]), which each step opens.
    <Modal
      onClose={close}
      overlayClassName={`${above ? "z-[993]" : "z-[960]"} flex items-center justify-center p-4`}
      overlayStyle={{ background: "color-mix(in srgb, var(--ligus-ink) 35%, transparent)" }}
      panelClassName="w-[440px] max-w-full rounded-2xl border p-5 space-y-3 shadow-2xl"
      panelStyle={{ borderColor: "var(--ligus-line)", background: "var(--ligus-panel)", color: "var(--ligus-ink)" }}
    >
      <div role="dialog" aria-label="Turn on security" className="space-y-3" data-testid="turn-on-security">
        <h2 className="ligus-title">Turn on security</h2>
        {/* The steps show once the status is read, so step 3 never pops in late. */}
        {step !== "loading" && (
          <ol className="space-y-1 text-sm">
            {item("passkey", STEP_PASSKEY)}
            {item("recovery", STEP_RECOVERY)}
            {rulesStep && item("rules", STEP_RULES)}
          </ol>
        )}
        {step === "words" && words && (
          <div className="space-y-2">
            <p className="text-xs text-ink-soft">Write down your recovery key and keep it somewhere safe. It is shown once.</p>
            <code className="block whitespace-pre-wrap rounded-lg border p-2 text-xs" style={{ borderColor: "var(--ligus-line)" }} data-testid="turn-on-recovery-words">
              {words}
            </code>
          </div>
        )}
        {step === "passkey" && (
          <p className="text-xs text-ink-soft" data-testid="turn-on-one-way">
            {ONE_WAY}
          </p>
        )}
        {step === "recovery" && (
          <p className="text-xs" style={{ color: "var(--ligus-warn-ink)" }} data-testid="turn-on-finish-later-warning">
            {FINISH_LATER_WARNING}
          </p>
        )}
        {step === "done" && (
          <p className="text-sm" data-testid="turn-on-done">
            Security is on.
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs" style={{ color: "var(--ligus-warn-ink)" }}>
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          {/* Before the passkey nothing is written: Cancel. After it
              security is on for good: Finish later. */}
          {step !== "done" && step !== "words" && <Button onClick={onClose}>{step === "passkey" || step === "loading" ? "Cancel" : "Finish later"}</Button>}
          {action}
        </div>
      </div>
    </Modal>
  );
}
