// A windowed list for long, scrolling content (transcripts, activity, logs):
// only the rows near the viewport are in the DOM. Rows may have any height;
// each is measured once it renders and the layout corrects itself.
//
// It either owns its scroll container, or (`scrollParent`) sits inline inside
// a scrolling ancestor that also holds other content, as the chat transcript
// does. While the reader is scrolled up, the row at the top of the view stays
// where it is when rows above it are measured or inserted; while `pinned`
// says the view follows the end, it stays at the end instead. Rows holding the
// text selection or keyboard focus stay mounted when they scroll away, so a
// selection can be copied and focus isn't lost.

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode, Ref, RefObject } from "react";
import { flushSync } from "react-dom";

/// The first and last row indexes to render for a scroll position, with
/// `overscan` rows either side. Exported for tests.
export function visibleRange(offsets: number[], scrollTop: number, viewport: number, overscan: number): [number, number] {
  const n = offsets.length - 1;
  if (n <= 0) return [0, -1];
  // Binary search for the first row whose bottom is below scrollTop.
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] <= scrollTop) lo = mid + 1;
    else hi = mid;
  }
  let end = lo;
  while (end < n - 1 && offsets[end + 1] < scrollTop + viewport) end++;
  return [Math.max(0, lo - overscan), Math.min(n - 1, end + overscan)];
}

/// The indexes to render: the window, plus rows kept for a selection or focus.
/// Exported for tests.
export function renderedIndexes(
  window: [number, number],
  keep: { selection: [number, number] | null; focus: number | null },
  count: number,
): number[] {
  const set = new Set<number>();
  for (let i = window[0]; i <= window[1]; i++) set.add(i);
  if (keep.selection) {
    const lo = Math.max(0, keep.selection[0]);
    const hi = Math.min(count - 1, keep.selection[1]);
    for (let i = lo; i <= hi; i++) set.add(i);
  }
  if (keep.focus != null && keep.focus < count) set.add(keep.focus);
  return [...set].sort((a, b) => a - b);
}

export interface VirtualListHandle {
  /// Scroll so the row with `key` is in view and rendered (synchronously, so a
  /// caller can find its element right after). False when no row has the key.
  scrollToKey(key: string): boolean;
}

