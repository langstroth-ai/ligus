/// One agent turn's tool calls, summarized for the transcript: a single line
/// at rest ("Read 3 files, ran 2 commands · 1 failed") that opens into one
/// row per call. The calls carry no timing, so the line counts what happened
/// rather than how long it took.

export type WorkKind = "read" | "search" | "edit" | "run" | "web" | "other";
/// "unknown": a finished turn whose result isn't on this message (results can
/// ride on another turn), so it is neither counted as failed nor as running.
export type WorkStatus = "ok" | "failed" | "running" | "unknown";

export interface WorkCall {
  id: string;
  name: string;
  inputJson: string;
  serverId: string | null;
}
export interface WorkResult {
  callId: string;
  content: string;
  isError: boolean;
}

export interface WorkStep {
  call: WorkCall;
  result: WorkResult | undefined;
  kind: WorkKind;
  status: WorkStatus;
  /// The verb the row starts with ("Read", "Ran", or the tool's own name).
  label: string;
}

export interface WorkSummary {
  steps: WorkStep[];
  /// "Read 3 files, ran 2 commands" (sentence case, no trailing period).
  line: string;
  failed: number;
  running: number;
}

// Tool names across the harnesses Ligus drives (its own tools, Claude Code,
// Codex, MCP servers), lower-cased and with separators removed before matching.
const KINDS: [WorkKind, RegExp][] = [
  ["edit", /^(write|writefile|edit|editfile|multiedit|applypatch|patch|strreplace|strreplaceeditor|create|createfile|notebookedit|delete|deletefile|move)$/],
  ["read", /^(read|readfile|view|viewfile|cat|open|openfile|readmanyfiles|notebookread)$/],
  ["search", /^(grep|search|searchfiles|glob|find|findfiles|ls|list|listdir|listdirectory|listfiles|codesearch)$/],
  ["run", /^(bash|shell|runcommand|run|exec|execcommand|terminal|command|localshell)$/],
  ["web", /^(webfetch|websearch|fetch|browse|httpget)$/],
];

export function workKind(name: string): WorkKind {
  const n = name.toLowerCase().replace(/[^a-z]/g, "");
  for (const [kind, re] of KINDS) if (re.test(n)) return kind;
  return "other";
}

const VERB: Record<WorkKind, string> = { read: "Read", search: "Searched", edit: "Edited", run: "Ran", web: "Fetched", other: "" };

function phrase(kind: WorkKind, n: number): string {
  const s = n === 1 ? "" : "s";
  switch (kind) {
    case "read":
      return `read ${n} file${s}`;
    case "search":
      return n === 1 ? "searched once" : `searched ${n} times`;
    case "edit":
      return `edited ${n} file${s}`;
    case "run":
      return `ran ${n} command${s}`;
    case "web":
      return `fetched ${n} page${s}`;
    case "other":
      return `used ${n} tool${s}`;
  }
}

const ORDER: WorkKind[] = ["read", "search", "edit", "run", "web", "other"];

export function summarizeWork(calls: WorkCall[], results: WorkResult[], live = false): WorkSummary {
  const steps: WorkStep[] = calls.map((call) => {
    const result = results.find((r) => r.callId === call.id);
    const kind = workKind(call.name);
    return {
      call,
      result,
      kind,
      status: !result ? (live ? "running" : "unknown") : result.isError ? "failed" : "ok",
      label: VERB[kind] || call.name,
    };
  });
  const counts = new Map<WorkKind, number>();
  for (const s of steps) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  const parts = ORDER.filter((k) => counts.has(k)).map((k) => phrase(k, counts.get(k)!));
  const joined = parts.join(", ");
  return {
    steps,
    line: joined ? joined[0].toUpperCase() + joined.slice(1) : "",
    failed: steps.filter((s) => s.status === "failed").length,
    running: steps.filter((s) => s.status === "running").length,
  };
}

/// A short single-line argument preview for a row: the first scalar value in
/// the JSON arguments ("src/scheduler.rs", "cargo test"), else "".
export function argPreview(inputJson: string): string {
  try {
    const obj = JSON.parse(inputJson);
    if (obj && typeof obj === "object") {
      for (const v of Object.values(obj)) {
        if (typeof v === "string") return v;
        if (typeof v === "number" || typeof v === "boolean") return String(v);
      }
    }
  } catch {
    /* not JSON */
  }
  return "";
}
