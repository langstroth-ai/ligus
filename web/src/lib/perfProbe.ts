// Render counters for the transcript, so a change that makes every turn
// re-render on each streamed token shows up in a test or in the mock preview
// instead of only as jank on a long chat.
//
// Off unless something turns it on: tests call `enablePerfProbe()`, and the
// dev mock preview (`bun run dev:mock`) turns it on and exposes the counts as
// `window.__ligusPerf`. In the app it is a single boolean check per render.

const counts = new Map<string, number>();
const durations = new Map<string, number>();
let enabled = false;

export function enablePerfProbe(on = true) {
  enabled = on;
}

export function perfProbeEnabled(): boolean {
  return enabled;
}

/// Count one render of `name` (e.g. "bubble:<messageId>", "markdown-parse").
export function probeCount(name: string) {
  if (!enabled) return;
  counts.set(name, (counts.get(name) ?? 0) + 1);
}

/// Add a React Profiler commit duration for `id`.
export function probeDuration(id: string, ms: number) {
  if (!enabled) return;
  durations.set(id, (durations.get(id) ?? 0) + ms);
}

export function probeCounts(): Record<string, number> {
  return Object.fromEntries(counts);
}

export function probeGet(name: string): number {
  return counts.get(name) ?? 0;
}

/// The sum of every counter whose name starts with `prefix`.
export function probeSum(prefix: string): number {
  let n = 0;
  for (const [k, v] of counts) if (k.startsWith(prefix)) n += v;
  return n;
}

export function probeDurations(): Record<string, number> {
  return Object.fromEntries(durations);
}

export function resetPerfProbe() {
  counts.clear();
  durations.clear();
}
