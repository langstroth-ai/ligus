import { describe, expect, it } from "vitest";
import { addressed, readSendTo, routeMentionFor, writeSendTo } from "./sendTo";

const usable = (h: string) => ["lab", "agy"].includes(h.toLowerCase());

describe("send to", () => {
  it("a typed mention wins over the chosen agent", () => {
    expect(routeMentionFor("ask @agy", "lab", usable)).toBe("agy");
    expect(routeMentionFor("plain", "lab", usable)).toBe("lab");
    expect(routeMentionFor("plain", null, usable)).toBeUndefined();
  });
  it("an agent that can't be used here is ignored", () => {
    expect(routeMentionFor("plain", "gone", usable)).toBeUndefined();
    expect(addressed("hi", "gone", usable)).toBe("hi");
  });
  it("addresses untagged text to the chosen agent only", () => {
    expect(addressed("summarise this", "lab", usable)).toBe("@lab summarise this");
    expect(addressed("@agy do it", "lab", usable)).toBe("@agy do it");
    expect(addressed("hi", null, usable)).toBe("hi");
  });
  it("is remembered per chat", () => {
    writeSendTo("c1", "lab");
    expect(readSendTo("c1")).toBe("lab");
    expect(readSendTo("c2")).toBeNull();
    writeSendTo("c1", null);
    expect(readSendTo("c1")).toBeNull();
  });
});
