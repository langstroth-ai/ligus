import { invoke } from "@tauri-apps/api/core";
import type { WorkspaceMemberDto } from "@/bindings/WorkspaceMemberDto";

/// A server-side workspace member (relays with membership turned on only).
export interface MemberEntry {
  account: string; // the relay subject: "ligus:<account id>" or "<tenant>:<user>"
  login: string;
  role: "owner" | "admin" | "contributor" | "viewer";
  addedBy: string;
  addedAt: number;
}
/// Claim the active workspace's room on a membership-enforcing relay (caller →
/// Owner). Returns false on an open relay or if already claimed.
export const workspaceClaimMembership = () =>
  invoke<boolean>("workspace_claim_membership");
/// Server-side members of the active workspace (empty on open relays).
export const workspaceMembers = () => invoke<MemberEntry[]>("workspace_members");
/// Relay-side membership of the active workspace, as this device sees it.
export interface RelayMembershipDto {
  /// `off`: the relay has membership turned off. `unclaimed`: nobody claimed
  /// the workspace yet. `claimed`: the relay enforces `members`. `hidden`:
  /// claimed, and this device's relay token names no member.
  state: "off" | "unclaimed" | "claimed" | "hidden";
  members: MemberEntry[];
  /// This device's relay token names an account, so a claim can work.
  identified: boolean;
  /// The relay is the community relay (no sign-in there).
  community: boolean;
}
export const relayMembershipStatus = () => invoke<RelayMembershipDto>("relay_membership_status");
/// What removing a relay member did in the workspace.
export interface RelayRemoveResultDto {
  /** Whether the workspace key was rotated. */
  rotated: boolean;
  /** How many remaining devices the new key was sealed to. */
  recipients: number;
  /** What the relay entry named here. */
  target: "person" | "box" | "unmapped";
  /** It named no workspace member this device can match: it may still get
   *  the new key until its member is removed under Members. */
  unmapped: boolean;
  /** A box that never joined: its admission was closed. */
  closedAdmission: boolean;
}
/// Remove a member by relay subject (a person, or a box this device
/// bootstrapped), remove them from the workspace too, then rotate the key.
/// Caller must be Admin+.
export const workspaceRemoveMember = (account: string) =>
  invoke<RelayRemoveResultDto>("workspace_remove_member", { account });

/// A relay invite (metadata only; never the code).
export interface InviteEntry {
  id: string;
  role: string;
  createdBy: string;
  expiresAt: number; // unix secs; 0 = never
  maxUses: number; // 0 = unlimited
  uses: number;
  revoked: boolean;
}
/// A freshly-issued invite — `code` shown once.
export interface IssuedInvite {
  id: string;
  code: string;
  role: string;
  expiresAt: number;
  maxUses: number;
}
/// List the active workspace's relay invites (Admin+; empty otherwise).
export const workspaceListInvites = () => invoke<InviteEntry[]>("workspace_list_invites");
/// Issue an invite (Admin+); `code` is returned once. 0 = never/unlimited.
export const workspaceCreateInvite = (role: string, ttlSecs: number, maxUses: number) =>
  invoke<IssuedInvite | null>("workspace_create_invite", { role, ttlSecs, maxUses });
/// Revoke an invite by id (Admin+).
export const workspaceRevokeInvite = (inviteId: string) =>
  invoke<void>("workspace_revoke_invite", { inviteId });
/// Redeem an invite code to self-enroll in the active workspace; returns the
/// granted role, or null if refused.
export const workspaceJoinViaInvite = (code: string) =>
  invoke<string | null>("workspace_join_via_invite", { code });

/// Remote-agent bootstrap (relay admins with an issuer key). `hasIssuerKey`
/// gates the UI; `setRelayIssuerKey` stores the local Ed25519 seed;
/// `generateAgentBootstrap` mints the box a random relay identity
/// (`ligus-box:<id>`, never read as an account id), enrolls it, and returns
/// the copy-paste command.
export const hasIssuerKey = () => invoke<boolean>("has_issuer_key");
export const setRelayIssuerKey = (key: string) =>
  invoke<void>("set_relay_issuer_key", { key });
export const generateAgentBootstrap = (role: string, label: string, expDays: number) =>
  invoke<string>("generate_agent_bootstrap", { role, label, expDays });

export const listMembers = (sessionId: string) =>
  invoke<WorkspaceMemberDto[]>("list_members", { sessionId });

export const addMember = (sessionId: string, displayName: string, role: string, title: string) =>
  invoke<void>("add_member", { sessionId, displayName, role, title });

export const removeMember = (sessionId: string, memberId: string) =>
  invoke<void>("remove_member", { sessionId, memberId });

export interface RevokeResultDto {
  /** Whether the workspace key was rotated (false if no relay / no recipients). */
  rotated: boolean;
  recipients: number;
}
/// Remove a member AND rotate the workspace key so they lose read access to new
/// messages (owner/admin only). Rotation is sealed to the remaining members.
export const removeAndRevoke = (sessionId: string, memberId: string) =>
  invoke<RevokeResultDto>("remove_and_revoke", { sessionId, memberId });

export const setMemberRole = (sessionId: string, memberId: string, role: string) =>
  invoke<void>("set_member_role", { sessionId, memberId, role });
