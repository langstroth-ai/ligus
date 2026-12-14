import { openSettingsTab } from "@/lib/nav";
import { useEffect, useState, type ReactNode } from "react";
import {
  setDisplayName,
  setAvatar,
  myProfile,
  setGitEmail,
  setDefaultRuntime,
  updateConnectionSettings,
  getConnectionSettings,
  detectEnvironment,
  detectCliRuntimes,
  setFirstRunPath,
  firstRunWorkspace,
  passkeyRegister,
  recoveryKeyCreate,
  securityStatus,
  pickWorkspaceFolder,
  setWorkspaceRoot,
  type EnvDetectDto,
  type DetectedCliDto,
  type ClaudePermissionMode,
  type SetupOutcome,
} from "@/lib/ipc";
import { LigusBrandIcon } from "@/components/LigusBrand";
import { Avatar } from "@/components/Avatar";
import { InfoTip } from "@/components/ui";
import { LinkThisDevice } from "@/components/LinkThisDevice";
import { AddAgentSheet } from "@/components/setup/AddAgentSheet";
import { fileToAvatarDataUrl } from "@/lib/avatar";
import { PASSKEY_NOT_CREATED, RECOVERY_KEY_NOT_CREATED, isPasskeyDismissal } from "@/lib/passkeyNote";
import { agentsHeadline, canStart, firstWorkspaceName, foundAgents, secureFrom, type SecureState } from "@/lib/firstRun";

// backgroundColor (not the `background` shorthand) so the global `select`
// rule's chevron background-image survives.
const inputStyle = { borderColor: "var(--ligus-line)", backgroundColor: "var(--ligus-panel)" };
const field = "w-full rounded-xl border px-3 py-2 text-sm outline-none";
const soft = { color: "var(--ligus-ink-soft)" };
const quiet = "text-xs text-ink-soft hover:text-ink disabled:opacity-30";
const outline = "shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-40";

