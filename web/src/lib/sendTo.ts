/// The composer's "Send to" choice: an agent the person picked from the
/// route menu, so untagged messages go to it without typing `@lab`. Kept per
/// chat on this device; a typed @mention still wins for that one message.

const key = (sessionId: string) => `ligus.sendTo.${sessionId}`;

export function readSendTo(sessionId: string): string | null {
  try {
    return localStorage.getItem(key(sessionId)) || null;
  } catch {
    return null;
  }
}

export function writeSendTo(sessionId: string, handle: string | null): void {
  try {
    if (handle) localStorage.setItem(key(sessionId), handle);
    else localStorage.removeItem(key(sessionId));
  } catch {
    /* storage unavailable: the choice lasts for this view only */
  }
}

/// The handle a draft is addressed to: its first typed @mention, else the
/// chosen agent (when it can still be used here), else none (@ligus).
export function routeMentionFor(
  input: string,
  sendTo: string | null,
  usable: (handle: string) => boolean,
): string | undefined {
  const typed = input.match(/@([\w-]+)/)?.[1]?.toLowerCase();
  if (typed) return typed;
  return sendTo && usable(sendTo) ? sendTo.toLowerCase() : undefined;
}

/// The text to send: addressed to the chosen agent when the draft names no one.
export function addressed(text: string, sendTo: string | null, usable: (handle: string) => boolean): string {
  if (!sendTo || !usable(sendTo) || /@([\w-]+)/.test(text)) return text;
  return `@${sendTo} ${text}`;
}
