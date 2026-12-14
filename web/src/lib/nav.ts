// Cross-surface navigation. Panes deep inside the rail can't reach App's
// selection state, so they ask for a jump with a window event; App owns the
// switch (and remembers the chat per workspace like a sidebar click does).

export const OPEN_CHAT_EVENT = "ligus:open-chat";

export type OpenChatDetail = { sessionId: string; /** a message to scroll to and flash */ messageId?: string };

export function openChat(sessionId: string, messageId?: string) {
  window.dispatchEvent(new CustomEvent<OpenChatDetail>(OPEN_CHAT_EVENT, { detail: { sessionId, messageId } }));
}

/// A long transcript renders only the turns near its view. Its list registers
/// here so a jump to a turn scrolled out of the window can bring it in first.
type TranscriptRevealer = (messageId: string) => boolean;
const revealers = new Set<TranscriptRevealer>();

export function registerTranscriptRevealer(fn: TranscriptRevealer): () => void {
  revealers.add(fn);
  return () => {
    revealers.delete(fn);
  };
}

/// The id of the first turn after `afterId` (or from the start) written by
/// `author`, from the open transcript's whole message list rather than the
/// rendered window.
type TranscriptFinder = (afterId: string | undefined, author: string) => string | null;
const finders = new Set<TranscriptFinder>();

export function registerTranscriptFinder(fn: TranscriptFinder): () => void {
  finders.add(fn);
  return () => {
    finders.delete(fn);
  };
}

/// The next turn by `author` after `afterId` in the open transcript, whether
/// or not it is rendered. Null when no open transcript has one.
export function nextTranscriptTurnBy(afterId: string | undefined, author: string): string | null {
  for (const find of finders) {
    const id = find(afterId, author);
    if (id) return id;
  }
  return null;
}

/// A long chat opens on its latest page of messages. Its transcript registers
/// here so a jump to a message further back can load the pages above until
/// the message is among them. A loader returns null when it has nothing to
/// look through: it isn't the chat `sessionId` names, it already has the
/// message, or no older messages are left (or none are loaded yet).
type TranscriptLoader = (messageId: string, sessionId?: string) => Promise<boolean> | null;
const loaders = new Set<TranscriptLoader>();

export function registerTranscriptLoader(fn: TranscriptLoader): () => void {
  loaders.add(fn);
  return () => {
    loaders.delete(fn);
  };
}

