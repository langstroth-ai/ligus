import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";
import { shownWorkspace } from "@/lib/shownWorkspace";

// ── My devices (a `ligus serve` box enrolled as one of your devices) ─────────

export interface DeviceCodeDto {
  deviceId: string;
  label: string;
  /** Compare with the box's terminal (`ligus serve enroll` prints it). */
  fingerprint: string;
  knownWorkspace: boolean;
  alreadyMine: boolean;
  revoked: boolean;
  /** The box's own pre-enrollment member, retired on approval if asked. */
  replacesMember: { memberId: string; displayName: string } | null;
}
export interface MyDeviceDto {
  deviceId: string;
  label: string;
  fingerprint: string;
  thisDevice: boolean;
  revoked: boolean;
  lastSeen: string | null;
  /** A phone (its certificate is the phone tier). */
  phone: boolean;
  /** The label is a real name, not the "Device 1a2b3c4d" fallback. */
  named: boolean;
  /** One quiet line when another member also certified this device's key, or it never finished linking. */
  note?: string;
  /** Approved here but it never wrote anything: offered as Remove. */
  neverWritten?: boolean;
  /** It receives the workspace key without quantum protection (it runs an older Ligus). */
  classicalKeys?: boolean;
  /** Pending (approved, nothing written), Active, Idle (no signature or beat for 30 days) or Revoked. */
  state?: DeviceState;
  /** Active here, already revoked in these other workspaces: a revocation to finish. */
  revokedIn?: string[];
  /** Revoked here, still active in these other workspaces: a revocation to finish. */
  activeIn?: string[];
}
export type DeviceState = "pending" | "active" | "idle" | "revoked";
export interface DeviceRequestDto {
  hostId: string;
  label: string;
}
export interface ApproveDeviceDto {
  retired: string | null;
  retireError: string | null;
}
/// Parse an enrollment code (`hivedev1:…`) to show before approving it.
export const inspectDeviceCode = (code: string) => invoke<DeviceCodeDto>("inspect_device_code", { code });
/// Approve a box as one of your devices (signs its certificate with your
/// account key); `retireMember` also removes its separate member.
export const approveDevice = (code: string, retireMember: boolean) =>
  invoke<ApproveDeviceDto>("approve_device", { code, retireMember });
export const listMyDevices = () => invoke<MyDeviceDto[]>("list_my_devices");
/** One workspace on the Revoke everywhere sheet: `active` (to revoke) or `revoked` (already). */
export interface RevokeRowDto {
  workspaceId: string;
  name: string;
  state: "active" | "revoked";
}
export interface RevokePlanDto {
  deviceId: string;
  rows: RevokeRowDto[];
}
/** One step: `revoked` (and on the relay), `waiting` (written here, not on the relay yet), `alreadyRevoked`, or `failed` (nothing written). */
export interface RevokeStepDto {
  workspaceId: string;
  state: "revoked" | "waiting" | "alreadyRevoked" | "failed";
  message: string | null;
}
/// Every workspace on this computer where the device is one of yours.
export const revokeEverywherePlan = (deviceId: string) => invoke<RevokePlanDto>("revoke_everywhere_plan", { deviceId });
/// Revoke it in one workspace (`index` of `total`, for the passkey sheet), then push.
export const revokeDeviceInWorkspace = (deviceId: string, workspaceId: string, index: number, total: number) =>
  invoke<RevokeStepDto>("revoke_device_in_workspace", { deviceId, workspaceId, index, total });
/// Send a `waiting` workspace's revocation to its relay again.
export const revokeRetrySync = (workspaceId: string) => invoke<RevokeStepDto>("revoke_retry_sync", { workspaceId });
/** "Show my device names here" in the workspace the view shows. */
export interface DeviceNamesDto {
  shown: boolean;
  choice: boolean | null;
  alone: boolean;
  local: boolean;
}
export const deviceNamesStatus = () => invoke<DeviceNamesDto>("device_names_status", { workspaceId: shownWorkspace() });
/// `on`: your choice; `null`: back to the default (on while you're alone here).
export const setDeviceNamesShown = (on: boolean | null) =>
  invoke<DeviceNamesDto>("set_device_names_shown", { workspaceId: shownWorkspace(), on });
/// Rename one of your devices: a synced name every member sees; empty clears it.
export const renameDevice = (deviceId: string, label: string) => invoke<void>("rename_device", { deviceId, label });

