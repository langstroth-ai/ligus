import type { ReactNode } from "react";
import { IconHexagon, IconInbox, IconUsers, IconWrench } from "@/lib/icons";

/// The inspector's panes: ONE ordered source of truth for its tabs, the icon
/// rail it shows while the sidebar is collapsed, the ⌘⌥1…4 shortcuts and the
/// command palette, so they never disagree on label or order.
///
///   Session         this chat: its task, context budget and memory
///   Review          decisions waiting on people, and the queue
///   People & hosts  who is here, and the machines agents run on
///   Agents & tools  runtime, agents, tools, skills, vaults, workflows
///
/// Activity (the runtime log) isn't a pane: it opens above the status bar.
export type UtilityPane = "session" | "review" | "people" | "tools";

export interface PaneDef {
  id: UtilityPane;
  label: string;
  /// Render the pane's glyph at a given size (the icon rail uses 17).
  icon: (size: number) => ReactNode;
}

export const PANES: PaneDef[] = [
  { id: "session", label: "Session", icon: (s) => <IconHexagon size={s} /> },
  { id: "review", label: "Review", icon: (s) => <IconInbox size={s} /> },
  { id: "people", label: "People & hosts", icon: (s) => <IconUsers size={s} /> },
  { id: "tools", label: "Agents & tools", icon: (s) => <IconWrench size={s} /> },
];

/// Pane ids an older build used (a saved choice, a link, a palette recent),
/// and the pane that holds their sections now. "activity" is handled by the
/// caller (it opens the Activity log); here it falls back to Session.
const RETIRED: Record<string, UtilityPane> = {
  flow: "review",
  context: "session",
  memory: "session",
  workflows: "tools",
  skills: "tools",
  vaults: "tools",
  activity: "session",
};

/// A pane id from anywhere (an older build's link, a saved choice) to one
/// that exists. Unknown ids land on Agents & tools.
export function knownPane(id: string): UtilityPane {
  if (PANES.some((p) => p.id === id)) return id as UtilityPane;
  return RETIRED[id] ?? "tools";
}
