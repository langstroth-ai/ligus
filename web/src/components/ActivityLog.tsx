// Activity: this device's runtime log (agents, sync, errors) and the live
// chat stream, in a panel that opens above the status bar. It was the
// Activity pane of the inspector; the terminal view loads only when opened.
import { lazy, Suspense, useEffect, useRef } from "react";
import { PANE_DOCS } from "@/lib/docs";
import { PaneHelpLink } from "@/components/inspector/RailFrame";
import { LoadingState } from "@/components/ui";
import { IconX } from "@/lib/icons";

const LogsView = lazy(() => import("@/components/LogsView").then((m) => ({ default: m.LogsView })));

export function ActivityLog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Escape closes it (before the inspector's own Escape); focus goes to the
  // panel so a keyboard user lands in it.
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"], [role="menu"], [role="listbox"]')) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      ref={ref}
      id="activity-log"
      role="dialog"
      aria-label="Activity"
      tabIndex={-1}
      data-activity-log
      className="ligus-enter absolute bottom-7 right-3 z-30 flex h-[min(420px,60vh)] w-[min(640px,calc(100%-1.5rem))] flex-col overflow-hidden rounded-xl border outline-none"
      style={{ borderColor: "var(--ligus-line)", background: "var(--ligus-panel)", boxShadow: "var(--ligus-shadow-pop)" }}
    >
      <div className="flex items-center gap-2 border-b px-3 py-2" style={{ borderColor: "var(--ligus-line)" }}>
        <h2 className="ligus-title">Activity</h2>
        <PaneHelpLink title="Activity" about="This device's runtime log (agents, sync, errors) and the live chat stream." docs={PANE_DOCS.activity} />
        <span className="text-[11.5px] text-ink-soft">this device · runtime log</span>
        <button
          type="button"
          onClick={onClose}
          className="ml-auto flex h-6 w-6 items-center justify-center rounded-md text-ink-soft transition-colors hover:text-ink"
          aria-label="Close Activity"
          data-tip="Close (Esc)"
        >
          <IconX size={13} />
        </button>
      </div>
      <div className="min-h-0 flex-1 p-1.5">
        <div className="h-full overflow-hidden rounded-lg">
          <Suspense fallback={<LoadingState rows={4} label="Loading the log" />}>
            <LogsView />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