/// Another computer's link request (`liguslink1:`), as Add a computer shows it.
export interface ComputerRequestDto {
  deviceId: string;
  label: string;
  /** Compare with the computer's screen. */
  fingerprint: string;
  alreadyMine: boolean;
  revoked: boolean;
  /** Already in the workspace as someone else (their name): it signed as them. */
  someoneElses: string | null;
  /** Members who certified this computer's key without it acting for them: shown, never a refusal. */
  alsoCertifiedBy?: string[];
  /** The separate member this computer proved it was here. */
  previousMember: { memberId: string; displayName: string } | null;
  /** This desktop's fingerprint: the computer shows it when it redeems. */
  thisDesktop: string;
}
export interface ComputerGrantDto {
  /** `ligusgrant1:…`, sealed to the computer that asked. */
  grant: string;
  expiresInMinutes: number;
  thisDesktop: string;
  previousMember: { memberId: string; displayName: string } | null;
}
/// Check a computer's link request (nothing written).
export const inspectComputerRequest = (request: string) =>
  invoke<ComputerRequestDto>("inspect_computer_request", { request });
/// "Add a computer": certify it as one of your devices in the active
/// workspace (opens the passkey sheet) and get the grant to paste on it.
export const addComputer = (request: string, fingerprint: string) =>
  invoke<ComputerGrantDto>("add_computer", { request, fingerprint });
/// Remove the separate member a just-added computer was (its own passkey
/// confirmation).
export const removeDuplicateMember = (memberId: string) => invoke<void>("remove_duplicate_member", { memberId });

/// A phone's `ligusphone1:` code, checked (nothing written).
export interface PhoneCodeDto {
  /// The phone's workspace device id, as the phone presents it.
  deviceId: string;
  label: string;
  /// Compare with the phone's screen (Settings > This phone).
  fingerprint: string;
  standing: "new" | "alreadyMine" | "revoked" | "conflict";
  /// Why it can't be certified (revoked, conflict).
  problem: string | null;
  workspaceId: string;
}
/// Check a phone code: its signature, key and where the device stands here.
export const inspectPhoneCode = (code: string) => invoke<PhoneCodeDto>("inspect_phone_code", { code });
/// "Add this phone": certify the phone as one of your devices (the phone
/// tier). Opens the passkey sheet; refused without your passkey. Returns the
/// certified device id.
export const certifyPhoneCode = (code: string, fingerprint: string, workspaceId: string) =>
  invoke<string>("certify_phone_code", { code, fingerprint, workspaceId });
/// "Add a phone" by QR (the phone scans this desktop's code). The offer lives
/// in the app's memory only; the page gets the QR as an SVG image, never as
/// text.
export interface EnrollAccountDto {
  /// Who the phone will act as.
  displayName: string;
  role: string;
  workspaceName: string;
  /// Another current member here has the same display name.
  nameCollision: boolean;
}
export interface PhoneEnrollOfferDto {
  /// The QR code as an SVG drawn by the app (black on white).
  qrSvg: string;
  rid: string;
  /// Unix seconds.
  expiresAt: number;
  account: EnrollAccountDto;
}
export interface EnrollPhoneDto {
  deviceId: string;
  /// The name the phone gives itself.
  label: string;
  fingerprint: string;
  standing: "new" | "alreadyMine" | "revoked" | "conflict";
  problem: string | null;
  /// The box that relayed the phone's request.
  via: string;
  /// One of your devices already has this name.
  duplicateLabel: boolean;
  /// The phone reset its key and names the phone it was: one of yours.
  /// Adding it offers to remove that one in the same step.
  replaces?: { deviceId: string; label: string } | null;
}
export interface PhoneEnrollPollDto {
  state: "none" | "waiting" | "request" | "aborted" | "expired";
  rid: string | null;
  expiresAt: number | null;
  phone: EnrollPhoneDto | null;
  /// "Add this phone" is enabled once this reaches 0 (the 5-second hold).
  holdRemainingMs: number | null;
}
export interface PhoneEnrollApprovedDto {
  deviceId: string;
  label: string;
  /// The desktop keeps watching for other phones until then (Unix seconds).
  watchingUntil: number;
  /// The phone's previous device was removed in the same step.
  replaced?: boolean;
  /// Why it wasn't (the phone is added either way).
  replaceError?: string | null;
}
/// One precheck finding: a stable `code` the panel turns into a link to the
/// fix, the words, and whether it stops Show code.
export interface PhoneEnrollPrecheckReasonDto {
  code: "localWorkspace" | "noRelay" | "notYourDevice" | "noAccount" | "noPasskey" | "noBox" | "noBoxOnline" | (string & {});
  text: string;
  blocking: boolean;
}
export interface PhoneEnrollPrecheckDto {
  ready: boolean;
  /// The blocking reasons' texts.
  missing: string[];
  /// Every finding, blocking or not (absent from older builds).
  reasons?: PhoneEnrollPrecheckReasonDto[];
}
export interface TripwirePhoneDto {
  deviceId: string;
  label: string;
  fingerprint: string;
}
/// Another phone answered a code after its phone was added.
export interface PhoneEnrollTripwireDto {
  rid: string;
  added: TripwirePhoneDto;
  other: TripwirePhoneDto;
}
/// Can this desktop add a phone by QR now (workspace, relay, passkey)?
export const phoneEnrollPrecheck = () => invoke<PhoneEnrollPrecheckDto>("phone_enroll_precheck");
/// Show code: a new offer; the window is content protected while it shows.
export const phoneEnrollOfferStart = () => invoke<PhoneEnrollOfferDto>("phone_enroll_offer_start");
/// Show the same offer's QR again after it was hidden.
export const phoneEnrollOfferShow = () => invoke<PhoneEnrollOfferDto>("phone_enroll_offer_show");
/// Hide the QR (the window lost focus); the offer stays.
export const phoneEnrollOfferHide = () => invoke<void>("phone_enroll_offer_hide");
/// Close the offer.
export const phoneEnrollOfferCancel = () => invoke<void>("phone_enroll_offer_cancel");
/// Look for the phone's request (call again only after the last one settled).
export const phoneEnrollOfferPoll = () => invoke<PhoneEnrollPollDto>("phone_enroll_offer_poll");
/// Add this phone: certify it with your passkey (after the hold).
export const phoneEnrollOfferApprove = (rid: string, fingerprint: string, replacePrevious = false) =>
  invoke<PhoneEnrollApprovedDto>("phone_enroll_offer_approve", { rid, fingerprint, replacePrevious });
