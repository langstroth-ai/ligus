// Rows for the People & hosts pane: a person (with their devices nested), a
// host (this device or one of yours, a box, a worker), and the relay's own
// membership marks.
import type { ReactNode } from "react";
import { useState } from "react";
import type { WorkspaceHostDto } from "@/lib/ipc";
import { Avatar } from "@/components/Avatar";
import { LIKELY_ME_HINT } from "@/lib/likelyMe";
import { isIdleSince, leftLine } from "@/lib/lifecycle";
import { offersHint, roleLabel, runsHint, type BoxItem, type DeviceItem } from "@/lib/peopleGroups";
import { openSettingsTab, requestDevices } from "@/lib/nav";
import { useRowMenu, type RowAction } from "@/components/RowMenu";
import { hostGatewaysLabel } from "@/components/settings/GatewayPicker";
import { Badge, RowList, StatusDot } from "@/components/ui";

const MEMBER_ROLES = ["owner", "admin", "contributor", "viewer"];

export type ServerMember = import("@/lib/ipc").MemberEntry;

/// The workspace member a relay entry belongs to: your own account, or the
/// member whose actor id is the relay account (with or without "ligus:").
export function relayMemberFor<T extends { id: string; actorId: string; isSelf?: boolean }>(
  m: { account: string },
  myAccountId: string | undefined,
  roster: T[],
): T | undefined {
  const id = m.account.replace(/^ligus:/, "");
  if (myAccountId && id === myAccountId) return roster.find((r) => r.isSelf);
  return roster.find((r) => r.actorId === id || r.actorId === m.account);
}

/// A relay member's readable name: their forge login when the relay has one,
/// else the matching member, else a short account id. Never a bare "@".
export function relayMemberName(
  m: { account: string; login: string },
  myAccountId: string | undefined,
  roster: { id: string; actorId: string; displayName: string; isSelf?: boolean }[],
): string {
  if (m.login) return `@${m.login}`;
  const hit = relayMemberFor(m, myAccountId, roster);
  if (hit) return hit.isSelf ? "you" : hit.displayName;
  return `account ${m.account.replace(/^ligus:/, "").slice(0, 8)}`;
}

/// A small mark on a member row: the relay also enforces this member.
export function RelayMark({ role }: { role: string }) {
  return (
    <span
      className="shrink-0 text-[11px]"
      style={{ color: "var(--ligus-ink-soft)" }}
      data-tip={`The relay accepts writes from them (${role})`}
      aria-label={`On the relay as ${role}`}
      role="img"
    >
      relay
    </span>
  );
}

export type RosterMember = import("@/bindings/WorkspaceMemberDto").WorkspaceMemberDto & { index: number };

/// A group's small heading in a list ("You", "Other people").
export function MemberGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div data-testid={`member-group-${label.toLowerCase().replace(/\s+/g, "-")}`}>
      <div className="px-1 pb-0.5 text-[11px] font-medium" style={{ color: "var(--ligus-ink-soft)" }}>
        {label}
      </div>
      <RowList label={label}>{children}</RowList>
    </div>
  );
}

/// A member's actions (the row's "⋯" menu): role changes, a new passkey,
/// removal, relay removal, and "remove from view" for one who left.
function memberActions(
  member: RosterMember,
  h: {
    onRole: (role: string) => void;
    onRemove: () => void;
    onRegrant?: () => void;
    onRevoke: () => void;
    onRemoveFromRelay?: () => void;
    onLinkComputer?: () => void;
    hiddenHere?: boolean;
    onHideHere?: (hide: boolean) => void;
  },
): RowAction[] {
  // The backend computes each refusal with the fold's own rules (an older
  // backend sends none: everything stays offered).
  const refusalOf = (r: string) => member.roleOptions?.find((o) => o.role === r)?.refusal ?? null;
  const roleActions: RowAction[] = MEMBER_ROLES.filter((r) => r !== member.role).map((r) => ({
    label: `Change role to ${r}`,
    onSelect: () => h.onRole(r),
    disabled: Boolean(refusalOf(r)),
    title: refusalOf(r) ?? undefined,
  }));
  return [
    ...(h.onLinkComputer
      ? [
          {
            label: `${LIKELY_ME_HINT}…`,
            onSelect: h.onLinkComputer,
            title: "Opens Add a computer: make it one of your devices, then remove this member",
          },
        ]
      : []),
    ...roleActions,
    ...(h.onRegrant
      ? [
          {
            label: "Allow new passkey",
            onSelect: h.onRegrant,
            disabled: Boolean(member.regrantRefusal),
            title:
              member.regrantRefusal ??
              "Under rules v2, let them register a first passkey (after theirs were removed). Confirmed with your passkey.",
          },
        ]
      : []),
    {
      label: "Remove",
      onSelect: h.onRemove,
      danger: true,
      disabled: Boolean(member.removeRefusal),
      title: member.removeRefusal ?? "Remove from the member list only",
    },
    {
      label: "Remove & revoke",
      onSelect: h.onRevoke,
      danger: true,
      disabled: Boolean(member.removeRefusal),
      title: member.removeRefusal ?? "Remove and rotate the key so they lose access (for a bad actor)",
    },
    ...(h.onRemoveFromRelay
      ? [
          {
            label: "Remove from relay…",
            onSelect: h.onRemoveFromRelay,
            danger: true,
            title: "Remove them on the relay and from the workspace, then rotate the key",
          },
        ]
      : []),
    ...(h.onHideHere
      ? [
          h.hiddenHere
            ? { label: "Show in the list", onSelect: () => h.onHideHere!(false) }
            : {
                label: "Remove from view",
                onSelect: () => h.onHideHere!(true),
                title: "Hides them on this device only; they stay listed until an Admin removes them",
              },
        ]
      : []),
  ];
}

