// Agents & tools: what the agents here can reach. This chat's runtime first
// (genuinely per chat), then the workspace's agents and MCP servers (tagged
// "workspace", edited in place through their row menus), then this chat's
// skills, vaults and workflow definitions.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { qk, useAgents, useMcpServers, useRules4Status, useRuntimes, useWorkspaceHosts } from "@/lib/queries";
import { installMcpServer, removeAgent, removeMcpServer, setChatRuntime, setMcpEnabled, type McpServerDto } from "@/lib/ipc";
import { SetupAction } from "@/components/setup/SetupAction";
import { PANE_DOCS } from "@/lib/docs";
import { confirmDialog } from "@/components/Dialog";
import { Avatar } from "@/components/Avatar";
import { PRIMARY_NAME, PRIMARY_HANDLE } from "@/lib/agent";
import { toast, errMsg } from "@/components/Toast";
import { confirmThen } from "@/lib/confirm";
import { openSetup } from "@/lib/nav";
import { Sheet } from "@/components/kit/Sheet";
import { Button, EmptyHint, ListRow, MetaTag, RowList, Section } from "@/components/ui";
import { FoundMcpList } from "@/components/FoundMcpList";
import { WorkflowDefinitionsSection } from "@/components/WorkflowsPane";
import { RailFrame, fieldStyle } from "./RailFrame";
import { AgentRosterRow, McpServerCard, RuntimeSwitcher, agentRemovalConsequences, runtimePickerLabel } from "./agentRows";
import { SkillsSection, VaultsSection } from "./skillsVaults";

