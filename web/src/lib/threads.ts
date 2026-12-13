import type { ChatMessageDto } from "@/bindings/ChatMessageDto";

/// Messages shown in a fan-out worker's thread instead of the main
/// transcript: worker replies whose coordinator message is here and shows
/// that worker in its strip. Anything else stays in line, so a reply is
/// never hidden without a row that opens it.
export function threadedIds(messages: Pick<ChatMessageDto, "id" | "threadOf" | "fanOut">[]): Set<string> {
  const listed = new Map(messages.map((m) => [m.id, new Set((m.fanOut?.workers ?? []).map((w) => w.replyId))]));
  return new Set(messages.filter((m) => m.threadOf && listed.get(m.threadOf)?.has(m.id)).map((m) => m.id));
}

/// One line on a fan-out's progress: "2 of 3 done", "all 3 done", "1 failed".
export function fanOutSummary(workers: { status: string }[], expected: number): string {
  const total = Math.max(expected, workers.length);
  const done = workers.filter((w) => w.status === "done").length;
  const failed = workers.filter((w) => w.status === "failed").length;
  if (done + failed === total) return failed ? `all ${total} answered · ${failed} failed` : `all ${total} done`;
  return `${done + failed} of ${total} answered`;
}
