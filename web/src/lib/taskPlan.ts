/// The task list an agent laid out for itself during a turn: Claude Code's
/// `TodoWrite` (`{todos: [{content, status, activeForm}]}`) or an ACP agent's
/// `plan` update (`[{content, status, priority}]`, carried as a tool call
/// named "plan"). Each call replaces the whole list, so the latest one wins.

export type PlanStatus = "pending" | "in_progress" | "completed";

export interface PlanItem {
  content: string;
  status: PlanStatus;
  /// Claude Code's present-tense label for the item while it runs.
  activeForm?: string;
}

interface Call {
  name: string;
  inputJson: string;
}

/// Most items shown, and longest item text kept: the list comes from the
/// agent, so its size is capped here.
export const MAX_PLAN_ITEMS = 50;
const MAX_ITEM_CHARS = 300;

/// Whether `name` is a plan update rather than work (hidden from the work line).
export function isPlanCall(name: string): boolean {
  const n = name.toLowerCase();
  return n === "todowrite" || n === "plan";
}

function status(v: unknown): PlanStatus {
  return v === "completed" || v === "in_progress" ? v : "pending";
}

function text(v: unknown): string {
  if (typeof v !== "string") return "";
  const t = v.trim().replace(/\s+/g, " ");
  return t.length > MAX_ITEM_CHARS ? `${t.slice(0, MAX_ITEM_CHARS)}…` : t;
}

function parse(call: Call): PlanItem[] | null {
  let v: unknown;
  try {
    v = JSON.parse(call.inputJson);
  } catch {
    return null;
  }
  const raw = Array.isArray(v) ? v : v && typeof v === "object" ? ((v as { todos?: unknown; entries?: unknown }).todos ?? (v as { entries?: unknown }).entries) : null;
  if (!Array.isArray(raw)) return null;
  const items: PlanItem[] = [];
  for (const r of raw.slice(0, MAX_PLAN_ITEMS)) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const content = text(o.content);
    if (!content) continue;
    const activeForm = text(o.activeForm);
    items.push({ content, status: status(o.status), ...(activeForm ? { activeForm } : {}) });
  }
  return items;
}

/// The turn's latest plan, or null when the agent never wrote one (an empty
/// list it wrote last is also null: nothing to show).
export function latestPlan(calls: readonly Call[] | undefined): PlanItem[] | null {
  if (!calls) return null;
  for (let i = calls.length - 1; i >= 0; i--) {
    if (!isPlanCall(calls[i].name)) continue;
    const items = parse(calls[i]);
    if (items === null) continue; // still filling in: an earlier complete one stands
    return items.length > 0 ? items : null;
  }
  return null;
}
