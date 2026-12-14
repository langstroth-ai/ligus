// Skills and vaults, as sections of the Agents & tools pane. Each was its
// own pane before; the Context pane's copies of both lists are gone, and a
// skill's rough token cost moved here as its row meta.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAgents, useSkills, useVaults, qk } from "@/lib/queries";
import { addVault, installSkill, previewVault, removeSkill, removeVault, type WorkspaceAgentDto } from "@/lib/ipc";
import { confirmThen } from "@/lib/confirm";
import { Sheet } from "@/components/kit/Sheet";
import { Button, EmptyHint, LinkButton, ListRow, RowList, Section } from "@/components/ui";
import { SubtleSelectField, fieldStyle } from "./RailFrame";
import { fmtTokens } from "./agentRows";

/** Human label for a skill/vault's agent targeting. Empty ⇒ every participant. */
export function targetLabel(agentIds: string[], agents: WorkspaceAgentDto[]): string {
  if (agentIds.length === 0) return "All agents";
  const names = agentIds.map((id) => agents.find((a) => a.id === id)?.name ?? "unknown");
  return names.join(", ");
}

/**
 * Compact multi-select of workspace agents for scoping a skill/vault. No
 * selection ⇒ global (primary + every agent). Colors route through --ligus-*.
 */
function AgentTargetPicker({
  agents,
  selected,
  onChange,
}: {
  agents: WorkspaceAgentDto[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div>
      <div className="mb-1 text-[11.5px]" style={{ color: "var(--ligus-ink-soft)" }}>
        Applies to {selected.length === 0 ? "all agents (global)" : `${selected.length} agent(s)`}
      </div>
      {agents.length === 0 ? (
        <div className="text-[11.5px]" style={{ color: "var(--ligus-ink-soft)" }}>
          No agents yet: applies to all.
        </div>
      ) : (
        <div
          className="max-h-32 space-y-1 overflow-auto rounded-xl p-2"
          style={{ background: "var(--ligus-mist)" }}
        >
          {agents.map((agent) => (
            <label key={agent.id} className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={selected.includes(agent.id)}
                onChange={() => toggle(agent.id)}
                style={{ accentColor: "var(--ligus-accent-cool)" }}
              />
              <span className="truncate">{agent.name}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}


/// What a skill costs in the prompt, roughly (four characters a token).
export function skillTokens(instructions: string): string {
  return `~${fmtTokens(Math.ceil(instructions.length / 4))} tokens`;
}

/// The mounted vaults: preview a source inline, remove it, or add one.
export function VaultsSection({ sessionId, adding, onAdding }: { sessionId: string; adding: boolean; onAdding: (v: boolean) => void }) {
  const qc = useQueryClient();
  const vaults = useVaults(sessionId);
  const agents = useAgents(sessionId);
  const [kind, setKind] = useState("github");
  const [reference, setReference] = useState("");
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ url: string; text: string } | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.vaults(sessionId) });
    void qc.invalidateQueries({ queryKey: ["context-telemetry", sessionId] });
  };
  const addVaultMutation = useMutation({
    mutationFn: () => addVault(sessionId, kind, reference.trim(), targetIds),
    onSuccess: () => {
      setReference("");
      setTargetIds([]);
      setError(null);
      onAdding(false);
      refresh();
    },
    onError: (mutationError) => setError(String(mutationError)),
  });
  const removeVaultMutation = useMutation({
    mutationFn: (url: string) => removeVault(sessionId, url),
    onSuccess: refresh,
  });
  const previewVaultMutation = useMutation({
    mutationFn: (url: string) => previewVault(url).then((text) => ({ url, text })),
    onSuccess: setPreview,
    onError: (mutationError) => setError(String(mutationError)),
  });
  const placeholder = kind === "https" ? "https://…/file.md" : "owner/repo/path.md@main";
  const list = vaults.data ?? [];

  return (
    <Section
      title="Vaults"
      help="pane.vaults"
      info="Reference material mounted into this chat. Agents read it; removing one frees its share of the context."
      action={<span className="text-[12.5px]"><LinkButton onClick={() => onAdding(true)}>Add</LinkButton></span>}
    >
      {list.length > 0 ? (
        <RowList label="Vaults">
          {list.map((vault) => (
            <ListRow
              key={vault.url}
              title={vault.label}
              meta={`${vault.kind} · ${targetLabel(vault.agentIds, agents.data ?? [])}`}
              tip={vault.url}
              onClick={() => (preview?.url === vault.url ? setPreview(null) : previewVaultMutation.mutate(vault.url))}
              selected={preview?.url === vault.url}
              actionsLabel={`Actions for ${vault.label}`}
              actions={[
                { label: "Preview", onSelect: () => previewVaultMutation.mutate(vault.url) },
                {
                  label: "Remove vault…",
                  danger: true,
                  onSelect: () => confirmThen("Remove this vault source?", () => removeVaultMutation.mutate(vault.url)),
                },
              ]}
            >
              {preview?.url === vault.url ? (
                <pre className="max-h-56 overflow-auto rounded-xl p-3 text-xs leading-5" style={{ background: "var(--ligus-mist)" }}>
                  {preview.text}
                </pre>
              ) : undefined}
            </ListRow>
          ))}
        </RowList>
      ) : (
        <EmptyHint text="No vaults mounted" />
      )}
      {adding && (
        <Sheet title="Add a vault" side="center" width={420} onClose={() => onAdding(false)}>
          <div className="space-y-2">
            <SubtleSelectField label="Vault source" value={kind} onChange={setKind}>
              <option value="github">GitHub</option>
              <option value="gitlab">GitLab</option>
              <option value="https">HTTPS</option>
            </SubtleSelectField>
            <input
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              placeholder={placeholder}
              aria-label="Vault reference"
              className="w-full rounded-xl border px-3 py-2 font-mono text-sm"
              style={fieldStyle}
            />
            <AgentTargetPicker agents={agents.data ?? []} selected={targetIds} onChange={setTargetIds} />
            {error && (
              <div className="text-xs" style={{ color: "var(--ligus-danger-ink)" }}>
                {error}
              </div>
            )}
            <Button variant="primary" disabled={!reference.trim() || addVaultMutation.isPending} onClick={() => addVaultMutation.mutate()}>
              Add
            </Button>
          </div>
        </Sheet>
      )}
    </Section>
  );
}

/// The skills injected into this chat's agents: open one to read its
/// instructions, remove it, or install one.
export function SkillsSection({ sessionId, adding, onAdding }: { sessionId: string; adding: boolean; onAdding: (v: boolean) => void }) {
  const [openSkill, setOpenSkill] = useState<string | null>(null);
  const qc = useQueryClient();
  const skills = useSkills(sessionId);
  const agents = useAgents(sessionId);
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.skills(sessionId) });
    void qc.invalidateQueries({ queryKey: ["context-telemetry", sessionId] });
  };
  const installSkillMutation = useMutation({
    mutationFn: () => installSkill(sessionId, name.trim(), source.trim(), targetIds),
    onSuccess: () => {
      setName("");
      setSource("");
      setTargetIds([]);
      setError(null);
      onAdding(false);
      refresh();
    },
    onError: (mutationError) => setError(String(mutationError)),
  });
  const removeSkillMutation = useMutation({
    mutationFn: (skillId: string) => removeSkill(sessionId, skillId),
    onSuccess: refresh,
  });
  const list = skills.data ?? [];

  return (
    <Section
      title="Skills"
      id="inspector-skills"
      help="pane.skills"
      info="Instruction bundles injected into the agents in this chat. Each one takes room in the prompt."
      action={<span className="text-[12.5px]"><LinkButton onClick={() => onAdding(true)}>Install</LinkButton></span>}
    >
      {list.length > 0 ? (
        <RowList label="Skills">
          {list.map((skill) => (
            <ListRow
              key={skill.id}
              title={skill.name}
              meta={`${skillTokens(skill.instructions)} · ${targetLabel(skill.agentIds, agents.data ?? [])}`}
              tip={skill.sourceUrl || undefined}
              onClick={() => setOpenSkill(openSkill === skill.id ? null : skill.id)}
              selected={openSkill === skill.id}
              actionsLabel={`Actions for ${skill.name}`}
              actions={[
                {
                  label: "Remove skill…",
                  danger: true,
                  onSelect: () => confirmThen("Remove this skill?", () => removeSkillMutation.mutate(skill.id)),
                },
              ]}
            >
              {openSkill === skill.id ? <div className="whitespace-pre-wrap px-1 text-xs leading-5 text-ink-soft">{skill.instructions}</div> : undefined}
            </ListRow>
          ))}
        </RowList>
      ) : (
        <EmptyHint text="No skills loaded" />
      )}
      {adding && (
        <Sheet title="Install a skill" side="center" width={420} onClose={() => onAdding(false)}>
          <div className="space-y-2">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Display name (optional)"
              aria-label="Skill name"
              className="w-full rounded-xl border px-3 py-2 text-sm"
              style={fieldStyle}
            />
            <input
              value={source}
              onChange={(event) => setSource(event.target.value)}
              placeholder="URL, GitHub blob URL or owner/repo/SKILL.md"
              aria-label="Skill source"
              className="w-full rounded-xl border px-3 py-2 font-mono text-sm"
              style={fieldStyle}
            />
            <AgentTargetPicker agents={agents.data ?? []} selected={targetIds} onChange={setTargetIds} />
            {error && (
              <div className="text-xs" style={{ color: "var(--ligus-danger-ink)" }}>
                {error}
              </div>
            )}
            <Button variant="primary" disabled={!source.trim() || installSkillMutation.isPending} onClick={() => installSkillMutation.mutate()}>
              Install
            </Button>
          </div>
        </Sheet>
      )}
    </Section>
  );
}
