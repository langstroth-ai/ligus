import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";

/// Who is checking a request, as this device reads the claims.
export type ApprovalClaimDto =
  | { state: "unclaimed" }
  | { state: "mine" }
  | { state: "claimedBy"; name: string }
  | { state: "contested"; name: string | null };

/// A live request in a workspace's approval mailbox that this device can approve.
export interface ApprovalDto {
  workspaceId: string;
  workspaceName: string;
  rid: string;
  /// `presence`: a passkey hand-off (another device of yours sent one
  /// drafted change for your passkey).
  kind: "box" | "computer" | "phone" | "presence";
  label: string;
  /// The 80-bit fingerprint (Details only).
  fingerprint: string;
  createdAt: number;
  expiresAt: number;
  /// The approval address's relay.
  relay: string;
  claim: ApprovalClaimDto;
  /// Live requests of the same group in this workspace ("2 devices are asking").
  parallel: number;
  /// The phase of this device's session for it, if one is open.
  phase: ApprovalPhase | null;
  /// The label looks like an existing device or member name.
  nameClash?: boolean;
  /// A hand-off: what the change does (rendered from the draft) and the code
  /// the terminal printed.
  summary?: string | null;
  code?: string | null;
}

/// A device-local Inbox fact kept for a day.
export interface ApprovalFactDto {
  /// The request's rid (what dismisses it).
  key: string;
  /// `notMe`: you said Not me to a hand-off (the Inbox offers My devices).
  kind: "mismatch" | "didntFinish" | "notMe";
  workspaceId: string;
  label: string;
  at: number;
  /// The Inbox line and its "?", worded by the runtime.
  text?: string;
  help?: string;
}

export interface ApprovalsDto {
  requests: ApprovalDto[];
  facts: ApprovalFactDto[];
}

export type ApprovalPhase =
  | "waiting"
  | "code"
  | "confirming"
  | "passkey"
  | "approved"
  | "mismatch"
  | "declined"
  | "expired"
  | "didntFinish"
  | "ended"
  | "failed";

/// An approval open on this device.
export interface ApprovalSessionDto {
  rid: string;
  workspaceId: string;
  kind: "box" | "computer" | "phone" | "presence";
  label: string;
  fingerprint: string;
  relay: string;
  createdAt: number;
  phase: ApprovalPhase;
  /// "K7Q4 M9X2": compared by eye, never copied.
  code: string | null;
  spelled: string | null;
  expiresAt: number | null;
  /// When the code appeared (the 3-second hold starts here).
  codeAt: number | null;
  message: string | null;
  /// A hand-off: what the change does, from the draft, and its event kind.
  summary?: string | null;
  changeKind?: string | null;
  /// A computer link: the person's other workspaces it brings.
  more?: ApprovalMoreDto[];
  /// Which passkey is up when there is more than one ("2 of 3").
  step?: string | null;
}

/// One more workspace a computer link brings. `state`: offered, skipped
/// (this device can't add the computer there), leftOut (too many at once),
/// notTaken (the computer keeps one workspace), adding, added, notAdded.
export interface ApprovalMoreDto {
  workspaceId: string;
  name: string;
  state: string;
  message: string | null;
}

/// A workspace's approval address (`ligusaddr1:`): not a secret.
export interface ApprovalAddressDto {
  address: string;
  relay: string;
  canReset: boolean;
}

export const listApprovals = () => invoke<ApprovalsDto>("list_approvals");
export const approvalDismissFact = (key: string) => invoke<void>("approval_dismiss_fact", { key });
export const getApprovalAddress = (workspaceId: string) => invoke<ApprovalAddressDto>("get_approval_address", { workspaceId });
export const resetApprovalAddress = (workspaceId: string) => invoke<ApprovalAddressDto>("reset_approval_address", { workspaceId });
/// Pasted request text that is a live request: run the code match for it.
export const approvalMatchPaste = (text: string) => invoke<{ workspaceId: string; rid: string } | null>("approval_match_paste", { text });
export const approvalSession = (rid: string) => invoke<ApprovalSessionDto | null>("approval_session", { rid });
export const approvalOpen = (workspaceId: string, rid: string) => invoke<ApprovalSessionDto>("approval_open", { workspaceId, rid });
export const approvalCodesMatch = (rid: string) => invoke<ApprovalSessionDto>("approval_codes_match", { rid });
export const approvalDontMatch = (rid: string) => invoke<ApprovalSessionDto>("approval_dont_match", { rid });
export const approvalExpire = (rid: string) => invoke<ApprovalSessionDto>("approval_expire", { rid });
export const approvalEnd = (workspaceId: string, rid: string) => invoke<void>("approval_end", { workspaceId, rid });
export const approvalDecline = (workspaceId: string, rid: string) => invoke<void>("approval_decline", { workspaceId, rid });
export const approvalForget = (rid: string) => invoke<void>("approval_forget", { rid });
export const onApprovalsChanged = (cb: () => void): Promise<UnlistenFn> => listen("approvals://changed", () => cb());
export const onApprovalSession = (cb: (s: ApprovalSessionDto) => void): Promise<UnlistenFn> =>
  listen<ApprovalSessionDto>("approvals://session", (evt) => cb(evt.payload));
