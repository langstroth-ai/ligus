import { describe, it, expect } from "vitest";
import { summarizeWork, workKind, argPreview } from "./workSummary";

const call = (id: string, name: string, inputJson = "{}") => ({ id, name, inputJson, serverId: null });

describe("workSummary", () => {
  it("knows each harness's tool names", () => {
    expect(["read_file", "Read", "view", "cat"].map(workKind)).toEqual(["read", "read", "read", "read"]);
    expect(["Edit", "MultiEdit", "apply_patch", "write_file", "str_replace_editor"].map(workKind)).toEqual(Array(5).fill("edit"));
    expect(["Bash", "run_command", "shell", "exec_command"].map(workKind)).toEqual(Array(4).fill("run"));
    expect(["Grep", "Glob", "list_dir", "LS"].map(workKind)).toEqual(Array(4).fill("search"));
    expect(["WebFetch", "web_search"].map(workKind)).toEqual(["web", "web"]);
    expect(workKind("lookup_ticket")).toBe("other");
  });

  it("orders and pluralizes the line", () => {
    const w = summarizeWork([call("1", "Bash"), call("2", "Read"), call("3", "Grep"), call("4", "Grep"), call("5", "Edit")], []);
    expect(w.line).toBe("Read 1 file, searched 2 times, edited 1 file, ran 1 command");
    expect(summarizeWork([call("1", "Grep")], []).line).toBe("Searched once");
    expect(summarizeWork([], []).line).toBe("");
  });

  it("counts failures, and running only while live", () => {
    const calls = [call("1", "Bash"), call("2", "Bash")];
    const results = [{ callId: "1", content: "x", isError: true }];
    expect(summarizeWork(calls, results)).toMatchObject({ failed: 1, running: 0 });
    expect(summarizeWork(calls, results, true)).toMatchObject({ failed: 1, running: 1 });
    expect(summarizeWork(calls, results).steps[1].status).toBe("unknown");
  });

  it("previews the first scalar argument", () => {
    expect(argPreview('{"command":"cargo test","timeout":5}')).toBe("cargo test");
    expect(argPreview('{"n":3}')).toBe("3");
    expect(argPreview("not json")).toBe("");
  });
});
