// The workers a coordinator's message started (`ligus_fan_out`): one quiet
// row each under the message, with its status; a row opens the worker's
// reply in place. The replies stay out of the main transcript (their
// thread), so the chat reads as the coordinator's message and its result.

import { useState } from "react";
import type { ChatMessageDto } from "@/bindings/ChatMessageDto";
import type { FanOutDto } from "@/bindings/FanOutDto";
import { Avatar } from "@/components/Avatar";
import { Markdown } from "@/components/Markdown";
import { fanOutSummary } from "@/lib/threads";

const STATUS: Record<string, string> = { working: "working…", done: "done", failed: "failed" };

export function WorkerStrip({ fanOut, replies }: { fanOut: FanOutDto; replies: Map<string, ChatMessageDto> }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="worker-strip" role="group" aria-label="Workers" data-testid="worker-strip">
      <div className="worker-strip-h">Split into {Math.max(fanOut.expected, fanOut.workers.length)} parts · {fanOutSummary(fanOut.workers, fanOut.expected)}</div>
      {fanOut.workers.map((w) => {
        const reply = w.replyId ? replies.get(w.replyId) : undefined;
        const isOpen = open === w.agentName && Boolean(reply);
        return (
          <div key={w.agentName}>
            <button
              type="button"
              className={`worker-row${isOpen ? " open" : ""}`}
              aria-expanded={reply ? isOpen : undefined}
              disabled={!reply}
              onClick={() => setOpen(isOpen ? null : w.agentName)}
              data-tip={w.task}
            >
              <Avatar name={w.agentName} kind="agent" size={16} />
              <b>@{w.agentName}</b>
              <span className="worker-task">{w.task.split("\n")[0]}</span>
              <span className={`worker-status ${w.status}`}>{STATUS[w.status] ?? w.status}</span>
            </button>
            {isOpen && reply && (
              <div className="worker-reply">
                <Markdown content={reply.body} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
