// People & hosts: who is in this workspace (you first, then the others with
// their devices), the machines agents run on (this device, your computers
// that host agents, boxes and workers), open invites, and accounts only the
// relay knows (collapsed).
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAgents, useAppSettings, useHasIssuerKey, useMembers, useMyDevices, useMyProfile, usePresence, useSyncStatus, useWorkspaceHosts, useWorkspaces } from "@/lib/queries";
import {
  deleteMemberAttachments,
  generateAgentBootstrap,
  listMembershipAudit,
  passkeyRegrant,
  relayMembershipStatus,
  removeAndRevoke,
  removeMember,
  setMemberRole,
  workspaceClaimMembership,
  workspaceCreateInvite,
  workspaceInvite,
  workspaceListInvites,
  workspaceRemoveMember,
  workspaceRevokeInvite,
  type InviteEntry,
} from "@/lib/ipc";
import { PANE_DOCS } from "@/lib/docs";
import { confirmDialog } from "@/components/Dialog";
import { toast, errMsg } from "@/components/Toast";
import { inviteError } from "@/lib/invites";
import { useSecurityGate } from "@/components/SecurityGate";
import { isSecurityOff } from "@/lib/ipc/security";
import { confirmThen } from "@/lib/confirm";
import { openSettingsTab, openSetup, requestDevices } from "@/lib/nav";
import { RelayMembershipLine, RelayMembershipTip, relayMembershipCopy } from "@/components/RelayMembershipLine";
import { groupPeople, type DeviceItem } from "@/lib/peopleGroups";
import { likelyMeReason } from "@/lib/likelyMe";
import { loadHiddenLeft, saveHiddenLeft } from "@/lib/lifecycle";
import { Sheet } from "@/components/kit/Sheet";
import { Button, EmptyHint, FormDisclosure, Hint, InfoTip, ListRow, MetaTag, RowList, Section } from "@/components/ui";
import { RailFrame, fieldStyle } from "./RailFrame";
import { Disclosure } from "./Disclosure";
import {
  BoxRow,
  DeviceRows,
  HostDeviceRow,
  MemberRow,
  OwnerlessRow,
  relayMemberFor,
  relayMemberName,
  type ServerMember,
} from "./peopleRows";

