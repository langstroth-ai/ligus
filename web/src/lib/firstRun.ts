/// First-run state (onboarding done, tour seen) follows Ligus's own data dir:
/// the backend keeps it in settings.json and returns it from getAppSettings.
/// It deliberately ignores the webview's localStorage, which outlives a deleted
/// or factory-reset data dir (WebKit keeps it in its own folder), so a fresh
/// identity always gets the first-run flow.

type Gate = { onboarded: boolean } | null | undefined;

/// Show onboarding until the backend says this data dir finished it. A display
/// name left over from anywhere does not count.
export function needsOnboarding(settings: Gate): boolean {
  return settings != null && !settings.onboarded;
}

/// Auto-run the tour once per data dir, after onboarding.
export function shouldAutoTour(settings: { onboarded: boolean; tourSeen: boolean } | null | undefined): boolean {
  return settings != null && settings.onboarded && !settings.tourSeen;
}

/// The first run is one screen (`components/Onboarding`): You, Agents,
/// Code folder, Security and Phone as rows, then Start. Linking this device
/// to an account that already exists replaces the screen until it ends or
/// the person goes back.
///
/// Security is a row, not a gate: Start works without it. Skipping it
/// (`skipped`) uses Ligus locally: only this person on this computer, with
/// changes a passkey would approve confirmed by a click instead. Inviting
/// people or adding another computer, a phone or a box asks to turn it on
/// first. What it never allows is a half-finished key: once the recovery
/// words are on screen, Start waits for "I wrote them down".
export type SecureState = "none" | "skipped" | "passkey" | "words" | "done";

/// Whether Start can run: a name, and no recovery words left unconfirmed.
export function canStart(name: string, secure: SecureState): boolean {
  return name.trim().length > 0 && secure !== "words";
}

/// The Security row's state from the workspace's passkeys (a first run
/// started again finds what it already made).
export function secureFrom(passkeys: { recovery: boolean }[]): SecureState {
  if (passkeys.some((p) => p.recovery)) return "done";
  if (passkeys.some((p) => !p.recovery)) return "passkey";
  return "none";
}

/// One coding agent this device can run, as the Agents row lists it.
export interface FoundAgent {
  id: string;
  label: string;
  /// Ready to use now; otherwise `detail` says the one thing to do.
  ready: boolean;
  detail: string;
}

/// The agents found on this device, for the Agents row and the headline.
/// Detection only reads what's installed (and a CLI's own sign-in state when
/// it reports one); it never reads another tool's credentials or history.
export function foundAgents(
  env: { claudeCode: boolean; codex?: boolean; ollama: boolean } | null,
  clis: { id: string; label: string; installed: boolean; supported: boolean; login: string; loginCommand: string }[],
): FoundAgent[] {
  const out: FoundAgent[] = [];
  if (env?.claudeCode) out.push({ id: "claude-code", label: "Claude Code", ready: true, detail: "Found" });
  if (env?.codex) out.push({ id: "codex", label: "Codex", ready: true, detail: "Found" });
  for (const c of clis) {
    if (!c.installed || !c.supported) continue;
    const signedOut = c.login === "notLoggedIn";
    out.push({
      id: c.id,
      label: c.label,
      ready: !signedOut,
      detail: signedOut ? (c.loginCommand ? `Sign in first: ${c.loginCommand}` : "Sign in first") : "Found",
    });
  }
  if (env?.ollama) out.push({ id: "ollama", label: "Ollama", ready: true, detail: "Local models" });
  return out;
}

/// The headline's second half: how many agents are ready.
export function agentsHeadline(found: FoundAgent[]): string {
  const n = found.filter((a) => a.ready).length;
  if (n === 0) return "Add an agent to start.";
  return n === 1 ? "1 agent ready." : `${n} agents ready.`;
}

/// The name of the workspace the first run makes for the person.
export function firstWorkspaceName(displayName: string): string {
  const first = displayName.trim().split(/\s+/)[0] ?? "";
  return first ? `${first}'s workspace` : "My workspace";
}
