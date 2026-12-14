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

/// The first run's Security row, when the passkey was made but the recovery
/// key wasn't (the passkey stays; the retry makes only the recovery key).
export const RECOVERY_KEY_NOT_CREATED = "Your passkey is ready; the recovery key wasn't created. You can try again or skip; it's optional.";

/// Settings: a new passkey that wasn't made (there's nothing to skip there).
export const PASSKEY_NOT_ADDED = "Passkey not created. You can try again.";

/// A confirmation (a change that needs the passkey) that didn't happen.
export const PASSKEY_NOT_CONFIRMED = "Passkey not confirmed. Nothing changed; you can try again.";

// Only an error that IS a dismissal counts, never one that merely contains
// the word: "The key rotated, but the setting wasn't recorded: ...cancelled"
// describes a change that happened, and "operation timed out" from the relay
// is a fault. A dismissal is the ceremony's own outcome ("cancelled", the
// sheet's Cancel or a closed system dialog; "timed out waiting for the
// passkey"), optionally behind the prefixes the confirmation path adds
// ("unauthorized: passkey confirmation: "), the WebAuthn NotAllowedError, or
// the Windows codes for a cancelled Hello prompt (ERROR_CANCELLED,
// NTE_USER_CANCELLED).
const WRAPPERS = /^(?:unauthorized: )?(?:passkey confirmation: )?/i;
const DISMISSED = [/^cancel(?:l)?ed\.?$/i, /^timed out waiting for the passkey\.?$/i, /^Windows passkey error 0x(?:800704C7|80090036)$/i, /^NTE_USER_CANCELLED$/];

function parts(e: unknown): { name: string; message: string } {
  if (e instanceof Error) return { name: e.name, message: e.message };
  if (typeof e === "string") return { name: "", message: e };
  if (e && typeof e === "object" && "name" in e) return { name: String((e as { name: unknown }).name), message: String((e as { message?: unknown }).message ?? "") };
  return { name: "", message: String(e) };
}

/// Whether a passkey step ended because the person didn't go through with it
/// (closed the dialog, cancelled, let it time out), not because of a fault.
export function isPasskeyDismissal(e: unknown): boolean {
  const { name, message } = parts(e);
  if (name === "NotAllowedError" || /^NotAllowedError\b/.test(message)) return true;
  const m = message.trim().replace(WRAPPERS, "");
  return DISMISSED.some((r) => r.test(m));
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
