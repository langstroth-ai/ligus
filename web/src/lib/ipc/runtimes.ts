import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";
import type { RuntimeSummaryDto } from "@/bindings/RuntimeSummaryDto";

/// Git branch + dirty count for the active workspace. Separate (lazy) command —
/// it shells out to git, so it's queried only where the pill is shown.
export interface GitStatus {
  branch: string | null;
  dirtyCount: number;
}
export const getGitStatus = () => invoke<GitStatus>("get_git_status");

export const listRuntimes = () => invoke<RuntimeSummaryDto[]>("list_runtimes");

export const addRuntime = (
  id: string,
  name: string,
  provider: string,
  location: string,
  endpoint: string,
  model: string,
  supportsTools: boolean,
  supportsEmbeddings: boolean,
  modelBaseUrl?: string | null,
  modelProviderId?: string | null,
  contextWindow?: number | null,
  keepAlive?: string | null,
  think?: boolean | null,
  maxToolRounds?: number | null,
  allowRemoteFileTools?: boolean | null,
  gateway?: string | null,
) =>
  invoke<void>("add_runtime", {
    id,
    name,
    provider,
    location,
    endpoint,
    model,
    supportsTools,
    supportsEmbeddings,
    modelBaseUrl: modelBaseUrl ?? null,
    modelProviderId: modelProviderId ?? null,
    contextWindow: contextWindow ?? null,
    keepAlive: keepAlive ?? null,
    think: think ?? null,
    maxToolRounds: maxToolRounds ?? null,
    allowRemoteFileTools: allowRemoteFileTools ?? null,
    gateway: gateway ?? null,
  });

/// Whether an endpoint's host is local or private (loopback, LAN, Tailscale,
/// link-local, *.local; not *.ts.net names, which Funnel can make public) —
/// Ligus's built-in file tools are only offered
/// to other endpoints with the runtime's explicit opt-in.
export const endpointIsPrivate = (endpoint: string) => invoke<boolean>("endpoint_is_private", { endpoint });

/// Ligus's built-in file tools for HTTP model runtimes (Settings → Permissions).
export type AgentToolSettings = {
  /// Offer read_file / list_dir / search (and edits where allowed).
  enabled: boolean;
  /// Allow edits when a turn runs in place (no isolated worktree).
  writeInPlace: boolean;
  /// Offer run_command (shell) where edits are allowed.
  runCommand: boolean;
};
export const getAgentToolSettings = () => invoke<AgentToolSettings>("get_agent_tool_settings");
export const setAgentToolSettings = (settings: AgentToolSettings) =>
  invoke<void>("set_agent_tool_settings", { settings });

/// Vault retrieval (Settings → Models). Empty embeddings URL/model = off, and
/// vaults are pasted into the system prompt as before. URLs take a base
/// (http://host:8080/v1) or the full /embeddings, /rerank endpoint.
export type RetrievalSettings = {
  embedUrl: string;
  embedModel: string;
  /// Optional; empty = rank by embedding similarity alone.
  rerankUrl: string;
  rerankModel: string;
  /// Passages added to each message.
  topK: number;
  /// Nearest chunks handed to the reranker.
  candidates: number;
};
export const getRetrievalSettings = () => invoke<RetrievalSettings>("get_retrieval_settings");
export const setRetrievalSettings = (settings: RetrievalSettings) =>
  invoke<void>("set_retrieval_settings", { settings });
/// Resolves with a short success line; rejects with what went wrong.
export const testRetrievalSettings = (settings: RetrievalSettings) =>
  invoke<string>("test_retrieval_settings", { settings });

/// Custom /summarize + /compact instructions ("" = using the built-in default,
/// which is returned so the UI can show it).
export interface ContextCommandsDto {
  summarizePrompt: string;
  compactPrompt: string;
  defaultPrompt: string;
}
export const getContextCommands = () =>
  invoke<ContextCommandsDto>("get_context_commands");
export const setContextCommands = (summarizePrompt: string, compactPrompt: string) =>
  invoke<void>("set_context_commands", { summarizePrompt, compactPrompt });

