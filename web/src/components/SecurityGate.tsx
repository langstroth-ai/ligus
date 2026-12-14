import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Modal } from "@/components/ui";
import { TurnOnSecuritySheet } from "@/components/TurnOnSecuritySheet";
import { isSecurityOff, securityStatus } from "@/lib/ipc/security";
import { shownWorkspace } from "@/lib/shownWorkspace";

/// What asks to turn security on first: each lets someone or something else in.
export type GateAction = "invite" | "computer" | "phone" | "box";

export const GATE_ACTION_TEXT: Record<GateAction, string> = {
  invite: "Inviting someone",
  computer: "Adding a computer",
  phone: "Adding a phone",
  box: "Admitting a box",
};

export const GATE_TITLE = "Turn on security first";

export function gateBody(action: GateAction): string {
  return `${GATE_ACTION_TEXT[action]} lets someone or something else into this workspace, so it needs a passkey and a recovery key first. It takes about a minute.`;
}

/// Whether the shown workspace is in local mode (security off). A failed or
/// missing status reads as "not local": the backend refuses with its own
/// sentence then, and the error path shows this gate.
export async function inLocalMode(): Promise<boolean> {
  try {
    return (await securityStatus())?.localMode === true;
  } catch {
    return false;
  }
}

/// The gate's words and its two buttons, without a frame.
export function GateBody({ action, onSetUp, onNotNow }: { action: GateAction; onSetUp: () => void; onNotNow: () => void }) {
  return (
    <div className="space-y-3" data-testid="security-gate">
      <h2 className="ligus-title">{GATE_TITLE}</h2>
      <p className="text-sm">{gateBody(action)}</p>
      <div className="flex justify-end gap-2">
        <Button onClick={onNotNow}>Not now</Button>
        <Button variant="primary" onClick={onSetUp}>
          Set up
        </Button>
      </div>
    </div>
  );
}

type Phase = "idle" | "gate" | "turnOn";

/// The gate for a button: `guard(run)` runs `run` at once when security is
/// on, and otherwise shows "Turn on security first" (Set up opens Turn on
/// security, then runs `run`; Not now runs `onCancel`). `ask(run)` shows the
/// gate without checking (after the backend refused with its security-off
/// sentence). Render `sheet` once, anywhere.
export function useGateState() {
  const [phase, setPhase] = useState<Phase>("idle");
  const pending = useRef<{ run: () => void; cancel?: () => void } | null>(null);
  const ask = useCallback((run: () => void, onCancel?: () => void) => {
    pending.current = { run, cancel: onCancel };
    setPhase("gate");
  }, []);
  const guard = useCallback(
    (run: () => void, onCancel?: () => void) => {
      void inLocalMode().then((local) => (local ? ask(run, onCancel) : run()));
    },
    [ask],
  );
  const notNow = () => {
    const p = pending.current;
    pending.current = null;
    setPhase("idle");
    p?.cancel?.();
  };
  const turnedOn = () => {
    const p = pending.current;
    pending.current = null;
    setPhase("idle");
    p?.run();
  };
  return { phase, setPhase, guard, ask, notNow, turnedOn };
}

/// `useSecurityGate(action)`: `{ guard, sheet }` (plus `ask`, for the error
/// path). See `useGateState`.
export function useSecurityGate(action: GateAction): {
  guard(run: () => void, onCancel?: () => void): void;
  ask(run: () => void, onCancel?: () => void): void;
  sheet: ReactNode;
} {
  const g = useGateState();
  let sheet: ReactNode = null;
  if (g.phase === "gate")
    sheet = (
      <Modal
        onClose={g.notNow}
        overlayClassName="z-[950] flex items-center justify-center p-4"
        overlayStyle={{ background: "color-mix(in srgb, var(--ligus-ink) 35%, transparent)" }}
        panelClassName="w-[420px] max-w-full rounded-2xl border p-5 shadow-2xl"
        panelStyle={{ borderColor: "var(--ligus-line)", background: "var(--ligus-panel)", color: "var(--ligus-ink)" }}
      >
        <div role="dialog" aria-label={GATE_TITLE}>
          <GateBody action={action} onSetUp={() => g.setPhase("turnOn")} onNotNow={g.notNow} />
        </div>
      </Modal>
    );
  else if (g.phase === "turnOn") sheet = <TurnOnSecuritySheet onClose={g.notNow} onDone={g.turnedOn} />;
  return { guard: g.guard, ask: g.ask, sheet };
}

/// Inside a gated panel: hand it an error, and if it is the backend's
/// security-off refusal the panel shows the gate (true) instead of the error.
const GateFallback = createContext<(err: unknown) => boolean>(() => false);
export const useSecurityOffFallback = () => useContext(GateFallback);

/// A panel that lets someone or something in (add a computer, a phone, admit
/// a box): its content renders only once security is on. While it's off the
/// panel shows "Turn on security first" in its place; Set up turns it on and
/// then shows the panel, Not now runs `onCancel`. `workspaceId`, when it
/// isn't the shown workspace, skips the check (the status is the shown
/// workspace's); the error path still catches the backend's refusal.
export function SecurityGated({
  action,
  onCancel,
  workspaceId,
  children,
}: {
  action: GateAction;
  onCancel: () => void;
  workspaceId?: string;
  children: ReactNode;
}) {
  const [state, setState] = useState<"checking" | "gate" | "turnOn" | "open">("checking");
  useEffect(() => {
    let live = true;
    if (workspaceId && workspaceId !== shownWorkspace()) {
      setState("open");
      return;
    }
    void inLocalMode().then((local) => live && setState(local ? "gate" : "open"));
    return () => {
      live = false;
    };
  }, [workspaceId]);
  const fallback = useCallback((err: unknown) => {
    if (!isSecurityOff(err)) return false;
    setState("gate");
    return true;
  }, []);
  if (state === "checking") return null;
  if (state === "open") return <GateFallback.Provider value={fallback}>{children}</GateFallback.Provider>;
  return (
    <>
      <GateBody action={action} onSetUp={() => setState("turnOn")} onNotNow={onCancel} />
      {state === "turnOn" && (
        <TurnOnSecuritySheet
          // Left half way (Finish later after the passkey): security is on,
          // so the panel opens; left before it, the gate stays.
          onClose={() => void inLocalMode().then((local) => setState(local ? "gate" : "open"))}
          onDone={() => setState("open")}
        />
      )}
    </>
  );
}
