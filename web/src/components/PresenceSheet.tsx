import { useEffect, useState, type MouseEvent } from "react";
import { Button, Modal } from "@/components/ui";
import {
  onPresenceDone,
  onPresenceRequested,
  presenceCancel,
  presenceConfirmLocal,
  presenceUseBrowser,
  presenceUseRecovery,
  type PresencePromptDto,
} from "@/lib/ipc";
import { isTrustedClick } from "@/lib/trustedClick";

/// "Confirm with passkey": shown while the WebAuthn ceremony for one event
/// runs, in the system passkey dialog (macOS, Windows) or the system
/// browser. It names exactly what is being authorized (the event kind and a
/// summary) and the first characters of the digest the passkey signs, so the
/// person can match it with the browser page. With the system dialog, the
/// person can switch to the browser (a security key or device the dialog
/// doesn't offer, or after closing it). A person
/// who lost every passkey confirms with their recovery key's 24 words instead
/// (signed on this device; the words are never stored).
///
/// Security off (local mode, `op: "confirm"`): no passkey exists, so the
/// change is confirmed with a click here instead. Only a real click counts
/// (`isTrusted`), never a scripted one.
export function PresenceSheet() {
  const [prompt, setPrompt] = useState<PresencePromptDto | null>(null);
  const [recovery, setRecovery] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const done = () => {
      setPrompt(null);
      setRecovery(null);
      setError(null);
    };
    const subs = [onPresenceRequested(setPrompt), onPresenceDone(done)];
    return () => {
      subs.forEach((p) => void p.then((un) => un()).catch(() => {}));
    };
  }, []);
  if (!prompt) return null;
  const cancel = () => {
    void presenceCancel().catch(() => {});
    setPrompt(null);
    setRecovery(null);
    setError(null);
  };
  const useBrowser = () => {
    void presenceUseBrowser().catch((e) => setError(String(e)));
  };
  if (prompt.op === "confirm") return <LocalConfirm prompt={prompt} onCancel={cancel} />;
  const via = prompt.via ?? "browser";
  const useRecovery = () => {
    const words = (recovery ?? "").trim();
    setRecovery("");
    presenceUseRecovery(words, prompt.digestShort).catch((e) => setError(String(e)));
  };
  return (
    // Above every other modal (Settings and its confirm dialogs, z-[990]):
    // a passkey is asked for from inside them, and the sheet that says what
    // it confirms must never open hidden behind the screen that asked.
    <Modal
      onClose={cancel}
      overlayClassName="z-[995] flex items-center justify-center p-4"
      overlayStyle={{ background: "color-mix(in srgb, var(--ligus-ink) 45%, transparent)" }}
      panelClassName="w-[420px] max-w-full rounded-2xl border p-5 space-y-3 shadow-2xl"
      panelStyle={{ borderColor: "var(--ligus-line)", background: "var(--ligus-panel)", color: "var(--ligus-ink)" }}
    >
      <div role="dialog" aria-label="Confirm with passkey" className="space-y-3">
        <h2 className="ligus-title">{prompt.op === "create" ? "Create a passkey" : "Confirm with passkey"}</h2>
        <p className="text-sm">{prompt.summary}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-ink-soft">
          <dt>Event</dt>
          <dd>
            <code>{prompt.kind}</code>
          </dd>
          <dt>Digest</dt>
          <dd>
            <code data-testid="presence-digest">{prompt.digestShort}</code>
          </dd>
        </dl>
        {via === "browser" && (
          <p className="text-xs text-ink-soft">
            Your browser opened ligus.ai to ask for your passkey. Check the digest there matches, then use Touch ID,
            Windows Hello, your phone or a security key.
          </p>
        )}
        {via === "native" && (
          <p className="text-xs text-ink-soft" data-testid="presence-native">
            Confirm with your passkey in the system dialog: Touch ID, Windows Hello, your phone or a security key.
          </p>
        )}
        {via === "dismissed" && (
          <p className="text-xs text-ink-soft" data-testid="presence-native">
            The system passkey dialog closed or couldn't open. Continue in your browser
            {prompt.op === "get" ? ", use your recovery key," : ""} or cancel.
          </p>
        )}
        {via !== "browser" && <Button onClick={useBrowser}>Use the browser instead</Button>}
        {prompt.op === "get" && recovery !== null && (
          <div className="space-y-2">
            <textarea
              aria-label="Recovery key words"
              className="w-full rounded border p-2 text-xs"
              rows={3}
              autoComplete="off"
              spellCheck={false}
              value={recovery}
              onChange={(e) => setRecovery(e.target.value)}
            />
            <Button onClick={useRecovery}>Confirm with recovery key</Button>
          </div>
        )}
        {error && <p className="text-xs text-red-600">{error}</p>}
        <div className="flex justify-between">
          {prompt.op === "get" && recovery === null ? (
            <Button onClick={() => setRecovery("")}>Use recovery key</Button>
          ) : (
            <span />
          )}
          <Button onClick={cancel}>Cancel</Button>
        </div>
      </div>
    </Modal>
  );
}

/// The local-mode confirmation: what the change is, its short digest, and a
/// Confirm button that answers only this request (the digest must match).
function LocalConfirm({ prompt, onCancel }: { prompt: PresencePromptDto; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const confirm = (e: MouseEvent<HTMLButtonElement>) => {
    // A synthetic click (injected markup, a script) never confirms.
    if (!isTrustedClick(e)) return;
    setBusy(true);
    presenceConfirmLocal(prompt.digestShort)
      .catch((err) => setError(String(err)))
      .finally(() => setBusy(false));
  };
  return (
    <Modal
      onClose={onCancel}
      overlayClassName="z-[995] flex items-center justify-center p-4"
      overlayStyle={{ background: "color-mix(in srgb, var(--ligus-ink) 45%, transparent)" }}
      panelClassName="w-[420px] max-w-full rounded-2xl border p-5 space-y-3 shadow-2xl"
      panelStyle={{ borderColor: "var(--ligus-line)", background: "var(--ligus-panel)", color: "var(--ligus-ink)" }}
    >
      <div role="dialog" aria-label="Confirm" className="space-y-3">
        <h2 className="ligus-title">Confirm</h2>
        <p className="text-sm">{prompt.summary}</p>
        <p className="text-xs text-ink-soft">Security is off in this workspace, so a click confirms this instead of a passkey.</p>
        <p className="text-xs text-ink-soft">
          <code data-testid="presence-digest">{prompt.digestShort}</code>
        </p>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="primary" onClick={confirm} disabled={busy} data-testid="presence-confirm-local">
            Confirm
          </Button>
        </div>
      </div>
    </Modal>
  );
}
