import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";
import type { WorkspaceInfoDto } from "./workspaces";

// ── People: co-members, DMs, invites (no directory, no handles) ───────────

/// Someone you share a workspace with, keyed by their random account id.
/// Names aren't unique: the safety code tells two people apart.
export interface CoMemberDto {
  accountId: string;
  displayName: string;
  avatarUrl: string | null;
  safetyCode: string | null;
  /// The shared workspaces disagree about their account key: nothing is
  /// sealed to them.
  keyConflict: boolean;
  /// Another co-member's name looks like this one (case, look-alike letters
  /// from other scripts): tell them apart by safety code.
  lookAlike?: boolean;
  /// Devices whose keys are verified on a shared workspace.
  devices: number;
  workspaces: { id: string; name: string }[];
  dmWorkspaceId: string | null;
  /// Their linked accounts in the workspaces you share (opt-in claims).
  /// The status is this device's cached forge check; absent when none.
  links?: LinkChipDto[];
}
export const listCoMembers = () => invoke<CoMemberDto[]>("list_co_members");

// ── Linked accounts (identity links; IDENTITY-AND-FORGES §2) ───────────────

/// A link's status on this device. Never synced: every device asks the forge
/// itself (no token, never through the relay), at most once a day per link.
export type LinkStatus =
  | { state: "verified"; checkedAt: string; handle: string | null }
  | { state: "signatureOnly" }
  | { state: "stale"; checkedAt: string; reason: string }
  | { state: "unreachable"; lastVerifiedAt: string | null; reason: string }
  | { state: "expired" }
  | { state: "invalid"; reason: string }
  | { state: "selfAsserted" }
  | { state: "notChecked"; reason: string };

export type LinkMethod = "sshSig" | "keyPublished";

export interface LinkChipDto {
  provider: string;
  host: string;
  handle: string;
  subjectId: string;
  status: LinkStatus | null;
}

export interface LinkDto extends LinkChipDto {
  linkId: string;
  method: LinkMethod | string;
  issuedAt: string;
  expiresAt: string;
  workspaces: { id: string; name: string }[];
  /// Also on this device's contact card ("discoverable by this identity").
  discoverable: boolean;
}

export interface LinkDraftDto {
  linkId: string;
  provider: string;
  host: string;
  subjectId: string;
  handle: string;
  method: LinkMethod;
  /// One statement per workspace (and one for the contact card if chosen).
  statements: { workspaceId: string; workspaceName: string; statement: string }[];
  signCommand: string;
  namespace: string;
  /// Keys the forge lists for you that this machine's ssh-agent holds.
  agentKeys: string[];
  /// The `ssh-ed25519 …` line to add as a signing key (published-key method).
  accountKeyOpenssh: string | null;
}

export interface SelfHostedForge {
  provider: string;
  host: string;
  baseUrl: string;
}
export interface LinkSettingsDto {
  checkForges: boolean;
  forges: SelfHostedForge[];
}

export const identityLinkPrepare = (args: {
  provider: string;
  host: string;
  handle: string;
  workspaceIds: string[];
  method: LinkMethod;
  discoverable: boolean;
}) => invoke<LinkDraftDto>("identity_link_prepare", args);
export const identityLinkSignWithAgent = (linkId: string, publicKey: string) =>
  invoke<Record<string, string>>("identity_link_sign_with_agent", { linkId, publicKey });
export const identityLinkPublish = (linkId: string, signatures: Record<string, string>) =>
  invoke<{ published: string[]; status: LinkStatus }>("identity_link_publish", { linkId, signatures });
export const myIdentityLinks = () => invoke<LinkDto[]>("my_identity_links");
export const identityLinkStatuses = (accountId: string, force: boolean) =>
  invoke<LinkDto[]>("identity_link_statuses", { accountId, force });
export const identityLinkRemove = (linkId: string) => invoke<number>("identity_link_remove", { linkId });
export const identityLinkSettings = () => invoke<LinkSettingsDto>("identity_link_settings");
export const setIdentityLinkSettings = (settings: LinkSettingsDto) =>
  invoke<void>("set_identity_link_settings", { settings });

