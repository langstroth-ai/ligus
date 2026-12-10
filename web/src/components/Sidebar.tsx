import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  archiveChat,
  archiveChannel,
  createChat,
  createChannel,
  createChatInChannel,
  deleteChat,
  renameChat,
  getAppSettings,
  getGitStatus,
  listChannels,
  listChats,
  listMentionStates,
  renameChannel,
  type ChannelDto,
  type ChatSummaryDto,
} from "@/lib/ipc";
import type { UtilityPane } from "@/components/RightRail";
import { toast, errMsg } from "@/components/Toast";
import { SkeletonRows } from "@/components/Skeleton";
import { Avatar } from "@/components/Avatar";
import { confirmDialog, promptDialog } from "@/components/Dialog";
import { useContextMenu } from "@/components/ContextMenu";
import { confirmThen } from "@/lib/confirm";
import { relTime } from "@/lib/time";
import { WorkspaceRail, WorkspaceBadge } from "@/components/WorkspaceRail";
import { useChatAttention, useSessionStates } from "@/state/useSessionStates";
import { reviewBadge } from "@/lib/needsYou";
import {
  NavRow,
  ChatRow,
  EmptyHint,
  ErrorState,
  Popover,
  PopoverHeader,
  PopoverItem,
  SELECT_TINT,
} from "@/components/ui";
import {
  IconPlus,
  IconCheck,
  IconGear,
  IconSearch,
  IconUsers,
  IconInbox,
  IconBot,
  IconEllipsis,
  IconChevronRight,
  IconChevronDown,
} from "@/lib/icons";

/// Last path segment of a folder path (cross-platform separators).
function folderBasename(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}

/// Compact relative time for chat rows ("now", "5m", "3h", "2d", "4w").
type ChatFilter = "all" | "recent";

