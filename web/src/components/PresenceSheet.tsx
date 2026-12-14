import { useEffect, useState } from "react";
import { Button, LinkButton, Modal } from "@/components/ui";
import {
  onPresenceDone,
  onPresenceRequested,
  presenceCancel,
  presenceUseBrowser,
  presenceUseRecovery,
  type PresencePromptDto,
} from "@/lib/ipc";
import { PASSKEY_NEEDED, startPasskeySetup, usePasskeySetup } from "@/lib/passkeySetup";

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
/// An account with no passkey yet gets, instead, what a passkey is and
/// **Set up passkey**: it stops this request (the action that asked fails)
/// and runs the passkey and recovery-key setup, which then asks the person
/// to do the action again. While that setup runs, the request is its own
/// registration, which an account with only a recovery key confirms with
/// that key: the sheet leads with it instead.
export function PresenceSheet() {
  const [prompt, setPrompt] = useState<PresencePromptDto | null>(null);
  const [recovery, setRecovery] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settingUp = usePasskeySetup().step !== "closed";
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
  const via = prompt.via ?? "browser";
  const useRecovery = () => {
    const words = (recovery ?? "").trim();
    setRecovery("");
    presenceUseRecovery(words, prompt.digestShort).catch((e) => setError(String(e)));
  };
  const setUp = () => {
    // Start first, so the setup waits for this request to end.
    void startPasskeySetup({ stopped: prompt.summary });
    cancel();
  };
  if (prompt.op === "get" && prompt.hasPasskey === false)
    return (
      <Modal
        onClose={cancel}
        overlayClassName="z-[995] flex items-center justify-center p-4"
        overlayStyle={{ background: "color-mix(in srgb, var(--ligus-ink) 45%, transparent)" }}
        panelClassName="w-[420px] max-w-full rounded-2xl border p-5 space-y-3 shadow-2xl"
        panelStyle={{ borderColor: "var(--ligus-line)", background: "var(--ligus-panel)", color: "var(--ligus-ink)" }}
      >
        <div role="dialog" aria-label="This needs a passkey" className="space-y-3" data-testid="presence-no-passkey">
          <h2 className="ligus-title">{prompt.summary}</h2>
          {settingUp ? (
            <p className="text-sm">Confirm the new passkey with your recovery key's 24 words.</p>
          ) : (
            <p className="text-sm">{PASSKEY_NEEDED}</p>
          )}
          {(recovery !== null || settingUp) && (
            <div className="space-y-2">
              <textarea
                aria-label="Recovery key words"
                className="w-full rounded border p-2 text-xs"
                rows={3}
                autoComplete="off"
                spellCheck={false}
                value={recovery ?? ""}
                onChange={(e) => setRecovery(e.target.value)}
              />
              <Button onClick={useRecovery}>Confirm with recovery key</Button>
            </div>
          )}
          {error && <p className="text-xs text-red-600">{error}</p>}
          <div className="flex items-center justify-between gap-2">
            {recovery === null && !settingUp ? (
              <LinkButton tone="ink" onClick={() => setRecovery("")}>
                Use recovery key
              </LinkButton>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button onClick={cancel}>Cancel</Button>
              {!settingUp && (
                <Button variant="primary" size="md" onClick={setUp}>
                  Set up passkey
                </Button>
              )}
            </div>
          </div>
        </div>
      </Modal>
    );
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
