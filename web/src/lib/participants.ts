/// Who is in a chat, derived from what the chat already holds. A chat has no
/// member list of its own: everyone who wrote in it, and every agent that
/// answered, is in it. A long chat holds only its latest pages: the page names
/// who wrote above it (`olderAuthors`), so they count without loading those
/// pages (`chatParticipantMessages`). States are derived too, never stored:
///   agents: working (a reply is streaming), waiting on you (an open question
///           of theirs in this chat), else when they last answered.
///   people: typing / online (live presence), else offline.

export interface ParticipantMessage {
  role: string;
  author: string;
  createdAt: string;
  isStreaming: boolean;
  /// The runtime an agent answered with ("claude-code"), when known.
  runtimeLabel?: string | null;
}

export interface ParticipantPresence {
  name: string;
  typing: boolean;
  sessionId: string;
}

/// What a cached chat says about who wrote in it: the loaded messages, and
/// the authors of those above them that aren't loaded.
export function chatParticipantMessages(
  chat: { messages: readonly ParticipantMessage[]; olderAuthors?: readonly ParticipantMessage[] } | null | undefined,
): ParticipantMessage[] {
  if (!chat) return [];
  return chat.olderAuthors?.length ? [...chat.olderAuthors, ...chat.messages] : [...chat.messages];
}

export type ParticipantState = "working" | "waiting" | "done" | "typing" | "online" | "offline" | "you";

export interface Participant {
  name: string;
  kind: "agent" | "person";
  state: ParticipantState;
  /// The newest message of theirs (ISO), for "done · 4m".
  lastAt: string;
  /// An agent's runtime, from its newest answer.
  runtime?: string;
}

const ORDER: Record<ParticipantState, number> = {
  waiting: 0,
  working: 1,
  typing: 2,
  done: 3,
  online: 4,
  you: 5,
  offline: 6,
};

export function deriveParticipants(input: {
  sessionId: string;
  messages: readonly ParticipantMessage[];
  presence: readonly ParticipantPresence[];
  selfName: string;
  /// Agents with an open question for this person in this chat.
  waitingOn?: readonly string[];
}): Participant[] {
  const byName = new Map<string, Participant>();
  for (const m of input.messages) {
    if (m.role === "system" || !m.author.trim()) continue;
    const kind = m.role === "user" ? "person" : "agent";
    const name = m.author.trim();
    const key = `${kind}:${name.toLowerCase()}`;
    const prev = byName.get(key);
    const streaming = kind === "agent" && m.isStreaming;
    const runtime = kind === "agent" ? m.runtimeLabel?.trim() || undefined : undefined;
    if (!prev) {
      byName.set(key, { name, kind, state: streaming ? "working" : "done", lastAt: m.createdAt, runtime });
    } else {
      if (m.createdAt >= prev.lastAt) {
        prev.lastAt = m.createdAt;
        if (runtime) prev.runtime = runtime;
      }
      if (streaming) prev.state = "working";
    }
  }
  const waiting = new Set((input.waitingOn ?? []).map((n) => n.replace(/^@/, "").toLowerCase()));
  const self = input.selfName.trim().toLowerCase();
  for (const p of byName.values()) {
    if (p.kind === "agent") {
      if (p.state !== "working" && waiting.has(p.name.replace(/^@/, "").toLowerCase())) p.state = "waiting";
      continue;
    }
    if (p.name.toLowerCase() === self) {
      p.state = "you";
      continue;
    }
    const live = input.presence.filter((x) => x.name.trim().toLowerCase() === p.name.toLowerCase());
    p.state = live.some((x) => x.typing && x.sessionId === input.sessionId) ? "typing" : live.length ? "online" : "offline";
  }
  return [...byName.values()].sort(
    (a, b) => ORDER[a.state] - ORDER[b.state] || (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : 0),
  );
}

/// "waiting on you", "working", "done · 4m", "idle" (an hour on), "typing…",
/// "online"…
export function participantStateLabel(p: Participant, now: number = Date.now()): string {
  switch (p.state) {
    case "waiting":
      return "waiting on you";
    case "typing":
      return "typing…";
    case "you":
      return "online";
    case "done": {
      const mins = Math.max(0, Math.round((now - new Date(p.lastAt).getTime()) / 60_000));
      if (mins >= 60) return "idle";
      return `done · ${mins < 1 ? "now" : `${mins}m`}`;
    }
    default:
      return p.state;
  }
}

/// The list's heading and its one-line summary: "In this chat · 12",
/// "1 agent working · 4 people online".
export function participantsSummary(ps: readonly Participant[]): { heading: string; line: string } {
  const working = ps.filter((p) => p.state === "working").length;
  const online = ps.filter((p) => p.kind === "person" && (p.state === "online" || p.state === "typing" || p.state === "you")).length;
  const parts: string[] = [];
  if (working) parts.push(`${working} ${working === 1 ? "agent" : "agents"} working`);
  if (online) parts.push(`${online} ${online === 1 ? "person" : "people"} online`);
  return { heading: `In this chat · ${ps.length}`, line: parts.join(" · ") };
}

/// D's groups: who waits on you, then agents, then people.
export function participantGroups(ps: readonly Participant[]): { label: string; people: Participant[] }[] {
  const waiting = ps.filter((p) => p.state === "waiting");
  const agents = ps.filter((p) => p.kind === "agent" && p.state !== "waiting");
  const people = ps.filter((p) => p.kind === "person");
  return [
    { label: "Waiting on you", people: waiting },
    { label: `Agents · ${agents.length}`, people: agents },
    { label: `People · ${people.length}`, people },
  ].filter((g) => g.people.length > 0);
}