export function VirtualList<T>({
  items,
  itemKey,
  renderItem,
  estimateHeight = 48,
  overscan = 6,
  className = "",
  style,
  role,
  ariaLabel,
  stickToBottom = false,
  scrollParent,
  pinned,
  windowFrom = 0,
  heightCache,
  ref,
}: {
  items: readonly T[];
  itemKey: (item: T, index: number) => string;
  renderItem: (item: T, index: number) => ReactNode;
  /// A guess for rows not yet measured (the average measured height is used
  /// once there is one).
  estimateHeight?: number;
  overscan?: number;
  className?: string;
  style?: CSSProperties;
  /// e.g. "log" for a transcript (with aria-relevant="additions").
  role?: string;
  ariaLabel?: string;
  /// Keep the view pinned to the end while new rows arrive, unless the reader
  /// has scrolled up. Only for a list that owns its scroll container.
  stickToBottom?: boolean;
  /// The scrolling ancestor, when the list sits inline inside one.
  scrollParent?: RefObject<HTMLElement | null>;
  /// Whether the scroll container is following its end: after a re-layout it is
  /// kept at the end rather than anchored on the row at the top of the view.
  pinned?: () => boolean;
  /// Below this many rows every row is rendered in normal flow (a short list
  /// gains nothing from windowing). The DOM shape is the same either way.
  windowFrom?: number;
  /// Measured heights by key, kept by the caller so a remounted list (a chat
  /// opened again) starts from real heights rather than guesses.
  heightCache?: Map<string, number>;
  ref?: Ref<VirtualListHandle>;
}) {
  const ownScrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const ownHeights = useRef(new Map<string, number>());
  const heights = heightCache ?? ownHeights.current;
  const [version, setVersion] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(600);
  const [keepSelection, setKeepSelection] = useState<[number, number] | null>(null);
  const [keepFocus, setKeepFocus] = useState<number | null>(null);
  const atBottom = useRef(true);
  const windowed = items.length >= windowFrom;
  const windowedRef = useRef(windowed);
  windowedRef.current = windowed;

  const scroller = useCallback(
    (): HTMLElement | null => (scrollParent ? scrollParent.current : ownScrollRef.current),
    [scrollParent],
  );

  const keys = useMemo(() => items.map((it, i) => itemKey(it, i)), [items, itemKey]);
  const indexOfKey = useMemo(() => new Map(keys.map((k, i) => [k, i])), [keys]);
  const offsets = useMemo(() => {
    let sum = 0;
    let n = 0;
    for (const k of keys) {
      const h = heights.get(k);
      if (h != null) {
        sum += h;
        n++;
      }
    }
    const guess = n > 0 ? sum / n : estimateHeight;
    const out = [0];
    for (const k of keys) out.push(out[out.length - 1] + (heights.get(k) ?? guess));
    return out;
    // `version` changes when a measured height changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, estimateHeight, version, heights]);
  const total = offsets[offsets.length - 1];
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;

  /// The list's top inside the scroll container's content.
  const listTop = useCallback((): number => {
    const el = scroller();
    const list = listRef.current;
    if (!el || !list || !scrollParent) return 0;
    return list.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
  }, [scroller, scrollParent]);

  const readScroll = useCallback(() => {
    const el = scroller();
    if (!el) return;
    const rel = el.scrollTop - listTop();
    setScrollTop(rel);
    if (!scrollParent) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }, [scroller, listTop, scrollParent]);

  useLayoutEffect(() => {
    const el = scroller();
    if (!el) return;
    setViewport(el.clientHeight || 600);
    readScroll();
    if (scrollParent) el.addEventListener("scroll", readScroll, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => setViewport(el.clientHeight || 600));
      ro.observe(el);
    }
    return () => {
      if (scrollParent) el.removeEventListener("scroll", readScroll);
      ro?.disconnect();
    };
  }, [scroller, readScroll, scrollParent]);

  // After the layout moves (a row measured, rows inserted): follow the end when
  // pinned, otherwise shift by however much the row at the top of the view
  // moved, so what the reader is looking at stays put. Relative, from the
  // current scroll position, so it never fights a scroll in progress.
  const laidOut = useRef<{ offsets: number[]; keys: string[] } | null>(null);
  useLayoutEffect(() => {
    const prev = laidOut.current;
    laidOut.current = { offsets, keys };
    const el = scroller();
    if (!el || !windowed || !prev || prev.offsets === offsets) return;
    const follow = pinned ? pinned() : stickToBottom && atBottom.current;
    if (follow) {
      if (el.scrollTop + el.clientHeight < el.scrollHeight) el.scrollTop = el.scrollHeight;
      return;
    }
    const rel = el.scrollTop - listTop();
    if (rel <= 0 || prev.keys.length === 0) return;
    const [was] = visibleRange(prev.offsets, rel, 0, 0);
    const now = indexOfKey.get(prev.keys[was]);
    if (now == null) return;
    const shift = offsets[now] - prev.offsets[was];
    if (Math.abs(shift) >= 0.5) el.scrollTop += shift;
  }, [offsets, keys, scroller, windowed, pinned, stickToBottom, indexOfKey, listTop]);

  const onHeight = useCallback(
    (key: string, h: number) => {
      if (h > 0 && heights.get(key) !== h) {
        heights.set(key, h);
        if (windowedRef.current) setVersion((v) => v + 1);
      }
    },
    [heights],
  );

  // Rows holding the selection stay mounted while it lasts.
  useEffect(() => {
    const onSel = () => {
      const list = listRef.current;
      const sel = typeof document.getSelection === "function" ? document.getSelection() : null;
      if (!list || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setKeepSelection((k) => (k ? null : k));
        return;
      }
      const ends = [sel.anchorNode, sel.focusNode].map((n) => rowIndexOf(list, n));
      if (ends.every((e) => e === "outside-before" || e === "outside-after" || e === null)) {
        // The selection doesn't touch this list unless it spans it.
        const spans = ends.includes("outside-before") && ends.includes("outside-after");
        setKeepSelection((k) => (spans ? same(k, [0, keysRef.current.length - 1]) : k ? null : k));
        return;
      }
      const idx = ends.map((e) => (e === "outside-before" ? 0 : e === "outside-after" ? keysRef.current.length - 1 : e ?? -1));
      const lo = Math.min(...idx.filter((i) => i >= 0));
      const hi = Math.max(...idx);
      setKeepSelection((k) => same(k, [lo, hi]));
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      scrollToKey(key: string) {
        const i = indexOfKey.get(key);
        const el = scroller();
        if (i == null || !el) return false;
        const offs = offsetsRef.current;
        const rowH = offs[i + 1] - offs[i];
        const rel = Math.max(0, offs[i] - Math.max(0, (el.clientHeight - rowH) / 2));
        el.scrollTop = listTop() + rel;
        flushSync(() => setScrollTop(rel));
        return true;
      },
    }),
    [indexOfKey, scroller, listTop],
  );

  const indexes = windowed
    ? renderedIndexes(visibleRange(offsets, scrollTop, viewport, overscan), { selection: keepSelection, focus: keepFocus }, keys.length)
    : keys.map((_, i) => i);

  const rows: ReactNode[] = indexes.map((i) => {
    const k = keys[i];
    return (
      <Row key={k} rowKey={k} index={i} top={windowed ? offsets[i] : null} onHeight={onHeight}>
        {renderItem(items[i], i)}
      </Row>
    );
  });

  const list = (
    <div
      ref={listRef}
      className="vlist"
      style={windowed ? { height: total, position: "relative" } : { position: "relative" }}
      onFocus={(e) => {
        const row = (e.target as HTMLElement).closest?.("[data-vrow]") as HTMLElement | null;
        setKeepFocus(row ? Number(row.dataset.index) : null);
      }}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (!to || !listRef.current?.contains(to)) setKeepFocus(null);
      }}
    >
      {rows}
    </div>
  );

  if (scrollParent) {
    return (
      <div role={role} aria-label={ariaLabel} aria-relevant={role === "log" ? "additions" : undefined} className={className} style={style}>
        {list}
      </div>
    );
  }
  return (
    <div
      ref={ownScrollRef}
      role={role}
      aria-label={ariaLabel}
      aria-relevant={role === "log" ? "additions" : undefined}
      className={`overflow-y-auto ${className}`}
      style={{ position: "relative", ...style }}
      onScroll={readScroll}
    >
      {list}
    </div>
  );
}

