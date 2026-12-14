import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Onboarding } from "./Onboarding";
import * as ipc from "@/lib/ipc";
import { PASSKEY_NOT_CREATED as NOTE, RECOVERY_KEY_NOT_CREATED } from "@/lib/passkeyNote";

// Mock the IPC boundary — this is what makes a full UI flow testable headlessly.
vi.mock("@/lib/ipc", () => ({
  setDisplayName: vi.fn(async () => {}),
  setGitEmail: vi.fn(async () => {}),
  pickWorkspaceFolder: vi.fn(async () => "/Users/sam/proj"),
  addWorkspaceToList: vi.fn(async () => ["/Users/sam/proj"]),
  setWorkspaceRoot: vi.fn(async () => {}),
  addRuntime: vi.fn(async () => {}),
  probeProvider: vi.fn(async () => ({ ok: true, latency_ms: 5, reply: "PINGOK", error: null })),
  // The claude-code path persists the chosen --model; missing this mock made
  // applyRuntime() throw (undefined is not a function), silently stranding
  // the wizard on step 3 — the long-standing "pre-existing failure".
  setClaudeCodeModel: vi.fn(async () => {}),
  setDefaultModel: vi.fn(async () => {}),
  listClaudeCodeModels: vi.fn(async () => [
    { value: "", label: "Default", description: null },
    { value: "sonnet", label: "Sonnet", description: null },
    { value: "opus", label: "Opus", description: null },
    { value: "haiku", label: "Haiku", description: null },
    { value: "claude-fable-5[1m]", label: "Fable", description: "Fable 5" },
  ]),
  setAvatar: vi.fn(async () => {}),
  openExternal: vi.fn(async () => {}),
  updateConnectionSettings: vi.fn(async () => ({
    relayUrl: "",
    room: "default",
    hasWorkspaceKey: false,
    hasApiKey: false,
    permissionMode: "acceptEdits",
  })),
  getConnectionSettings: vi.fn(async () => ({
    relayUrl: "",
    room: "default",
    hasWorkspaceKey: false,
    hasApiKey: false,
    permissionMode: "default",
  })),
  detectCliRuntimes: vi.fn(async () => [
    { id: "copilot", provider: "copilot", label: "GitHub Copilot CLI", binary: "copilot", installed: true, path: "/x", version: "1", login: "notLoggedIn", loginDetail: "", loginCommand: "copilot login", installCommand: "", supported: true, note: "", models: [] },
  ]),
  detectEnvironment: vi.fn(async () => ({
    claudeCode: true,
    ollama: false,
    anthropicEnv: false,
    openaiEnv: false,
    gitName: "Sam Dev",
    gitEmail: "sam@example.com",
  })),
  myProfile: vi.fn(async () => ({
    accountId: "6f1c2d3e-0000-4000-8000-000000000001",
    displayName: "You",
    avatarUrl: null,
    safetyCode: "0011 2233 4455 6677 8899 aabb ccdd eeff",
    gitEmail: "",
  })),
  joinWorkspace: vi.fn(async () => ({ id: "w", name: "Acme", kind: "room", active: true })),
  redeemShortCode: vi.fn(async () => ({ kind: "workspace", label: "Acme" })),
  probeRelay: vi.fn(async () => ({ status: "ok", detail: "" })),
  probeRelayAt: vi.fn(async () => ({ status: "ok", detail: "" })),
  listOllamaModels: vi.fn(async () => ({ base: "http://localhost:11434", host: "localhost", models: [], pulling: [] })),
  setFirstRunPath: vi.fn(async () => {}),
  firstRunWorkspace: vi.fn(async (name: string) => ({ id: "w1", name, kind: "room", active: true, iconUrl: null })),
  passkeyRegister: vi.fn(async () => {}),
  recoveryKeyCreate: vi.fn(async () => "alpha bravo charlie"),
  securityStatus: vi.fn(async () => ({ passkeys: [], rules: 3, keyVersion: 0, secretBackend: "file", deviceConfirmed: true })),
  linkRequestStatus: vi.fn(async () => ({ phase: "idle" })),
  setDefaultRuntime: vi.fn(async () => {}),
  onLinkFlowChanged: vi.fn(async (cb: (v: unknown) => void) => {
    linkPush = cb;
    return () => {};
  }),
}));

