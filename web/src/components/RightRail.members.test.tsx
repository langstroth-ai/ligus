import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RightRail } from "./RightRail";

// People & hosts: you and the others (devices that host nothing nested
// under their owner), then Hosts (this device, your hosting computers, each
// box once); the relay note only as a "?".

const iso = () => new Date().toISOString();
const member = (o: Record<string, unknown>) => ({
  title: "",
  index: 1,
  isSelf: false,
  avatarUrl: null,
  kind: "human",
  isFounder: false,
  removeRefusal: null,
  roleOptions: [],
  regrantRefusal: null,
  leftAt: null,
  ...o,
});
const host = (o: Record<string, unknown>) => ({
  online: true,
  lastSeen: iso(),
  modelGateways: [],
  ownerName: "",
  mine: false,
  offers: [],
  readiness: "",
  build: "",
  upgradeTo: "",
  ...o,
});

let members: unknown[] = [];
let relayState = "off";
const me = member({ id: "m-me", actorId: "a-me", displayName: "zazulam", role: "owner", isSelf: true });
const box = member({ id: "m-box", actorId: "m-box", displayName: "home-server", role: "contributor", kind: "service" });
const maya = member({ id: "m-maya", actorId: "a-maya", displayName: "Maya", role: "admin", index: 2 });

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    switch (cmd) {
      case "my_profile":
        return { accountId: "acct", displayName: "Mike", avatarUrl: null, safetyCode: null, gitEmail: "" };
      case "list_members":
        return members;
      case "sync_status":
        return { relayConfigured: true };
      case "relay_membership_status":
        return { state: relayState, members: [], identified: false, community: false };
      case "list_workspace_hosts":
        return [
          host({ id: "dev-mac", kind: "device", label: "MacBook Air", ownerName: "zazulam", mine: true }),
          host({ id: "dev-lt", kind: "device", label: "lt on MacBook Air", ownerName: "zazulam", mine: true }),
          host({ id: "h-box", kind: "worker", label: "home-server", ownerName: "home-server", offers: [{ name: "rdna", kind: "gateway", harness: "", wire: "openai", ready: true, why: "", models: [], complete: true }] }),
          // The desktop lists no hosts of former members.
          ...(members.includes(maya) ? [host({ id: "dev-maya", kind: "device", label: "Maya's laptop", ownerName: "Maya" })] : []),
        ];
      case "list_my_devices":
        return [
          { deviceId: "dev-mac", label: "MacBook Air", fingerprint: "", thisDevice: true, revoked: false, lastSeen: null, phone: false, named: true, state: "active" },
          { deviceId: "dev-lt", label: "lt on MacBook Air", fingerprint: "", thisDevice: false, revoked: false, lastSeen: null, phone: false, named: true, state: "active" },
          { deviceId: "dev-phone", label: "iPhone", fingerprint: "", thisDevice: false, revoked: false, lastSeen: null, phone: true, named: true, state: "active" },
          { deviceId: "dev-old", label: "Old laptop", fingerprint: "", thisDevice: false, revoked: true, lastSeen: null, phone: false, named: true, state: "revoked" },
        ];
      case "list_agents":
        return [
          { id: "ag1", name: "ligus", hostId: "", ownerActorId: "a-me" },
          { id: "ag2", name: "lab", hostId: "h-box", ownerActorId: "a-me" },
          { id: "ag3", name: "agy", hostId: "dev-lt", ownerActorId: "a-me" },
          { id: "ag4", name: "scout", hostId: "dev-lt", ownerActorId: "a-me" },
          { id: "ag5", name: "builder", hostId: "dev-lt", ownerActorId: "a-me" },
        ];
      case "list_workspaces":
        return [{ id: "w1", name: "Bees", active: true, kind: "room" }];
      default:
        return cmd.startsWith("list_") ? [] : null;
    }
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

function people() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RightRail width={400} sessionId="s1" pane="people" activeRuntimeId="" onChangePane={() => {}} onClose={() => {}} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  members = [me, box, maya];
  relayState = "off";
  localStorage.clear();
});

describe("People & hosts: people, then the machines agents run on", () => {
  it("shows you by your profile name, with your devices that host nothing nested", async () => {
    people();
    const list = await screen.findByRole("list", { name: "People" });
    await within(list).findByText("Mike");
    expect(within(list).queryByText("zazulam")).toBeNull();
    expect(within(list).getByText("Owner")).toBeTruthy();
    // The phone hosts nothing: it stays under you (the revoked laptop left out).
    await within(list).findByTestId("device-dev-phone");
    expect(within(list).queryByTestId("device-dev-mac")).toBeNull();
    expect(within(list).queryByTestId("device-dev-old")).toBeNull();
    // No kind tags on rows.
    expect(within(list).queryByText(/\bdevice\b/)).toBeNull();
  });

  it("lists this device and your other hosting computers under Hosts, with what they run", async () => {
    people();
    const hosts = await screen.findByRole("list", { name: "Hosts" });
    const mac = await within(hosts).findByTestId("host-device-dev-mac");
    expect(mac.textContent).toContain("this device");
    expect(mac.textContent).toContain("runs @ligus");
    // Three agents on lt: two names and "+1", never cut mid-name.
    expect(within(hosts).getByTestId("host-device-dev-lt").textContent).toContain("runs @agy, @scout +1");
    expect(within(hosts).queryByTestId("host-device-dev-old")).toBeNull();
    fireEvent.click(within(hosts).getByRole("button", { name: "Actions for MacBook Air" }));
    expect(within(screen.getByRole("menu")).getByRole("menuitem", { name: "My devices…" })).toBeTruthy();
  });

  it("lists a box once, under Hosts, with its member actions in the menu", async () => {
    people();
    const hosts = await screen.findByRole("list", { name: "Hosts" });
    await within(hosts).findByText(/offers rdna/);
    expect(screen.getAllByText("home-server")).toHaveLength(1);
    expect(within(hosts).getByText("online · offers rdna")).toBeTruthy();
    expect(within(hosts).getByTestId("box-host:h-box").textContent).toContain("runs @lab");
    expect(screen.queryByText("service")).toBeNull();
    expect(screen.queryByText("worker")).toBeNull();
    fireEvent.click(within(hosts).getByRole("button", { name: "Actions for home-server" }));
    const menu = screen.getByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "Member · Contributor" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Remove & revoke" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Change role to viewer" })).toBeTruthy();
  });

  it("lists other people after you, with their devices", async () => {
    people();
    const list = await screen.findByRole("list", { name: "People" });
    await within(list).findByTestId("device-dev-maya");
    expect(within(list).getByText("Maya")).toBeTruthy();
    expect(within(list).getByText("Admin")).toBeTruthy();
  });

  it("shows the relay note only as a ? by the title, in a team", async () => {
    people();
    await screen.findByText("Maya");
    expect(screen.queryByText("Relay doesn't check membership")).toBeNull();
    const tip = await screen.findByRole("button", { name: "About relay membership" });
    expect(tip.getAttribute("data-tip")).toMatch(/^Relay doesn't check membership\./);
  });

  it("says nothing about the relay to a person on their own", async () => {
    members = [me, box];
    people();
    await screen.findByRole("list", { name: "Hosts" });
    await screen.findByText("No other members yet");
    expect(screen.queryByRole("button", { name: "About relay membership" })).toBeNull();
    expect(screen.queryByText("Relay doesn't check membership")).toBeNull();
  });
});
