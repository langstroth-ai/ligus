import { errMsg, toast } from "@/components/Toast";

/// What to say when a passkey step ends without a passkey.
///
/// The person closing the system dialog (Windows Hello, Touch ID), pressing
/// Cancel on the confirmation sheet, or letting it time out is a normal
/// choice, not an error: the screen says so calmly and leaves every button
/// usable. Nothing here changes what a passkey protects; it only words the
/// outcome.

/// The first run's Security row, and anywhere a new passkey wasn't made.
export const PASSKEY_NOT_CREATED = "Passkey not created. You can try again or skip; it's optional.";

/// Settings: a new passkey that wasn't made (there's nothing to skip there).
export const PASSKEY_NOT_ADDED = "Passkey not created. You can try again.";

/// A confirmation (a change that needs the passkey) that didn't happen.
export const PASSKEY_NOT_CONFIRMED = "Passkey not confirmed. Nothing changed; you can try again.";

// "cancelled" (the sheet's Cancel, a dismissed system dialog), a timeout,
// the WebAuthn NotAllowedError and its text, and the Windows codes for a
// cancelled Hello prompt (ERROR_CANCELLED, NTE_USER_CANCELLED).
const DISMISSED = [
  /\bcancel(?:l)?ed\b/i,
  /\btimed out\b/i,
  /\btimeout\b/i,
  /NotAllowedError/,
  /not allowed/i,
  /0x800704C7/i,
  /0x80090036/i,
  /NTE_USER_CANCELLED/,
];

function text(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`;
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && "name" in e) return `${String((e as { name: unknown }).name)}: ${String((e as { message?: unknown }).message ?? "")}`;
  return String(e);
}

/// Whether a passkey step ended because the person didn't go through with it
/// (closed the dialog, cancelled, let it time out), not because of a fault.
export function isPasskeyDismissal(e: unknown): boolean {
  const t = text(e);
  return DISMISSED.some((r) => r.test(t));
}

/// A passkey step's failure as a toast: a calm note (`note`) when the person
/// didn't go through with it, the error itself otherwise.
export function toastPasskeyError(e: unknown, note: string = PASSKEY_NOT_CONFIRMED): void {
  if (isPasskeyDismissal(e)) toast.info(note);
  else toast.error(errMsg(e));
}

/// A message a passkey step left on screen, with a dismissal worded calmly.
export function passkeyMessage(message: string, note: string = PASSKEY_NOT_CONFIRMED): { text: string; calm: boolean } {
  return isPasskeyDismissal(message) ? { text: note, calm: true } : { text: message, calm: false };
}