/// The "Quick tasks model": runtime id used for chat titles (null = same as
/// the chat's runtime).
export const getUtilityRuntime = () => invoke<string | null>("get_utility_runtime");
export const setUtilityRuntime = (runtimeId: string | null) =>
  invoke<void>("set_utility_runtime", { runtimeId });

export const removeRuntime = (runtimeId: string) =>
  invoke<void>("remove_runtime", { runtimeId });

export type RuntimeTestResult = {
  ok: boolean;
  latency_ms: number;
  reply: string;
  error: string | null;
  /// Native Ollama only: "tools · thinking · 40k max ctx" as reported by the server.
  capabilities?: string | null;
};

/// Preflight a runtime: sends a trivial prompt through the real dispatch path
/// and reports pass/fail + latency, so a CLI that hangs or isn't logged in shows
/// up here instead of as a silent "thinking forever" in chat.
export const testRuntime = (runtimeId: string) =>
  invoke<RuntimeTestResult>("test_runtime", { runtimeId });

// --- Ollama model management (Settings → Models → "Models on this server") ---

/// A model installed on an Ollama server, plus whether it's loaded right now.
export type OllamaModel = {
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  family: string;
  parameterSize: string;
  quantization: string;
  loaded: boolean;
  loadedContextLength: number | null;
  expiresAt: string | null;
};
export type OllamaModels = {
  /// Normalized server base URL; `ollama://pull` events carry the same string.
  base: string;
  host: string;
  models: OllamaModel[];
  /// Models with a pull already in flight on this server.
  pulling: string[];
};
/// Which server: an existing Ollama runtime's id, or a bare endpoint (the
/// add-runtime form, before a runtime exists). Both omitted = the Ollama
/// provider's saved base URL, else localhost.
export type OllamaServerRef = { runtimeId?: string | null; endpoint?: string | null };
const serverArgs = (s: OllamaServerRef) => ({
  runtimeId: s.runtimeId ?? null,
  endpoint: s.endpoint ?? null,
});

/// Installed + loaded models on the server (`/api/tags` + `/api/ps`).
export const listOllamaModels = (server: OllamaServerRef) =>
  invoke<OllamaModels>("ollama_list_models", serverArgs(server));
/// Start pulling (or updating) a model in the background; progress arrives on
/// `onOllamaPull`. Rejects if that model is already being pulled there.
export const pullOllamaModel = (server: OllamaServerRef, model: string) =>
  invoke<void>("ollama_pull_model", { ...serverArgs(server), model });
/// Cancel an in-flight pull (already-downloaded layers stay; re-pull resumes).
export const cancelOllamaPull = (server: OllamaServerRef, model: string) =>
  invoke<void>("ollama_cancel_pull", { ...serverArgs(server), model });
/// Remove an installed model from the server.
export const deleteOllamaModel = (server: OllamaServerRef, model: string) =>
  invoke<void>("ollama_delete_model", { ...serverArgs(server), model });

/// Pull progress. `done` / `error` / `canceled` are terminal; before that
/// `status` is the server's phase and `completed`/`total` are bytes of the
/// layer currently downloading.
export type OllamaPullEvent = {
  base: string;
  model: string;
  status: string;
  total?: number;
  completed?: number;
  done: boolean;
  canceled: boolean;
  error?: string;
};
export const onOllamaPull = (cb: (e: OllamaPullEvent) => void): Promise<UnlistenFn> =>
  listen<OllamaPullEvent>("ollama://pull", (evt) => cb(evt.payload));

/// Validate a provider's key at entry (no runtime needed): pings the provider
/// with a chosen/default model and reports pass/fail + latency + error. `model`
/// is optional — omit to use a safe default just to check the key.
export const probeProvider = (kind: string, model?: string, key?: string, baseUrl?: string) =>
  invoke<RuntimeTestResult>("probe_provider", {
    kind,
    model: model ?? null,
    key: key ?? null,
    baseUrl: baseUrl ?? null,
  });

