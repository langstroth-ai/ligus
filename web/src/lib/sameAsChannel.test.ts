import { describe, it, expect } from "vitest";
import { sameAsChannel } from "@/App";

describe("sameAsChannel", () => {
  it("treats a chat named like its channel as the channel's own chat", () => {
    expect(sameAsChannel("general", "general")).toBe(true);
    expect(sameAsChannel("#General ", "general")).toBe(true);
  });
  it("keeps the breadcrumb for any other chat", () => {
    expect(sameAsChannel("Hive inspection scheduler", "general")).toBe(false);
  });
});