/// Not my phone: answer declined and close the offer.
export const phoneEnrollOfferDecline = (rid: string) => invoke<void>("phone_enroll_offer_decline", { rid });
export const onPhoneEnrollTripwire = (cb: (e: PhoneEnrollTripwireDto) => void): Promise<UnlistenFn> =>
  listen<PhoneEnrollTripwireDto>("phone-enroll://tripwire", (evt) => cb(evt.payload));
/// Hosts naming you as their owner that you haven't approved yet.
export const listDeviceRequests = () => invoke<DeviceRequestDto[]>("list_device_requests");
/// Revoke one of your devices: every member stops accepting its events.
export const revokeMyDevice = (deviceId: string) => invoke<void>("revoke_my_device", { deviceId });

/// A phone a serve box reports it has paired (its sealed, signed report).
export interface DevicePairingDto {
  deviceId: string;
  hostId: string;
  hostLabel: string;
  /** The pairing's name on that box. */
  name: string;
  /** When the phone last talked to that box (unix seconds, to the minute). */
  lastSeen: number | null;
  reportedAt: number;
}
/// The phones the workspace's boxes report they have paired.
export const listDevicePairings = () => invoke<DevicePairingDto[]>("list_device_pairings");

/// One of your phones whose pairing with a box ended while it stays your
/// device: the box unpaired it (`by: "box"`) or the phone forgot the box
/// (`by: "phone"`). The Inbox asks whether to remove the device too.
export interface UnpairedPhoneDto {
  deviceId: string;
  name: string;
  hostId: string;
  hostLabel: string;
  by: "box" | "phone";
  /** When the pairing ended (unix seconds, to the minute). */
  at: number;
}
export const listUnpairedPhones = () => invoke<UnpairedPhoneDto[]>("list_unpaired_phones");
/// Keep the device: don't ask again about this unpairing.
export const keepUnpairedPhone = (hostId: string, deviceId: string, at: number) =>
  invoke<void>("keep_unpaired_phone", { hostId, deviceId, at });

export type RevocationStepState = "pending" | "done" | "failed" | "not_applicable";
export interface RevocationStep {
  state: RevocationStepState;
  detail?: string;
  at: number;
  attempts: number;
}
/// What one serve box did about a revoked phone device (its sealed report).
export interface DeviceRevocationDto {
  hostId: string;
  hostLabel: string;
  reportedAt: number;
  /** "revoked: tunnel cut, push removed, session ended" (or what's left). */
  summary: string;
  complete: boolean;
  deviceId: string;
  name: string;
  revokedAt: number;
  tunnel: RevocationStep;
  push: RevocationStep;
  session: RevocationStep;
}
/// Phone revocation status reported by the boxes the phone was paired with.
export const listDeviceRevocations = () => invoke<DeviceRevocationDto[]>("list_device_revocations");
/// Ask those boxes to retry the unfinished steps now.
export const retryDeviceRevocation = (deviceId: string) => invoke<void>("retry_device_revocation", { deviceId });