export const setChatRuntime = (sessionId: string, runtimeId: string) =>
  invoke<void>("set_chat_runtime", { sessionId, runtimeId });

/// One model a runtime's harness offers.
export interface ModelOptionDto {
  id: string;
  label?: string | null;
}
/// A runtime's models (read-only listing, no quota; cached five minutes).
/// `complete`: a model not on the list won't run (agy, Ollama, a local
/// OpenAI-compatible server); only complete lists are checked before sending.
export interface RuntimeModelsDto {
  models: ModelOptionDto[];
  source: "live" | "catalog" | "aliases" | "none";
  complete: boolean;
  note?: string | null;
  error?: string | null;
  /// Models that failed as unavailable on this device this session.
  unavailable: string[];
}
/// List a runtime's models: by `runtimeId`, or (the add-runtime form) by
/// `provider` + `endpoint`. `refresh` skips the cache.
export const listRuntimeModels = (q: { runtimeId?: string; provider?: string; endpoint?: string; refresh?: boolean }) =>
  invoke<RuntimeModelsDto>("list_runtime_models", {
    runtimeId: q.runtimeId ?? null,
    provider: q.provider ?? null,
    endpoint: q.endpoint ?? null,
    refresh: q.refresh ?? null,
  });

/// A chat's model choice on this device, for the chat's runtime.
export interface ChatModelDto {
  runtimeId: string;
  /// null = the runtime's own model.
  model: string | null;
  /// The runtime's own model ("" = the harness default).
  runtimeModel: string;
  /// Every runtime's choice for this chat on this device (runtime id → model).
  choices: Record<string, string>;
  /// This device answers the chat's untagged messages (else another
  /// member's device does, with its own model).
  appliesHere: boolean;
}
export const getChatModel = (sessionId: string) => invoke<ChatModelDto>("get_chat_model", { sessionId });
/// Pick the model for one of the chat's runtimes on this device; null = Default.
export const setChatModel = (sessionId: string, runtimeId: string, model: string | null) =>
  invoke<void>("set_chat_model", { sessionId, runtimeId, model });

/// Why the chat's next untagged turn here would fail on its model.
export interface ModelProblemDto {
  runtimeId: string;
  model: string;
  reason: "unavailable" | "notListed";
}
export const chatModelProblem = (sessionId: string) =>
  invoke<ModelProblemDto | null>("chat_model_problem", { sessionId });

/// A turn on this device failed because its model isn't available.
export interface ModelUnavailableEvent {
  sessionId: string;
  runtimeId: string;
  model: string;
  message: string;
}
export const onModelUnavailable = (cb: (e: ModelUnavailableEvent) => void): Promise<UnlistenFn> =>
  listen<ModelUnavailableEvent>("chat://model-unavailable", (evt) => cb(evt.payload));

/// Selected Claude Code CLI model alias (`--model`); empty = the CLI default.
export const getClaudeCodeModel = () => invoke<string>("get_claude_code_model");
export const setClaudeCodeModel = (model: string) =>
  invoke<void>("set_claude_code_model", { model });

/// A model to offer for the local Claude Code CLI. `value` is passed to
/// `--model` verbatim (empty = the CLI's own default).
export interface ClaudeModelOption {
  value: string;
  label: string;
  description: string | null;
}
/// Base aliases merged with whatever Claude Code has cached as available for
/// this account (Fable, …), so the picker mirrors the CLI's own `/model` list.
/// Falls back to the base aliases if the CLI cache isn't present.
export const listClaudeCodeModels = () =>
  invoke<ClaudeModelOption[]>("list_claude_code_models");

/// Set the Primary Runtime's model (the default Anthropic model shown in
/// Settings → Models). Persisted; applies immediately.
export const setDefaultModel = (model: string) =>
  invoke<void>("set_default_model", { model });

/// Set which runtime new chats default to (the per-row "Set default" in
/// Settings → Models). Persisted; drives `isDefault` in listRuntimes.
export const setDefaultRuntime = (runtimeId: string) =>
  invoke<void>("set_default_runtime", { runtimeId });