export interface DmDto {
  workspaceId: string;
  /// The other person's account id.
  account: string;
  name: string;
  avatarUrl: string | null;
  safetyCode: string | null;
  /// Earlier DMs with the same person, archived (read-only) because both of
  /// you opened one at the same time.
  archived: string[];
  /// The DM's invite while this device holds it for delivery.
  inviteDelivery: InviteDelivery | null;
}
export const listDms = () => invoke<DmDto[]>("list_dms");

/// A DM invite this device holds until the other person's contact id is
/// known, then delivers once. `waiting` (no contact id yet), `warning` (their
/// keys changed since: held until you confirm), `sending`, `delivered`,
/// `joined` (they used the link you shared), `expired`, `dismissed`, `failed`.
export interface InviteDelivery {
  state: "waiting" | "warning" | "sending" | "delivered" | "joined" | "expired" | "dismissed" | "failed";
  pending: boolean;
  delivered: boolean;
  deliveredAt: number | null;
  expiresAt: number;
  /// For `warning`: why, starting with "unverified recipient".
  warning: string | null;
}

export interface OpenDmDto {
  workspaceId: string;
  /// The DM invite, on creation. Hand it over yourself unless `delivered`.
  invite: string | null;
  delivered: boolean;
  /// Not delivered yet, but held: delivered once their device is reachable.
  pending: boolean;
  inviteDelivery: InviteDelivery | null;
  safetyCode: string | null;
}
/// Open (creating on first use) the DM with a co-member and switch to it.
export const openDm = (accountId: string) => invoke<OpenDmDto>("open_dm", { accountId });
/// The link of a DM invite held for delivery (to send it yourself meanwhile).
export const heldDmInvite = (workspaceId: string) => invoke<string>("held_dm_invite", { workspaceId });
/// After the unverified-recipient warning: deliver to their current keys.
/// `safetyCode` is the code shown and compared; refused if theirs changed
/// since.
export const confirmDmInvite = (workspaceId: string, safetyCode: string) =>
  invoke<InviteDelivery>("confirm_dm_invite", { workspaceId, safetyCode });
/// Stop waiting to deliver (the link still works by hand).
export const dismissDmInvite = (workspaceId: string) => invoke<InviteDelivery | null>("dismiss_dm_invite", { workspaceId });
/// A held DM invite changed (delivered, expired, warning…).
export const onDmInviteChanged = (cb: (e: { workspaceId: string; inviteDelivery: InviteDelivery }) => void): Promise<UnlistenFn> =>
  listen<{ workspaceId: string; inviteDelivery: InviteDelivery }>("dm-invite-changed", (evt) => cb(evt.payload));

export interface CoMemberInviteDto {
  invite: string;
  name: string;
  safetyCode: string | null;
  devices: number;
  /// Delivered to their drop box, sealed to their verified devices.
  delivered: boolean;
}
/// Invite a co-member to another workspace you administer.
export const coMemberInvite = (workspaceId: string, accountId: string) =>
  invoke<CoMemberInviteDto>("co_member_invite", { workspaceId, accountId });

/// `known`: a co-member and the key matches. `mismatch`: a co-member with a
/// different key (not from them). `unknown`: compare the safety code out of
/// band. `none`: the invite carries no safety code.
export type InviteTrust = "known" | "claimed" | "mismatch" | "unknown" | "none";

export interface InviteInfoDto {
  workspaceName: string;
  isDm: boolean;
  addressedToMe: boolean;
  founderAccount: string | null;
  founderName: string | null;
  safetyCode: string | null;
  trust: InviteTrust;
  alreadyJoined: boolean;
}
/// What an invite says about who sent it, before joining.
export const inspectInvite = (code: string) => invoke<InviteInfoDto>("inspect_invite", { code });
/// Join a DM from its invite; `confirmSafetyCode` after comparing codes with
/// someone you share no workspace with.
export const joinDm = (code: string, confirmSafetyCode: boolean) =>
  invoke<WorkspaceInfoDto>("join_dm", { code, confirmSafetyCode });