/// One person as a single row ("Maya · Backend · Admin"), with their devices
/// nested under it (`children`). Role changes and removal live in the row
/// menu (right-click, the hover "⋯", or Shift+F10). `self` is your own row:
/// its menu opens your profile and devices, never Remove.
export function MemberRow({
  member,
  self = false,
  online,
  presenceKnown,
  dup,
  relayRole,
  onRole,
  onRemove,
  onRegrant,
  onRevoke,
  onRemoveFromRelay,
  onLinkComputer,
  hiddenHere,
  onHideHere,
  children,
}: {
  member: RosterMember;
  self?: boolean;
  online: boolean;
  presenceKnown: boolean;
  dup: boolean;
  /// Set when the relay also enforces this member.
  relayRole?: string;
  onRole: (role: string) => void;
  onRemove: () => void;
  onRegrant: () => void;
  onRevoke: () => void;
  onRemoveFromRelay?: () => void;
  /// Set when this member looks like you on another computer (lib/likelyMe):
  /// offer Add a computer, never act.
  onLinkComputer?: () => void;
  /// A member who asked to leave: removed from view on this device.
  hiddenHere?: boolean;
  /// Set for a member who asked to leave: remove from view here, or show again.
  onHideHere?: (hide: boolean) => void;
  /// Their devices, nested under the row.
  children?: ReactNode;
}) {
  const left = Boolean(member.leftAt);
  const actions: RowAction[] = self
    ? [
        { label: "Edit profile…", onSelect: () => openSettingsTab("account") },
        { label: "My devices…", onSelect: () => requestDevices({ open: "list" }) },
      ]
    : memberActions(member, { onRole, onRemove, onRegrant, onRevoke, onRemoveFromRelay, onLinkComputer, hiddenHere, onHideHere });
  const rm = useRowMenu(`Actions for ${self ? "you" : member.displayName}`, actions);
  const role = roleLabel(member.role);
  return (
    // Someone who left reads quieter (soft ink, faded avatar), never below
    // text contrast.
    <li className="px-1" {...rm.rowProps} data-testid={`member-${member.id}`} style={left ? { color: "var(--ligus-ink-soft)" } : undefined}>
      <div className="ligus-listrow flex items-center gap-2" data-tip={onLinkComputer ? LIKELY_ME_HINT : undefined}>
        <span className="relative shrink-0" style={left ? { opacity: 0.6 } : undefined}>
          <Avatar name={member.displayName} url={member.avatarUrl} kind="human" size={22} />
          {!self && (
            <span className="absolute -bottom-0.5 -right-0.5 inline-flex rounded-full" style={{ background: "var(--ligus-panel)" }}>
              <StatusDot on={online} size={8} label={presenceKnown ? (online ? "Online" : "Offline") : "Presence needs a relay"} />
            </span>
          )}
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="shrink-0 truncate text-[13px] font-medium">{member.displayName}</span>
          {dup && (
            <span className="shrink-0 text-xs text-ink-soft" data-tip={`Mention precisely with @${member.displayName}#${member.index}`}>
              #{member.index}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-soft">
            {member.title ? `${member.title} · ${role}` : role}
            {left && (
              <span data-testid="member-left" data-tip="They left on their own. Until an Admin removes them they're still a member and keep their keys">
                {" "}
                · {leftLine(member.leftAt!)}
                {hiddenHere ? " · removed from view" : ""}
              </span>
            )}
            {onLinkComputer && <span data-testid="likely-me"> · you on another computer?</span>}
          </span>
        </span>
        {member.isFounder && <Badge title="The workspace's founder: nobody can remove or demote them">founder</Badge>}
        {relayRole && <RelayMark role={relayRole} />}
        {rm.button}
      </div>
      {children}
      {rm.menu}
    </li>
  );
}

/// Devices registered by an owner no listed member matches.
export function OwnerlessRow({ name, children }: { name: string; children: ReactNode }) {
  return (
    <li className="px-1">
      <div className="ligus-listrow flex items-center gap-2">
        <Avatar name={name} url={null} kind="human" size={22} />
        <span className="min-w-0 truncate text-[13px] font-medium">{name}</span>
      </div>
      {children}
    </li>
  );
}

/// A host's details for a row's tooltip: readiness, gateways, build.
function hostDetails(host: WorkspaceHostDto | undefined, lastSeen: string): string {
  if (!host) return lastSeen;
  const gateways = hostGatewaysLabel(host);
  return [lastSeen, host.readiness, gateways ? `Gateways: ${gateways}` : "", host.build ? `Ligus ${host.build}` : ""]
    .filter(Boolean)
    .join(" · ");
}

/// "online", "idle", "3m ago": a host's or device's presence in words.
function presenceWords(online: boolean, lastSeen: string | null | undefined): string {
  if (online) return "Online";
  if (lastSeen && isIdleSince(lastSeen)) return "Idle";
  return lastSeen ? `Last seen ${relativeAgo(lastSeen)}` : "Offline";
}

/// The small nested rows under a person: one per device, a status dot, its
/// name, and "runs @agent" when agents run there. Details are in the
/// tooltip; your own devices' "⋯" opens My devices (rename, revoke).
export function DeviceRows({ devices, mine = false }: { devices: DeviceItem[]; mine?: boolean }) {
  if (devices.length === 0) return null;
  return (
    <ul role="list" aria-label="Devices" className="pb-1 pl-[30px]">
      {devices.map((d) => (
        <DeviceRow key={d.id} d={d} mine={mine} />
      ))}
    </ul>
  );
}

function DeviceRow({ d, mine }: { d: DeviceItem; mine: boolean }) {
  const seen = d.host?.lastSeen || d.device?.lastSeen || null;
  const words = d.device?.thisDevice ? "This device" : presenceWords(d.online, seen);
  const pending = d.device?.state === "pending";
  const runs = runsHint(d.runs);
  const rm = useRowMenu(
    `Actions for ${d.label}`,
    mine ? [{ label: d.device?.thisDevice ? "My devices…" : "Rename or revoke…", onSelect: () => requestDevices({ open: "list" }) }] : [],
  );
  return (
    <li {...rm.rowProps} data-testid={`device-${d.id}`} className="flex min-h-[24px] items-center gap-2 text-[12px]" style={pending ? { color: "var(--ligus-ink-soft)" } : undefined}>
      <StatusDot on={d.online} size={7} label={pending ? "Not used yet" : words} />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5" data-tip={hostDetails(d.host, pending ? "Not used yet" : words)}>
        <span className="min-w-0 truncate">{d.label}</span>
        {runs && (
          <span className="shrink-0 whitespace-nowrap text-[11.5px] text-ink-soft" data-testid="runs-hint" data-tip={d.runs.map((n) => `@${n}`).join(", ")}>
            {runs}
          </span>
        )}
      </span>
      {rm.button}
      {rm.menu}
    </li>
  );
}

/// One of your devices as a host (People & hosts > Hosts): this device or
/// another computer of yours that runs agents. Same shape as a box's row;
/// its "⋯" opens My devices (rename, revoke).
export function HostDeviceRow({ d }: { d: DeviceItem }) {
  const host = d.host;
  const seen = host?.lastSeen || d.device?.lastSeen || null;
  const here = Boolean(d.here || d.device?.thisDevice);
  const idle = !d.online && Boolean(seen) && isIdleSince(seen!);
  const status = here ? "this device" : d.online ? "online" : idle ? "idle" : "offline";
  const offers = host ? offersHint(host, 1) : "";
  const runs = runsHint(d.runs);
  const rm = useRowMenu(`Actions for ${d.label}`, [
    { label: here ? "My devices…" : "Rename or revoke…", onSelect: () => requestDevices({ open: "list" }) },
    ...(host ? [{ label: "Copy device id", onSelect: () => void navigator.clipboard.writeText(host.id).catch(() => {}) }] : []),
  ]);
  return (
    <li className="px-1" {...rm.rowProps} data-testid={`host-device-${d.id}`}>
      <div className="ligus-listrow flex items-center gap-2" data-tip={hostDetails(host, here ? "This device" : presenceWords(d.online, seen))}>
        <span className="grid w-[22px] shrink-0 place-items-center">
          <StatusDot on={d.online} size={8} label={here ? "This device" : d.online ? "Online" : idle ? "Idle" : "Offline"} />
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="min-w-0 truncate text-[13px] font-medium">{d.label}</span>
          <span className="shrink-0 whitespace-nowrap text-[11.5px] text-ink-soft">
            {status}
            {offers ? ` · ${offers}` : ""}
          </span>
        </span>
        {rm.button}
      </div>
      {runs && (
        <div className="pl-[30px] text-[11.5px] text-ink-soft" data-testid="runs-hint" data-tip={d.runs.map((n) => `@${n}`).join(", ")}>
          {runs}
        </div>
      )}
      {host?.build && host.upgradeTo ? <HostUpdateLine build={host.build} next={host.upgradeTo} /> : null}
      {rm.menu}
    </li>
  );
}

/// One box, once: its host record and its member are one row
/// ("home-server · online · offers rdna"). Its member identity (a service
/// member, at most Contributor) shows in the "⋯" menu, with the member
/// actions.
export function BoxRow({
  box,
  relayRole,
  onRole,
  onRemove,
  onRevoke,
  onRemoveFromRelay,
}: {
  box: BoxItem;
  relayRole?: string;
  onRole?: (role: string) => void;
  onRemove?: () => void;
  onRevoke?: () => void;
  onRemoveFromRelay?: () => void;
}) {
  const host = box.host;
  const m = box.member;
  const idle = host ? !host.online && isIdleSince(host.lastSeen) : false;
  const status = host ? (host.online ? "online" : idle ? "idle" : "offline") : "not seen yet";
  // One offer and "+N" at most, so the line never cuts a name.
  const offers = host ? offersHint(host, 1) : "";
  const runs = runsHint(box.runs);
  const who = m
    ? `Member · ${roleLabel(m.role)}${relayRole ? " · on the relay" : ""}`
    : host?.mine
      ? "One of your devices"
      : host?.ownerName
        ? `Added by ${host.ownerName}`
        : "";
  const actions: RowAction[] = [
    ...(who ? [{ label: who, onSelect: () => {}, disabled: true, title: m ? "A box is its own member, at most Contributor" : undefined }] : []),
    ...(host?.readiness ? [{ label: host.readiness, onSelect: () => {}, disabled: true }] : []),
    ...(host ? [{ label: "Copy box id", onSelect: () => void navigator.clipboard.writeText(host.id).catch(() => {}) }] : []),
    ...(m && onRole && onRemove && onRevoke ? memberActions(m, { onRole, onRemove, onRevoke, onRemoveFromRelay }) : []),
  ];
  const rm = useRowMenu(`Actions for ${box.label}`, actions);
  return (
    <li className="px-1" {...rm.rowProps} data-testid={`box-${box.key}`}>
      <div
        className="ligus-listrow flex items-center gap-2"
        data-tip={hostDetails(host, host && !host.online ? presenceWords(false, host.lastSeen) : "") || undefined}
      >
        <span className="grid w-[22px] shrink-0 place-items-center">
          <StatusDot on={Boolean(host?.online)} size={8} label={host ? (host.online ? "Online" : idle ? "Idle" : "Offline") : "Not seen yet"} />
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="min-w-0 truncate text-[13px] font-medium" style={idle ? { color: "var(--ligus-ink-soft)" } : undefined}>
            {box.label}
          </span>
          <span className="shrink-0 whitespace-nowrap text-[11.5px] text-ink-soft">
            {status}
            {offers ? ` · ${offers}` : ""}
          </span>
        </span>
        {rm.button}
      </div>
      {runs && (
        <div className="pl-[30px] text-[11.5px] text-ink-soft" data-testid="runs-hint" data-tip={box.runs.map((n) => `@${n}`).join(", ")}>
          {runs}
        </div>
      )}
      {host?.build && host.upgradeTo ? <HostUpdateLine build={host.build} next={host.upgradeTo} /> : null}
      {rm.menu}
    </li>
  );
}

/// What "how" says on a box's "Update available" line. Nothing upgrades on
/// its own: the box's operator runs the command on the box.
export const HOST_UPGRADE_HOW =
  "On the box, run ligus-local upgrade. It upgrades the way Ligus was installed there (brew upgrade ligus for Homebrew), restarts the box and checks it. Ligus never upgrades a box on its own.";

/// One grey line under a box row: "0.4.1 → 0.5.0 available · how".
export function HostUpdateLine({ build, next }: { build: string; next: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="pl-[30px] text-[11.5px]" style={{ color: "var(--ligus-ink-soft)" }} data-testid="host-update">
      <span>
        {build} → {next} available ·{" "}
      </span>
      <button
        type="button"
        className="underline decoration-dotted underline-offset-2 hover:text-ink"
        aria-expanded={open}
        data-tip={HOST_UPGRADE_HOW}
        onClick={() => setOpen((v) => !v)}
      >
        how
      </button>
      {open && <p className="mt-0.5">{HOST_UPGRADE_HOW}</p>}
    </div>
  );
}

/// Coarse "3m ago" / "2h ago" from an RFC 3339 timestamp. Empty/unparseable
/// input renders nothing meaningful ("—").
export function relativeAgo(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "—";
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (secs < 60) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}
