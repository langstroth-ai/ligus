import { describe, expect, it } from "vitest";
import { hashKey } from "@tanstack/react-query";
import { qk, qkRoot } from "./keys";

describe("query keys", () => {
  it("are the keys the app has always cached under", () => {
    expect(qk.settings()).toEqual(["settings"]);
    expect(qk.runtimes()).toEqual(["runtimes"]);
    expect(qk.workspaces()).toEqual(["workspaces"]);
    expect(qk.syncStatus()).toEqual(["sync-status"]);
    expect(qk.workspaceHosts()).toEqual(["workspace-hosts"]);
    expect(qk.workspaceRepos()).toEqual(["workspace-repos"]);
    expect(qk.queuedWork()).toEqual(["queued-work"]);
    expect(qk.sandboxPolicy(null)).toEqual(["sandbox-policy", null]);
    expect(qk.chats("ws1")).toEqual(["chats", "ws1"]);
    expect(qk.channels("ws1")).toEqual(["channels", "ws1"]);
    expect(qk.agents("s1")).toEqual(["agents", "s1"]);
    expect(qk.chat("s1")).toEqual(["chat", "s1"]);
    expect(qk.members("s1")).toEqual(["members", "s1"]);
    expect(qk.presence("s1")).toEqual(["presence", "s1"]);
    expect(qk.chatGitStatus("s1", "/repo")).toEqual(["git-status", "chat", "s1", "/repo"]);
    expect(qk.workflowRuns("s1")).toEqual(["workflow-runs", "s1"]);
  });

  it("keep a missing chat id as its own entry, not the prefix", () => {
    expect(qk.agents(undefined)).toHaveLength(2);
    expect(hashKey(qk.agents(null))).not.toEqual(hashKey(qkRoot.agents));
  });

  it("start every per-chat key with its root, so a root invalidation reaches it", () => {
    const perChat = {
      chat: qk.chat,
      agents: qk.agents,
      members: qk.members,
      proposals: qk.proposals,
      asks: qk.asks,
      presence: qk.presence,
      skills: qk.skills,
      vaults: qk.vaults,
      chatRepo: qk.chatRepo,
      workflows: qk.workflows,
      workflowRuns: qk.workflowRuns,
      taskState: qk.taskState,
    } as const;
    for (const [root, key] of Object.entries(perChat)) {
      const k = key("s1");
      expect(k.slice(0, 1)).toEqual(qkRoot[root as keyof typeof perChat]);
      expect(k[1]).toBe("s1");
    }
    expect(qk.chatGitStatus("s1", "/r").slice(0, 1)).toEqual(qkRoot.gitStatus);
    expect(qk.chats("w").slice(0, 1)).toEqual(qkRoot.chats);
  });

  it("give each root a distinct first element", () => {
    const firsts = Object.values(qkRoot).map((k) => k[0]);
    expect(new Set(firsts).size).toBe(firsts.length);
  });
});
