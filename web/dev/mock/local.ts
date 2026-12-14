// Local mode (security off) for the mock backend: `&local=1` (and
// `&rules=5` for an older workspace that also moves to the current rules
// when security is turned on). One person on this computer, no passkey:
// inviting someone or adding a computer, a phone or a box is refused with
// the runtime's sentence until security is on; Turn on security (a passkey,
// the recovery key, then the rules) ends it for good. Adding an agent asks
// for the click confirmation, as the runtime does. Preview it with
// `__mockEmit("presence://requested", { kind: "workspaceRepoAdded", summary: "Add the repository app", digestShort: "9f8e7d6c5b4a3210", op: "confirm", via: "local" })`.
import { emit } from "./event";
import { setupMock } from "./setup";

type Args = Record<string, unknown> | undefined;

const params = new URLSearchParams(window.location.search);
export const localFlag = params.get("local") === "1";

const SECURITY_OFF = "security is off in this workspace (local only): turn it on first (a passkey and a recovery key)";

const s = {
  local: localFlag,
  passkey: false,
  recovery: false,
  rules: Number(params.get("rules") ?? "6") || 6,
};

const GATED = new Set([
  "workspace_create_invite",
  "workspace_invite",
  "add_computer",
  "inspect_computer_request",
  "link_code_show",
  "phone_enroll_offer_start",
  "certify_phone_code",
  "inspect_phone_code",
  "admit_box",
  "inspect_box_request",
]);

/// Writes that need the Owner's passkey once security is on; while it is
/// off the runtime asks this computer's person to confirm them by click.
const CONFIRMED: Record<string, (args: Args) => string> = {
  add_agent: (a) => `Add the agent ${String(a?.name ?? "")}`,
};

/// The confirmation waiting for a click, if any.
let pending: { digestShort: string; settle: (ok: boolean) => void } | null = null;
let confirmSeq = 0;

function askToConfirm(kind: string, summary: string): Promise<null> {
  confirmSeq += 1;
  const digestShort = `9f8e7d6c${(0x5b4a3210 + confirmSeq).toString(16)}`;
  return new Promise((resolve, reject) => {
    pending = {
      digestShort,
      settle: (ok) => {
        pending = null;
        void emit("presence://done", ok);
        if (ok) resolve(null);
        else reject(new Error("cancelled"));
      },
    };
    void emit("presence://requested", { kind, summary, digestShort, op: "confirm", via: "local" });
  });
}

export function localMock(cmd: string, args: Args): { handled: boolean; value?: unknown } {
  if (!localFlag) return { handled: false };
  if (s.local && GATED.has(cmd)) throw new Error(SECURITY_OFF);
  if (s.local && CONFIRMED[cmd]) return { handled: true, value: askToConfirm(cmd, CONFIRMED[cmd](args)) };
  if (s.local && cmd === "setup_run" && args?.flow === "agent" && !args?.dryRun) {
    const inputs = (args?.inputs ?? {}) as Record<string, unknown>;
    const name = String(inputs.name ?? "").trim();
    return {
      handled: true,
      value: askToConfirm("agentUpserted", name ? `Add the agent ${name}` : "Add an agent").then(() => setupMock(cmd, args).value),
    };
  }
  switch (cmd) {
    case "security_status":
      return {
        handled: true,
        value: {
          passkeys: [...(s.passkey ? [{ credentialId: "pk-local", recovery: false }] : []), ...(s.recovery ? [{ credentialId: "rk-local", recovery: true }] : [])],
          rules: s.rules,
          keyVersion: 1,
          secretBackend: "file",
          deviceConfirmed: true,
          isOwner: true,
          isAdmin: true,
          rules3Gaps: [],
          localMode: s.local,
          rulesUpgradeNeeded: !s.local && s.rules < 6,
        },
      };
    case "passkey_register":
      // The runtime writes the end of local mode and the passkey together.
      s.local = false;
      s.passkey = true;
      return { handled: true, value: null };
    case "recovery_key_create":
      if (!s.passkey) throw new Error("register a passkey first");
      s.recovery = true;
      return {
        handled: true,
        value: "orbit maple harbor velvet canyon ember lattice quill meadow pilot raven sable tundra violet willow amber cobalt delta fjord garnet hazel indigo juniper kestrel",
      };
    case "workspace_rules_set":
      s.rules = Number(args?.version ?? 6);
      return { handled: true, value: null };
    case "presence_confirm_local":
      if (pending && pending.digestShort === args?.digestShort) pending.settle(true);
      else if (!pending) void emit("presence://done", true);
      return { handled: true, value: null };
    case "presence_cancel":
      if (pending) pending.settle(false);
      else void emit("presence://done", false);
      return { handled: true, value: null };
    case "setup_checklist":
      return { handled: false };
    default:
      return { handled: false };
  }
}

/// The checklist's Security row while local mode holds: Done, no amber, no
/// recovery-key row.
export function localChecklist(value: unknown): unknown {
  if (!localFlag || !s.local || !value || typeof value !== "object") return value;
  const v = value as { rows?: { id: string }[] };
  if (!Array.isArray(v.rows)) return value;
  const rows = v.rows
    .filter((r) => r.id !== "recovery")
    .map((r) =>
      r.id === "passkey" ? { id: "passkey", title: "Security", state: "done", detail: "Off (local only)", action: { id: "passkey", label: "Turn on" } } : r,
    );
  return { ...v, rows };
}