/// Load the open transcript's older pages until `messageId` is loaded.
/// Resolves whether it is; null when there is nothing to load.
export function loadTranscriptUntil(messageId: string, sessionId?: string): Promise<boolean> | null {
  for (const load of loaders) {
    const p = load(messageId, sessionId);
    if (p) return p.catch(() => false);
  }
  return null;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/// Run a jump (`reveal`, which finds its target in the transcript); when it
/// finds nothing because `messageId` is further back than the loaded pages,
/// load them until it is there, and try again once it has rendered.
export async function revealLoadingOlder(messageId: string | null | undefined, reveal: () => boolean, sessionId?: string): Promise<boolean> {
  if (reveal()) return true;
  if (!messageId) return false;
  const loading = loadTranscriptUntil(messageId, sessionId);
  if (!loading || !(await loading)) return false;
  await nextFrame();
  return reveal();
}

// Rows brought into the window by a jump, until the jump scrolls to them.
const revealed = new WeakSet<Element>();

/// The rendered element of a transcript turn, bringing it into the window
/// first when the open transcript has it but hasn't rendered it. Null when no
/// open transcript has the turn.
export function transcriptTurn(messageId: string): HTMLElement | null {
  const sel = `.tt[data-message-id="${CSS.escape(messageId)}"]`;
  const el = document.querySelector<HTMLElement>(sel);
  if (el) return el;
  for (const reveal of revealers) if (reveal(messageId)) break;
  const got = document.querySelector<HTMLElement>(sel);
  if (got) revealed.add(got.closest("[data-vrow]") ?? got);
  return got;
}

/// How a jump scrolls `target` (a turn, or something inside its row) into
/// view: instantly when the turn had to be brought into the window, since
/// that already centred it and a smooth scroll across rows still being
/// measured gets cut short by their corrections; instantly with reduced
/// motion; smoothly otherwise.
export function turnScrollBehavior(target: Element): ScrollBehavior {
  const row = target.closest("[data-vrow]") ?? target;
  if (revealed.has(row)) {
    revealed.delete(row);
    return "auto";
  }
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

/// Scroll a transcript turn into view and flash it, once it has rendered.
/// Retries for a short while because switching chats renders asynchronously;
/// a turn older than the loaded pages has them loaded until it is there.
export function flashMessage(messageId: string, tries = 20, sessionId?: string) {
  const el = transcriptTurn(messageId);
  if (!el) {
    const loading = loadTranscriptUntil(messageId, sessionId);
    if (tries <= 0) return;
    const retry = () => window.setTimeout(() => flashMessage(messageId, tries - 1, sessionId), 60);
    if (loading) void loading.then((found) => found && retry());
    else retry();
    return;
  }
  el.scrollIntoView({ block: "center", behavior: turnScrollBehavior(el) });
  el.classList.remove("ligus-flash");
  void el.offsetWidth;
  el.classList.add("ligus-flash");
}

/// Open the Settings sheet on a tab (e.g. "team-sync") from anywhere; App
/// owns the sheet and closes any modal in front of it.
export const OPEN_SETTINGS_EVENT = "ligus:open-settings";

export function openSettingsTab(tab: string) {
  window.dispatchEvent(new CustomEvent<string>(OPEN_SETTINGS_EVENT, { detail: tab }));
}

/// My devices from anywhere (the palette, People, Set up): open Settings on
/// Profile at My devices, optionally with Add a phone or Add a computer open.
/// `member` is the separate member People thinks is this person on another
/// computer: Add a computer offers to remove it once the computer is added.
/// The devices section reads the request when it mounts and then clears it;
/// one already on screen hears it through DEVICES_REQUEST_EVENT.
export type DevicesRequest = {
  open: "list" | "phone" | "computer";
  member?: { memberId: string; displayName: string };
};

export const DEVICES_REQUEST_EVENT = "ligus:devices-request";

let devicesRequestPending: DevicesRequest | null = null;

export function requestDevices(req: DevicesRequest) {
  devicesRequestPending = req;
  openSettingsTab("account");
  window.dispatchEvent(new CustomEvent<DevicesRequest>(DEVICES_REQUEST_EVENT, { detail: req }));
}

export function pendingDevicesRequest(): DevicesRequest | null {
  return devicesRequestPending;
}

export function clearDevicesRequest() {
  devicesRequestPending = null;
}

export function requestAddPhone() {
  requestDevices({ open: "phone" });
}

/// Open "Admit a box" for the active shared workspace from anywhere (e.g. the
/// add-a-phone check when no box is reachable); App owns the dialog.
export const ADMIT_BOX_EVENT = "ligus:admit-box";

export function openAdmitBox() {
  window.dispatchEvent(new CustomEvent(ADMIT_BOX_EVENT));
}

/// Open a guided setup flow (⌘K "Add an agent", `/setup agent`, an empty
/// pane's action); App owns the wizard.
export const OPEN_SETUP_EVENT = "ligus:open-setup";

/// Inputs the next wizard of a flow starts with (a server found on this
/// device), taken once by the wizard. Never a secret.
let setupPrefill: { flow: string; inputs: Record<string, string> } | null = null;

export function openSetup(flow: string, inputs?: Record<string, string>) {
  setupPrefill = inputs ? { flow, inputs } : null;
  window.dispatchEvent(new CustomEvent<string>(OPEN_SETUP_EVENT, { detail: flow }));
}

/// The inputs `openSetup` left for `flow`, once.
export function takeSetupPrefill(flow: string): Record<string, string> {
  const p = setupPrefill;
  setupPrefill = null;
  return p && p.flow === flow ? p.inputs : {};
}

/// Open the Archived proposals view (Review ⋯, ⌘K) from anywhere; App owns it.
export const OPEN_ARCHIVED_PROPOSALS_EVENT = "ligus:open-archived-proposals";

export function openArchivedProposals() {
  window.dispatchEvent(new CustomEvent(OPEN_ARCHIVED_PROPOSALS_EVENT));
}

/// Open Settings on Sandbox with one agent picked (the agent row's
/// "Sandbox…"). The section reads the request when it mounts and clears it;
/// one already on screen hears it through SANDBOX_AGENT_EVENT.
export const SANDBOX_AGENT_EVENT = "ligus:sandbox-agent";

let sandboxAgentPending: string | null = null;

export function openSandboxForAgent(agentId: string) {
  sandboxAgentPending = agentId;
  openSettingsTab("sandbox");
  window.dispatchEvent(new CustomEvent<string>(SANDBOX_AGENT_EVENT, { detail: agentId }));
}

export function takeSandboxAgentRequest(): string | null {
  const a = sandboxAgentPending;
  sandboxAgentPending = null;
  return a;
}