export function Sidebar({
  width,
  selectedId,
  sessionId,
  onSelect,
  view,
  onOpenSettings,
  onAddWorkspace,
  onRemoveWorkspace,
  onSwitchWorkspace,
  onOpenUtilityPane,
  workspaceLabel,
  workspacePath,
  activeWorkspaceId,
  knownWorkspaces,
  displayName,
  utilityPane,
  onAdmitBox,
  inboxCount = 0,
  onOpenInbox,
  workspaceIcon,
  workspaceIsLocal = false,
  onJoinWorkspace,
  onOpenPeople,
  paneOpen = false,
}: {
  width: number;
  selectedId: string | null;
  sessionId: string | null;
  onSelect: (id: string) => void;
  view: "workspace" | "settings" | "friends" | "inbox";
  onOpenSettings: () => void;
  onAddWorkspace: () => void | Promise<void>;
  onRemoveWorkspace: (path: string) => void | Promise<void>;
  onSwitchWorkspace: (path: string) => void | Promise<void>;
  onOpenUtilityPane: (pane: UtilityPane) => void;
  workspaceLabel: string;
  workspacePath: string;
  activeWorkspaceId: string;
  knownWorkspaces: string[];
  displayName: string;
  utilityPane: UtilityPane;
  /// Admit a box (a `ligus serve` or worker) to the active workspace. Passed
  /// only for a shared (room) workspace; the entry sits in the workspace menu.
  onAdmitBox?: () => void;
  /// How many things need you (the Inbox's badge; absent at zero).
  inboxCount?: number;
  onOpenInbox?: () => void;
  workspaceIcon?: string | null;
  workspaceIsLocal?: boolean;
  /// Create or join a workspace (the workspace menu's last row).
  onJoinWorkspace: () => void;
  /// People across workspaces: co-members, direct messages, invites.
  onOpenPeople?: () => void;
  /// The side panel is showing (its pane's icon reads as active only then).
  paneOpen?: boolean;
}) {
  const qc = useQueryClient();
  // Scope chats + channels by the *active workspace id*. listChats/listChannels
  // return the active workspace's data, so keying globally let one workspace's
  // cache bleed into another. Keying on the id (not the folder path — a team/room
  // workspace has no folder, so the path wouldn't change on switch and the view
  // would stay stale) makes each workspace its own cache entry, so a switch shows
  // the right data. invalidateQueries(["chats"]) still prefix-matches these.
  const chats = useQuery({ queryKey: ["chats", activeWorkspaceId], queryFn: listChats });
  const channels = useQuery({ queryKey: ["channels", activeWorkspaceId], queryFn: listChannels });
  const mentionStates = useQuery({ queryKey: ["mention-states"], queryFn: listMentionStates });
  const settings = useQuery({ queryKey: ["settings"], queryFn: getAppSettings });
  // The Review pane's badge counts only what waits on you in this chat: a
  // proposal you can still vote on, or one approved and ready to apply.
  const attention = useChatAttention(activeWorkspaceId);
  const reviewCount = reviewBadge(attention.data, sessionId);

  // Git branch for the workspace header line 2 (F14) — otherwise it just
  // repeats the folder name. Keyed on the path so switching workspaces refetches;
  // shelling out to git is why it's lazy, not baked into app settings.
  const git = useQuery({
    queryKey: ["git-status", workspacePath],
    queryFn: () => getGitStatus(),
    enabled: workspacePath.trim().length > 0,
    staleTime: 15_000,
  });
  const gitBranch = git.data?.branch ?? null;

  const [showArchived, setShowArchived] = useState(false);
  // `null` = no cross-channel View active → the channel tree is shown. A View
  // ("all"/"recent") forces the flat, cross-channel list (spec §11 rule 8).
  const [filter, setFilter] = useState<ChatFilter | null>(null);
  const [search, setSearch] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const chatCtx = useContextMenu();
  const menuAnchor = useRef<HTMLElement | null>(null);
  const [channelMenuFor, setChannelMenuFor] = useState<string | null>(null);
  const channelMenuAnchor = useRef<HTMLElement | null>(null);
  // Per-channel collapse, persisted in localStorage (spec §6.2). Absent key =
  // expanded; "1" = collapsed. State mirrors the store so toggles re-render.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const isCollapsed = (id: string): boolean =>
    id in collapsed
      ? collapsed[id]
      : window.localStorage.getItem(`ligus.sidebar.channel.${id}`) === "1";
  const setChannelCollapsed = (id: string, next: boolean) => {
    window.localStorage.setItem(`ligus.sidebar.channel.${id}`, next ? "1" : "0");
    setCollapsed((prev) => ({ ...prev, [id]: next }));
  };
  const [showWorkspaceMenu, setShowWorkspaceMenu] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const wsAnchor = useRef<HTMLButtonElement | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);

  const all: ChatSummaryDto[] = chats.data ?? [];
  // Working / needs you / queued / done / failed / paused, per chat (idle
  // chats are absent and show their time as before).
  const chatIds = useMemo(() => all.map((c) => c.id), [all]);
  const states = useSessionStates(chatIds, activeWorkspaceId);
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    let out = all.filter((c) => c.archived === showArchived);
    if (q) out = out.filter((c) => (c.title || "Untitled").toLowerCase().includes(q));
    if (filter === "recent") {
      out = [...out].sort(
        (a, b) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime(),
      );
    }
    return out;
  }, [all, showArchived, search, filter]);

  // ── Unread @-mention highlights ────────────────────────────────────────────
  // Read state is per-device UI state, not workspace data — it lives in
  // localStorage (`ligus.read.<sessionId>` = the message count when the chat was
  // last opened), mirrored into React state so updates re-render. A mention at
  // `lastMentionOrdinal` is unread when it sits past that cursor.
  const [readCursors, setReadCursors] = useState<Record<string, number>>({});
  const cursorOf = (id: string): number =>
    id in readCursors
      ? readCursors[id]
      : Number(window.localStorage.getItem(`ligus.read.${id}`)) || 0;

  // Opening a chat (and any new message while it's open) marks it read.
  const selectedCount = useMemo(
    () => all.find((c) => c.id === selectedId)?.messageCount ?? null,
    [all, selectedId],
  );
  useEffect(() => {
    if (!selectedId || selectedCount == null) return;
    if (selectedCount > cursorOf(selectedId)) {
      window.localStorage.setItem(`ligus.read.${selectedId}`, String(selectedCount));
      setReadCursors((prev) => ({ ...prev, [selectedId]: selectedCount }));
      // Nudge sibling views (WorkspaceRail's cross-workspace mention badge) that
      // read a `ligus.read.*` cursor but don't share our React state.
      window.dispatchEvent(new CustomEvent("ligus:read-cursor"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, selectedCount, readCursors]);

  // Chats (and their channels) holding an unread self-mention. The open chat is
  // always current, so it never highlights.
  const { unreadSessions, unreadChannels } = useMemo(() => {
    const cur = (id: string) =>
      id in readCursors
        ? readCursors[id]
        : Number(window.localStorage.getItem(`ligus.read.${id}`)) || 0;
    const sessions = new Set<string>();
    const chans = new Set<string>();
    for (const m of mentionStates.data ?? []) {
      if (m.sessionId === selectedId) continue;
      if (m.lastMentionOrdinal > cur(m.sessionId)) {
        sessions.add(m.sessionId);
        if (m.channelId) chans.add(m.channelId);
      }
    }
    return { unreadSessions: sessions, unreadChannels: chans };
  }, [mentionStates.data, readCursors, selectedId]);

  // Active channels sorted by position (archived channels are hidden — their
  // history stays attributable but they leave the list, spec §11 rule 7).
  const openChannels = useMemo(
    () =>
      (channels.data ?? [])
        .filter((c) => !c.archived)
        .sort((a, b) => a.position - b.position),
    [channels.data],
  );
  // Chats grouped by channel (default chats excluded — the header IS that
  // conversation, §11 rule 1) and the unfiled remainder (empty channelId).
  const focusedByChannel = useMemo(() => {
    const map = new Map<string, ChatSummaryDto[]>();
    for (const c of all) {
      if (c.archived !== showArchived) continue;
      if (!c.channelId || c.isChannelDefault) continue;
      const list = map.get(c.channelId);
      if (list) list.push(c);
      else map.set(c.channelId, [c]);
    }
    return map;
  }, [all, showArchived]);
  const unfiled = useMemo(
    () => all.filter((c) => !c.channelId && c.archived === showArchived),
    [all, showArchived],
  );

  // A View (or an active search) forces the flat cross-channel list; otherwise
  // the channel tree is shown. With no channels at all the tree degrades to the
  // flat list plus a "+ New channel" affordance (current behavior preserved).
  const flatMode = filter !== null || search.trim().length > 0;
  const hasChannels = openChannels.length > 0;
  const menuChat = menuFor ? all.find((c) => c.id === menuFor) ?? null : null;
  const menuChannel = channelMenuFor
    ? openChannels.find((c) => c.id === channelMenuFor) ?? null
    : null;
  const canRemoveCurrentWorkspace = workspacePath.trim().length > 0;
  // Badges count only what needs you (never totals, news or activity): the
  // Review pane's proposals waiting on your decision. Other panes show their
  // contents when opened.
  const paneCounts: Partial<Record<UtilityPane, number>> = {
    review: reviewCount,
  };
  const deviceName = settings.data?.deviceName ?? "";

  async function handleWorkspaceAdd() {
    if (workspaceBusy) return;
    setWorkspaceBusy(true);
    setWorkspaceError(null);
    try {
      await onAddWorkspace();
      setShowWorkspaceMenu(false);
    } catch (error) {
      setWorkspaceError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorkspaceBusy(false);
    }
  }

  async function handleWorkspaceRemove() {
    if (workspaceBusy || !canRemoveCurrentWorkspace) return;
    setWorkspaceBusy(true);
    setWorkspaceError(null);
    try {
      await onRemoveWorkspace(workspacePath);
      setShowWorkspaceMenu(false);
    } catch (error) {
      setWorkspaceError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorkspaceBusy(false);
    }
  }

  async function handleNew() {
    try {
      // File the new chat into the current channel so it isn't stranded in the
      // Unfiled bucket (F11): the open chat's channel, else the first (default,
      // #general) channel. Only truly channel-less workspaces make it unfiled.
      const currentChannelId = all.find((c) => c.id === selectedId)?.channelId?.trim();
      const targetChannelId = currentChannelId || openChannels[0]?.id || "";
      const created = targetChannelId
        ? await createChatInChannel(targetChannelId, "")
        : await createChat("");
      if (targetChannelId) setChannelCollapsed(targetChannelId, false);
      await qc.invalidateQueries({ queryKey: ["chats"] });
      onSelect(created.id);
    } catch (e) {
      toast.error(`Couldn't create chat: ${errMsg(e)}`);
    }
  }

  async function handleArchive(c: ChatSummaryDto) {
    try {
      await archiveChat(c.id, !c.archived);
      setMenuFor(null);
      qc.invalidateQueries({ queryKey: ["chats"] });
    } catch (e) {
      toast.error(`Couldn't ${c.archived ? "unarchive" : "archive"} chat: ${errMsg(e)}`);
    }
  }

  async function handleRenameChat(c: ChatSummaryDto) {
    setMenuFor(null);
    const next = await promptDialog("Rename chat", {
      placeholder: "Chat title",
      defaultValue: c.title ?? "",
    });
    if (next === null || !next.trim()) return;
    try {
      await renameChat(c.id, next.trim());
      qc.invalidateQueries({ queryKey: ["chats"] });
    } catch (e) {
      toast.error(`Couldn't rename chat: ${errMsg(e)}`);
    }
  }

  async function handleDelete(c: ChatSummaryDto) {
    setMenuFor(null);
    const ok = await confirmDialog(`Permanently delete "${c.title || "Untitled"}"? This cannot be undone.`, {
      danger: true,
      confirmLabel: "Delete",
    });
    if (!ok) return;
    try {
      await deleteChat(c.id);
      qc.invalidateQueries({ queryKey: ["chats"] });
    } catch (e) {
      toast.error(`Couldn't delete chat: ${errMsg(e)}`);
    }
  }

  async function handleNewChannel() {
    const name = await promptDialog("Name this channel", { placeholder: "e.g. design" });
    if (!name || !name.trim()) return;
    try {
      await createChannel(name.trim());
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["channels"] }),
        qc.invalidateQueries({ queryKey: ["chats"] }),
      ]);
    } catch (e) {
      toast.error(`Couldn't create channel: ${errMsg(e)}`);
    }
  }

  async function handleNewChatIn(ch: ChannelDto) {
    try {
      const created = await createChatInChannel(ch.id, "");
      setChannelCollapsed(ch.id, false);
      await qc.invalidateQueries({ queryKey: ["chats"] });
      onSelect(created.id);
    } catch (e) {
      toast.error(`Couldn't create chat: ${errMsg(e)}`);
    }
  }

  async function handleRenameChannel(ch: ChannelDto) {
    setChannelMenuFor(null);
    const name = await promptDialog("Rename channel", { defaultValue: ch.name });
    if (!name || !name.trim() || name.trim() === ch.name) return;
    try {
      await renameChannel(ch.id, name.trim(), ch.purpose ?? undefined);
      await qc.invalidateQueries({ queryKey: ["channels"] });
    } catch (e) {
      toast.error(`Couldn't rename channel: ${errMsg(e)}`);
    }
  }

  function handleArchiveChannel(ch: ChannelDto) {
    setChannelMenuFor(null);
    confirmThen(`Archive #${ch.name}? Its chats archive with it.`, async () => {
      try {
        await archiveChannel(ch.id, true);
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["channels"] }),
          qc.invalidateQueries({ queryKey: ["chats"] }),
        ]);
      } catch (e) {
        toast.error(`Couldn't archive channel: ${errMsg(e)}`);
      }
    });
  }

  // Inside the sidebar, text rides the dedicated sidebar-ink tokens (spec §2)
  // and hover is a light overlay — so the shared primitives (which reference
  // --ligus-ink/--ligus-overlay) render correctly on the dark sidebar without
  // being parameterized.
  const asideStyle: Record<string, string | number> = {
    width,
    background: "var(--ligus-sidebar-top)",
    color: "var(--ligus-sidebar-ink)",
    borderColor: "var(--ligus-line)",
    "--ligus-ink": "var(--ligus-sidebar-ink)",
    "--ligus-ink-soft": "var(--ligus-sidebar-ink-muted)",
    "--ligus-overlay": "color-mix(in srgb, var(--ligus-sidebar-ink) 10%, transparent)",
    // Session-state chips on the dark sidebar: light inks, one hue per state
    // (the glyph is what carries the meaning).
    "--ligus-state-working": "oklch(0.9 0.07 230)",
    "--ligus-state-needs-you": "oklch(from var(--ligus-accent-warm) 0.9 calc(c * 0.8) h)",
    "--ligus-state-queued": "oklch(from var(--ligus-warn) 0.9 calc(c * 0.7) h)",
    "--ligus-state-done": "oklch(from var(--ligus-success) 0.9 calc(c * 0.7) h)",
    "--ligus-state-failed": "oklch(from var(--ligus-danger) 0.88 calc(c * 0.6) h)",
    "--ligus-state-paused": "var(--ligus-sidebar-ink-muted)",
  };

  return (
    <aside data-tour="sidebar" className="flex shrink-0 flex-col border-r" style={asideStyle as CSSProperties}>
      {/* 1 — The workspace, with search and a new chat beside it (one row). */}
      <div className="flex items-center gap-0.5 px-2.5 pt-3 pb-2">
        <button
          ref={wsAnchor}
          onClick={() => setShowWorkspaceMenu((v) => !v)}
          data-tip="Workspaces and project folder"
          data-tour="workspaces"
          aria-label={`${workspaceLabel}: workspaces and project folder`}
          aria-haspopup="menu"
          aria-expanded={showWorkspaceMenu}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-[color:var(--ligus-overlay)]"
        >
          <WorkspaceBadge name={workspaceLabel} iconUrl={workspaceIcon} local={workspaceIsLocal} size={26} />
          <span className="flex min-w-0 flex-1 items-center gap-1">
            <span className="min-w-0 truncate text-[14px] font-semibold" style={{ letterSpacing: "-0.01em" }}>
              {workspaceLabel}
            </span>
            {/* Says the name opens the workspace switcher. */}
            <span
              aria-hidden
              data-testid="workspace-caret"
              className="shrink-0 transition-transform"
              style={{ color: "var(--ligus-ink-soft)", transform: showWorkspaceMenu ? "rotate(180deg)" : undefined }}
            >
              <IconChevronDown size={12} />
            </span>
          </span>
        </button>
        <button
          onClick={() => {
            setSearchOpen((v) => !v);
            if (searchOpen) setSearch("");
          }}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg hover:bg-[color:var(--ligus-overlay)]"
          style={{ color: "var(--ligus-ink-soft)" }}
          data-tip="Search chats"
          aria-label="Search chats"
          aria-pressed={searchOpen}
        >
          <IconSearch size={15} />
        </button>
        <button
          onClick={handleNew}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg hover:bg-[color:var(--ligus-overlay)]"
          style={{ color: "var(--ligus-ink-soft)" }}
          data-tip="New chat"
          aria-label="New chat"
        >
          <IconPlus size={16} />
        </button>
        {showWorkspaceMenu && (
          <Popover anchorRef={wsAnchor} minWidth={width - 24} onDismiss={() => setShowWorkspaceMenu(false)}>
            <PopoverHeader>Workspaces</PopoverHeader>
            <WorkspaceRail variant="list" onJoinRoom={onJoinWorkspace} onPicked={() => setShowWorkspaceMenu(false)} />
            <div className="my-1 h-px" style={{ background: "var(--ligus-line)" }} />
            <PopoverHeader>
              {workspacePath ? (gitBranch ? `${folderBasename(workspacePath)} · ${gitBranch}` : folderBasename(workspacePath)) : "No project folder"}
            </PopoverHeader>
            {knownWorkspaces.map((path) => (
              <PopoverItem
                key={path}
                glyph={path === workspacePath ? <IconCheck size={13} /> : <span className="h-1 w-1 rounded-full bg-current opacity-50" />}
                label={folderBasename(path)}
                active={path === workspacePath}
                onSelect={async () => {
                  await onSwitchWorkspace(path);
                  setShowWorkspaceMenu(false);
                }}
              />
            ))}
            <PopoverItem label={workspaceBusy ? "Adding…" : "Add project folder…"} onSelect={handleWorkspaceAdd} />
            {canRemoveCurrentWorkspace && <PopoverItem label="Remove current folder" onSelect={handleWorkspaceRemove} />}
            <div className="my-1 h-px" style={{ background: "var(--ligus-line)" }} />
            <PopoverItem label="Workspace settings…" onSelect={() => { setShowWorkspaceMenu(false); onOpenSettings(); }} />
            {onAdmitBox && <PopoverItem label="Admit a box…" onSelect={() => { setShowWorkspaceMenu(false); onAdmitBox(); }} />}
            {workspaceError && (
              <div className="px-2 pt-1 text-[11px]" style={{ color: "var(--ligus-danger-ink)" }}>{workspaceError}</div>
            )}
          </Popover>
        )}
      </div>

      {/* 2 — Search, on demand: what to look through rides along with it. */}
      {searchOpen && (
        <div className="px-2.5 pb-2">
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setSearch("");
                setSearchOpen(false);
              }
            }}
            placeholder="Search chats"
            className="w-full rounded-lg border px-2.5 py-1.5 text-[12.5px] outline-none placeholder:opacity-60 focus:border-[color:var(--ligus-accent-cool)]"
            style={{
              borderColor: "var(--ligus-line)",
              background: "color-mix(in srgb, var(--ligus-sidebar-ink) 8%, transparent)",
              color: "var(--ligus-sidebar-ink)",
            }}
          />
          <div className="mt-1.5 flex gap-1 text-[11.5px]" role="group" aria-label="Which chats">
            {([
              ["channels", "By channel"],
              ["all", "All"],
              ["recent", "Recent"],
              ["archived", "Archived"],
            ] as const).map(([k, label]) => {
              const on = k === "archived" ? showArchived : !showArchived && (k === "channels" ? filter === null : filter === k);
              return (
                <button
                  key={k}
                  aria-pressed={on}
                  onClick={() => {
                    if (k === "archived") setShowArchived((v) => !v);
                    else {
                      setShowArchived(false);
                      setFilter(k === "channels" ? null : k);
                    }
                  }}
                  className="rounded-md px-1.5 py-0.5 hover:bg-[color:var(--ligus-overlay)]"
                  style={{ color: on ? "var(--ligus-ink)" : "var(--ligus-ink-soft)", background: on ? SELECT_TINT : undefined }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1">
        {/* 3 — Views (cross-channel filters) sit ABOVE the channel tree (spec
            §11 rule 8). Clicking an active View toggles back to the tree.
            "Needs review" awaits a per-chat review signal on the summary DTO. */}
        {onOpenInbox && (
          <NavRow
            label="Inbox"
            title="Everything that needs you"
            active={view === "inbox"}
            onClick={onOpenInbox}
            trail={
              inboxCount > 0 ? (
                <span className="shrink-0 text-[11.5px] font-semibold" style={{ color: "var(--ligus-state-needs-you)" }}>
                  {inboxCount} need you
                </span>
              ) : undefined
            }
          />
        )}

        {/* 4 — Chats. A View (or search) forces the flat cross-channel list;
            otherwise the channel tree (spec §11.1). With no channels the tree
            degrades to the flat list + a "+ New channel" affordance. */}
        <div className="mt-2">
          {(chats.isLoading || channels.isLoading) && <SkeletonRows rows={5} />}

          {/* A failed read must not render as "No chats yet." (which reads as
              data loss) — surface an error with a retry instead. */}
          {!chats.isLoading && !channels.isLoading && (chats.isError || channels.isError) && (
            <ErrorState
              text="Couldn't load chats."
              onRetry={() => {
                void chats.refetch();
                void channels.refetch();
              }}
            />
          )}

          {/* 4a — Flat, cross-channel list (a View is active, searching, or the
              workspace has no channels yet). Preserves the original behavior. */}
          {!chats.isLoading && !channels.isLoading && !chats.isError && !channels.isError && (flatMode || !hasChannels) && (
            <>
              <GroupHead>
                {filter === "recent" ? "Recent" : filter === "all" || hasChannels ? "All chats" : "Chats"}
                {showArchived ? " · archived" : ""}
              </GroupHead>

              {visible.map((c) => (
                <ChatRow
                  dense
                  key={c.id}
                  chatId={c.id}
                  title={c.title || "Untitled"}
                  when={relTime(c.lastActivityAt)}
                  state={states.get(c.id)}
                  unread={unreadSessions.has(c.id) ? 1 : 0}
                  active={c.id === selectedId && view === "workspace"}
                  onClick={() => onSelect(c.id)}
                  onOptions={(el) => {
                    menuAnchor.current = el;
                    setMenuFor(c.id);
                  }}
                  onContextMenu={(e) =>
                    chatCtx.open(e, [
                      { label: "Open", onClick: () => onSelect(c.id) },
                      { label: "Rename…", onClick: () => void handleRenameChat(c) },
                      { label: c.archived ? "Restore" : "Archive", onClick: () => void handleArchive(c) },
                      { type: "separator" },
                      { label: "Delete…", danger: true, onClick: () => void handleDelete(c) },
                    ])
                  }
                />
              ))}
              {visible.length === 0 && search.trim() && (
                <EmptyHint text={`No chats match “${search.trim()}”.`} />
              )}
              {visible.length === 0 && !search.trim() && !showArchived && (
                <EmptyHint
                  text="No chats yet."
                  action={
                    <button
                      onClick={handleNew}
                      className="rounded-lg px-3 py-1.5 text-xs font-medium"
                      style={{ background: "var(--ligus-accent-fill)", color: "var(--ligus-on-accent)" }}
                    >
                      Start a chat
                    </button>
                  }
                />
              )}
              {visible.length === 0 && !search.trim() && showArchived && (
                <div className="px-2.5 py-2 text-[12px]" style={{ color: "var(--ligus-sidebar-ink-muted)" }}>
                  Nothing archived.
                </div>
              )}

              {/* Degraded tree: no channels yet, but keep the create path. */}
              {!flatMode && !hasChannels && <NewChannelRow onClick={handleNewChannel} />}
            </>
          )}

          {/* 4b — The channel tree. */}
          {!chats.isLoading && !channels.isLoading && !chats.isError && !channels.isError && !flatMode && hasChannels && (
            <>
              {showArchived && <GroupHead>Archived</GroupHead>}

              {openChannels.map((ch) => {
                const collapsedNow = isCollapsed(ch.id);
                const active = ch.defaultChatId === selectedId && view === "workspace";
                const focused = focusedByChannel.get(ch.id) ?? [];
                const hasMention = unreadChannels.has(ch.id);
                return (
                  <div key={ch.id}>
                    {/* Header: chevron collapses; the name opens the default chat
                        (which IS this conversation — no child row, §11 rule 1). */}
                    <div
                      className="group/chan relative mt-2 flex items-center rounded-lg pl-2.5 pr-1 transition-colors hover:bg-[color:var(--ligus-overlay)]"
                      style={active ? { background: SELECT_TINT } : undefined}
                    >
                      <button
                        onClick={() => setChannelCollapsed(ch.id, !collapsedNow)}
                        className={`absolute -left-0.5 grid h-[30px] w-4 place-items-center transition-opacity ${collapsedNow ? "opacity-100" : "opacity-0 group-hover/chan:opacity-100 focus:opacity-100"}`}
                        style={{ color: "var(--ligus-ink-soft)" }}
                        title={collapsedNow ? "Expand" : "Collapse"}
                        aria-label={collapsedNow ? `Expand #${ch.name}` : `Collapse #${ch.name}`}
                      >
                        {collapsedNow ? <IconChevronRight size={11} /> : <IconChevronDown size={11} />}
                      </button>
                      <button
                        onClick={() => onSelect(ch.defaultChatId)}
                        className="flex h-[30px] min-w-0 flex-1 items-center text-left"
                        title={hasMention ? `#${ch.name} — you were mentioned` : ch.purpose ?? `#${ch.name}`}
                      >
                        {hasMention && (
                          <span
                            className="mr-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ background: "var(--ligus-accent-cool)" }}
                            aria-label="unread mention"
                          />
                        )}
                        <span
                          className="min-w-0 flex-1 truncate text-[13px]"
                          style={{
                            fontWeight: 650,
                            letterSpacing: "-0.01em",
                            color: "var(--ligus-ink)",
                            // Channels read as slugs (the "#" prefix implies it),
                            // so render lowercase regardless of stored casing —
                            // "#General" → "#general" (F15).
                            textTransform: "lowercase",
                          }}
                        >
                          #{ch.name}
                        </span>
                      </button>
                      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/chan:opacity-100">
                        <button
                          onClick={() => handleNewChatIn(ch)}
                          className="grid h-[22px] w-[22px] place-items-center rounded-md hover:bg-[color:var(--ligus-overlay)]"
                          style={{ color: "var(--ligus-ink-soft)" }}
                          title="New chat in channel"
                          aria-label={`New chat in #${ch.name}`}
                        >
                          <IconPlus size={14} />
                        </button>
                        <button
                          onClick={(e) => {
                            channelMenuAnchor.current = e.currentTarget;
                            setChannelMenuFor(ch.id);
                          }}
                          className="grid h-[22px] w-[22px] place-items-center rounded-md hover:bg-[color:var(--ligus-overlay)]"
                          style={{ color: "var(--ligus-ink-soft)" }}
                          title="Channel options"
                          aria-label={`#${ch.name} options`}
                        >
                          <IconEllipsis size={15} />
                        </button>
                      </div>
                    </div>

                    {!collapsedNow && (
                      <div className="pl-1.5">
                        {focused.map((c) => (
                          <ChatRow
                      dense
                            key={c.id}
                            chatId={c.id}
                            title={c.title || "Untitled"}
                            when={relTime(c.lastActivityAt)}
                            state={states.get(c.id)}
                            unread={unreadSessions.has(c.id) ? 1 : 0}
                            active={c.id === selectedId && view === "workspace"}
                            onClick={() => onSelect(c.id)}
                            onOptions={(el) => {
                              menuAnchor.current = el;
                              setMenuFor(c.id);
                            }}
                          />
                        ))}
                        {focused.length === 0 && showArchived && (
                          <div className="px-2.5 py-1 text-[11px]" style={{ color: "var(--ligus-sidebar-ink-muted)" }}>
                            Nothing archived
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Unfiled chats (empty channelId — the pre-migration norm) live
                  under an "Unfiled" cap so nothing disappears (§11 rule 2) and
                  the label reads as a holding area, not a peer of the channels
                  (F11: name it Unfiled, not "Chats"). */}
              {unfiled.length > 0 && (
                <div className="mt-2">
                  <GroupHead>Unfiled</GroupHead>
                  {unfiled.map((c) => (
                    <ChatRow
                      dense
                      key={c.id}
                      chatId={c.id}
                      title={c.title || "Untitled"}
                      when={relTime(c.lastActivityAt)}
                      state={states.get(c.id)}
                      unread={unreadSessions.has(c.id) ? 1 : 0}
                      active={c.id === selectedId && view === "workspace"}
                      onClick={() => onSelect(c.id)}
                      onOptions={(el) => {
                        menuAnchor.current = el;
                        setMenuFor(c.id);
                      }}
                    />
                  ))}
                </div>
              )}
              <NewChannelRow onClick={handleNewChannel} />
            </>
          )}
        </div>

      </div>

      {/* Chat options menu — one shared Popover for whichever row is open. */}
      {menuChat && (
        <Popover anchorRef={menuAnchor} align="right" minWidth={150} onDismiss={() => setMenuFor(null)}>
          <PopoverItem label="Rename…" onSelect={() => handleRenameChat(menuChat)} />
          <PopoverItem label={menuChat.archived ? "Restore" : "Archive"} onSelect={() => handleArchive(menuChat)} />
          <PopoverItem label="Delete…" danger onSelect={() => handleDelete(menuChat)} />
        </Popover>
      )}
      {chatCtx.menu}

      {/* Channel options menu — Rename / Archive (spec §11 rules 4, 7). */}
      {menuChannel && (
        <Popover anchorRef={channelMenuAnchor} align="right" minWidth={160} onDismiss={() => setChannelMenuFor(null)}>
          <PopoverItem label="Rename…" onSelect={() => handleRenameChannel(menuChannel)} />
          <PopoverItem label="Archive…" danger onSelect={() => handleArchiveChannel(menuChannel)} />
        </Popover>
      )}

      {/* 5 — You, people, review, agents & tools, settings: one row. The
          other panes (context, skills, vaults…) sit on the right panel's own
          rail once it's open. */}
      <div className="flex items-center gap-0.5 border-t px-2 py-2" style={{ borderColor: "var(--ligus-line)" }}>
        <button
          onClick={onOpenSettings}
          className="mr-1 rounded-full"
          data-tip={`${displayName} · ${deviceName || "This device"}`}
          aria-label={`Settings for ${displayName}`}
        >
          <Avatar name={displayName} url={settings.data?.avatarUrl} kind="human" size={26} />
        </button>
        {onOpenPeople && (
          <PaneButton label="People" active={view === "friends"} onClick={onOpenPeople}>
            <IconUsers size={16} />
          </PaneButton>
        )}
        <PaneButton label="Review" count={paneCounts.review} active={paneOpen && utilityPane === "review"} onClick={() => onOpenUtilityPane("review")}>
          <IconInbox size={16} />
        </PaneButton>
        <PaneButton label="Agents & tools" active={paneOpen && utilityPane === "tools"} onClick={() => onOpenUtilityPane("tools")}>
          <IconBot size={16} />
        </PaneButton>
        <span className="flex-1" />
        <PaneButton label="Settings" onClick={onOpenSettings}>
          <IconGear size={16} />
        </PaneButton>
      </div>
    </aside>
  );
}

/// One icon in the sidebar's bottom row: a workspace pane (with its count as a
/// dot, so the row stays one line) or settings.
function PaneButton({
  label,
  count,
  active = false,
  onClick,
  buttonRef,
  children,
}: {
  label: string;
  count?: number;
  active?: boolean;
  onClick: () => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
  children: React.ReactNode;
}) {
  const named = count ? `${label}, ${count} waiting` : label;
  return (
    <button
      ref={buttonRef}
      onClick={onClick}
      data-tip={named}
      aria-label={named}
      aria-pressed={active}
      className="relative grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-[color:var(--ligus-overlay)]"
      style={{
        color: active ? "var(--ligus-ink)" : "var(--ligus-ink-soft)",
        background: active ? SELECT_TINT : undefined,
      }}
    >
      {children}
      {!!count && (
        <span
          className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full"
          style={{ background: "var(--ligus-state-needs-you)" }}
          aria-hidden
        />
      )}
    </button>
  );
}

/// A plain group heading in the chat list ("Unfiled", "All chats").
function GroupHead({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-2 flex h-[30px] items-center px-2.5 text-[13px]" style={{ fontWeight: 650, color: "var(--ligus-ink)", letterSpacing: "-0.01em" }}>
      {children}
    </div>
  );
}

/// The "+ New channel" row that closes the channel group (spec §6.2). Styled
/// as a muted NavRow so it reads as an affordance, not a channel.
function NewChannelRow({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="mt-3 flex h-[28px] w-full items-center gap-1.5 rounded-lg px-2.5 text-left text-[13px] transition-colors hover:bg-[color:var(--ligus-overlay)]"
      style={{ color: "var(--ligus-sidebar-ink-muted)" }}
    >
      <span className="grid shrink-0 place-items-center" aria-hidden>
        <IconPlus size={13} />
      </span>
      <span className="min-w-0 flex-1 truncate">New channel</span>
    </button>
  );
}

