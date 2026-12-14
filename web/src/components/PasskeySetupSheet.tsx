import { Button, Modal } from "@/components/ui";
import {
  PASSKEY_NEEDED,
  closePasskeySetup,
  finishPasskeySetup,
  retryPasskeySetup,
  startPasskeySetup,
  usePasskeySetup,
} from "@/lib/passkeySetup";

/// Where an action is refused for want of a passkey: the one explanation,
/// and **Set up passkey**, which runs the setup in place and then `onReady`
/// (check again, or try the action again).
export function PasskeyNeeded({ onReady, className = "" }: { onReady?: () => void; className?: string }) {
  const s = usePasskeySetup();
  return (
    <div className={`space-y-2 ${className}`} data-testid="passkey-needed">
      <p className="text-xs text-ink-soft">{PASSKEY_NEEDED}</p>
      <Button variant="primary" size="md" disabled={s.step !== "closed"} onClick={() => void startPasskeySetup({ then: onReady })}>
        Set up passkey
      </Button>
    </div>
  );
}

/// The passkey setup started from a passkey request or a refusal: a passkey,
/// then a recovery key, the same as the first run and Settings → Passkeys &
/// keys. Mounted once, beside the passkey sheet.
export function PasskeySetupSheet() {
  const s = usePasskeySetup();
  if (s.step === "closed") return null;
  return (
    // Above Settings and its dialogs (z-[990]), under the passkey sheet
    // (z-[995]) the setup itself opens.
    <Modal
      onClose={closePasskeySetup}
      overlayClassName="z-[993] flex items-center justify-center p-4"
      overlayStyle={{ background: "color-mix(in srgb, var(--ligus-ink) 45%, transparent)" }}
      panelClassName="w-[420px] max-w-full rounded-2xl border p-5 space-y-3 shadow-2xl"
      panelStyle={{ borderColor: "var(--ligus-line)", background: "var(--ligus-panel)", color: "var(--ligus-ink)" }}
    >
      <div role="dialog" aria-label="Set up passkey" className="space-y-3" data-testid="passkey-setup">
        <h2 className="ligus-title">Set up passkey</h2>
        {s.step === "working" && (
          <p className="text-sm" aria-live="polite">
            {s.doing === "passkey"
              ? "Follow your computer's passkey dialog. When it's done, Ligus makes your recovery key."
              : "Passkey ready. Now your recovery key: confirm once more with the passkey you just made."}
          </p>
        )}
        {s.step === "words" && (
          <>
            <p className="text-sm">
              Passkey ready. Write down your recovery key and keep it somewhere safe: it stands in for a lost passkey,
              and it is shown once.
            </p>
            <code className="block whitespace-pre-wrap rounded-lg border p-2 text-xs" style={{ borderColor: "var(--ligus-line)" }} data-testid="passkey-setup-words">
              {s.words}
            </code>
            <div className="flex justify-end">
              <Button variant="primary" size="md" onClick={finishPasskeySetup}>
                I wrote them down
              </Button>
            </div>
          </>
        )}
        {s.step === "done" && (
          <>
            <p className="text-sm" aria-live="polite" data-testid="passkey-setup-again">
              Passkey ready. Now do what you were doing again: {s.again}.
            </p>
            <div className="flex justify-end">
              <Button variant="primary" size="md" onClick={closePasskeySetup}>
                OK
              </Button>
            </div>
          </>
        )}
        {s.step === "failed" && (
          <>
            <p className="text-sm" role="alert">
              The passkey wasn't set up: {s.error}
            </p>
            <p className="text-xs text-ink-soft">{PASSKEY_NEEDED}</p>
            <div className="flex justify-end gap-2">
              <Button onClick={closePasskeySetup}>Close</Button>
              <Button variant="primary" size="md" onClick={retryPasskeySetup}>
                Try again
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
