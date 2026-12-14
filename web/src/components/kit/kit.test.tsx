import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AvatarStack,
  Combobox,
  Countdown,
  DataTable,
  Fingerprint,
  InboxItem,
  PresenceDot,
  SessionCard,
  SessionStatus,
  Sheet,
  StatusBar,
  StatusBarItem,
  Stepper,
  VirtualList,
  formatRemaining,
  groupFingerprint,
  presenceColor,
  spellFingerprint,
  visibleRange,
  renderedIndexes,
  type VirtualListHandle,
} from "./index";
import { KEEP_SELECTION_MAX } from "./VirtualList";

afterEach(() => vi.useRealTimers());

describe("SessionStatus", () => {
  it("shows the state's glyph and word, plus elapsed time", () => {
    render(<SessionStatus state="working" elapsed="0:42" />);
    expect(screen.getByText("Working")).toBeInTheDocument();
    expect(screen.getByText("· 0:42")).toBeInTheDocument();
  });

  it("renders nothing when idle", () => {
    const { container } = render(<SessionStatus state="idle" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("announces a change of state, not the first render", () => {
    const { rerender } = render(<SessionStatus state="working" announce label="Fix flaky test" />);
    expect(screen.getByRole("status")).toHaveTextContent("");
    rerender(<SessionStatus state="done" announce label="Fix flaky test" />);
    expect(screen.getByRole("status")).toHaveTextContent("Fix flaky test: Done");
  });
});

describe("SessionCard", () => {
  it("opens on click and shows its state in place of the time", () => {
    const onOpen = vi.fn();
    render(<SessionCard title="Fix flaky test" state="needsYou" when="3m" meta="Runs on MacBook Pro" onOpen={onOpen} />);
    expect(screen.getByText("Needs you")).toBeInTheDocument();
    expect(screen.queryByText("3m")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Fix flaky test/ }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("pulses once when the state changes", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<SessionCard title="A" state="working" />);
    const card = container.querySelector("[data-session-card]")!;
    expect(card.className).not.toContain("ligus-state-pulse");
    rerender(<SessionCard title="A" state="done" />);
    expect(card.className).toContain("ligus-state-pulse");
    act(() => vi.advanceTimersByTime(400));
    expect(card.className).not.toContain("ligus-state-pulse");
  });
});

describe("Sheet", () => {
  it("is a labelled dialog with steps; Esc and the close button close it", () => {
    const onClose = vi.fn();
    render(
      <Sheet title="Add a phone" steps={["Name", "Scan", "Confirm"]} step={1} onClose={onClose} footer={<button>Next</button>}>
        body
      </Sheet>,
    );
    const dialog = screen.getByRole("dialog", { name: "Add a phone" });
    expect(within(dialog).getByText("Scan").closest("li")).toHaveAttribute("aria-current", "step");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("Sheet in a small window", () => {
  it("scrolls only its body: the header and the footer's actions stay outside the scroll", () => {
    render(
      <Sheet title="Tall" side="center" onClose={() => {}} footer={<button>Save</button>}>
        <div style={{ height: 2000 }}>tall body</div>
      </Sheet>,
    );
    const dialog = screen.getByRole("dialog", { name: "Tall" });
    const body = within(dialog).getByTestId("sheet-body");
    const footer = within(dialog).getByTestId("sheet-footer");
    expect(dialog.className).toMatch(/max-h-\[/);
    expect(body.className).toMatch(/\bmin-h-0\b.*\bflex-1\b.*\boverflow-y-auto\b/);
    expect(body).toHaveTextContent("tall body");
    expect(footer).toContainElement(within(dialog).getByRole("button", { name: "Save" }));
    expect(body).not.toContainElement(footer);
    expect(footer.className).toContain("shrink-0");
    expect(dialog.querySelector("header")!.className).toContain("shrink-0");
  });
});

describe("Stepper", () => {
  it("marks finished steps in words, not only colour", () => {
    render(<Stepper steps={["Name", "Scan", "Confirm"]} current={2} />);
    expect(screen.getByText("Name")).toHaveTextContent("Name (done)");
    expect(screen.getByText("Confirm").closest("li")).toHaveAttribute("aria-current", "step");
  });
});

describe("DataTable", () => {
  const rows = [
    { id: "a", name: "builder", runs: 3 },
    { id: "b", name: "Ada", runs: 12 },
    { id: "c", name: "scout", runs: 1 },
  ];
  const columns = [
    { key: "name", header: "Name", render: (r: (typeof rows)[0]) => r.name, sortValue: (r: (typeof rows)[0]) => r.name },
    { key: "runs", header: "Runs", render: (r: (typeof rows)[0]) => r.runs, sortValue: (r: (typeof rows)[0]) => r.runs, align: "right" as const },
  ];
  const names = () => screen.getAllByRole("row").slice(1).map((r) => r.firstChild!.textContent);

  it("sorts by a column, ascending then descending then off", () => {
    render(<DataTable columns={columns} rows={rows} rowKey={(r) => r.id} />);
    expect(names()).toEqual(["builder", "Ada", "scout"]);
    const runs = screen.getByRole("button", { name: /Runs/ });
    fireEvent.click(runs);
    expect(names()).toEqual(["scout", "builder", "Ada"]);
    expect(screen.getByRole("columnheader", { name: /Runs/ })).toHaveAttribute("aria-sort", "ascending");
    fireEvent.click(runs);
    expect(names()).toEqual(["Ada", "builder", "scout"]);
    fireEvent.click(runs);
    expect(names()).toEqual(["builder", "Ada", "scout"]);
    fireEvent.click(screen.getByRole("button", { name: /Name/ }));
    expect(names()).toEqual(["Ada", "builder", "scout"]);
  });

  it("opens a row on click or Enter and shows an empty message", () => {
    const onRowClick = vi.fn();
    const { rerender } = render(<DataTable columns={columns} rows={rows} rowKey={(r) => r.id} onRowClick={onRowClick} />);
    fireEvent.keyDown(screen.getAllByRole("row")[2], { key: "Enter" });
    expect(onRowClick).toHaveBeenCalledWith(rows[1]);
    rerender(<DataTable columns={columns} rows={[]} rowKey={(r) => r.id} empty="No agents yet" />);
    expect(screen.getByText("No agents yet")).toBeInTheDocument();
  });
});

describe("Combobox", () => {
  const options = [
    { value: "mbp", label: "MacBook Pro", hint: "This device" },
    { value: "box", label: "Serve box", hint: "Linux" },
    { value: "ci", label: "CI worker", disabled: true, disabledReason: "Offline" },
  ];
  function Harness() {
    const [v, setV] = useState<string | null>("mbp");
    return <Combobox label="Host" options={options} value={v} onChange={setV} />;
  }

  it("filters as you type and picks with Enter", () => {
    render(<Harness />);
    const input = screen.getByRole("combobox", { name: "Host" });
    expect(input).toHaveValue("MacBook Pro");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "serve" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("Serve box");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("skips disabled options and shows why", () => {
    render(<Harness />);
    const input = screen.getByRole("combobox");
    fireEvent.focus(input);
    expect(screen.getByText("Offline")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "ArrowDown" }); // box
    fireEvent.keyDown(input, { key: "ArrowDown" }); // skips ci, wraps to mbp
    expect(input.getAttribute("aria-activedescendant")).toMatch(/opt-mbp$/);
    fireEvent.click(screen.getByText("CI worker"));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveValue("MacBook Pro");
  });
});

describe("Fingerprint", () => {
  it("groups by four and spells it for screen readers", () => {
    expect(groupFingerprint("ab12-cd34 ef5")).toEqual(["AB12", "CD34", "EF5"]);
    expect(spellFingerprint(["AB12", "C"])).toBe("A B 1 2, C");
    render(<Fingerprint value="ab12cd34" label="Device fingerprint" />);
    expect(screen.getByRole("img", { name: "Device fingerprint: A B 1 2, C D 3 4" })).toBeInTheDocument();
  });

  it("copies the grouped value", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<Fingerprint value="ab12cd34" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy fingerprint" }));
    });
    expect(writeText).toHaveBeenCalledWith("AB12 CD34");
    expect(screen.getByRole("button", { name: "Fingerprint copied" })).toBeInTheDocument();
  });
});

describe("Presence", () => {
  it("carries presence in shape and words, not only colour", () => {
    render(
      <>
        <PresenceDot presence="active" name="Maya" />
        <PresenceDot presence="offline" name="Zaz" />
      </>,
    );
    expect(screen.getByRole("img", { name: "Maya: Active now" })).toHaveAttribute("data-presence", "active");
    const off = screen.getByRole("img", { name: "Zaz: Offline" });
    expect(off).toHaveAttribute("data-presence", "offline");
    expect(off.style.border).toContain("dashed");
  });

  it("stacks avatars with +N and names everyone", () => {
    const people = ["Maya", "Zaz", "Ada", "Lin", "Bo"].map((name) => ({ name }));
    render(<AvatarStack people={people} max={3} />);
    expect(screen.getByRole("img", { name: "Maya, Zaz, Ada, Lin, Bo" })).toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
  });

  it("cycles through eight presence colours", () => {
    expect(presenceColor(1)).toContain("--ligus-presence-1");
    expect(presenceColor(9)).toContain("--ligus-presence-1");
    expect(presenceColor(8)).toContain("--ligus-presence-8");
  });
});

describe("InboxItem", () => {
  it("opens from the row; its actions don't open it", () => {
    const onOpen = vi.fn();
    const onAnswer = vi.fn();
    render(
      <div role="list">
        <InboxItem title="Vote: cold-day floor" context="#general" when="2m" unread onOpen={onOpen} actions={<button onClick={onAnswer}>Answer</button>} />
      </div>,
    );
    expect(screen.getByText("Needs you")).toBeInTheDocument();
    expect(screen.getByText("(new)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(onAnswer).toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Vote: cold-day floor/ }));
    expect(onOpen).toHaveBeenCalled();
  });
});

describe("StatusBar", () => {
  it("lays out items and hides without unmounting", () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <StatusBar start={<StatusBarItem live>Synced</StatusBarItem>} end={<StatusBarItem onClick={onClick}>Update ready</StatusBarItem>} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Synced");
    fireEvent.click(screen.getByRole("button", { name: "Update ready" }));
    expect(onClick).toHaveBeenCalled();
    rerender(<StatusBar hidden start={<StatusBarItem>Synced</StatusBarItem>} />);
    expect(screen.getByText("Synced").closest("footer")).toHaveAttribute("hidden");
  });
});

describe("Countdown", () => {
  it("formats the remaining time", () => {
    expect(formatRemaining(245_000)).toBe("4:05");
    expect(formatRemaining(8_200)).toBe("0:09");
    expect(formatRemaining(3_720_000)).toBe("1:02:00");
    expect(formatRemaining(-5)).toBe("0:00");
  });

  it("ticks, announces only near the end, and calls onExpire once", () => {
    vi.useFakeTimers();
    let t = 0;
    const now = () => t;
    const onExpire = vi.fn();
    render(<Countdown expiresAt={30_000} totalMs={60_000} now={now} onExpire={onExpire} />);
    const timer = screen.getByRole("timer");
    expect(timer).toHaveTextContent("0:30");
    expect(timer).toHaveAttribute("aria-live", "off");
    t = 21_000;
    act(() => vi.advanceTimersByTime(1000));
    expect(timer).toHaveTextContent("0:09");
    expect(timer).toHaveAttribute("aria-live", "polite");
    t = 31_000;
    act(() => vi.advanceTimersByTime(1000));
    act(() => vi.advanceTimersByTime(1000));
    expect(timer).toHaveTextContent("Expired");
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});

describe("VirtualList", () => {
  it("computes the visible window with overscan", () => {
    const offsets = [0, 50, 100, 150, 200, 250, 300];
    expect(visibleRange(offsets, 0, 100, 0)).toEqual([0, 1]);
    expect(visibleRange(offsets, 120, 100, 1)).toEqual([1, 5]);
    expect(visibleRange([0], 0, 100, 2)).toEqual([0, -1]);
  });

  it("renders only rows near the viewport", () => {
    const items = Array.from({ length: 1000 }, (_, i) => `row ${i}`);
    render(<VirtualList items={items} itemKey={(s) => s} renderItem={(s) => <div>{s}</div>} estimateHeight={40} role="log" ariaLabel="Transcript" />);
    const log = screen.getByRole("log", { name: "Transcript" });
    expect(log).toHaveAttribute("aria-relevant", "additions");
    expect(screen.getByText("row 0")).toBeInTheDocument();
    expect(screen.queryByText("row 500")).not.toBeInTheDocument();
    expect(log.querySelectorAll("[data-index]").length).toBeLessThan(40);
  });

  it("keeps the rows holding a selection or focus as well as the window", () => {
    expect(renderedIndexes([10, 12], { selection: null, focus: null }, 100)).toEqual([10, 11, 12]);
    expect(renderedIndexes([10, 12], { selection: { range: [3, 5], ends: [3, 5] }, focus: 40 }, 100)).toEqual([3, 4, 5, 10, 11, 12, 40]);
    expect(renderedIndexes([0, 1], { selection: { range: [1, 500], ends: [1] }, focus: 900 }, 4)).toEqual([0, 1, 2, 3]);
  });

  it("keeps only the end rows of a selection longer than the cap", () => {
    // Select All in a 2,000-row list: both ends are outside it, so it keeps
    // no row beyond the window rather than mounting all 2,000.
    expect(renderedIndexes([10, 12], { selection: { range: [0, 1999], ends: [] }, focus: null }, 2000)).toEqual([10, 11, 12]);
    // A long drag keeps the rows its ends are in, so the selection survives.
    expect(renderedIndexes([10, 12], { selection: { range: [3, 3 + KEEP_SELECTION_MAX], ends: [3, 3 + KEEP_SELECTION_MAX] }, focus: null }, 2000)).toEqual([
      3, 10, 11, 12, 3 + KEEP_SELECTION_MAX,
    ]);
  });

  it("renders a list shorter than windowFrom whole, in normal flow", () => {
    const items = Array.from({ length: 30 }, (_, i) => `row ${i}`);
    const { container } = render(
      <VirtualList items={items} itemKey={(s) => s} renderItem={(s) => <div>{s}</div>} estimateHeight={400} windowFrom={50} />,
    );
    const rows = container.querySelectorAll<HTMLElement>("[data-vrow]");
    expect(rows).toHaveLength(30);
    expect(rows[0].style.position).toBe("");
  });

  it("scrolls a row outside the window into it on request", () => {
    const items = Array.from({ length: 1000 }, (_, i) => `row ${i}`);
    const handle = { current: null as VirtualListHandle | null };
    render(<VirtualList ref={handle} items={items} itemKey={(s) => s} renderItem={(s) => <div>{s}</div>} estimateHeight={40} />);
    expect(screen.queryByText("row 700")).not.toBeInTheDocument();
    act(() => {
      expect(handle.current?.scrollToKey("row 700")).toBe(true);
    });
    expect(screen.getByText("row 700")).toBeInTheDocument();
    expect(handle.current?.scrollToKey("nope")).toBe(false);
  });

  describe("with layout", () => {
    // jsdom has no layout: give every row 50px, the scroller a 600px view, and
    // the scroller's content the list's height, so measuring, following the
    // end and anchoring run as they do in a browser.
    const ROW = 50;
    const restore: (() => void)[] = [];
    function stub<K extends keyof HTMLElement>(key: K, get: (el: HTMLElement) => unknown) {
      const proto = HTMLElement.prototype;
      const prev = Object.getOwnPropertyDescriptor(proto, key) ?? Object.getOwnPropertyDescriptor(Element.prototype, key);
      Object.defineProperty(proto, key, {
        configurable: true,
        get() {
          const v = get(this as HTMLElement);
          return v === undefined ? prev?.get?.call(this) : v;
        },
      });
      restore.push(() => {
        if (prev) Object.defineProperty(proto, key, prev);
        else delete (proto as unknown as Record<string, unknown>)[key as string];
      });
    }
    const scroller = (el: HTMLElement) => el.firstElementChild?.classList.contains("vlist") ?? false;
    beforeEach(() => {
      stub("clientHeight", (el) => (scroller(el) ? 600 : undefined));
      stub("scrollHeight", (el) => (scroller(el) ? parseFloat((el.firstElementChild as HTMLElement).style.height) || 0 : undefined));
      const rect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function (this: Element) {
        if (this instanceof HTMLElement && this.hasAttribute("data-vrow")) return { top: 0, left: 0, right: 0, bottom: ROW, width: 0, height: ROW, x: 0, y: 0, toJSON() {} } as DOMRect;
        return rect.call(this);
      };
      restore.push(() => {
        Element.prototype.getBoundingClientRect = rect;
      });
    });
    afterEach(() => {
      while (restore.length) restore.pop()!();
    });

    const items = Array.from({ length: 1000 }, (_, i) => `row ${i}`);
    const scrollEl = (c: HTMLElement) => c.querySelector<HTMLElement>(".overflow-y-auto")!;

    it("follows the end while at the bottom, and a jump away isn't pulled back to it", () => {
      const handle = { current: null as VirtualListHandle | null };
      const { container, rerender } = render(
        <VirtualList ref={handle} items={items} itemKey={(s) => s} renderItem={(s) => <div>{s}</div>} estimateHeight={40} stickToBottom />,
      );
      const el = scrollEl(container);
      // The reader goes to the end; the rows there get measured.
      act(() => {
        el.scrollTop = el.scrollHeight - 600;
        el.dispatchEvent(new Event("scroll"));
      });
      expect(el.scrollTop + 600).toBeGreaterThanOrEqual(el.scrollHeight);
      // A row arrives at the end: the view follows it.
      const end = el.scrollHeight;
      rerender(<VirtualList ref={handle} items={[...items, "row 1000"]} itemKey={(s) => s} renderItem={(s) => <div>{s}</div>} estimateHeight={40} stickToBottom />);
      expect(el.scrollHeight).toBe(end + ROW);
      expect(el.scrollTop).toBe(el.scrollHeight);
      act(() => {
        handle.current?.scrollToKey("row 300");
      });
      // Measuring the rows the jump brought in must not snap back to the end.
      const row = screen.getByText("row 300").closest<HTMLElement>("[data-vrow]")!;
      const top = parseFloat(row.style.top);
      expect(el.scrollTop).toBeLessThanOrEqual(top);
      expect(el.scrollTop + 600).toBeGreaterThan(top);
    });

    it("keeps the row at the top of the view in place while rows above it are measured", () => {
      const { container, rerender } = render(
        <VirtualList items={items} itemKey={(s) => s} renderItem={(s) => <div>{s}</div>} estimateHeight={ROW} />,
      );
      const el = scrollEl(container);
      act(() => {
        el.scrollTop = 500 * ROW;
        el.dispatchEvent(new Event("scroll"));
      });
      const before = parseFloat(screen.getByText("row 500").closest<HTMLElement>("[data-vrow]")!.style.top) - el.scrollTop;
      // Five new 50px rows arrive above the view.
      const more = [...Array.from({ length: 5 }, (_, i) => `new ${i}`), ...items];
      rerender(<VirtualList items={more} itemKey={(s) => s} renderItem={(s) => <div>{s}</div>} estimateHeight={ROW} />);
      const after = parseFloat(screen.getByText("row 500").closest<HTMLElement>("[data-vrow]")!.style.top) - el.scrollTop;
      expect(after).toBe(before);
    });

    it("renders the rows at a far scroll position before the next paint", () => {
      const { container } = render(<VirtualList items={items} itemKey={(s) => s} renderItem={(s) => <div>{s}</div>} estimateHeight={ROW} />);
      const el = scrollEl(container);
      expect(screen.queryByText("row 800")).not.toBeInTheDocument();
      // Outside act: nothing flushes the update unless the list does it itself.
      const prev = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
      try {
        el.scrollTop = 800 * ROW;
        el.dispatchEvent(new Event("scroll"));
        expect(screen.getByText("row 800")).toBeInTheDocument();
      } finally {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prev;
      }
    });

    it("keeps the focused row mounted by key when rows are inserted above it", () => {
      const list = (xs: string[]) => (
        <VirtualList items={xs} itemKey={(s) => s} renderItem={(s) => <button type="button">{s}</button>} estimateHeight={ROW} />
      );
      const { container, rerender } = render(list(items));
      const el = scrollEl(container);
      act(() => screen.getByRole("button", { name: "row 5" }).focus());
      rerender(list([...Array.from({ length: 3 }, (_, i) => `new ${i}`), ...items]));
      act(() => {
        el.scrollTop = 800 * ROW;
        el.dispatchEvent(new Event("scroll"));
      });
      expect(screen.getByRole("button", { name: "row 5" })).toBeInTheDocument();
      expect(document.activeElement?.textContent).toBe("row 5");
    });
  });
});