/// The first run: one screen (`lib/firstRun`). A headline that says what
/// was found, then a row each for You, Agents, Code folder, Security and
/// Phone, then Start. Everything but a name is optional; Security says what
/// stays locked without it. "Already use Ligus on another device?" links this
/// device instead (`LinkThisDevice`): no name, no workspace.
///
/// The person's first workspace is made the first time something needs it
/// (adding the agent, choosing a folder, Security, or Start); a first run
/// started again reuses the one it made.
export function Onboarding({ onComplete }: { onComplete: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [env, setEnv] = useState<EnvDetectDto | null>(null);
  const [clis, setClis] = useState<DetectedCliDto[]>([]);

  // Linking this device to an account that exists replaces the screen.
  const [linking, setLinking] = useState(false);
  // A linked device can't make the person's passkey: when the account has
  // none yet, the first run says where to add it before it ends.
  const [linkedWithoutPasskey, setLinkedWithoutPasskey] = useState(false);

  // You
  const [name, setName] = useState("");
  const [picture, setPicture] = useState<string | null>(null);
  const [safetyCode, setSafetyCode] = useState<string | null>(null);
  const [workspaceMade, setWorkspaceMade] = useState(false);

  // Agents
  const [agentOpen, setAgentOpen] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [letEdit, setLetEdit] = useState(true); // Accept edits by default

  // Code folder
  const [folder, setFolder] = useState<string | null>(null);

  // Security: the passkey, then the recovery key's words (shown once).
  const [secure, setSecure] = useState<SecureState>("none");
  const [words, setWords] = useState<string | null>(null);
  // A passkey step that ended without one (the system dialog closed, Cancel,
  // a timeout, an error): one calm line, never a stuck screen.
  const [secureNote, setSecureNote] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const d = await detectEnvironment();
        setEnv(d);
        if (d.gitName) setName((n) => n || d.gitName!);
      } catch {
        /* detection is best-effort */
      }
      try {
        // Installed and signed-in state only (no probe): nothing is run.
        setClis(await detectCliRuntimes(false));
      } catch {
        /* best-effort */
      }
      try {
        // The account key and this device's certificate were made silently
        // on first launch; show the safety code that fingerprints them.
        setSafetyCode((await myProfile()).safetyCode);
      } catch {
        /* ignore */
      }
    })();
  }, []);

  const found = foundAgents(env, clis);

  async function run(f: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await f();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function pickPicture(file: File | undefined) {
    if (!file) return;
    try {
      setPicture(await fileToAvatarDataUrl(file));
    } catch (e) {
      setError(String(e));
    }
  }

  /// Save who the person is, and make their first workspace the first time
  /// something needs it. Records the first run's answer (the invite guard
  /// reads it) and picks up a Security row a first run started again made.
  async function ensureWorkspace() {
    await setDisplayName(name.trim());
    if (picture) await setAvatar(picture);
    if (workspaceMade) return;
    await setFirstRunPath("first");
    if (env?.gitEmail) await setGitEmail(env.gitEmail);
    await firstRunWorkspace(firstWorkspaceName(name));
    setWorkspaceMade(true);
    try {
      const s = secureFrom((await securityStatus()).passkeys);
      // A row skipped (local only) still picks up a passkey made before.
      setSecure((cur) => (cur === "none" || (cur === "skipped" && s !== "none") ? s : cur));
    } catch {
      /* the Security row still works from the start */
    }
  }

  const needName = () => {
    if (name.trim()) return false;
    setError("Add your name first.");
    return true;
  };

  const openAgent = () => {
    if (needName()) return;
    void run(async () => {
      await ensureWorkspace();
      setAgentOpen(true);
    });
  };

  /// An agent that runs on this device also answers untagged messages here
  /// (its runtime becomes this device's default).
  const agentAdded = (outcome: SetupOutcome, inputs: Record<string, string>) =>
    run(async () => {
      const runtimeId = outcome.results.runtimeId;
      if (runtimeId && inputs["runs-on"] === "here") await setDefaultRuntime(runtimeId);
      setAdded(inputs.name ? `@${inputs.name}` : "Your agent");
      setAgentOpen(false);
    });

  const chooseFolder = () => {
    if (needName()) return;
    void run(async () => {
      await ensureWorkspace();
      const path = await pickWorkspaceFolder();
      if (!path) return;
      // Binds the folder to the active workspace (the one just made), on
      // this device only.
      await setWorkspaceRoot(path);
      setFolder(path);
    });
  };

  /// Security's one button: the passkey, then the recovery key (each is one
  /// confirmation in the system's passkey dialog). A failure keeps what was
  /// made; the retry makes only what's missing. A ceremony the person didn't
  /// go through with (the dialog closed, Cancel, a timeout) is one calm line
  /// saying which part wasn't made; any other failure shows as the error it
  /// is. Either way every button works again: Set up (or Create a recovery
  /// key) retries, Start goes on without it.
  const secureNow = () => {
    if (needName()) return;
    setSecureNote(null);
    void run(async () => {
      await ensureWorkspace();
      if (secure === "none") {
        try {
          await passkeyRegister("Passkey");
        } catch (e) {
          if (!isPasskeyDismissal(e)) throw e;
          setSecureNote(PASSKEY_NOT_CREATED);
          return;
        }
        setSecure("passkey");
      }
      try {
        setWords(await recoveryKeyCreate());
      } catch (e) {
        if (!isPasskeyDismissal(e)) throw e;
        setSecureNote(RECOVERY_KEY_NOT_CREATED);
        return;
      }
      setSecure("words");
    });
  };

  /// Linked as one of the person's devices: the workspace and profile are
  /// theirs already, so the first run ends here, after a note only if the
  /// account has no passkey yet.
  const linked = async () => {
    let passkey = true;
    try {
      passkey = (await securityStatus()).passkeys.some((p) => !p.recovery);
    } catch {
      /* the status isn't there yet: nothing to ask */
    }
    if (passkey) await onComplete();
    else setLinkedWithoutPasskey(true);
  };

  const startLinking = () =>
    run(async () => {
      await setFirstRunPath("link");
      setLinking(true);
    });

  /// Start: save the name and the edit switch, then into Ligus. `thenSetUp`
  /// opens Settings → Setup (a phone, a box, other devices) after.
  const start = (thenSetUp = false) =>
    run(async () => {
      await ensureWorkspace();
      const c = await getConnectionSettings();
      const permissionMode: ClaudePermissionMode = letEdit ? "runCommands" : "default";
      await updateConnectionSettings({
        relayUrl: c.relayUrl,
        room: c.room,
        workspaceKey: null,
        apiKey: null,
        relayAccessToken: null,
        permissionMode,
      });
      await onComplete();
      if (thenSetUp) openSettingsTab("setup");
    });

  const primary = (label: string, onClick: () => void, disabled = false) => (
    <button
      onClick={onClick}
      disabled={disabled || busy}
      className="rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-40"
      style={{ background: "var(--ligus-accent-fill)", color: "var(--ligus-on-accent)" }}
    >
      {busy ? "…" : label}
    </button>
  );

  if (linking)
    return (
      <Frame>
        <div className="mx-auto w-full max-w-md">
          <div className="mb-6 flex items-center gap-3">
            <LigusBrandIcon size={32} />
            <h1 className="ligus-display">Link this device</h1>
          </div>
          {!linkedWithoutPasskey ? (
            <LinkThisDevice onBack={() => setLinking(false)} onLinked={linked} />
          ) : (
            <div className="space-y-3" data-testid="first-run-linked-secure">
              <div className="text-sm font-medium">One thing left: a passkey</div>
              <p className="text-xs" style={soft}>
                Your account has no passkey yet, so changes to who's in a workspace wait for one. Add it on your first device
                (Settings → Passkeys & keys); this computer uses it from then on.
              </p>
              {primary("Done", () => void run(async () => onComplete()))}
            </div>
          )}
        </div>
      </Frame>
    );

  return (
    <Frame>
      <div className="mx-auto w-full max-w-2xl" data-testid="first-run">
        <div className="mb-8 flex items-center gap-3">
          <LigusBrandIcon size={32} />
          <h1 className="ligus-display" data-testid="first-run-headline">
            Welcome to Ligus. <span style={soft}>{added ? `${added} is ready.` : agentsHeadline(found)}</span>
          </h1>
        </div>

        <Row label="You">
          <div className="flex items-center gap-3">
            <label className="relative cursor-pointer" data-tip="Add a picture (optional)">
              <Avatar name={name || "You"} url={picture} kind="human" size={40} />
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  void pickPicture(f);
                }}
              />
            </label>
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" className={field} style={inputStyle} />
            <InfoTip
              label="your account on this device"
              help="onboarding.account"
              text={`Shown to people you work with; change it any time. Ligus made an account key on this device; no provider signs you in. Your safety code, which people can compare with the code they see for you: ${safetyCode ?? "…"}`}
            />
          </div>
        </Row>

        <Row label="Agents">
          <div className="space-y-2.5" data-testid="first-run-agents">
            {found.map((a) => (
              <div key={a.id} className="flex items-center gap-2 text-sm">
                <span aria-hidden style={{ color: a.ready ? "var(--ligus-accent-cool)" : "var(--ligus-ink-soft)" }}>
                  {a.ready ? "✓" : "○"}
                </span>
                <span className="font-medium">{a.label}</span>
                <span className="text-xs" style={soft}>
                  {a.detail}
                </span>
              </div>
            ))}
            {added ? (
              <div className="flex items-center gap-2 text-sm" data-testid="first-run-agent-added">
                <span aria-hidden style={{ color: "var(--ligus-accent-cool)" }}>
                  ✓
                </span>
                <span>{added} added to your workspace</span>
              </div>
            ) : agentOpen ? (
              <div className="rounded-xl border p-4" style={{ borderColor: "var(--ligus-line)" }} data-testid="first-run-agent">
                <AddAgentSheet inline onClose={() => setAgentOpen(false)} onDone={(o, i) => void agentAdded(o, i)} />
                <button className={"mt-2 " + quiet} onClick={() => setAgentOpen(false)}>
                  Not now
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm" style={soft}>
                  {found.length ? "Make one of these your first agent." : "Pick a model or a coding CLI for your first agent."}
                </span>
                <button className={outline} style={{ borderColor: "var(--ligus-line)" }} disabled={busy} onClick={openAgent}>
                  Add an agent
                </button>
              </div>
            )}
            <label className="flex items-center gap-2 pt-1 text-sm">
              <input type="checkbox" checked={letEdit} onChange={(e) => setLetEdit(e.target.checked)} />
              Let agents edit files and run commands
              <InfoTip
                help="onboarding.edit-files"
                label="About editing files"
                text={
                  letEdit
                    ? "Agents can create and change files and run commands like cargo or npm (recommended for coding). Web access stays gated. Change it in Settings → Permissions."
                    : "Read-only: agents can't write files. You can change this later."
                }
              />
            </label>
          </div>
        </Row>

        <Row label="Code folder">
          <div className="flex items-center justify-between gap-3" data-testid="first-run-folder">
            <span className="min-w-0 truncate text-sm" style={folder ? undefined : soft} data-tip={folder ?? undefined}>
              {folder ?? "The folder agents work in. Stays on this device."}
            </span>
            <button className={outline} style={{ borderColor: "var(--ligus-line)" }} disabled={busy} onClick={chooseFolder}>
              {folder ? "Change…" : "Choose…"}
            </button>
          </div>
        </Row>

        <Row label="Security">
          <div className="space-y-3" data-testid="first-run-secure">
            {secure === "done" ? (
              <div className="flex items-center gap-2 text-sm">
                <span aria-hidden style={{ color: "var(--ligus-accent-cool)" }}>
                  ✓
                </span>
                Passkey and recovery key ready
              </div>
            ) : secure === "words" && words ? (
              <>
                <p className="text-xs" style={soft}>
                  Write down your recovery key and keep it somewhere safe. It is shown once.
                </p>
                <code className="block whitespace-pre-wrap rounded-lg border p-2 text-xs" style={inputStyle} data-testid="first-run-recovery-words">
                  {words}
                </code>
                <div className="flex justify-end">
                  <button className={outline} style={{ borderColor: "var(--ligus-line)" }} onClick={() => setSecure("done")}>
                    I wrote them down
                  </button>
                </div>
              </>
            ) : secure === "skipped" ? (
              <div className="flex items-center justify-between gap-3" data-testid="first-run-secure-skipped">
                <div className="min-w-0">
                  <div className="text-sm">Off (local only)</div>
                  <div className="text-xs" style={soft}>
                    You can turn it on later in Settings. You'll need it before you invite people or add another computer, a phone or a box.
                  </div>
                </div>
                <button className={outline} style={{ borderColor: "var(--ligus-line)" }} disabled={busy} onClick={() => setSecure("none")}>
                  Set up
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-sm">
                    {secure === "passkey" ? "Passkey ready. Now the recovery key." : "Passkey and recovery key"}
                    <InfoTip
                      label="passkeys and the recovery key"
                      help="security.passkeys"
                      text="Your passkey confirms changes to who's in a workspace and what agents may do. Ligus never sends it anywhere. The recovery key is 24 words that stand in for a lost passkey: without it, someone who loses every passkey can't make those changes again."
                    />
                  </div>
                  <div className="text-xs" style={soft}>
                    {secure === "passkey"
                      ? "Needed before you invite people. Or later, in Settings → Passkeys & keys."
                      : "You can turn it on later in Settings. You'll need it before you invite people or add another computer, a phone or a box."}
                  </div>
                  {secureNote && (
                    <div className="mt-1 text-xs" style={soft} role="status" data-testid="first-run-passkey-note">
                      {secureNote}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <button className={outline} style={{ borderColor: "var(--ligus-line)" }} disabled={busy} onClick={secureNow}>
                    {secure === "passkey" ? "Create a recovery key" : "Set up"}
                  </button>
                  {secure === "none" && (
                    <button className={"whitespace-nowrap " + quiet} disabled={busy} onClick={() => setSecure("skipped")} data-testid="first-run-secure-skip">
                      Skip — use Ligus locally without a passkey
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </Row>

        <Row label="Phone">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm" style={soft}>
              Use Ligus on your phone, a home box or your other computers.
            </span>
            <button className={"shrink-0 whitespace-nowrap " + quiet} disabled={busy || !canStart(name, secure)} onClick={() => void start(true)} data-testid="first-run-set-up">
              Set up after Start
            </button>
          </div>
        </Row>

        {error && (
          <p className="mt-4 text-xs" style={{ color: "var(--ligus-warm-ink)" }}>
            {error}
          </p>
        )}

        <div className="mt-8 flex items-center justify-between gap-4 border-t pt-6" style={{ borderColor: "var(--ligus-line)" }}>
          <span>
            {!workspaceMade && (
              <button className={quiet} disabled={busy} onClick={() => void startLinking()}>
                Already use Ligus on another device? Link this one instead.
              </button>
            )}
          </span>
          {primary("Start", () => void start(), !canStart(name, secure))}
        </div>
      </div>
    </Frame>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto px-6 py-16" style={{ background: "var(--ligus-canvas)" }}>
      {children}
    </div>
  );
}

/// One section: its label on the left, the content on the right, a hairline
/// above.
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="grid grid-cols-[120px_1fr] gap-6 border-t py-5" style={{ borderColor: "var(--ligus-line)" }}>
      <div className="pt-1 text-sm" style={soft}>
        {label}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
