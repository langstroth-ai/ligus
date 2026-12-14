// The frame every inspector pane shares: a title row with the pane's "?"
// help link, its one primary action and its "⋯" menu, then a scrolling body
// that remembers where you were. Plus a few field styles the panes share.
import type { ReactNode } from "react";
import { useLayoutEffect, useRef } from "react";
import { helpUrl, openDocs, type HelpId } from "@/lib/helpLinks";
import { helpTip } from "@/components/Tooltip";
import { MoreMenu, type MoreMenuItem } from "@/components/MoreMenu";
import { Button, EmptyHint } from "@/components/ui";
import { IconChevronDown } from "@/lib/icons";

// Scroll offsets per rail pane, so flipping Review → Workflows → Review returns you
// to where you were instead of the top (module-level: survives remounts).
const railScroll = new Map<string, number>();

export function RailFrame({
  title,
  about,
  docs,
  children,
  actions,
  primary,
  more,
}: {
  title: string;
  /// What the pane is for, in a sentence. Not shown on screen: it's the "?"
  /// link's tooltip and accessible name, so the pane opens on its content.
  about: string;
  /// The help link behind the title's "?" (lib/helpLinks.json).
  docs: HelpId;
  children: ReactNode;
  /// Optional header controls, on the title row left of the close button.
  actions?: ReactNode;
  /// The pane's one primary action ("Invite", "Add skill"), in the header.
  primary?: { label: string; onClick: () => void; disabled?: boolean };
  /// Secondary and rare pane actions, behind the header's "⋯".
  more?: MoreMenuItem[];
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    // Content often arrives a frame or two after mount (queries, lazy cards),
    // so keep re-applying the saved offset until it sticks, and don't record
    // the clamped offsets seen on the way.
    const target = railScroll.get(title) ?? 0;
    let restoring = target > 0;
    let tries = 0;
    let raf = 0;
    const tryRestore = () => {
      el.scrollTop = target;
      if (Math.abs(el.scrollTop - target) < 2 || ++tries > 30) restoring = false;
      else raf = requestAnimationFrame(tryRestore);
    };
    if (restoring) tryRestore();
    const save = () => {
      if (!restoring) railScroll.set(title, el.scrollTop);
    };
    const stop = () => (restoring = false);
    el.addEventListener("scroll", save, { passive: true });
    el.addEventListener("wheel", stop, { passive: true });
    el.addEventListener("pointerdown", stop);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("scroll", save);
      el.removeEventListener("wheel", stop);
      el.removeEventListener("pointerdown", stop);
    };
  }, [title]);
  return (
    <div className="flex h-full flex-col">
      <div className="border-b px-4 pb-2.5 pt-3" style={{ borderColor: "var(--ligus-line)" }}>
        <div className="flex items-center gap-1.5">
          <h2 className="ligus-title">{title}</h2>
          <PaneHelpLink title={title} about={about} docs={docs} />
          {(actions || primary || (more && more.length > 0)) && (
            <div className="ml-auto flex items-center gap-1.5">
              {actions}
              {primary && (
                <Button size="sm" disabled={primary.disabled} onClick={primary.onClick}>
                  {primary.label}
                </Button>
              )}
              {more && more.length > 0 && <MoreMenu label={`More ${title} actions`} items={more} />}
            </div>
          )}
        </div>
      </div>
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-3">
        {children}
      </div>
    </div>
  );
}

/// The one help affordance in every rail pane: a small "?" beside the title.
/// Hover (or focus) shows what the pane is for, ending with "Learn more →";
/// clicking opens its docs section.
export function PaneHelpLink({ title, about, docs }: { title: string; about: string; docs: HelpId }) {
  const url = helpUrl(docs);
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      {...helpTip(about, url)}
      aria-label={`About ${title}: ${about} Opens the docs.`}
      data-testid="pane-help"
      data-help={docs}
      onClick={(e) => {
        // The desktop webview can't open a new window: hand it to the OS browser.
        e.preventDefault();
        openDocs(url);
      }}
      className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border text-[11px] font-semibold leading-none text-ink-soft transition-colors hover:text-ink"
      style={{ borderColor: "var(--ligus-line)" }}
    >
      ?
    </a>
  );
}

// Field styles the panes share. ui.tsx has same-named tokens with the panel
// and mist backgrounds swapped, so these keep the inspector's own values.

export { EmptyHint };

export function SubtleSelectField({
  label,
  value,
  onChange,
  children,
  disabled,
  title,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <label
      className="inline-flex w-full min-w-0 items-center gap-2.5 rounded-xl border px-2.5 py-1.5"
      style={{ borderColor: "var(--ligus-line)", background: "var(--ligus-mist)", opacity: disabled ? 0.6 : 1 }}
      data-tip={title}
    >
      <span className="shrink-0 text-[11px] font-medium uppercase tracking-[0.12em] text-ink-soft">
        {label}
      </span>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 appearance-none bg-transparent text-sm font-medium outline-none"
        style={{ color: "var(--ligus-ink)", fontFamily: "inherit", backgroundImage: "none", paddingRight: 4 }}
      >
        {children}
      </select>
      <span className="shrink-0 text-ink-faint">
        <IconChevronDown size={13} />
      </span>
    </label>
  );
}

export const panelStyle = {
  borderColor: "var(--ligus-line)",
  background: "var(--ligus-panel)",
} as const;

export const fieldStyle = {
  borderColor: "var(--ligus-line)",
  background: "var(--ligus-panel)",
  color: "var(--ligus-ink)",
} as const;
