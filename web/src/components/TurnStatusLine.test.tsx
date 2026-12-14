import { describe, expect, it, vi, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TurnStatusLine, elapsed, hostName, revealAsk, turnStartedAt, turnStatus } from "./TurnStatusLine";

const base = { busy: false, asker: null, handle: "ligus", host: null, interrupted: null };

describe("turnStatus", () => {
  it("is nothing while idle", () => {
    expect(turnStatus(base)).toBeNull();
  });

  it("says who works and where", () => {
    expect(turnStatus({ ...base, busy: true, host: "home-server" })).toEqual({ kind: "working", handle: "ligus", host: "home-server" });
  });

  it("puts a question waiting on a person before working", () => {
    expect(turnStatus({ ...base, busy: true, asker: "coder" })).toEqual({ kind: "waiting", handle: "coder" });
  });

  it("points to an open question even when this view saw no stream (you came back to the chat)", () => {
    expect(turnStatus({ ...base, busy: false, asker: "ligus" })).toEqual({ kind: "waiting", handle: "ligus" });
  });

  it("reports an interruption only once nothing runs", () => {
    expect(turnStatus({ ...base, interrupted: "the reply stopped" })).toEqual({ kind: "interrupted", detail: "the reply stopped" });
    expect(turnStatus({ ...base, busy: true, interrupted: "the reply stopped" })?.kind).toBe("working");
  });
});

describe("helpers", () => {
  it("formats elapsed time like a stopwatch", () => {
    expect(elapsed(42_000)).toBe("0:42");
    expect(elapsed(12 * 60_000 + 3_000)).toBe("12:03");
    expect(elapsed(3_729_000)).toBe("1:02:09");
    expect(elapsed(-5)).toBe("0:00");
  });

  it("names a host without the composer's 'on'", () => {
    expect(hostName("on home-server")).toBe("home-server");
    expect(hostName("this device")).toBe("this device");
    expect(hostName("")).toBeNull();
  });

  it("finds the question card to answer, or says there is none", () => {
    const box = document.createElement("div");
    expect(revealAsk(box)).toBe(false);
    const card = document.createElement("div");
    card.dataset.testid = "ask-card";
    card.scrollIntoView = vi.fn();
    box.appendChild(card);
    expect(revealAsk(box)).toBe(true);
    expect(card.scrollIntoView).toHaveBeenCalled();
    expect(card.classList.contains("ligus-flash")).toBe(true);
  });
});

describe("turnStartedAt", () => {
  const msg = (id: string, createdAt: string, isStreaming = false) => ({ id, createdAt, isStreaming });
  it("takes the sent message's time, else the streaming reply's", () => {
    const ms = [msg("a", "2026-12-14T10:00:00Z"), msg("b", "2026-12-14T10:00:05Z", true)];
    expect(turnStartedAt(ms, "a")).toBe(Date.parse("2026-12-14T10:00:00Z"));
    expect(turnStartedAt(ms, null)).toBe(Date.parse("2026-12-14T10:00:05Z"));
    expect(turnStartedAt([msg("a", "2026-12-14T10:00:00Z")], null)).toBeNull();
  });
});

describe("TurnStatusLine", () => {
  afterEach(() => vi.useRealTimers());
  const handlers = () => ({ onStop: vi.fn(), onAnswer: vi.fn(), onRetry: vi.fn() });

  it("renders nothing when idle", () => {
    const { container } = render(<TurnStatusLine status={null} {...handlers()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows who is working, where, for how long, with Stop", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const h = handlers();
    render(<TurnStatusLine status={{ kind: "working", handle: "ligus", host: "home-server" }} {...h} />);
    expect(screen.getByRole("status")).toHaveTextContent("@ligus is working on home-server");
    expect(screen.getByTestId("turn-status")).toHaveTextContent("· 0:00");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(42_000);
    });
    expect(screen.getByTestId("turn-status")).toHaveTextContent("· 0:42");
    // The ticking timer isn't in the live region.
    expect(screen.getByRole("status")).not.toHaveTextContent("0:42");
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: "Stop" }));
    expect(h.onStop).toHaveBeenCalled();
  });

  it("counts from the turn's real start, not from when the line appeared", () => {
    vi.useFakeTimers({ now: new Date("2026-12-14T10:01:00Z") });
    render(<TurnStatusLine status={{ kind: "working", handle: "ligus", host: null }} startedAt={Date.parse("2026-12-14T10:00:00Z")} {...handlers()} />);
    expect(screen.getByTestId("turn-status")).toHaveTextContent("· 1:00");
  });

  it("points to the question when the agent waits for an answer", async () => {
    const h = handlers();
    render(<TurnStatusLine status={{ kind: "waiting", handle: "coder" }} {...h} />);
    expect(screen.getByRole("status")).toHaveTextContent("@coder is waiting for your answer");
    await userEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(h.onAnswer).toHaveBeenCalled();
  });

  it("offers Retry after an interruption", async () => {
    const h = handlers();
    render(<TurnStatusLine status={{ kind: "interrupted", detail: "nothing more came" }} {...h} />);
    expect(screen.getByRole("status")).toHaveTextContent("Interrupted · nothing more came");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(h.onRetry).toHaveBeenCalled();
  });
});