export function ToolsPane({ sessionId, activeRuntimeId }: { sessionId: string; activeRuntimeId: string }) {
  const qc = useQueryClient();
  const runtimes = useRuntimes();
  const agents = useAgents(sessionId);
  const mcp = useMcpServers();
  const hosts = useWorkspaceHosts();
  const hostList = hosts.data ?? [];
  // Model server addresses on the workspace (rules 4 keeps them on hosts):
  // one quiet line under each agent that uses one.
  const rules4 = useRules4Status({ staleTime: 60_000 });
  const endpointOf = (agentId: string) => rules4.data?.endpointRuntimes.find((r) => r.agents.some((a) => a.id === agentId));
  const [mcpSource, setMcpSource] = useState("");
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [showInstallMcp, setShowInstallMcp] = useState(false);
  const [addingSkill, setAddingSkill] = useState(false);
  const [addingVault, setAddingVault] = useState(false);

  const removeAgentMutation = useMutation({
    mutationFn: (agentId: string) => removeAgent(sessionId, agentId),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.agents(sessionId) }),
    onError: (e) => toast.error(`Couldn't remove agent: ${errMsg(e)}`),
  });
  const installMcpMutation = useMutation({
    mutationFn: () => installMcpServer(mcpSource.trim()),
    onSuccess: () => {
      setMcpSource("");
      setMcpError(null);
      setShowInstallMcp(false);
      qc.invalidateQueries({ queryKey: qk.mcp() });
      toast.success("MCP server installed (disabled until you enable it).");
    },
    onError: (error) => {
      setMcpError(String(error));
      toast.error(`Couldn't install MCP server: ${errMsg(error)}`);
    },
  });
  const removeMcpMutation = useMutation({
    mutationFn: (serverId: string) => removeMcpServer(serverId),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.mcp() }),
    onError: (e) => toast.error(`Couldn't remove MCP server: ${errMsg(e)}`),
  });

  const selectRuntime = async (id: string) => {
    try {
      await setChatRuntime(sessionId, id);
      qc.invalidateQueries({ queryKey: qk.chat(sessionId) });
      qc.invalidateQueries({ queryKey: ["chats"] });
    } catch (e) {
      toast.error(`Couldn't switch runtime: ${errMsg(e)}`);
    }
  };
  const toggleMcp = async (server: McpServerDto, enabled: boolean) => {
    try {
      await setMcpEnabled(server.id, enabled);
      qc.invalidateQueries({ queryKey: qk.mcp() });
    } catch (e) {
      toast.error(`Couldn't ${enabled ? "enable" : "disable"} ${server.id}: ${errMsg(e)}`);
    }
  };

  const runtimeList = runtimes.data ?? [];
  const activeRuntime = runtimeList.find((r) => r.id === activeRuntimeId);
  const agentList = agents.data ?? [];
  const mcpList = mcp.data ?? [];

  return (
    <RailFrame
      title="Agents & tools"
      about="What the agents here can reach: this chat's runtime, the workspace's agents and tools, and this chat's skills, vaults and workflows."
      docs={PANE_DOCS.tools}
      primary={{ label: "Add an agent", onClick: () => openSetup("agent") }}
      more={[
        { label: "Install an MCP server…", onSelect: () => setShowInstallMcp(true) },
        { label: "Install a skill…", onSelect: () => setAddingSkill(true) },
        { label: "Add a vault…", onSelect: () => setAddingVault(true) },
      ]}
    >
      <Section title="This chat's runtime" help="chat.runtime" info="The runtime that answers untagged messages in this chat. Pick one here; it applies to this chat only. Manage runtimes in Settings → Models.">
        {runtimeList.length === 0 ? (
          <EmptyHint text="No runtime set for this chat yet: @ligus answers with this device's default" />
        ) : (
          <RuntimeSwitcher runtimes={runtimeList} activeId={activeRuntimeId} onSelect={(id) => void selectRuntime(id)} />
        )}
      </Section>

      <Section
        title="Agents"
        help="chat.agents"
        info="Agents you can @mention. The roster belongs to the workspace: changes here apply in every chat. Each agent runs on a host: this device, a box or a worker (listed under People & hosts)."
        tag={<MetaTag>workspace</MetaTag>}
      >
        <RowList label="Agents">
          {/* The default agent (@ligus) always exists: it answers untagged
              messages on this chat's runtime. It has no roster record, so no
              menu. A roster agent with the same handle IS the default (a
              legacy entry), so it's shown once. */}
          {!agentList.some((a) => a.name.toLowerCase() === PRIMARY_HANDLE) && (
            <ListRow
              leading={
                <Avatar
                  name={PRIMARY_NAME}
                  kind="agent"
                  host={activeRuntime?.location?.trim().toLowerCase() === "remote" ? "remote" : "local"}
                  size={22}
                />
              }
              title={`@${PRIMARY_HANDLE}`}
              meta={activeRuntime ? runtimePickerLabel(activeRuntime) : "default runtime"}
              tip="The default agent: answers untagged messages on this chat's runtime"
            />
          )}
          {agentList.map((agent) => (
            <AgentRosterRow
              key={agent.id}
              sessionId={sessionId}
              agent={agent}
              hosts={hostList}
              runtimes={runtimeList}
              isDefault={agent.name.toLowerCase() === PRIMARY_HANDLE}
              endpoint={endpointOf(agent.id)}
              rules={rules4.data?.rules ?? 0}
              onRemove={() =>
                void confirmDialog(agentRemovalConsequences(agent.name), {
                  title: `Remove @${agent.name}?`,
                  confirmLabel: "Remove agent",
                  danger: true,
                }).then((ok) => ok && removeAgentMutation.mutate(agent.id))
              }
              onChanged={() => qc.invalidateQueries({ queryKey: qk.agents(sessionId) })}
            />
          ))}
        </RowList>
      </Section>

      <Section
        title="Tools"
        help="tools.mcp"
        info="MCP servers give agents external tools. They stay inert until enabled. The list belongs to the workspace."
        tag={<MetaTag>workspace</MetaTag>}
      >
        {mcpList.length === 0 ? (
          <>
            <EmptyHint text="No MCP servers" action={<SetupAction flow="tool" />} />
            <FoundMcpList />
          </>
        ) : (
          <RowList label="MCP servers">
            {mcpList.map((server) => (
              <McpServerCard
                key={server.id}
                server={server}
                editable
                onToggle={(v) => toggleMcp(server, v)}
                onRemove={server.isManaged ? () => confirmThen("Remove this MCP server?", () => removeMcpMutation.mutate(server.id)) : undefined}
              />
            ))}
          </RowList>
        )}
      </Section>

      <SkillsSection sessionId={sessionId} adding={addingSkill} onAdding={setAddingSkill} />
      <VaultsSection sessionId={sessionId} adding={addingVault} onAdding={setAddingVault} />
      <WorkflowDefinitionsSection sessionId={sessionId} />

      {showInstallMcp && (
        <Sheet title="Install an MCP server" side="center" width={420} onClose={() => setShowInstallMcp(false)}>
          <div className="space-y-2">
            <input
              value={mcpSource}
              onChange={(event) => setMcpSource(event.target.value)}
              placeholder="URL, GitHub blob URL or owner/repo/mcp.json"
              aria-label="MCP server source"
              className="w-full rounded-xl border px-3 py-2 font-mono text-sm"
              style={fieldStyle}
            />
            {mcpError && (
              <div className="text-xs" style={{ color: "var(--ligus-danger-ink)" }}>
                {mcpError}
              </div>
            )}
            <Button variant="primary" disabled={!mcpSource.trim() || installMcpMutation.isPending} onClick={() => installMcpMutation.mutate()}>
              Install
            </Button>
          </div>
        </Sheet>
      )}
    </RailFrame>
  );
}
