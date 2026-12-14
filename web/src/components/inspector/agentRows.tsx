// Rows for the Agents & tools pane: an MCP server, the chat's runtime, a
// roster agent (with its model-server and placement notes).
import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  runtimeEndpointMove,
  setAgentAvatar,
  type EndpointRuntimeDto,
  type McpServerDto,
  type RuntimeSummaryDto,
  type WorkspaceAgentDto,
  type WorkspaceHostDto,
} from "@/lib/ipc";
import { AddAgentSheet, type AgentChange } from "@/components/setup/AddAgentSheet";
import { Avatar } from "@/components/Avatar";
import { AgentAccessEditor, accessLabel, accessSummary } from "@/components/AgentAccessPanel";
import { fileToAvatarDataUrl } from "@/lib/avatar";
import { toast, errMsg } from "@/components/Toast";
import { openSandboxForAgent } from "@/lib/nav";
import { useRowMenu } from "@/components/RowMenu";
import { Sheet } from "@/components/kit/Sheet";
import { FormDisclosure, InfoTip, LinkButton, ListRow, RowList, StatusDot } from "@/components/ui";
import { IconMonitor } from "@/lib/icons";

/// One MCP server row (§6.4): id, transport detail, a Switch (editable) or a
/// plain on/off (read-only); Remove lives in the row menu. The backend exposes
/// no per-tool policy or tool list, so the row's tooltip says so honestly.
export function McpServerCard({
  server,
  editable,
  onToggle,
  onRemove,
}: {
  server: McpServerDto;
  editable: boolean;
  onToggle?: (enabled: boolean) => void;
  onRemove?: () => void;
}) {
  const disabled = !server.enabled;
  return (
    <ListRow
      title={server.id}
      meta={`${server.transport} · ${server.detail}`}
      tip={
        disabled
          ? "Disabled — inert gate: this server is never launched or connected."
          : "Per-tool permissions arrive with backend support."
      }
      actionsLabel={`Actions for ${server.id}`}
      actions={
        editable
          ? [
              { label: disabled ? "Enable" : "Disable", onSelect: () => onToggle?.(disabled) },
              ...(onRemove ? [{ label: "Remove server", danger: true, onSelect: onRemove }] : []),
            ]
          : undefined
      }
      trailing={
        <span
          className="inline-flex shrink-0 items-center gap-1 text-[11px]"
          style={{ color: disabled ? "var(--ligus-ink-soft)" : "var(--ligus-success-ink)" }}
        >
          <StatusDot on={!disabled} size={7} label={disabled ? "Off: never launched or connected" : "On"} />
          {disabled ? "off" : "on"}
        </span>
      }
    />
  );
}

