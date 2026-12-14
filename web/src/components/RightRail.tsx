// The inspector: the panel on the right of a chat. Four panes behind text
// tabs (Session, Review, People & hosts, Agents & tools); each pane is its
// own file under ./inspector and loads the first time it's opened. While the
// sidebar is collapsed a narrow icon rail repeats the tabs at the panel's
// edge, with Review's count.
import { lazy, Suspense, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useAsks, useProposals } from "@/lib/queries";
import { groupProposals } from "@/lib/proposals";
import { PANES, type UtilityPane } from "@/lib/panes";
import { paneKey, keyLabel } from "@/lib/shortcuts";
import { LoadingState } from "@/components/ui";
import { useWorkflowEvents } from "@/components/WorkflowsPane";

// Re-exported from the shared pane source so existing
// `import type { UtilityPane } from "@/components/RightRail"` keeps working.
export type { UtilityPane };

const SessionPane = lazy(() => import("./inspector/SessionPane").then((m) => ({ default: m.SessionPane })));
const ReviewPane = lazy(() => import("./inspector/ReviewPane").then((m) => ({ default: m.ReviewPane })));
const PeoplePane = lazy(() => import("./inspector/PeoplePane").then((m) => ({ default: m.PeoplePane })));
const ToolsPane = lazy(() => import("./inspector/ToolsPane").then((m) => ({ default: m.ToolsPane })));

/// The Review tab's count: what waits on a person in this chat, its active
/// proposals plus the questions its agents have open.
export function reviewCount(proposals: Parameters<typeof groupProposals>[0], asks: readonly { live: boolean }[]): number {
  return groupProposals(proposals).active.length + asks.filter((a) => a.live).length;
}