// The one-step agent sheet has its own tests (AddAgentSheet.test.tsx): here
// it is a stub whose button reports what the engine would.
vi.mock("@/components/setup/AddAgentSheet", () => ({
  AddAgentSheet: ({ inline, onDone }: { inline?: boolean; onDone?: (o: unknown, i: Record<string, string>) => void }) => (
    <div data-testid="sheet-stub" data-inline={String(!!inline)}>
      <button onClick={() => onDone?.({ exitCode: 0, results: { agentId: "a1", runtimeId: "claude-code" } }, { name: "coder", source: "claude-code", "runs-on": "here" })}>
        Add @coder
      </button>
      <button onClick={() => onDone?.({ exitCode: 0, results: { agentId: "a2", runtimeId: "gw-home-auto" } }, { name: "coder", source: "gateway:gw-home", "runs-on": "box-1" })}>
        Add @coder on box-1
      </button>
    </div>
  ),
}));

// The link screen's backend events; tests push them by hand.
let linkPush: (v: unknown) => void = () => {};

beforeEach(() => vi.clearAllMocks());

const clickByName = (name: string | RegExp) =>
  userEvent.click(screen.getByRole("button", { name }));

/// The screen, with the name prefilled from git.
async function ready() {
  const input = await screen.findByPlaceholderText("Your name");
  await waitFor(() => expect((input as HTMLInputElement).value).toBe("Sam Dev"));
}

