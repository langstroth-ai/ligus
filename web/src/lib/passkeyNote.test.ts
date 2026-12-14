import { describe, it, expect, vi } from "vitest";

const { toast } = vi.hoisted(() => ({ toast: { info: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/Toast", () => ({
  toast,
  errMsg: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

import { isPasskeyDismissal, passkeyMessage, toastPasskeyError, PASSKEY_NOT_CONFIRMED, PASSKEY_NOT_ADDED } from "./passkeyNote";

describe("a passkey step that ended without a passkey", () => {
  it("knows the person closed, cancelled or let it time out", () => {
    for (const e of [
      "cancelled",
      "unauthorized: passkey confirmation: cancelled",
      "timed out waiting for the passkey",
      Object.assign(new Error("The operation either timed out or was not allowed."), { name: "NotAllowedError" }),
      { name: "NotAllowedError", message: "" },
      "Windows passkey error 0x800704C7",
      "Windows passkey error 0x80090036",
    ])
      expect(isPasskeyDismissal(e), String(e)).toBe(true);
  });

  it("keeps a real failure an error", () => {
    for (const e of ["the passkey returned a credential for a different challenge", "this device already has one of your Ligus passkeys", new Error("register a passkey first")])
      expect(isPasskeyDismissal(e), String(e)).toBe(false);
  });

  it("toasts a calm note for a dismissal, the error otherwise", () => {
    toastPasskeyError("cancelled", PASSKEY_NOT_ADDED);
    expect(toast.info).toHaveBeenCalledWith(PASSKEY_NOT_ADDED);
    toastPasskeyError(new Error("disk full"));
    expect(toast.error).toHaveBeenCalledWith("disk full");
  });

  it("words a message left on screen", () => {
    expect(passkeyMessage("cancelled")).toEqual({ text: PASSKEY_NOT_CONFIRMED, calm: true });
    expect(passkeyMessage("That device isn't one of yours any more.")).toEqual({ text: "That device isn't one of yours any more.", calm: false });
  });
});
