import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";

// ── Guided setup (`ligus_runtime::setup`; app/src/setup_ui.rs) ────────────

export type SetupFlowId = "agent" | "tool" | "folder" | "box" | "phone" | "invite" | "relay";
export type SetupFlowDef = {
  id: SetupFlowId;
  title: string;
  summary: string;
  /// One line behind the (i).
  why: string;
  keywords: string;
  minRole: string | null;
  personSteps: boolean;
};
/// `fix`: a disabled choice a picker keeps shown, dimmed with its hint
/// (where the harness can't run at all), and what to do instead.
export type SetupChoice = { value: string; label: string; hint?: string; disabled?: boolean; fix?: string };
export type SetupField = {
  id: string;
  label: string;
  type: "text" | "choice" | "multi" | "suggest" | "secret" | "path" | "toggle";
  options?: SetupChoice[];
  required: boolean;
  default?: string;
  help?: string;
  /// Shown only when another field has one of these values.
  when?: [string, string[]];
  /// One line under the field for the current inputs ("Turns run on box-1.").
  note?: string;
};
export type SetupStep = { id: string; title: string; kind: "input" | "person" | "verify"; fields?: SetupField[]; where?: string };
export type SetupCheck = { id: string; title: string; status: "ok" | "warn" | "fail" | "skip"; detail: string; fix?: string; notes?: string[] };
export type SetupForm = {
  flow: SetupFlowDef;
  preflight: SetupCheck[];
  blocked: boolean;
  steps: SetupStep[];
  /// The one button's label ("Add @coder").
  action?: string;
  /// Passkey confirmations the run will ask for (2: "Confirm 1 of 2").
  confirmations?: number;
};
export type SetupStatus = { flow: SetupFlowDef; progress: "done" | "waiting" | "todo" | "unavailable"; detail: string };
/// A run: a `ligus.checks.v1` report plus the flow's outcome.
export type SetupOutcome = {
  schema: string;
  command: string;
  ok: boolean;
  exitCode: number;
  checks: SetupCheck[];
  next: string[];
  flow: SetupFlowId;
  done: boolean;
  dryRun: boolean;
  results: Record<string, string>;
};

export const setupFlows = () => invoke<SetupFlowDef[]>("setup_flows");
export const setupStatus = () => invoke<SetupStatus[]>("setup_status");

// ── Set up Ligus: the checklist every surface shows (`ligus.setup.v1`) ──────
/// "home" shows only when this device's relay or base branch differs from the
/// workspace home an Admin published.
export type SetupRowId = "you" | "passkey" | "device" | "sandbox" | "devices" | "phone" | "box" | "agents" | "workspace" | "home" | "cleanup";
/// done ✓, notSetUp ○ (grey: never chosen), attention • (amber). Never red.
export type SetupRowState = "done" | "notSetUp" | "attention";
export interface SetupRowAction {
  id: string;
  label: string;
}
export interface SetupRow {
  id: SetupRowId;
  title: string;
  state: SetupRowState;
  detail: string;
  action?: SetupRowAction;
  /// The fix the action shows, steps included (the sandbox row).
  fix?: string;
}
export type LeftoverKind =
  | "memberLeft"
  | "memberRetired"
  | "devicePending"
  | "deviceIdle"
  | "deviceRevoked"
  | "formerHost"
  | "legacyAgent"
  | "unpairedPhone"
  | "relayRoster";
export interface CleanupItem {
  /// `kind:id`, also the Remove from view key.
  key: string;
  kind: LeftoverKind;
  id: string;
  label: string;
  detail: string;
  action: { id: "remove" | "removeFromView"; label: string; passkey: boolean; confirm: string };
}
export interface SetupChecklist {
  schema: string;
  rows: SetupRow[];
  cleanup: CleanupItem[];
}
/// The rows for the active workspace (local and cheap: no network).
export const setupChecklist = () => invoke<SetupChecklist>("setup_checklist");
/// Remove a Clean up item from view on this device (`show`: bring it back).
export const setupHide = (key: string, show = false) => invoke<void>("setup_hide", { key, show });
/// Remove a former member's (or a revoked device's) host record: Admin, passkey.
export const setupRemoveHost = (hostId: string) => invoke<void>("setup_remove_host", { hostId });
export const setupForm = (flow: SetupFlowId, inputs: Record<string, string>) => invoke<SetupForm>("setup_form", { flow, inputs });
/// `secrets` are the masked fields: sent once, never stored by the page.
export const setupRun = (flow: SetupFlowId, inputs: Record<string, string>, secrets: Record<string, string>, dryRun = false) =>
  invoke<SetupOutcome>("setup_run", { flow, inputs, secrets, dryRun });
export const setupCancel = (flow: SetupFlowId) => invoke<void>("setup_cancel", { flow });
/// While a run asks for the passkey: which confirmation of how many, and what.
export type SetupConfirming = { step: number; of: number; what: string };
export const onSetupConfirming = (cb: (e: SetupConfirming) => void): Promise<UnlistenFn> =>
  listen<SetupConfirming>("setup-confirming", (evt) => cb(evt.payload));
