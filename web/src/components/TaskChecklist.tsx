import type { PlanItem } from "@/lib/taskPlan";

/// The task list an agent laid out for itself, as a quiet checklist: done
/// items ticked and dimmed, the current one bright with a spinner (its
/// present-tense label while the turn runs), the rest as dashed circles.
/// `live`: the turn is still running (a finished turn's current item doesn't spin).
export function TaskChecklist({ items, live = false }: { items: PlanItem[]; live?: boolean }) {
  const done = items.filter((i) => i.status === "completed").length;
  return (
    <ol className="plan" data-testid="task-checklist" aria-label={`Tasks, ${done} of ${items.length} done`}>
      {items.map((item, n) => {
        const label = live && item.status === "in_progress" && item.activeForm ? item.activeForm : item.content;
        return (
          <li key={n} className={`plan-i ${item.status}`}>
            <PlanMark status={item.status} live={live} />
            <span className="plan-t">{label}</span>
            <span className="sr-only">{item.status === "completed" ? "done" : item.status === "in_progress" ? "in progress" : "to do"}</span>
          </li>
        );
      })}
    </ol>
  );
}

function PlanMark({ status, live }: { status: PlanItem["status"]; live: boolean }) {
  const common = { width: 16, height: 16, viewBox: "0 0 16 16", "aria-hidden": true, className: "plan-m" } as const;
  if (status === "completed") {
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="7" fill="currentColor" />
        <path d="M5 8.2l2 2 4-4.2" fill="none" stroke="var(--ligus-surface)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (status === "in_progress") {
    return (
      <svg {...common} className={`plan-m${live ? " spin" : ""}`}>
        <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="30 9" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2.4 2.4" />
    </svg>
  );
}
