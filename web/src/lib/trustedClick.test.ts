import { describe, expect, it } from "vitest";
import { isTrustedClick } from "./trustedClick";

describe("isTrustedClick", () => {
  it("is false for a dispatched (scripted) event", () => {
    const ev = new MouseEvent("click");
    expect(ev.isTrusted).toBe(false);
    expect(isTrustedClick({ nativeEvent: ev })).toBe(false);
  });
  it("is true only when the browser marks the event trusted", () => {
    expect(isTrustedClick({ nativeEvent: { isTrusted: true } as Event })).toBe(true);
  });
});