describe("Onboarding: one screen", () => {
  it("says what it found, and Start alone finishes with accept-edits and the first workspace", async () => {
    const onComplete = vi.fn();
    render(<Onboarding onComplete={onComplete} />);
    await ready();
    // Claude Code is ready; Copilot is installed but signed out.
    await waitFor(() => expect(screen.getByTestId("first-run-headline")).toHaveTextContent("1 agent ready."));
    expect(screen.getByTestId("first-run-agents")).toHaveTextContent("Sign in first: copilot login");
    // Nothing is made until something needs it.
    expect(ipc.firstRunWorkspace).not.toHaveBeenCalled();
    await clickByName("Start");
    expect(ipc.setFirstRunPath).toHaveBeenCalledWith("first");
    expect(ipc.setDisplayName).toHaveBeenCalledWith("Sam Dev");
    expect(ipc.setGitEmail).toHaveBeenCalledWith("sam@example.com");
    await waitFor(() => expect(ipc.firstRunWorkspace).toHaveBeenCalledWith("Sam's workspace"));
    await waitFor(() =>
      expect(ipc.updateConnectionSettings).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: "runCommands", apiKey: null })),
    );
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
    // Security was left for later; nothing was joined.
    expect(ipc.passkeyRegister).not.toHaveBeenCalled();
    expect(ipc.joinWorkspace).not.toHaveBeenCalled();
  });

  it("Start needs a name", async () => {
    render(<Onboarding onComplete={vi.fn()} />);
    await ready();
    fireEvent.change(screen.getByPlaceholderText("Your name"), { target: { value: " " } });
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
  });

  it("adds the first agent in place; one that runs here becomes this device's default", async () => {
    const onComplete = vi.fn();
    render(<Onboarding onComplete={onComplete} />);
    await ready();
    await clickByName("Add an agent");
    // The workspace is made first: the agent belongs to it.
    await waitFor(() => expect(ipc.firstRunWorkspace).toHaveBeenCalledOnce());
    expect(await screen.findByTestId("sheet-stub")).toHaveAttribute("data-inline", "true");
    await clickByName("Add @coder");
    await waitFor(() => expect(ipc.setDefaultRuntime).toHaveBeenCalledWith("claude-code"));
    expect(await screen.findByTestId("first-run-agent-added")).toHaveTextContent("@coder");
    expect(screen.getByTestId("first-run-headline")).toHaveTextContent("@coder is ready.");
    // Linking is off the table once a workspace exists.
    expect(screen.queryByRole("button", { name: /Link this one instead/ })).toBeNull();
    await clickByName("Start");
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
    // Start reuses the workspace it made.
    expect(ipc.firstRunWorkspace).toHaveBeenCalledOnce();
  });

  it("an agent on a host leaves this device's default alone", async () => {
    render(<Onboarding onComplete={vi.fn()} />);
    await ready();
    await clickByName("Add an agent");
    await screen.findByTestId("sheet-stub");
    await clickByName("Add @coder on box-1");
    await screen.findByTestId("first-run-agent-added");
    expect(ipc.setDefaultRuntime).not.toHaveBeenCalled();
  });

  it("the edit switch off saves read-only", async () => {
    const onComplete = vi.fn();
    render(<Onboarding onComplete={onComplete} />);
    await ready();
    await userEvent.click(screen.getByRole("checkbox"));
    await clickByName("Start");
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
    expect(ipc.updateConnectionSettings).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: "default" }));
  });

  it("binds a code folder to the first workspace", async () => {
    render(<Onboarding onComplete={vi.fn()} />);
    await ready();
    await clickByName("Choose…");
    await waitFor(() => expect(ipc.setWorkspaceRoot).toHaveBeenCalledWith("/Users/sam/proj"));
    expect(ipc.firstRunWorkspace).toHaveBeenCalledOnce();
    expect(screen.getByTestId("first-run-folder")).toHaveTextContent("/Users/sam/proj");
  });

  it("Security makes the passkey then the recovery key, and Start waits for the words to be written down", async () => {
    const onComplete = vi.fn();
    render(<Onboarding onComplete={onComplete} />);
    await ready();
    await clickByName("Set up");
    expect(await screen.findByTestId("first-run-recovery-words")).toHaveTextContent("alpha bravo charlie");
    expect(ipc.passkeyRegister).toHaveBeenCalledOnce();
    expect(ipc.recoveryKeyCreate).toHaveBeenCalledOnce();
    // Never half-done: the words must be confirmed before Start.
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
    expect(screen.getByTestId("first-run-set-up")).toBeDisabled();
    await clickByName("I wrote them down");
    expect(screen.getByTestId("first-run-secure")).toHaveTextContent("Passkey and recovery key ready");
    await clickByName("Start");
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
  });

  it("a failed recovery key keeps the passkey, and the retry makes only what's missing", async () => {
    (ipc.recoveryKeyCreate as ReturnType<typeof vi.fn>).mockRejectedValueOnce("cancelled");
    render(<Onboarding onComplete={vi.fn()} />);
    await ready();
    await clickByName("Set up");
    // The passkey was made: the note says only the recovery key wasn't.
    expect(await screen.findByTestId("first-run-passkey-note")).toHaveTextContent(RECOVERY_KEY_NOT_CREATED);
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    await clickByName("Create a recovery key");
    await screen.findByTestId("first-run-recovery-words");
    expect(ipc.passkeyRegister).toHaveBeenCalledOnce();
    expect(ipc.recoveryKeyCreate).toHaveBeenCalledTimes(2);
  });

  it("Skip uses Ligus locally: no passkey, the row says Off (local only), and Start works", async () => {
    const onComplete = vi.fn();
    render(<Onboarding onComplete={onComplete} />);
    await ready();
    expect(screen.getByTestId("first-run-secure")).toHaveTextContent(
      "You can turn it on later in Settings. You'll need it before you invite people or add another computer, a phone or a box.",
    );
    await clickByName("Skip — use Ligus locally without a passkey");
    expect(screen.getByTestId("first-run-secure")).toHaveTextContent("Off (local only)");
    expect(ipc.passkeyRegister).not.toHaveBeenCalled();
    expect(ipc.recoveryKeyCreate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
    await clickByName("Start");
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
    expect(ipc.passkeyRegister).not.toHaveBeenCalled();
  });

  it("a skipped Security row can still be set up", async () => {
    render(<Onboarding onComplete={vi.fn()} />);
    await ready();
    await clickByName("Skip — use Ligus locally without a passkey");
    await clickByName("Set up");
    // Back to the row's choice: Set up again makes the passkey and the key.
    await clickByName("Set up");
    expect(await screen.findByTestId("first-run-recovery-words")).toHaveTextContent("alpha bravo charlie");
    expect(ipc.passkeyRegister).toHaveBeenCalledOnce();
  });

  // A Windows Hello prompt closed (or Cancel on the passkey sheet, a
  // timeout, an error): the ceremony rejects, and the screen must come back
  // whole, never stuck with every button disabled.
  for (const [why, err] of [
    ["the system dialog closed (NotAllowedError)", Object.assign(new Error("The operation either timed out or was not allowed."), { name: "NotAllowedError" })],
    ["Cancel on the passkey sheet", "cancelled"],
    ["a timeout", "timed out waiting for the passkey"],
    ["the Windows code for a cancelled Hello prompt", "Windows passkey error 0x800704C7"],
  ] as const) {
    it(`a passkey that isn't made (${why}) re-enables every button with one calm line`, async () => {
      (ipc.passkeyRegister as ReturnType<typeof vi.fn>).mockRejectedValueOnce(err);
      const onComplete = vi.fn();
      render(<Onboarding onComplete={onComplete} />);
      await ready();
      await clickByName("Set up");
      expect(await screen.findByTestId("first-run-passkey-note")).toHaveTextContent(NOTE);
      // No raw error, and nothing left disabled.
      expect(screen.queryByText(/NotAllowedError|0x800704C7|different challenge|timed out/)).not.toBeInTheDocument();
      for (const b of screen.getAllByRole("button")) expect(b).toBeEnabled();
      expect(ipc.recoveryKeyCreate).not.toHaveBeenCalled();
      // Set up again runs the ceremony again, and goes through this time.
      await clickByName("Set up");
      expect(await screen.findByTestId("first-run-recovery-words")).toBeInTheDocument();
      expect(ipc.passkeyRegister).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId("first-run-passkey-note")).not.toBeInTheDocument();
    });
  }

  // A real fault is not an optional skip: it shows as the error, and the
  // screen still comes back whole.
  for (const [step, err] of [
    ["passkey", "this device already has one of your Ligus passkeys"],
    ["passkey", "the passkey returned a credential for a different challenge"],
    ["recovery key", "couldn't write the keychain item"],
  ] as const) {
    it(`a ${step} that fails with "${err}" shows the error, not the calm note`, async () => {
      const fn = step === "passkey" ? ipc.passkeyRegister : ipc.recoveryKeyCreate;
      (fn as ReturnType<typeof vi.fn>).mockRejectedValueOnce(err);
      render(<Onboarding onComplete={vi.fn()} />);
      await ready();
      await clickByName("Set up");
      expect(await screen.findByText(err)).toBeInTheDocument();
      expect(screen.queryByTestId("first-run-passkey-note")).not.toBeInTheDocument();
      for (const b of screen.getAllByRole("button")) expect(b).toBeEnabled();
      await clickByName(step === "passkey" ? "Set up" : "Create a recovery key");
      expect(await screen.findByTestId("first-run-recovery-words")).toBeInTheDocument();
      expect(ipc.passkeyRegister).toHaveBeenCalledTimes(step === "passkey" ? 2 : 1);
    });
  }

  it("after a cancelled passkey, Start goes on without one", async () => {
    (ipc.passkeyRegister as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error("not allowed"), { name: "NotAllowedError" }));
    const onComplete = vi.fn();
    render(<Onboarding onComplete={onComplete} />);
    await ready();
    await clickByName("Set up");
    await screen.findByTestId("first-run-passkey-note");
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
    await clickByName("Start");
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
  });

  it("a first run started again finds Security already done", async () => {
    (ipc.securityStatus as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      passkeys: [
        { credentialId: "a", recovery: false },
        { credentialId: "r", recovery: true },
      ],
      rules: 3,
      keyVersion: 0,
      secretBackend: "file",
      deviceConfirmed: true,
    });
    render(<Onboarding onComplete={vi.fn()} />);
    await ready();
    await clickByName("Choose…");
    await waitFor(() => expect(screen.getByTestId("first-run-secure")).toHaveTextContent("Passkey and recovery key ready"));
    expect(ipc.passkeyRegister).not.toHaveBeenCalled();
  });

  it("Set up after Start finishes, then opens Settings → Setup", async () => {
    const onComplete = vi.fn();
    render(<Onboarding onComplete={onComplete} />);
    await ready();
    await userEvent.click(screen.getByTestId("first-run-set-up"));
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
  });

  it("Link this one instead: asks no name and makes no workspace; Back returns", async () => {
    const onComplete = vi.fn();
    render(<Onboarding onComplete={onComplete} />);
    await ready();
    await clickByName(/Link this one instead/);
    expect(ipc.setFirstRunPath).toHaveBeenCalledWith("link");
    await screen.findByTestId("link-this-device");
    expect(screen.queryByPlaceholderText("Your name")).toBeNull();
    await clickByName("Back");
    await screen.findByPlaceholderText("Your name");
    for (const f of [ipc.setDisplayName, ipc.firstRunWorkspace, ipc.passkeyRegister, ipc.joinWorkspace, ipc.redeemShortCode, ipc.addRuntime])
      expect(f).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("a linked device ends the first run, saying where to add a passkey when the account has none", async () => {
    const onComplete = vi.fn();
    render(<Onboarding onComplete={onComplete} />);
    await ready();
    await clickByName(/Link this one instead/);
    await screen.findByTestId("link-this-device");
    act(() => linkPush({ phase: "linked", personName: "Ana", workspaceId: "w1" }));
    expect(await screen.findByTestId("link-linked")).toHaveTextContent("one of Ana's devices");
    await clickByName("Continue");
    await screen.findByTestId("first-run-linked-secure");
    expect(onComplete).not.toHaveBeenCalled();
    await clickByName("Done");
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
    for (const f of [ipc.setDisplayName, ipc.firstRunWorkspace, ipc.passkeyRegister, ipc.addRuntime]) expect(f).not.toHaveBeenCalled();
  });

  it("a linked device whose account has a passkey goes straight on", async () => {
    const onComplete = vi.fn();
    (ipc.securityStatus as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ passkeys: [{ credentialId: "pk", recovery: false }], rules: 3 });
    render(<Onboarding onComplete={onComplete} />);
    await ready();
    await clickByName(/Link this one instead/);
    await screen.findByTestId("link-this-device");
    act(() => linkPush({ phase: "linked", personName: "Ana", workspaceId: "w1" }));
    await screen.findByTestId("link-linked");
    await clickByName("Continue");
    await waitFor(() => expect(onComplete).toHaveBeenCalled());
    expect(screen.queryByTestId("first-run-linked-secure")).toBeNull();
  });

  it("shows the safety code without any provider", async () => {
    render(<Onboarding onComplete={vi.fn()} />);
    await ready();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "About your account on this device" }).getAttribute("data-tip")).toContain(
        "0011 2233 4455 6677 8899 aabb ccdd eeff",
      ),
    );
    // No provider sign-in is asked for.
    expect(screen.queryByText(/sign in with/i)).toBeNull();
  });
});