function same(prev: [number, number] | null, next: [number, number]): [number, number] {
  return prev && prev[0] === next[0] && prev[1] === next[1] ? prev : next;
}

/// The row index holding `node` inside `list`, or where `node` lies relative to
/// the list when it isn't inside it.
function rowIndexOf(list: HTMLElement, node: Node | null): number | "outside-before" | "outside-after" | null {
  if (!node) return null;
  const el = node instanceof HTMLElement ? node : node.parentElement;
  if (el && list.contains(el)) {
    const row = el.closest("[data-vrow]") as HTMLElement | null;
    return row ? Number(row.dataset.index) : null;
  }
  const pos = list.compareDocumentPosition(node);
  if (pos & Node.DOCUMENT_POSITION_PRECEDING) return "outside-before";
  if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return "outside-after";
  return null;
}

/// One row that reports its height now and whenever it changes (an image
/// loads, a card expands). Positioned absolutely when the list is windowed.
function Row({
  rowKey,
  index,
  top,
  onHeight,
  children,
}: {
  rowKey: string;
  index: number;
  top: number | null;
  onHeight: (key: string, h: number) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    onHeight(rowKey, el.getBoundingClientRect().height);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => onHeight(rowKey, el.getBoundingClientRect().height));
    ro.observe(el);
    return () => ro.disconnect();
  }, [rowKey, onHeight]);
  return (
    <div
      ref={ref}
      data-index={index}
      data-vrow=""
      style={top == null ? undefined : { position: "absolute", top, left: 0, right: 0, overflowAnchor: "none" }}
    >
      {children}
    </div>
  );
}
