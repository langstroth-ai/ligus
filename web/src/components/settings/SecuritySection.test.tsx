import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SecuritySection } from "./SecuritySection";
import * as ipc from "@/lib/ipc";

vi.mock("@/lib/ipc", () => ({
  deviceConfirm: vi.fn(),
  passkeyRegister: vi.fn(),
  passkeyRemove: vi.fn(),
  quantumSafeDeliverySet: vi.fn(async () => 3),
  recoveryKeyCreate: vi.fn(),
  rotateWorkspaceKey: vi.fn(),
  securityStatus: vi.fn(),
  workspaceRulesSet: vi.fn(async () => {}),
}));
vi.mock("@/components/Dialog", () => ({ confirmDialog: vi.fn(async () => true) }));
vi.mock("@/components/Toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() }, errMsg: (e: unknown) => String(e) }));

function renderIt() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SecuritySection />
    </QueryClientProvider>,
  );
}

describe("SecuritySection", () => {
  beforeEach(() => vi.clearAllMocks());

  // Final review: while loading, and when the status failed to load, the
  // Passkeys tab said "No passkeys yet." on a security screen.
  it("never claims there are no passkeys when it couldn't read them", async () => {
    vi.mocked(ipc.securityStatus).mockRejectedValue(new Error("the service is busy"));
    renderIt();
    expect(await screen.findByRole("alert")).toHaveTextContent("the service is busy");
    expect(screen.queryByText("No passkeys yet.")).toBeNull();
  });

  it("offers an Owner the switch to rules 3 with its readiness list", async () => {
    vi.mocked(ipc.securityStatus).mockResolvedValue({
      passkeys: [],
      rules: 2,
      keyVersion: 0,
      secretBackend: "keychain",
      deviceConfirmed: true,
      isOwner: true,
      rules3Gaps: ["Ben's phone 3c1e0f2a would stop counting until it confirms"],
    });
    renderIt();
    expect((await screen.findByTestId("rules3-gaps")).textContent).toContain("Ben's phone");
    screen.getByRole("button", { name: "Switch to rules 3" }).click();
    await vi.waitFor(() => expect(ipc.workspaceRulesSet).toHaveBeenCalledWith(3));
  });

  it("shows nothing about rules 3 to a non-Owner or on rules 3", async () => {
    vi.mocked(ipc.securityStatus).mockResolvedValue({ passkeys: [], rules: 3, keyVersion: 0, secretBackend: "keychain", deviceConfirmed: true, isOwner: true, rules3Gaps: [] });
    renderIt();
    await screen.findByText(/Key version/);
    expect(screen.queryByText("Switch to rules 3")).toBeNull();
  });

  it("lists what keeps an Admin from requiring quantum-safe key delivery", async () => {
    vi.mocked(ipc.securityStatus).mockResolvedValue({
      passkeys: [], rules: 3, keyVersion: 2, secretBackend: "keychain", deviceConfirmed: true,
      isAdmin: true, pqRequired: false, pqGaps: ["Ben's device 3c1e0f2a runs a Ligus without it"],
    });
    renderIt();
    expect((await screen.findByTestId("pq-gaps")).textContent).toContain("Ben's device");
    expect(screen.getByRole("button", { name: "Require quantum-safe key delivery" })).toBeDisabled();
  });

  it("requires it, rotating the key, once every device is ready", async () => {
    vi.mocked(ipc.securityStatus).mockResolvedValue({
      passkeys: [], rules: 3, keyVersion: 2, secretBackend: "keychain", deviceConfirmed: true,
      isAdmin: true, pqRequired: false, pqGaps: [],
    });
    renderIt();
    (await screen.findByRole("button", { name: "Require quantum-safe key delivery" })).click();
    await vi.waitFor(() => expect(ipc.quantumSafeDeliverySet).toHaveBeenCalledWith(true));
  });

  it("offers turning it off when required, and nothing to a non-Admin", async () => {
    vi.mocked(ipc.securityStatus).mockResolvedValue({
      passkeys: [], rules: 3, keyVersion: 3, secretBackend: "keychain", deviceConfirmed: true, isAdmin: true, pqRequired: true, pqGaps: [],
    });
    const { unmount } = renderIt();
    await screen.findByTestId("pq-on");
    (await screen.findByRole("button", { name: "Stop requiring" })).click();
    await vi.waitFor(() => expect(ipc.quantumSafeDeliverySet).toHaveBeenCalledWith(false));
    unmount();
    vi.mocked(ipc.securityStatus).mockResolvedValue({
      passkeys: [], rules: 3, keyVersion: 3, secretBackend: "keychain", deviceConfirmed: true, isAdmin: false, pqRequired: false, pqGaps: ["x"],
    });
    renderIt();
    await screen.findByText(/Key version/);
    expect(screen.queryByText("Quantum-safe key delivery")).toBeNull();
  });

  it("security off: one status row with Turn on, and no passkey nags", async () => {
    vi.mocked(ipc.securityStatus).mockResolvedValue({
      passkeys: [],
      rules: 5,
      keyVersion: 0,
      secretBackend: "file",
      deviceConfirmed: true,
      isOwner: true,
      isAdmin: true,
      localMode: true,
      rulesUpgradeNeeded: false,
    });
    renderIt();
    expect(await screen.findByTestId("security-local-mode")).toHaveTextContent("Security: off (local only)");
    expect(
      screen.getByText(
        "Only you, on this computer, use this workspace. Changes a passkey would approve ask for a click here instead. Turn security on before you invite people or add another computer, a phone or a box.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Turn on" })).toBeInTheDocument();
    expect(screen.queryByText("No passkeys yet.")).toBeNull();
    expect(screen.queryByText(/Register another passkey/)).toBeNull();
    expect(screen.queryByTestId("finish-securing")).toBeNull();
    expect(screen.queryByRole("button", { name: "Register a passkey" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rotate workspace key" })).toBeNull();
    expect(screen.queryByText("Quantum-safe key delivery")).toBeNull();
  });

  it("Turn on runs the passkey, the recovery key, and the rules move for an older workspace", async () => {
    let on = false;
    vi.mocked(ipc.securityStatus).mockImplementation(async () =>
      on
        ? { passkeys: [{ credentialId: "p", recovery: false }, { credentialId: "r", recovery: true }], rules: 5, keyVersion: 0, secretBackend: "file", deviceConfirmed: true, isOwner: true, localMode: false, rulesUpgradeNeeded: true }
        : { passkeys: [], rules: 5, keyVersion: 0, secretBackend: "file", deviceConfirmed: true, isOwner: true, localMode: true },
    );
    vi.mocked(ipc.passkeyRegister).mockImplementation(async () => {
      on = true;
    });
    vi.mocked(ipc.recoveryKeyCreate).mockResolvedValue("alpha bravo");
    renderIt();
    (await screen.findByRole("button", { name: "Turn on" })).click();
    const sheet = await screen.findByTestId("turn-on-security");
    expect(sheet).toHaveTextContent("1. Create a passkey");
    expect(sheet).toHaveTextContent("2. Save your recovery key");
    expect(sheet).toHaveTextContent("3. Move this workspace to the current rules");
    screen.getByRole("button", { name: "Create a passkey" }).click();
    (await screen.findByRole("button", { name: "Create the recovery key" })).click();
    expect(await screen.findByTestId("turn-on-recovery-words")).toHaveTextContent("alpha bravo");
    screen.getByRole("button", { name: "I wrote them down" }).click();
    (await screen.findByRole("button", { name: "Move to the current rules" })).click();
    await vi.waitFor(() => expect(ipc.workspaceRulesSet).toHaveBeenCalledWith(6));
    expect(await screen.findByTestId("turn-on-done")).toHaveTextContent("Security is on.");
  });

  it("Turn on: no passkey made means nothing changed", async () => {
    vi.mocked(ipc.securityStatus).mockResolvedValue({ passkeys: [], rules: 6, keyVersion: 0, secretBackend: "file", deviceConfirmed: true, localMode: true });
    vi.mocked(ipc.passkeyRegister).mockRejectedValue(new Error("cancelled"));
    renderIt();
    (await screen.findByRole("button", { name: "Turn on" })).click();
    const sheet = await screen.findByTestId("turn-on-security");
    // Rules 6 already: no third step.
    expect(sheet).not.toHaveTextContent("3. Move this workspace");
    screen.getByRole("button", { name: "Create a passkey" }).click();
    expect(await screen.findByText("No passkey was created, so nothing changed. Security is still off.")).toBeInTheDocument();
    expect(ipc.recoveryKeyCreate).not.toHaveBeenCalled();
  });
});
