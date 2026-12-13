import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";
import type { WorkspaceInfoDto } from "./workspaces";

/// The first run's answer to "Is this your first device with Ligus?":
/// `first` (start here) or `link` (already uses Ligus on another device).
export type FirstRunPath = "first" | "link";
export const setFirstRunPath = (path: FirstRunPath) => invoke<void>("set_first_run_path", { path });
/// The person's first workspace, made once by the first run and made active.
/// Running the first run again reuses it instead of founding another.
export const firstRunWorkspace = (name: string) => invoke<WorkspaceInfoDto>("first_run_workspace", { name });
/// The invite guard: whether the join screen should hint "Looks like you
/// already use Ligus. Link this device instead." for this invite or short
/// code. A hint only; joining still works.
export const inviteLinkHint = (code: string) => invoke<boolean>("invite_link_hint", { code });

/// "I already use Ligus": this desktop links itself to the person's account
/// (`app/src/link_request_ui.rs`). `phase` says where it stands: idle,
/// waiting, code, approving, checking, confirmPerson, paste,
/// confirmApprover, linking, linked, noMailbox or failed.
export type LinkFlowDto = {
  phase: string;
  request: string | null;
  fingerprint: string | null;
  label: string | null;
  code: string | null;
  codeSpelled: string | null;
  claimedName: string | null;
  claimedFingerprint: string | null;
  personName: string | null;
  workspaceName: string | null;
  workspaceId: string | null;
  approverFingerprint: string | null;
  notice: string | null;
  error: string | null;
  canRetry: boolean;
  /// When the other device brings more than one workspace: each one, the
  /// first one first ("Linking 3 workspaces…"). Empty for one workspace.
  workspaces?: LinkWsDto[];
};
/// One workspace of a link that brings several. `state`: waiting, checking,
/// ready, linking, linked, failed (with `canRetry`) or notIncluded.
export type LinkWsDto = {
  workspaceId: string;
  name: string;
  state: string;
  error: string | null;
  canRetry: boolean;
};
export const linkRequestStatus = () => invoke<LinkFlowDto>("link_request_status");
/// Post this desktop's link request to the approval address the other
/// device shows, or to the one behind the short code it shows (`K7Q-4MX`),
/// typed for `relay` (the community relay when left out).
export const linkRequestStart = (address: string, relay?: string, name?: string) =>
  invoke<LinkFlowDto>("link_request_start", { address, ...(relay ? { relay } : {}), ...(name?.trim() ? { name: name.trim() } : {}) });

/// My devices > Add a computer: "Link a device: code K7Q-4MX"
/// (`app/src/link_code_ui.rs`). `state`: idle, posting, live, used (the
/// new device typed it: its request comes to the Inbox), expired, noRoutes
/// (the relay has no short codes: `address` is the approval address to give
/// instead) or failed (`error`).
export type LinkCodeDto = {
  state: string;
  workspaceId: string;
  code: string | null;
  codeSpelled: string | null;
  /// The code's relay when it isn't the community relay.
  relay: string | null;
  expiresAt: number | null;
  notice: string | null;
  error: string | null;
  address: string | null;
};
export const linkCodeShow = (workspaceId: string) => invoke<LinkCodeDto>("link_code_show", { workspaceId });
export const linkCodeStatus = () => invoke<LinkCodeDto>("link_code_status");
export const linkCodeClose = () => invoke<LinkCodeDto>("link_code_close");
export const onLinkCodeChanged = (cb: (v: LinkCodeDto) => void): Promise<UnlistenFn> =>
  listen<LinkCodeDto>("link-code://changed", (e) => cb(e.payload));
export const linkRequestCodesMatch = (matches: boolean) => invoke<LinkFlowDto>("link_request_codes_match", { matches });
export const linkRequestLinkAs = (yes: boolean) => invoke<LinkFlowDto>("link_request_link_as", { yes });
export const linkRequestCancel = () => invoke<LinkFlowDto>("link_request_cancel");
/// The paste path: a request to copy to the other device, then its code back.
export const linkRequestPaste = () => invoke<LinkFlowDto>("link_request_paste");
export const linkRequestOpenGrant = (grant: string) => invoke<LinkFlowDto>("link_request_open_grant", { grant });
export const linkRequestRedeem = () => invoke<LinkFlowDto>("link_request_redeem");
/// Try one workspace of a link again (a `failed` row with `canRetry`).
export const linkRequestRetry = (workspaceId: string) => invoke<LinkFlowDto>("link_request_retry", { workspaceId });
export const onLinkFlowChanged = (cb: (v: LinkFlowDto) => void): Promise<UnlistenFn> =>
  listen<LinkFlowDto>("link://changed", (e) => cb(e.payload));
