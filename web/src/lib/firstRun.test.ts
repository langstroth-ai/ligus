import { describe, it, expect, beforeEach } from "vitest";
import { needsOnboarding, shouldAutoTour, canStart, secureFrom, foundAgents, agentsHeadline, firstWorkspaceName } from "./firstRun";

const settings = (onboarded: boolean, displayName: string) => ({ onboarded, displayName, tourSeen: false });

// The first-run gate follows Ligus's own data dir (settings.json, via
// getAppSettings), never the webview's localStorage, which survives a deleted
// data dir.
describe("first-run gate", () => {
  beforeEach(() => window.localStorage.clear());

  it("a fresh backend shows onboarding even with stale localStorage flags", () => {
    window.localStorage.setItem("ligus.onboarded", "1");
    window.localStorage.setItem("ligus.tourSeen", "1");
    expect(needsOnboarding(settings(false, "You"))).toBe(true);
  });

  it("a leftover display name does not skip onboarding", () => {
    expect(needsOnboarding(settings(false, "Ana"))).toBe(true);
  });

  it("completed onboarding hides it", () => {
    expect(needsOnboarding(settings(true, "Ana"))).toBe(false);
  });

  it("waits for settings to load", () => {
    expect(needsOnboarding(undefined)).toBe(false);
  });

  it("the tour auto-runs once, after onboarding, per data dir", () => {
    window.localStorage.setItem("ligus.tourSeen", "1");
    expect(shouldAutoTour({ onboarded: true, tourSeen: false })).toBe(true);
    expect(shouldAutoTour({ onboarded: true, tourSeen: true })).toBe(false);
    expect(shouldAutoTour({ onboarded: false, tourSeen: false })).toBe(false);
    expect(shouldAutoTour(undefined)).toBe(false);
  });
});

describe("first-run screen", () => {
  it("Start needs a name, and never leaves recovery words unconfirmed", () => {
    expect(canStart("Ana", "none")).toBe(true);
    expect(canStart("Ana", "passkey")).toBe(true);
    // Skipped: Ligus runs locally without a passkey.
    expect(canStart("Ana", "skipped")).toBe(true);
    expect(canStart("Ana", "done")).toBe(true);
    expect(canStart("Ana", "words")).toBe(false);
    expect(canStart("  ", "done")).toBe(false);
  });

  it("reads the Security row from the passkeys already made", () => {
    expect(secureFrom([])).toBe("none");
    expect(secureFrom([{ recovery: false }])).toBe("passkey");
    expect(secureFrom([{ recovery: false }, { recovery: true }])).toBe("done");
  });

  it("lists installed agents, with what a signed-out CLI needs", () => {
    const clis = [
      { id: "copilot", label: "GitHub Copilot CLI", installed: true, supported: true, login: "notLoggedIn", loginCommand: "copilot login" },
      { id: "antigravity", label: "Antigravity", installed: false, supported: true, login: "unknown", loginCommand: "" },
      { id: "gemini", label: "Gemini CLI", installed: true, supported: false, login: "loggedIn", loginCommand: "" },
    ];
    const found = foundAgents({ claudeCode: true, codex: true, ollama: false }, clis);
    expect(found.map((a) => a.id)).toEqual(["claude-code", "codex", "copilot"]);
    expect(found[2]).toMatchObject({ ready: false, detail: "Sign in first: copilot login" });
    expect(agentsHeadline(found)).toBe("2 agents ready.");
  });

  it("says what to do when nothing is found", () => {
    expect(foundAgents(null, [])).toEqual([]);
    expect(agentsHeadline([])).toBe("Add an agent to start.");
    expect(agentsHeadline(foundAgents({ claudeCode: true, ollama: false }, []))).toBe("1 agent ready.");
  });

  it("names the first workspace for the person", () => {
    expect(firstWorkspaceName("Ana Souza")).toBe("Ana's workspace");
    expect(firstWorkspaceName("  ")).toBe("My workspace");
  });
});