/// The chat's runtime: the active one as a single row, the others behind one
/// "N more" disclosure (a click there switches this chat to it).
export function RuntimeSwitcher({
  runtimes,
  activeId,
  onSelect,
}: {
  runtimes: RuntimeSummaryDto[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const active = runtimes.find((r) => r.id === activeId);
  const others = runtimes.filter((r) => r.id !== activeId);
  return (
    <>
      <RowList label="Runtime">
        {active ? (
          <RuntimeRow runtime={active} active />
        ) : (
          <ListRow title="Default runtime" meta="none selected" />
        )}
      </RowList>
      {others.length > 0 && (
        <FormDisclosure
          label={open ? "Hide other runtimes" : `${others.length} more`}
          open={open}
          onToggle={() => setOpen((v) => !v)}
        >
          <RowList label="Other runtimes">
            {others.map((rt) => (
              <RuntimeRow key={rt.id} runtime={rt} active={false} onSelect={() => onSelect(rt.id)} />
            ))}
          </RowList>
        </FormDisclosure>
      )}
    </>
  );
}

/// Where an agent runs, in words (for its row's tooltip).
export function agentHostText(hostId: string, hosts: WorkspaceHostDto[]): string {
  if (!hostId) return "Runs on this device";
  const host = hosts.find((h) => h.id === hostId);
  const label = host?.label || `${hostId.slice(0, 8)}…`;
  return host?.online
    ? `Runs on worker “${label}”`
    : `Worker “${label}” is offline; queued work waits until it reconnects`;
}

/// An agent's host state, shown only when it matters: an offline worker gets
/// a labelled "offline". Everything else is in the row's tooltip.
function AgentHostState({ hostId, hosts }: { hostId: string; hosts: WorkspaceHostDto[] }) {
  if (!hostId) return null;
  const host = hosts.find((h) => h.id === hostId);
  if (host?.online) return null;
  const text = agentHostText(hostId, hosts);
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 text-[11px]"
      data-tip={text}
      style={{ color: "var(--ligus-warn-ink)" }}
    >
      <IconMonitor size={12} />
      offline
      <span className="sr-only">: {text}</span>
    </span>
  );
}

/// What removing a workspace agent costs, said before it happens. The roster
/// is workspace-wide and synced, so it's gone for everyone; workflow stages
/// that name it fail ("its agent is no longer in the roster").
export function agentRemovalConsequences(name: string): string {
  return (
    `@${name} leaves every chat in this workspace, for everyone. ` +
    `Mentions of @${name} go unanswered, and workflow stages that use it stop with an error. ` +
    `Its avatar and access settings are deleted; adding it again starts from scratch.`
  );
}

/// One quiet line under an agent whose runtime keeps a model server's
/// address on the workspace (every member can read it; workspace model v3,
/// 5.5), with its fix: move the address to the computer that runs it.
export function EndpointNotice({
  endpoint,
  agentName,
  rules,
  onMoved,
}: {
  endpoint: EndpointRuntimeDto;
  agentName: string;
  rules: number;
  onMoved: () => void;
}) {
  const qc = useQueryClient();
  const move = useMutation({
    mutationFn: () => runtimeEndpointMove(endpoint.runtimeId),
    onSuccess: (n) => {
      void qc.invalidateQueries({ queryKey: ["rules4-status"] });
      onMoved();
      toast.success(n === 1 ? "The address is on this computer now." : `The address is on this computer now; ${n} agents use it.`);
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const why =
    rules < 4
      ? `${endpoint.name} keeps its address on the workspace, where every member can read it. After the workspace rules upgrade it can move to the computer that runs @${agentName}.`
      : `${endpoint.name} keeps its address on the workspace, where every member can read it, and rules 4 won't let it change. On the computer that runs @${agentName}, choose Move it to this computer; a box lists it in its host.toml instead.`;
  return (
    <div className="flex items-center gap-1.5 px-1 pb-1 text-[11.5px]" style={{ color: "var(--ligus-ink-soft)" }} data-testid={`endpoint-notice-${agentName}`}>
      <span className="min-w-0 truncate">Its model server's address is visible to every member.</span>
      <InfoTip help="rules.model-server-addresses" label="Model server address" text={why} />
      {endpoint.movableHere && (
        <LinkButton disabled={move.isPending} onClick={() => move.mutate()}>
          Move it to this computer
        </LinkButton>
      )}
    </div>
  );
}

/// One calm line under an agent placed where its harness can't run (agy on
/// a Mac or a Landlock-only Linux host): why behind the ?, and Move it…
/// when this person may move it.
export function PlacementNotice({ agentName, note, onMove }: { agentName: string; note: string; onMove?: () => void }) {
  return (
    <div className="flex items-center gap-1.5 px-1 pb-1 text-[11.5px]" style={{ color: "var(--ligus-ink-soft)" }} data-testid={`placement-notice-${agentName}`}>
      <span className="min-w-0 truncate">Can't run where it's placed.</span>
      <InfoTip label={`Where @${agentName} runs`} help="agent.placement" text={note} />
      {onMove && <LinkButton onClick={onMove}>Move it…</LinkButton>}
    </div>
  );
}

/// Editable agent row (Workspace scope): avatar upload + host badge + remove.
export function AgentRosterRow({
  sessionId,
  agent,
  hosts,
  runtimes,
  isDefault = false,
  endpoint,
  rules = 0,
  onRemove,
  onChanged,
}: {
  sessionId: string;
  agent: WorkspaceAgentDto;
  hosts: WorkspaceHostDto[];
  runtimes: RuntimeSummaryDto[];
  /// The roster entry that carries the default handle (@ligus).
  isDefault?: boolean;
  /// The workspace runtime it uses, when that keeps a model server address
  /// on the workspace.
  endpoint?: EndpointRuntimeDto;
  /// The workspace's rules version.
  rules?: number;
  onRemove: () => void;
  onChanged: () => void;
}) {
  const [accessOpen, setAccessOpen] = useState(false);
  const [change, setChange] = useState<AgentChange | null>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const rm = useRowMenu(`More actions for @${agent.name}`, [
    // Change model… and Runs on…: the Add an agent form for this agent
    // (workspace model v3, 17.4); the engine says what each asks for.
    ...(agent.canManageAccess
      ? [
          { label: "Change model…", onSelect: () => setChange("model") },
          { label: "Runs on…", onSelect: () => setChange("runs-on") },
        ]
      : []),
    ...(agent.canManageAccess ? [{ label: "Access…", onSelect: () => setAccessOpen(true) }] : []),
    { label: "Sandbox…", onSelect: () => openSandboxForAgent(agent.id) },
    { label: "Upload avatar…", onSelect: () => avatarInput.current?.click() },
    ...(agent.avatarUrl
      ? [
          {
            label: "Clear avatar",
            onSelect: async () => {
              try {
                await setAgentAvatar(sessionId, agent.id, null, null);
                onChanged();
              } catch (err) {
                toast.error(`Couldn't clear avatar: ${errMsg(err)}`);
              }
            },
          },
        ]
      : []),
    { label: "Remove from workspace…", danger: true, onSelect: onRemove },
  ]);
  return (
    <li className="px-1" {...rm.rowProps}>
      <div className="ligus-listrow flex items-center gap-2">
        <label className="group/av relative shrink-0 cursor-pointer" data-tip="Upload an avatar for this agent">
          <Avatar
            name={agent.name}
            url={agent.avatarUrl}
            colorHex={agent.avatarColorHex}
            kind="agent"
            size={22}
          />
          <span
            aria-hidden
            className="absolute inset-0 rounded-[30%] opacity-0 transition-opacity group-hover/av:opacity-100"
            style={{ background: "color-mix(in srgb, var(--ligus-ink) 35%, transparent)" }}
          />
          <input
            ref={avatarInput}
            type="file"
            accept="image/*"
            aria-label={`Upload an avatar for @${agent.name}`}
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              try {
                const url = await fileToAvatarDataUrl(file);
                await setAgentAvatar(sessionId, agent.id, url, null);
                onChanged();
                toast.success("Agent avatar updated.");
              } catch (err) {
                toast.error(`Couldn't set avatar: ${errMsg(err)}`);
              }
            }}
          />
        </label>
        <span
          className="flex min-w-0 flex-1 items-baseline gap-1.5"
          data-tip={[
            agent.role,
            `Access: ${agent.canManageAccess ? accessSummary(agent) : accessLabel(agent)}`,
            agentHostText(agent.hostId, hosts),
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          <span className="shrink-0 truncate text-[13px] font-medium">@{agent.name}</span>
          <span className="min-w-0 flex-1 truncate text-[11.5px]" style={{ color: "var(--ligus-ink-soft)" }}>
            {agentModelLabel(agent.runtimeId, runtimes)}
            {isDefault ? " · default" : ""}
          </span>
        </span>
        <AgentHostState hostId={agent.hostId} hosts={hosts} />
        {rm.button}
      </div>
      {rm.menu}
      {endpoint && agent.canManageAccess && <EndpointNotice endpoint={endpoint} agentName={agent.name} rules={rules} onMoved={onChanged} />}
      {agent.placementNote && (
        <PlacementNotice agentName={agent.name} note={agent.placementNote} onMove={agent.canManageAccess ? () => setChange("runs-on") : undefined} />
      )}
      {accessOpen && (
        <Sheet title={`Access for @${agent.name}`} side="center" width={440} onClose={() => setAccessOpen(false)}>
          <AgentAccessEditor sessionId={sessionId} agent={agent} />
        </Sheet>
      )}
      {change && (
        <AddAgentSheet
          agent={{ id: agent.id, name: agent.name }}
          change={change}
          onClose={() => setChange(null)}
          onDone={() => onChanged()}
        />
      )}
    </li>
  );
}

function RuntimeRow({
  runtime,
  active,
  onSelect,
}: {
  runtime: RuntimeSummaryDto;
  active: boolean;
  onSelect?: () => void;
}) {
  return (
    <ListRow
      title={runtime.label}
      meta={`${runtime.location} · ${runtime.provider}`}
      tip={[
        runtime.endpoint,
        runtime.isManaged ? "A runtime you configured (vs. an auto-detected local CLI)" : null,
      ]
        .filter(Boolean)
        .join(" · ") || undefined}
      onClick={onSelect}
      selected={active}
      trailing={
        active ? (
          <span className="text-[11px] font-semibold" style={{ color: "var(--ligus-success-ink)" }}>
            active
          </span>
        ) : undefined
      }
    />
  );
}

// ─── Labels ──────────────────────────────────────────────────────────────────

export function fmtTokens(n: number): string {
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/// An agent's model as its row shows it ("claude-code / opus"), falling back
/// to the runtime id when the runtime isn't known here.
export function agentModelLabel(runtimeId: string, runtimes: RuntimeSummaryDto[]): string {
  const rt = runtimes.find((r) => r.id === runtimeId);
  return rt ? runtimePickerLabel(rt) : runtimeId;
}

export function runtimePickerLabel(runtime: RuntimeSummaryDto) {
  const provider = runtime.provider.trim();
  const model = runtime.model.trim();
  if (provider && model) return `${provider} / ${model}`;
  if (provider) return provider;
  if (model) return model;
  return runtime.label.trim() || runtime.name.trim() || "runtime";
}
