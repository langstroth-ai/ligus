import { useAsks } from "@/lib/queries";
import { DecisionCard } from "@/components/DecisionCard";
import { Section } from "@/components/ui";

/// The open questions agents asked in this chat (Review > Needs your answer).
/// Each is a decision card, the same one the transcript shows where it was
/// asked; the asking turn is paused until it is settled or its timeout passes.
export function AgentAsks({ sessionId }: { sessionId: string }) {
  // Shares the transcript's query (same key and cadence), so no extra reads.
  const asks = useAsks(sessionId, { refetchInterval: 4000 });
  const open = (asks.data ?? []).filter((a) => a.live);
  if (open.length === 0) return null;
  return (
    <Section title="Needs your answer" id="review-asks">
      <div className="flex flex-col gap-2" data-testid="agent-asks">
        {open.map((a) => (
          <DecisionCard key={a.askId} sessionId={sessionId} ask={a} />
        ))}
      </div>
    </Section>
  );
}
