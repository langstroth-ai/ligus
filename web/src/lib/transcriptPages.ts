// Transcript paging: a chat opens on its latest page and loads the pages above
// it as the reader scrolls up (`get_chat` with `limit` and `before`). These are
// the merge rules, kept pure so they can be tested on their own; the fetching
// is in lib/queries/chatPages.
//
// The cached chat is always one run of messages with no gap in it: the latest
// page plus whatever older pages were loaded above it. `olderCursor` is set
// while older messages exist, and is the id of the first loaded message.

import type { ChatSessionDto } from "@/bindings/ChatSessionDto";

type Chat = ChatSessionDto | null | undefined;

/// The chat's latest page arrived: on opening it, or again after a reply
/// finished, a reaction, a sync. Older pages already loaded above it stay, so a
/// reload never shrinks what was scrolled back through. A message in both is
/// the new page's (it may have changed: a reaction, a finished stream).
///
/// The page replaces what is cached when it can't be joined without a gap: its
/// first message isn't loaded (more new messages arrived than a page holds),
/// or it is already the first loaded message, or the page is the whole chat.
export function mergeLatest(cached: Chat, page: Chat): ChatSessionDto | null {
  if (!page) return page ?? null;
  if (!cached || cached.id !== page.id || !page.olderCursor) return page;
  const first = page.messages[0]?.id;
  const kept = first == null ? -1 : cached.messages.findIndex((m) => m.id === first);
  if (kept <= 0) return page;
  const ids = new Set(page.messages.map((m) => m.id));
  const above = cached.messages.slice(0, kept).filter((m) => !ids.has(m.id));
  return { ...page, messages: [...above, ...page.messages], olderCursor: cached.olderCursor };
}

/// The page before `before` arrived. It goes on top only while `before` is
/// still the first loaded message (a reload that replaced the chat meanwhile
/// makes it stale: the next scroll asks again), without any message twice.
/// Returns `cached` itself when the page is dropped.
export function mergeOlder(cached: Chat, before: string, page: Chat): Chat {
  if (!cached || !page || cached.messages[0]?.id !== before || cached.olderCursor !== before) return cached;
  const have = new Set(cached.messages.map((m) => m.id));
  const above = page.messages.filter((m) => !have.has(m.id));
  return { ...cached, messages: [...above, ...cached.messages], olderCursor: page.olderCursor };
}

/// Whether older messages than the loaded ones exist.
export function hasOlder(chat: Chat): boolean {
  return Boolean(chat?.olderCursor);
}
