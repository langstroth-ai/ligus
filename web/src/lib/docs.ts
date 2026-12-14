// Links into the public docs site, so panes can point at their help page
// instead of carrying paragraphs of explanation on screen.

import type { HelpId } from "./helpLinks";

export const DOCS_BASE = "https://docs.langstroth.ai/";

/// Absolute docs URL for a site path such as "ligus/features/workflows/".
export function docsUrl(path: string): string {
  return DOCS_BASE + path.replace(/^\/+/, "");
}

/// The help link behind each inspector pane's "?" (lib/helpLinks.json), and
/// the Activity log's.
export const PANE_DOCS = {
  session: "pane.session",
  review: "pane.review",
  people: "pane.people",
  tools: "pane.tools",
  activity: "pane.activity",
} as const satisfies Record<string, HelpId>;
