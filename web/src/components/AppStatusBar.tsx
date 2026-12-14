import { waitsForHost } from "@/lib/sessionState";
import { useState } from "react";
import { useQueuedWork, useSyncStatus } from "@/lib/queries";
import { StatusBar, StatusBarItem } from "@/components/kit";
import { GrowthSuggestions } from "@/components/guards/GrowthSuggestions";
import { UpdateStatusItem, useAppUpdate } from "@/components/UpdateBanner";
import { useErrorLog } from "@/components/Toast";
import { IconActivity, IconAlertTriangle, IconLock, IconShield, IconStateNeedsYou, IconStateQueued, IconStateWorking } from "@/lib/icons";
import { deriveSyncPill } from "@/lib/syncState";
import { needsYouLabel } from "@/lib/needsYou";
import { keyLabel, shortcutKey } from "@/lib/shortcuts";
import { useLiveTurns } from "@/state/liveTurns";
import { UnsandboxedPill } from "@/components/settings/UnsandboxedSwitch";

/// How many chats have an agent working right now.
export function workingCount(live: ReadonlyMap<string, { live: boolean }>): number {
  let n = 0;
  for (const l of live.values()) if (l.live) n += 1;
  return n;
}

/// Whether anything in the status bar is worth showing it for: sync that
/// isn't plainly fine, an unseen error, an update, queued work, Guarded mode,
/// a tip not yet dismissed, or the needs-you count while the sidebar is hidden.
export function statusBarRoutineBreak(s: {
  syncColor: string | null | undefined;
  syncLabel: string;
  errors: number;
  update: boolean;
  queued: number;
  guarded: boolean;
  inbox: boolean;
  tip?: boolean;
}): boolean {
  const syncFine = s.syncColor === "success" || s.syncLabel === "Local only";
  return !syncFine || s.errors > 0 || s.update || s.queued > 0 || s.guarded || s.inbox || Boolean(s.tip);
}

/// The quiet strip at the foot of the canvas: state that doesn't need you
/// (sync and encryption, agents working, queued work, an update, a tip) and,
/// only when they'd otherwise be out of sight, the needs-you count and a
/// restricted workspace. Nothing in it blinks or takes the top of the window.
/// Its one permanent item is Activity (this device's runtime log): while
/// everything is routine the bar shows only that.
export function AppStatusBar({
  hidden = false,
  onOpenSettings,
  onOpenReview,
  onShowErrors,
  inboxCount = 0,
  onOpenInbox,
  dearthAside = false,
  activityOpen = false,
  onToggleActivity,
}: {
  /// Focus mode: hidden but kept mounted.
  hidden?: boolean;
  onOpenSettings: (tab: string) => void;
  /// Queued work is listed on the Review pane.
  onOpenReview: () => void;
  onShowErrors: () => void;
  /// Shown only when the sidebar (and its Inbox row) is out of sight.
  inboxCount?: number;
  onOpenInbox?: () => void;
  /// The workspace is restricted but a chat's lockdown holds the one banner.
  dearthAside?: boolean;
  /// The Activity log is open (above the bar).
  activityOpen?: boolean;
  onToggleActivity?: () => void;
}) {
  const sync = useSyncStatus({ refetchInterval: 15_000 });
  const queued = useQueuedWork({ refetchInterval: 30_000 });
  const live = useLiveTurns();
  const errors = useErrorLog();
  const pill = deriveSyncPill(sync.data);
  const tone = pill.color === "success" ? "success" : pill.color ?? "neutral";
  const working = workingCount(live);
  // Only work waiting for an offline host counts as queued (an online host
  // that hasn't answered isn't waiting on anything).
  const queuedN = (queued.data ?? []).filter(waitsForHost).length;
  const encrypted = Boolean(sync.data?.encrypted) && sync.data?.connectionState === "live";
  const update = useAppUpdate();
  const [tip, setTip] = useState(false);
  const showInbox = Boolean(onOpenInbox) && inboxCount > 0;
  // The bar quiets down while everything is routine (syncing fine or local
  // only, nothing queued, no error, no update): agents at work already show
  // on their chats' rows, so only Activity stays. The rest comes back for
  // anything worth a glance.
  const routine =
    !statusBarRoutineBreak({ syncColor: pill.color, syncLabel: pill.label, errors: errors.unseen, update: Boolean(update.info), queued: queuedN, guarded: dearthAside, inbox: showInbox, tip });

  return (
    <StatusBar
      hidden={hidden || (routine && !onToggleActivity)}
      start={
        // Kept mounted while routine (a tip reports itself shown from here),
        // just not displayed.
        <span hidden={routine} className="flex min-w-0 items-center gap-3">
          <StatusBarItem
            icon={
              pill.color === "danger" || pill.color === "warn" ? (
                <IconAlertTriangle size={11} />
              ) : encrypted ? (
                <IconLock size={11} />
              ) : (
                <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: "currentColor" }} />
              )
            }
            tone={tone}
            onClick={() => onOpenSettings("team-sync")}
            describe={[pill.title, encrypted ? "End-to-end encrypted" : null].filter(Boolean).join(". ")}
            live
          >
            {pill.label}
          </StatusBarItem>
          {working > 0 && (
            <StatusBarItem icon={<IconStateWorking size={11} />} tone="info">
              {working === 1 ? "1 agent working" : `${working} agents working`}
            </StatusBarItem>
          )}
          {queuedN > 0 && (
            <StatusBarItem icon={<IconStateQueued size={11} />} onClick={onOpenReview} describe="Waiting for its host; listed on the Review pane">
              {queuedN} queued
            </StatusBarItem>
          )}
          {dearthAside && (
            <StatusBarItem icon={<IconShield size={11} />} onClick={() => onOpenSettings("guards")} describe="Guarded mode is on for this workspace">
              Guarded mode
            </StatusBarItem>
          )}
          <UnsandboxedPill onOpen={() => onOpenSettings("sandbox")} />
          <GrowthSuggestions onOpen={(kind) => onOpenSettings(kind === "agent" ? "models" : "team-sync")} onShown={setTip} />
        </span>
      }
      end={
        <>
          {errors.unseen > 0 && (
            <StatusBarItem icon={<IconAlertTriangle size={11} />} tone="danger" onClick={onShowErrors} describe="Open recent errors">
              {errors.unseen === 1 ? "1 error" : `${errors.unseen} errors`}
            </StatusBarItem>
          )}
          <UpdateStatusItem u={update} />
          {showInbox && (
            <StatusBarItem icon={<IconStateNeedsYou size={11} />} onClick={onOpenInbox} describe="Open the Inbox">
              {needsYouLabel(inboxCount)}
            </StatusBarItem>
          )}
          {onToggleActivity && (
            <button
              type="button"
              onClick={onToggleActivity}
              aria-expanded={activityOpen}
              aria-controls={activityOpen ? "activity-log" : undefined}
              aria-keyshortcuts="Meta+Alt+5"
              data-tip={`Activity: this device's runtime log · ${keyLabel(shortcutKey("activity")!)}`}
              className="ligus-press inline-flex h-6 items-center gap-1 rounded px-1"
              style={{ color: activityOpen ? "var(--ligus-ink)" : "inherit" }}
            >
              <IconActivity size={11} />
              Activity
            </button>
          )}
        </>
      }
    />
  );
}
