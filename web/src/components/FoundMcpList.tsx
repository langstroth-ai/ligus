// "Found on this device": the MCP servers other tools here already set up
// (Claude Code, Claude Desktop, Cursor, Windsurf, VS Code, a project's
// .mcp.json), each with one Add. Adding runs the Connect a tool flow with the
// server's fields filled in, for every agent; one that needs a token opens
// that flow's wizard so the person enters it. The backend never reads out an
// env or header value, so nothing secret reaches this list.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { detectMcpServers, setupRun, type DetectedMcpDto, type SetupOutcome } from "@/lib/ipc";
import { openSetup } from "@/lib/nav";
import { Button, ListRow, RowList } from "@/components/ui";
import { toast, errMsg } from "@/components/Toast";

/// The Connect a tool inputs for a found server (reach: every agent).
export function foundInputs(d: DetectedMcpDto): Record<string, string> {
  return d.kind === "url"
    ? { id: d.id, kind: "url", url: d.target, reach: "all" }
    : { id: d.id, kind: "command", command: d.target, reach: "all" };
}

function failure(out: SetupOutcome): string {
  const c = out.checks.find((x) => x.status === "fail") ?? out.checks[out.checks.length - 1];
  if (!c) return "the setup didn't finish";
  return c.fix ? `${c.detail}. ${c.fix}` : c.detail;
}

export function FoundMcpList() {
  const qc = useQueryClient();
  const found = useQuery({ queryKey: ["mcp-detected"], queryFn: detectMcpServers, staleTime: 30_000 });
  const add = useMutation({
    mutationFn: (d: DetectedMcpDto) => setupRun("tool", foundInputs(d), {}),
    onSuccess: (out, d) => {
      void qc.invalidateQueries({ queryKey: ["mcp"] });
      void qc.invalidateQueries({ queryKey: ["mcp-detected"] });
      if (out.exitCode === 0) toast.success(`${d.id} connected for every agent`);
      else toast.error(`Couldn't add ${d.id}: ${failure(out)}`);
    },
    onError: (e, d) => toast.error(`Couldn't add ${d.id}: ${errMsg(e)}`),
  });
  const list = found.data ?? [];
  if (list.length === 0) return null;
  return (
    <div className="mt-2" data-testid="found-mcp">
      <div className="px-1 pb-1 text-[11.5px] font-medium text-ink-soft">Found on this device</div>
      <RowList label="Found on this device">
        {list.map((d) => {
          const busy = add.isPending && add.variables?.id === d.id;
          const trailing = d.alreadyAdded ? (
            <span className="text-[11.5px] text-ink-soft">Added</span>
          ) : d.problem ? (
            <Button size="sm" disabled title={d.problem} aria-label={`Add ${d.id}: ${d.problem}`}>
              Add
            </Button>
          ) : d.needsToken ? (
            <Button size="sm" title="Needs a token: you enter it next" onClick={() => openSetup("tool", foundInputs(d))}>
              Add…
            </Button>
          ) : (
            <Button size="sm" disabled={add.isPending} onClick={() => add.mutate(d)}>
              {busy ? "Adding…" : "Add"}
            </Button>
          );
          return (
            <ListRow key={`${d.source}:${d.id}`} title={d.id} meta={`${d.source} · ${d.target}`} tip={d.path} trailing={trailing} testId={`found-${d.id}`}>
              {d.problem && !d.alreadyAdded && <div className="px-1 text-[11.5px] text-ink-soft">{d.problem}</div>}
            </ListRow>
          );
        })}
      </RowList>
    </div>
  );
}
