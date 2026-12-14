import { useId, type ReactNode } from "react";
import { IconChevronRight } from "@/lib/icons";

/// A quiet "▸ 4 settled" line that opens what it names: settled proposals,
/// notes on files, the context breakdown, more notes. The panes keep
/// history and detail behind one of these so they open on what's current.
export function Disclosure({
  label,
  open,
  onToggle,
  children,
  testId,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
  testId?: string;
}) {
  const id = useId();
  return (
    <div className="mb-3" data-testid={testId}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={id}
        className="flex h-7 w-full items-center gap-1.5 rounded-lg px-1 text-left text-[12.5px] text-ink-soft transition-colors hover:text-ink"
      >
        <span
          aria-hidden
          className="inline-flex shrink-0 transition-transform motion-reduce:transition-none"
          style={{ transform: open ? "rotate(90deg)" : undefined }}
        >
          <IconChevronRight size={12} />
        </span>
        {label}
      </button>
      <div id={id} hidden={!open} className="mt-1">
        {open ? children : null}
      </div>
    </div>
  );
}