export function PeoplePane({ sessionId }: { sessionId: string }) {
  const profile = useMyProfile();
  const qc = useQueryClient();
  const members = useMembers(sessionId);
  // Presence only exists with a relay; skip the poll entirely when solo so we
  // don't burn IPC round-trips (helps the Windows shell stay responsive).
  const sync = useSyncStatus();
  const presence = usePresence(sessionId, {
    enabled: Boolean(sync.data?.relayConfigured),
    refetchInterval: sync.data?.relayConfigured ? 5000 : false,
  });
  const onlineActors = new Set((presence.data ?? []).map((p) => p.actorId));
  // Registered devices/workers for this workspace. Shares the ["workspace-hosts"]
  // cache with the queue's "run on worker" menu. Poll on the same cadence as
  // member presence so online/offline + "last seen" stay live (only with a
  // relay — solo has no remote hosts to refresh).
  const hosts = useWorkspaceHosts({ refetchInterval: sync.data?.relayConfigured ? 5000 : false });
  // Your devices (nested under You) and the agents each host runs.
  const myDevices = useMyDevices({ refetchInterval: 15_000 });
  const agentsQ = useAgents(sessionId);

  // The People list shows *collaborators*, never yourself: you're in the
  // identity card, and a self row would offer Remove / Remove & revoke on
  // yourself — a footgun (the last owner can't be removed anyway, and "revoke
  // myself" would rotate a key you keep). Leaving a workspace is the workspace
  // rail's job. Matches the sidebar People count, which already excludes self.
  const everyone = (members.data ?? []).filter((m) => !m.isSelf);
  // Members who asked to leave and were removed from view here (this device
  // only; they stay listed in the workspace until an Admin removes them).
  const [hiddenLeft, setHiddenLeft] = useState(loadHiddenLeft);
  const [showHiddenLeft, setShowHiddenLeft] = useState(false);
  const setHiddenLeftOne = (id: string, hide: boolean) =>
    setHiddenLeft((prev) => {
      const next = new Set(prev);
      if (hide) next.add(id);
      else next.delete(id);
      saveHiddenLeft(next);
      return next;
    });
  const hiddenHere = (m: { id: string; leftAt?: string | null }) => Boolean(m.leftAt) && hiddenLeft.has(m.id);
  const hiddenCount = everyone.filter(hiddenHere).length;
  const collaborators = everyone.filter((m) => showHiddenLeft || !hiddenHere(m));
  // Your own membership row — shown so a solo/owned workspace doesn't read as
  // empty ("0 people / no extra members"). Absent means you aren't in this
  // workspace's roster (e.g. it was created under a different/previous identity).
  const selfMember = (members.data ?? []).find((m) => m.isSelf);

  // Show `#index` only on names that actually collide; matchable as `@Name#N`.
  const nameCounts = new Map<string, number>();
  for (const m of collaborators) {
    nameCounts.set(m.displayName, (nameCounts.get(m.displayName) ?? 0) + 1);
  }

  const [error, setError] = useState<string | null>(null);
  const [showRelayOnly, setShowRelayOnly] = useState(false);
  const settings = useAppSettings();
  // An invite link is how a person joins: single-use, issued by an Admin on
  // the config log, carrying your safety code. Open by default.
  const [inviteOpen, setInviteOpen] = useState(false);
  // Inviting someone while security is off asks to turn it on first (then
  // opens the invite sheet); a refusal that slips past shows the same gate.
  const inviteGate = useSecurityGate("invite");
  const [inviteOptions, setInviteOptions] = useState(false);
  const [sheet, setSheet] = useState<"history" | "agent" | null>(null);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const workspacesQ = useWorkspaces();
  const activeRoom = (workspacesQ.data ?? []).find((w) => w.active && w.kind === "room");
  const refresh = () => qc.invalidateQueries({ queryKey: ["members", sessionId] });

  const setRoleMutation = useMutation({
    mutationFn: (v: { id: string; role: string }) => setMemberRole(sessionId, v.id, v.role),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (e) => setError(String(e)),
  });
  // Rules v2: a member whose passkeys were all removed (or who never had
  // one) registers a first passkey only after an Admin's re-grant.
  const regrantMutation = useMutation({
    mutationFn: (id: string) => passkeyRegrant(id),
    onSuccess: () => {
      setError(null);
      toast.success("They can register a new passkey now.");
    },
    onError: (e) => toast.error(`Couldn't re-grant: ${errMsg(e)}`),
  });
  // Issue #118: a removal can also take the member's shared files down (a
  // signed deletion of each, then their blobs off the relay).
  const offerFileCleanup = async (id: string) => {
    const ok = await confirmDialog("Also delete the files they shared in this workspace? Everyone stops seeing them and their encrypted copies leave the relay.", {
      title: "Their shared files",
      confirmLabel: "Delete their files",
      danger: true,
    });
    if (!ok) return;
    try {
      const n = await deleteMemberAttachments(id);
      toast.success(n === 1 ? "Deleted 1 file." : `Deleted ${n} files.`);
    } catch (e) {
      toast.error(`Couldn't delete their files: ${errMsg(e)}`);
    }
  };
  const removeMutation = useMutation({
    mutationFn: (id: string) => removeMember(sessionId, id),
    onSuccess: (_r, id) => {
      setError(null);
      refresh();
      void offerFileCleanup(id);
    },
    onError: (e) => setError(String(e)),
  });
  // Owner/admin "kick a bad actor": remove + rotate the workspace key so they
  // lose access to new messages.
  const revokeMutation = useMutation({
    mutationFn: (id: string) => removeAndRevoke(sessionId, id),
    onSuccess: (r, id) => {
      setError(null);
      refresh();
      void offerFileCleanup(id);
      toast.success(
        r.rotated
          ? `Removed and revoked — key rotated to ${r.recipients} member${r.recipients === 1 ? "" : "s"}.`
          : "Removed. (No relay configured, so the key wasn't rotated.)",
      );
    },
    onError: (e) => toast.error(`Couldn't revoke: ${errMsg(e)}`),
  });
  const inviteMutation = useMutation({
    mutationFn: () => {
      if (!activeRoom) throw new Error("Invites are for team workspaces; switch to one first.");
      return workspaceInvite(activeRoom.id);
    },
    onSuccess: (code) => {
      setError(null);
      setInviteLink(code);
      void navigator.clipboard.writeText(code).catch(() => {});
      toast.success("Invite link copied. It works once.");
    },
    onError: (e) => {
      if (isSecurityOff(e)) return inviteGate.ask(() => inviteMutation.mutate());
      const m = inviteError(e);
      toast.error(m.action ? m.message : `Couldn't create an invite: ${m.message}`, m.action);
    },
  });

  // Server-side membership (enforced by a relay with membership on). Distinct from
  // the roster above: this is who the *relay* will accept writes from.
  const relayOn = Boolean(sync.data?.relayConfigured);
  const relayMembership = useQuery({
    queryKey: ["server-members"],
    queryFn: relayMembershipStatus,
    enabled: relayOn,
  });
  const audit = useQuery({ queryKey: ["membership-audit", sessionId], queryFn: listMembershipAudit });
  const refreshSrv = () => qc.invalidateQueries({ queryKey: ["server-members"] });
  const claimMutation = useMutation({
    mutationFn: workspaceClaimMembership,
    onSuccess: (claimed) => {
      refreshSrv();
      if (claimed) {
        toast.success("Claimed. You're the owner on the relay, and it now refuses devices whose token names no member.");
      } else {
        toast.error("Not claimed: this relay has membership turned off, or someone already claimed this workspace.");
      }
    },
    onError: (e) => toast.error(`Couldn't claim: ${errMsg(e)}`),
  });
  const claim = () =>
    confirmThen(
      "Claim this workspace on the relay? You become its owner there, and the relay then refuses reads and writes from every device whose relay token doesn't name a member, including your other devices and boxes until you add them. Ligus can't undo a claim.",
      () => claimMutation.mutate(),
    );
  const srvRemoveMutation = useMutation({
    mutationFn: (account: string) => workspaceRemoveMember(account),
    onSuccess: (r) => {
      refreshSrv();
      refresh();
      if (r.unmapped) {
        toast.error(
          "Removed on the relay and rotated the key, but this entry matches no workspace member here, so it may still read new messages. If it's a box, remove its member under Members (Remove & revoke).",
        );
      } else if (r.closedAdmission) {
        toast.success(`Removed. The box never joined; its admission is closed. Key rotated to ${r.recipients} device${r.recipients === 1 ? "" : "s"}.`);
      } else {
        toast.success(`Removed from the relay and the workspace. Key rotated to ${r.recipients} device${r.recipients === 1 ? "" : "s"}.`);
      }
    },
    onError: (e) => toast.error(`Couldn't remove: ${errMsg(e)}`),
  });

  // Relay invites — revocable/expiring self-enroll codes (Admin+ issues).
  const invites = useQuery({
    queryKey: ["workspace-invites"],
    queryFn: workspaceListInvites,
    enabled: relayOn,
  });
  const refreshInvites = () => qc.invalidateQueries({ queryKey: ["workspace-invites"] });
  const [invRole, setInvRole] = useState("contributor");
  const [invDays, setInvDays] = useState("7");
  const [invUses, setInvUses] = useState("1");
  const [lastCode, setLastCode] = useState<string | null>(null);
  const createInviteMutation = useMutation({
    mutationFn: () =>
      workspaceCreateInvite(invRole, (Number(invDays) || 0) * 86400, Number(invUses) || 0),
    onSuccess: (inv) => {
      refreshInvites();
      if (inv) {
        setLastCode(inv.code);
        void navigator.clipboard.writeText(inv.code).catch(() => {});
        toast.success("Invite created + code copied. Share it with the code — it's shown once.");
      } else {
        toast.error("This relay doesn't support invites (open/self-host), or you're not an admin.");
      }
    },
    onError: (e) => {
      if (isSecurityOff(e)) return inviteGate.ask(() => createInviteMutation.mutate());
      toast.error(`Couldn't create invite: ${errMsg(e)}`);
    },
  });
  const revokeInviteMutation = useMutation({
    mutationFn: (id: string) => workspaceRevokeInvite(id),
    onSuccess: () => {
      refreshInvites();
      toast.success("Invite revoked.");
    },
    onError: (e) => toast.error(`Couldn't revoke: ${errMsg(e)}`),
  });
  // Remote-agent bootstrap generator (relay admins with an issuer key).
  const issuerKey = useHasIssuerKey({ enabled: relayOn });
  const [agentRole, setAgentRole] = useState("contributor");
  const [agentLabel, setAgentLabel] = useState("");
  const [agentBlock, setAgentBlock] = useState<string | null>(null);
  const bootstrapMutation = useMutation({
    mutationFn: () =>
      generateAgentBootstrap(agentRole, agentLabel.trim(), 365),
    onSuccess: (block) => {
      setAgentBlock(block);
      refreshSrv();
      void navigator.clipboard.writeText(block).catch(() => {});
      toast.success("Bootstrap command generated + copied. Paste it on the agent box.");
    },
    onError: (e) => toast.error(`Couldn't generate: ${errMsg(e)}`),
  });

  // Relay (server-enforced) membership merged into the member rows: a relay
  // entry that maps to a workspace member marks that row; the rest are
  // "Relay only".
  const roster = members.data ?? [];
  const relayByMember = new Map<string, ServerMember>();
  const relayOnly: ServerMember[] = [];
  for (const m of relayMembership.data?.members ?? []) {
    const hit = relayMemberFor(m, profile.data?.accountId, roster);
    if (hit) relayByMember.set(hit.id, m);
    else relayOnly.push(m);
  }
  const removeFromRelay = (m: ServerMember, name: string) =>
    confirmThen(
      `Remove ${name} from this workspace? They're removed on the relay and from the workspace, then the key is rotated so they can't read new messages.`,
      () => srvRemoveMutation.mutate(m.account),
    );
  const relayState = relayMembership.data?.state;
  const relayEnforced = relayOn && (relayState === "claimed" || relayState === "hidden");
  // "Is this you on another computer?": only where Add a computer works (a
  // team workspace, a desktop holding your account key).
  const canLinkComputers = Boolean(activeRoom && profile.data?.safetyCode);
  const openInvites = (invites.data ?? []).filter((i) => !i.revoked);
  // One list grouped by owner: you and your devices, each box once, other
  // people and their devices (lib/peopleGroups).
  const groups = groupPeople({
    members: collaborators,
    hosts: hosts.data ?? [],
    myDevices: myDevices.data ?? [],
    agents: agentsQ.data ?? [],
    selfActorId: selfMember?.actorId,
  });
  // A team: someone other than you (boxes don't count) is a member.
  const team = everyone.some((m) => m.kind !== "service");
  // The name your profile shows (the roster can still carry the name you
  // joined with).
  const myName = profile.data?.displayName || selfMember?.displayName || "You";
  // Hosts: this device and your other computers that host agents (your
  // devices that host nothing, like a phone, stay nested under you).
  // Without a My devices entry for this device yet, it still gets a row.
  const yourHosts: DeviceItem[] = groups.you.filter((d) => d.host || d.device?.thisDevice);
  const yourOtherDevices = groups.you.filter((d) => !yourHosts.includes(d));
  if (!yourHosts.some((d) => d.device?.thisDevice)) {
    yourHosts.unshift({
      id: "this-device",
      label: settings.data?.deviceName || "This device",
      online: true,
      here: true,
      runs: (agentsQ.data ?? []).filter((a) => !a.hostId && a.ownerActorId === selfMember?.actorId).map((a) => a.name),
    });
  }
  const relayAction = relayOn && relayMembership.data ? (relayMembershipCopy(relayMembership.data)?.action ?? null) : null;

  return (
    <RailFrame
      title="People & hosts"
      about="Who is in this workspace, and the machines agents run on: this device, boxes and workers."
      docs={PANE_DOCS.people}
      primary={{ label: "Invite", onClick: () => inviteGate.guard(() => setInviteOpen(true)) }}
      more={[
        { label: "Membership history", onSelect: () => setSheet("history") },
        { label: "Add a box…", onSelect: () => openSetup("box") },
        ...(relayAction === "claim"
          ? [{ label: "Claim this workspace on the relay…", onSelect: claim, disabled: claimMutation.isPending }]
          : relayAction === "token"
            ? [{ label: "Add a relay token…", onSelect: () => openSettingsTab("team-sync") }]
            : []),
        ...(relayOn ? [{ label: "Add a remote agent…", onSelect: () => setSheet("agent") }] : []),
      ]}
    >
      <Section
        title="People"
        tag={
          relayEnforced ? (
            <MetaTag>relay enforced</MetaTag>
          ) : relayOn ? (
            <RelayMembershipTip status={relayMembership.data} team={team} />
          ) : undefined
        }
      >
        {error && (
          <div className="text-xs" style={{ color: "var(--ligus-danger-ink)" }}>
            {error}
          </div>
        )}
        {!selfMember && (
          <div className="rounded-xl border px-3 py-2 text-xs" style={{ borderColor: "var(--ligus-line)", color: "var(--ligus-warm-ink)" }}>
            You aren't in this workspace's roster — it was created under a different identity. If it's
            your own, re-create it; identity is stable going forward.
          </div>
        )}
        {relayOn && relayMembership.data && <RelayMembershipLine status={relayMembership.data} />}
        {(selfMember || groups.people.length > 0) && (
          <RowList label="People">
            {selfMember && (
              <MemberRow
                member={{ ...selfMember, displayName: myName }}
                self
                online
                presenceKnown={false}
                dup={false}
                relayRole={relayByMember.get(selfMember.id)?.role}
                onRole={() => {}}
                onRemove={() => {}}
                onRegrant={() => {}}
                onRevoke={() => {}}
              >
                {/* Your devices that don't host agents (a phone); the ones
                    that do are listed under Hosts. */}
                <DeviceRows devices={yourOtherDevices} mine />
              </MemberRow>
            )}
            {groups.people.map((person) => {
              const member = person.member;
              if (!member) {
                return (
                  <OwnerlessRow key={`owner:${person.devices[0]?.id}`} name={person.name}>
                    <DeviceRows devices={person.devices} />
                  </OwnerlessRow>
                );
              }
              const relay = relayByMember.get(member.id);
              return (
                <MemberRow
                  key={member.id}
                  member={member}
                  online={onlineActors.has(member.actorId)}
                  presenceKnown={relayOn}
                  dup={(nameCounts.get(member.displayName) ?? 0) > 1 && member.index > 0}
                  relayRole={relay?.role}
                  onRole={(role) => setRoleMutation.mutate({ id: member.id, role })}
                  onRemove={() => confirmThen("Remove this member from the roster?", () => removeMutation.mutate(member.id))}
                  onRegrant={() => regrantMutation.mutate(member.id)}
                  onRevoke={() =>
                    confirmThen(
                      `Remove ${member.displayName} and revoke their access? The workspace key will be rotated so they can't read new messages.`,
                      () => revokeMutation.mutate(member.id),
                    )
                  }
                  onRemoveFromRelay={relay ? () => removeFromRelay(relay, member.displayName) : undefined}
                  hiddenHere={hiddenHere(member)}
                  onHideHere={member.leftAt ? (hide) => setHiddenLeftOne(member.id, hide) : undefined}
                  onLinkComputer={
                    canLinkComputers && selfMember && likelyMeReason(member, selfMember.displayName, hosts.data ?? [])
                      ? () => requestDevices({ open: "computer", member: { memberId: member.id, displayName: member.displayName } })
                      : undefined
                  }
                >
                  <DeviceRows devices={person.devices} />
                </MemberRow>
              );
            })}
          </RowList>
        )}
        {hiddenCount > 0 && (
          <button
            type="button"
            className="px-1 text-[11.5px] text-ink-soft hover:text-ink"
            onClick={() => setShowHiddenLeft((v) => !v)}
            data-testid="show-hidden-left"
          >
            {showHiddenLeft ? "Leave removed ones out" : `${hiddenCount} removed from view · Show`}
          </button>
        )}
        {groups.people.length === 0 && hiddenCount === 0 && <EmptyHint text="No other members yet" />}
      </Section>

      <Section
        title="Hosts"
        help="people.hosts"
        info="The machines agents run on: this device, your other computers that host agents, and boxes and workers (ligus serve or ligus worker). A box is also a member, at most Contributor: its role and removal are in its row's menu."
      >
        <RowList label="Hosts">
          {yourHosts.map((d) => (
            <HostDeviceRow key={d.id} d={d} />
          ))}
          {groups.boxes.map((box) => {
            const m = box.member;
            const relay = m ? relayByMember.get(m.id) : undefined;
            return (
              <BoxRow
                key={box.key}
                box={box}
                relayRole={relay?.role}
                onRole={m ? (role) => setRoleMutation.mutate({ id: m.id, role }) : undefined}
                onRemove={m ? () => confirmThen(`Remove ${box.label} from the member list?`, () => removeMutation.mutate(m.id)) : undefined}
                onRevoke={
                  m
                    ? () =>
                        confirmThen(
                          `Remove ${box.label} and revoke its access? The workspace key will be rotated so it can't read new messages.`,
                          () => revokeMutation.mutate(m.id),
                        )
                    : undefined
                }
                onRemoveFromRelay={relay ? () => removeFromRelay(relay, box.label) : undefined}
              />
            );
          })}
        </RowList>
      </Section>

      {relayOn && openInvites.length > 0 && (
        <Section title="Open invites">
          <RowList label="Open invites">
            {openInvites.map((i: InviteEntry) => (
              <ListRow
                key={i.id}
                title={i.role}
                meta={`${i.maxUses === 0 ? `${i.uses} uses` : `${i.uses}/${i.maxUses} used`}${
                  i.expiresAt > 0 ? ` · expires ${new Date(i.expiresAt * 1000).toLocaleDateString()}` : ""
                }`}
                tip="The code itself was shown once, when it was created."
                actionsLabel={`Actions for the ${i.role} invite`}
                actions={[{ label: "Revoke invite", danger: true, onSelect: () => revokeInviteMutation.mutate(i.id) }]}
              />
            ))}
          </RowList>
        </Section>
      )}

      {relayOnly.length > 0 && (
        <Disclosure label={`Relay only (${relayOnly.length})`} open={showRelayOnly} onToggle={() => setShowRelayOnly((v) => !v)} testId="relay-only">
          <Hint className="mb-1 px-1">Accounts the relay accepts writes from that match no member here (for example a box that never joined).</Hint>
          <RowList label="Relay only">
            {relayOnly.map((m) => {
              const name = relayMemberName(m, profile.data?.accountId, roster);
              return (
                <ListRow
                  key={m.account}
                  title={name}
                  meta={m.role}
                  tip={m.account}
                  actionsLabel={`Actions for ${name}`}
                  actions={[
                    { label: "Copy account id", onSelect: () => void navigator.clipboard.writeText(m.account).catch(() => {}) },
                    { label: "Remove from relay…", danger: true, onSelect: () => removeFromRelay(m, name) },
                  ]}
                />
              );
            })}
          </RowList>
        </Disclosure>
      )}

      {inviteGate.sheet}
      {inviteOpen && (
        <Sheet
          title="Invite someone"
          side="center"
          width={420}
          onClose={() => setInviteOpen(false)}
          footer={<Button onClick={() => setInviteOpen(false)}>Done</Button>}
        >
          <div className="space-y-3">
          <div className="flex items-center gap-1.5">
            <Hint className="px-0">Single-use. Send it over a channel you trust.</Hint>
            <InfoTip
              label="invite links"
              help="invites.check-sender" text="The link carries your safety code so they can check it came from you. To invite someone you already share another workspace with, use People."
            />
          </div>
          <Button variant="primary" disabled={!activeRoom || inviteMutation.isPending} onClick={() => inviteMutation.mutate()}>
            {inviteMutation.isPending ? "…" : "Create invite link"}
          </Button>
          {inviteLink && (
            <textarea
              readOnly
              value={inviteLink}
              rows={3}
              className="w-full rounded-xl border px-3 py-2 font-mono text-[11px]"
              style={fieldStyle}
              aria-label="Invite link"
            />
          )}
          {relayOn && (
            <FormDisclosure label="Options: a relay invite code" open={inviteOptions} onToggle={() => setInviteOptions((v) => !v)}>
              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <Hint className="px-0">Joins at a set role; revocable.</Hint>
                  <InfoTip
                    label="relay invite codes"
                    help="invites.relay-codes" text="Share a code so someone can join at a set role. Codes are revocable, can expire, and can cap how many times they're used. 0 days = never expires; 0 uses = unlimited. The code shows once, on creation."
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={invRole}
                    onChange={(e) => setInvRole(e.target.value)}
                    aria-label="Role"
                    className="rounded-lg border px-2 py-1.5 text-sm"
                    style={fieldStyle}
                  >
                    <option value="viewer">viewer</option>
                    <option value="contributor">contributor</option>
                    <option value="admin">admin</option>
                  </select>
                  <label className="flex items-center gap-1 text-xs text-ink-soft">
                    days
                    <input value={invDays} onChange={(e) => setInvDays(e.target.value)} inputMode="numeric" className="w-12 rounded-lg border px-2 py-1 text-sm" style={fieldStyle} />
                  </label>
                  <label className="flex items-center gap-1 text-xs text-ink-soft">
                    uses
                    <input value={invUses} onChange={(e) => setInvUses(e.target.value)} inputMode="numeric" className="w-12 rounded-lg border px-2 py-1 text-sm" style={fieldStyle} />
                  </label>
                  <Button disabled={createInviteMutation.isPending} onClick={() => createInviteMutation.mutate()}>
                    Create code
                  </Button>
                </div>
                {lastCode && (
                  <>
                    <Hint className="px-0">Shown once. Copy it now.</Hint>
                    <div
                      className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5"
                      style={{ borderColor: "var(--ligus-line)", background: "var(--ligus-mist)" }}
                    >
                      <code className="truncate text-xs">{lastCode}</code>
                      <button className="shrink-0 text-xs underline hover:opacity-80" onClick={() => void navigator.clipboard.writeText(lastCode).catch(() => {})}>
                        Copy
                      </button>
                    </div>
                  </>
                )}
              </div>
            </FormDisclosure>
          )}
          </div>
        </Sheet>
      )}

      {sheet === "history" && (
        <Sheet
          title="Membership history"
          description="Signed, tamper-evident log"
          side="center"
          width={460}
          onClose={() => setSheet(null)}
        >
          {(audit.data ?? []).length === 0 ? (
            <EmptyHint text="No changes yet" />
          ) : (
            <RowList label="Membership changes">
              {(audit.data ?? []).map((e, i) => (
                <li key={i} className="ligus-listrow flex items-baseline justify-between gap-2 px-1 text-xs">
                  {e.action === "left" ? (
                    <span className="min-w-0 truncate">
                      <b>{e.member}</b> <span className="text-ink-soft">asked to leave</span>
                    </span>
                  ) : (
                    <span className="min-w-0 truncate">
                      <span style={{ color: e.action === "removed" ? "var(--ligus-danger-ink)" : "var(--ligus-accent-warm)" }}>
                        {e.action === "removed" ? "removed" : `added${e.role ? ` (${e.role})` : ""}`}
                      </span>{" "}
                      <b>{e.member}</b> <span className="text-ink-soft">by {e.by}</span>
                    </span>
                  )}
                  <span className="shrink-0 text-ink-soft" data-tip={e.at}>
                    {new Date(e.at).toLocaleDateString()}
                  </span>
                </li>
              ))}
            </RowList>
          )}
        </Sheet>
      )}

      {sheet === "agent" && (
        <Sheet title="Add a remote agent" side="center" width={460} onClose={() => setSheet(null)}>
          <div className="space-y-2">
          <div className="flex items-center gap-1.5">
            <Hint className="px-0">A one-paste command for a headless box.</Hint>
            <InfoTip
              label="remote agents"
              help="people.remote-agents" text="Generate makes the one-paste command a developer runs on its box (installs the CLI, connects to this workspace, starts the worker). Your relay issuer key mints the agent's identity token locally; only the token travels to the box."
            />
          </div>
          {!issuerKey.data ? (
            <Hint className="px-0">Add your relay issuer key in Settings → Team sync</Hint>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={agentRole}
                  onChange={(e) => setAgentRole(e.target.value)}
                  aria-label="Agent role"
                  className="rounded-lg border px-2 py-1.5 text-sm"
                  style={fieldStyle}
                >
                  <option value="viewer">viewer</option>
                  <option value="contributor">contributor</option>
                  <option value="admin">admin</option>
                </select>
                <input
                  value={agentLabel}
                  onChange={(e) => setAgentLabel(e.target.value)}
                  placeholder="box label (optional)"
                  className="w-36 rounded-lg border px-2.5 py-1.5 text-sm"
                  style={fieldStyle}
                />
                <Button variant="primary" disabled={bootstrapMutation.isPending} onClick={() => bootstrapMutation.mutate()}>
                  Generate
                </Button>
              </div>
              {agentBlock && (
                <div>
                  <textarea
                    readOnly
                    value={agentBlock}
                    spellCheck={false}
                    aria-label="Bootstrap command"
                    className="h-28 w-full rounded-lg border p-2 font-mono text-[11px]"
                    style={fieldStyle}
                  />
                  <button
                    className="mt-1 text-xs underline text-ink-soft hover:text-ink"
                    onClick={() => void navigator.clipboard.writeText(agentBlock).catch(() => {})}
                  >
                    Copy again
                  </button>
                </div>
              )}
            </>
          )}
          </div>
        </Sheet>
      )}
    </RailFrame>
  );
}