export function RightRail({
  width,
  sessionId,
  pane,
  activeRuntimeId,
  onChangePane,
  onClose,
  showPaneRail = false,
}: {
  width: number;
  sessionId: string;
  pane: UtilityPane;
  activeRuntimeId: string;
  onChangePane: (pane: UtilityPane) => void;
  /// Dismiss the whole inspector (Esc; the header toggle and ⌘J live in App).
  onClose: () => void;
  /// Show the icon rail: only while the sidebar is collapsed.
  showPaneRail?: boolean;
}) {
  // Escape closes the inspector, a keyboard alternative to the header
  // toggle. Ignored while typing so it never eats a composer or input Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // Escape closes the innermost thing first: an open dialog, menu or
      // popover owns this press, not the rail behind it.
      if (document.querySelector('[aria-modal="true"], [role="menu"], [role="listbox"], [data-activity-log]')) return;
      const el = document.activeElement;
      const typing = el instanceof HTMLElement && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
      if (!typing) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Workflow runs and definitions change by event, whichever pane shows them.
  useWorkflowEvents(sessionId);

  // Both queries are the ones the transcript and the Review pane read; the
  // badge adds no fetches of its own.
  const proposals = useProposals(sessionId, { enabled: Boolean(sessionId) });
  const asks = useAsks(sessionId, { enabled: Boolean(sessionId), refetchInterval: 4000 });
  const badges: Partial<Record<UtilityPane, number>> = {
    review: reviewCount(proposals.data ?? [], asks.data ?? []),
  };

  const tabRefs = useRef(new Map<UtilityPane, HTMLButtonElement>());
  // Arrow keys move between tabs (and open them), Home and End jump to the
  // ends: the WAI-ARIA tabs pattern with automatic activation.
  const onTabKey = (e: ReactKeyboardEvent, i: number) => {
    const n = PANES.length;
    const to = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i + n - 1) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    const next = PANES[to].id;
    onChangePane(next);
    tabRefs.current.get(next)?.focus();
  };

  const panelId = `inspector-panel-${pane}`;
  return (
    <aside
      data-tour="right-rail"
      aria-label="Inspector"
      className="relative flex shrink-0 overflow-hidden border-l"
      style={{ width, borderColor: "var(--ligus-line)", background: "var(--ligus-panel)" }}
    >
      {showPaneRail && (
        <div
          className="flex w-10 shrink-0 flex-col items-center gap-2 border-r py-3"
          style={{ borderColor: "var(--ligus-line)", background: "var(--ligus-overlay)" }}
          data-testid="pane-rail"
        >
          {PANES.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangePane(item.id)}
              className="ligus-press relative flex h-9 w-9 items-center justify-center rounded-xl"
              style={{
                background: pane === item.id ? "var(--ligus-mist)" : "transparent",
                color: pane === item.id ? "var(--ligus-accent-ink)" : "var(--ligus-ink-soft)",
              }}
              data-tip={item.label}
              aria-label={`${item.label} pane`}
              data-pane={item.id}
              aria-pressed={pane === item.id}
            >
              {item.icon(17)}
              {(badges[item.id] ?? 0) > 0 && (
                <span
                  className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[11px] font-semibold leading-none"
                  style={{ background: "var(--ligus-warm-fill)", color: "var(--ligus-on-accent)" }}
                  aria-label={`${badges[item.id]} waiting`}
                >
                  {badges[item.id]}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Text tabs, as in the design: no close button in the row; the
            header's panel toggle, ⌘J and Esc close the inspector. */}
        <div
          role="tablist"
          aria-label="Inspector panes"
          className="flex shrink-0 items-end overflow-x-auto border-b px-1.5 pt-1.5"
          style={{ borderColor: "var(--ligus-line)", scrollbarWidth: "none" }}
        >
          {PANES.map((item, i) => {
            const selected = pane === item.id;
            const n = badges[item.id] ?? 0;
            const key = paneKey(item.id);
            return (
              <button
                key={item.id}
                ref={(el) => {
                  if (el) tabRefs.current.set(item.id, el);
                  else tabRefs.current.delete(item.id);
                }}
                type="button"
                role="tab"
                id={`inspector-tab-${item.id}`}
                aria-selected={selected}
                aria-controls={selected ? panelId : undefined}
                tabIndex={selected ? 0 : -1}
                data-pane={item.id}
                data-tip={key ? `${item.label} · ${keyLabel(key)}` : item.label}
                onClick={() => onChangePane(item.id)}
                onKeyDown={(e) => onTabKey(e, i)}
                className="relative -mb-px inline-flex h-8 shrink-0 items-center whitespace-nowrap border-b-2 px-[5px] text-[12.5px] transition-colors hover:text-ink motion-reduce:transition-none"
                style={{
                  borderColor: selected ? "var(--ligus-accent-ink)" : "transparent",
                  color: selected ? "var(--ligus-ink)" : "var(--ligus-ink-soft)",
                  fontWeight: selected ? 600 : 400,
                }}
              >
                {item.label}
                {n > 0 && (
                  <span
                    className="ml-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[11px] font-semibold leading-none"
                    style={{ background: "var(--ligus-warm-fill)", color: "var(--ligus-on-accent)" }}
                  >
                    {n}
                    <span className="sr-only"> waiting</span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div role="tabpanel" id={panelId} aria-labelledby={`inspector-tab-${pane}`} className="min-h-0 min-w-0 flex-1 overflow-hidden">
          <Suspense
            fallback={
              <div className="px-3 py-3">
                <LoadingState rows={4} label="Loading" />
              </div>
            }
          >
            {pane === "session" && <SessionPane sessionId={sessionId} activeRuntimeId={activeRuntimeId} onOpenPane={onChangePane} />}
            {pane === "review" && <ReviewPane sessionId={sessionId} onOpenPane={onChangePane} />}
            {pane === "people" && <PeoplePane sessionId={sessionId} />}
            {pane === "tools" && <ToolsPane sessionId={sessionId} activeRuntimeId={activeRuntimeId} />}
          </Suspense>
        </div>
      </div>
    </aside>
  );
}
