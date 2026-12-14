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

  it("never calls a change that happened, or a fault that mentions a timeout, a dismissal", () => {
    for (const e of [
      "The key rotated, but the setting wasn't recorded: unauthorized: passkey confirmation: cancelled",
      "The key rotated, but the setting wasn't recorded: timed out waiting for the passkey",
      "error sending request for url (https://relay.example/v1/sync): operation timed out",
      new Error("request timeout"),
      "The other device cancelled it. Nothing was confirmed.",
      "that action is not allowed for your role",
    ])
      expect(isPasskeyDismissal(e), String(e)).toBe(false);
  });

  it("toasts the rotation that happened, not 'Nothing changed'", () => {
    toast.info.mockClear();
    toast.error.mockClear();
    const msg = "The key rotated, but the setting wasn't recorded: unauthorized: passkey confirmation: cancelled";
    toastPasskeyError(msg);
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(msg);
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
