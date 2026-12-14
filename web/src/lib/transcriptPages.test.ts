import { describe, expect, it } from "vitest";
import type { ChatSessionDto } from "@/bindings/ChatSessionDto";
import type { ChatMessageDto } from "@/bindings/ChatMessageDto";
import { hasOlder, mergeLatest, mergeOlder } from "./transcriptPages";

const msg = (id: string, body = id): ChatMessageDto => ({ id, body }) as unknown as ChatMessageDto;

/// Messages `from`..`to` (inclusive) of a chat whose messages are m0, m1, …,
/// as `get_chat` pages them: `olderCursor` is the first one while older exist.
function page(from: number, to: number, title = "Chat"): ChatSessionDto {
  const messages = Array.from({ length: to - from + 1 }, (_, i) => msg(`m${from + i}`));
  return { id: "c", title, runtimeId: "r", messages, olderCursor: from > 0 ? `m${from}` : undefined };
}
const ids = (c: ChatSessionDto | null | undefined) => (c?.messages ?? []).map((m) => m.id);

describe("mergeLatest", () => {
  it("takes the page when nothing is loaded", () => {
    const p = page(100, 199);
    expect(mergeLatest(undefined, p)).toBe(p);
    expect(mergeLatest(null, p)).toBe(p);
  });

  it("keeps older pages loaded above a reload of the latest page", () => {
    const loaded = { ...page(50, 199), olderCursor: "m50" };
    const merged = mergeLatest(loaded, page(101, 200, "Renamed"));
    expect(ids(merged)).toEqual(ids(page(50, 200)));
    // The cursor stays the first loaded message's; the rest is the new page's.
    expect(merged?.olderCursor).toBe("m50");
    expect(merged?.title).toBe("Renamed");
  });

  it("has every message once, and the new page's copy of one in both", () => {
    const loaded = page(0, 150);
    loaded.olderCursor = undefined;
    const fresh = page(51, 150);
    fresh.messages[fresh.messages.length - 1] = msg("m150", "edited");
    // A row that moved down (a reply that finished) is in the new page, and
    // above where the page starts in what was loaded.
    fresh.messages.splice(10, 0, msg("m20"));
    const merged = mergeLatest(loaded, fresh)!;
    expect(new Set(ids(merged)).size).toBe(merged.messages.length);
    expect(ids(merged).indexOf("m20")).toBe(51 - 1 + 10);
    expect(merged.messages.at(-1)?.body).toBe("edited");
  });

  it("replaces what is loaded when the page can't be joined without a gap", () => {
    const loaded = page(0, 199);
    // More new messages than a page holds: the page's first isn't loaded.
    const far = page(300, 399);
    expect(mergeLatest(loaded, far)).toBe(far);
    // The page starts where the loaded messages do.
    const same = page(100, 199);
    expect(mergeLatest(page(100, 150), same)).toBe(same);
    // The page is the whole chat.
    const whole = page(0, 99);
    expect(mergeLatest(page(0, 120), whole)).toBe(whole);
    // Another chat, or none.
    expect(mergeLatest({ ...loaded, id: "other" }, far)).toBe(far);
    expect(mergeLatest(loaded, null)).toBeNull();
  });
});

describe("mergeOlder", () => {
  it("puts the page above on top and moves the cursor up", () => {
    const merged = mergeOlder(page(100, 199), "m100", page(0, 99));
    expect(ids(merged)).toEqual(ids(page(0, 199)));
    expect(merged?.olderCursor).toBeUndefined();
    expect(hasOlder(merged)).toBe(false);
    const mid = mergeOlder(page(100, 199), "m100", page(50, 99));
    expect(mid?.olderCursor).toBe("m50");
    expect(hasOlder(mid)).toBe(true);
  });

  it("drops a page whose cursor is no longer the first loaded message", () => {
    // The chat was replaced by a later latest page meanwhile.
    const now = page(300, 399);
    expect(mergeOlder(now, "m100", page(0, 99))).toBe(now);
    // Older pages went on top meanwhile.
    const higher = page(50, 199);
    expect(mergeOlder(higher, "m100", page(0, 99))).toBe(higher);
    // Everything is loaded (a whole-chat fetch).
    const whole = page(0, 199);
    expect(mergeOlder(whole, "m0", page(0, 0))).toBe(whole);
    expect(mergeOlder(undefined, "m100", page(0, 99))).toBeUndefined();
  });

  it("never adds a message that is already loaded", () => {
    const loaded = page(100, 199);
    const above = page(0, 99);
    above.messages.push(msg("m150"));
    const merged = mergeOlder(loaded, "m100", above)!;
    expect(new Set(ids(merged)).size).toBe(200);
    expect(ids(merged).indexOf("m150")).toBe(150);
  });

  it("keeps a live message that arrived during the load last", () => {
    // Latest page reloaded with a new message while the older page was out.
    const reloaded = mergeLatest(page(100, 199), page(101, 200))!;
    const merged = mergeOlder(reloaded, "m100", page(0, 99))!;
    expect(ids(merged)).toEqual(ids(page(0, 200)));
    expect(merged.messages.at(-1)?.id).toBe("m200");
  });
});
