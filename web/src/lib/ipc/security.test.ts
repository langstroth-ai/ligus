import { describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async () => undefined);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...(a as [])) }));

import { SECURITY_OFF_TEXT, isSecurityOff, presenceConfirmLocal } from "./security";

const BACKEND = "security is off in this workspace (local only): turn it on first (a passkey and a recovery key)";

describe("local mode IPC", () => {
  it("recognises the runtime's security-off refusal, bare or behind a prefix", () => {
    expect(BACKEND.startsWith(SECURITY_OFF_TEXT)).toBe(true);
    expect(isSecurityOff(BACKEND)).toBe(true);
    expect(isSecurityOff(new Error(BACKEND))).toBe(true);
    expect(isSecurityOff({ message: BACKEND })).toBe(true);
    expect(isSecurityOff(`unauthorized: ${BACKEND}`)).toBe(true);
    expect(isSecurityOff("Security is off in this workspace (local only)")).toBe(true);
  });
  it("leaves other errors alone", () => {
    expect(isSecurityOff("passkey confirmation: cancelled")).toBe(false);
    expect(isSecurityOff(null)).toBe(false);
    expect(isSecurityOff(undefined)).toBe(false);
    expect(isSecurityOff("security is off in this workspace, so this needs your confirmation in the Ligus app or in your own terminal")).toBe(false);
  });
  it("presenceConfirmLocal answers by the short digest", async () => {
    await presenceConfirmLocal("abcd1234");
    expect(invoke).toHaveBeenCalledWith("presence_confirm_local", { digestShort: "abcd1234" });
  });
});
