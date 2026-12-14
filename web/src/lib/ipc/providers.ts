import { invoke } from "@tauri-apps/api/core";

/// Your profile: the random account id made on first launch (never a
/// provider id), name, picture, safety code (eight groups of four hex
/// characters people compare out of band) and commit email.
export interface ProfileDto {
  accountId: string;
  displayName: string;
  avatarUrl: string | null;
  safetyCode: string | null;
  gitEmail: string;
}
export const myProfile = () => invoke<ProfileDto>("my_profile");

/// Organization sign-in through langstroth-auth (device code). The session's
/// short-lived relay token replaces the static relay access token while it is
/// valid. It grants relay access only, never workspace membership.
export interface LigusAuthStatusDto {
  authUrl: string;
  tenant: string;
  sub: string;
  workspaces: string[];
  accessExpiresAt: number;
  active: boolean;
}
export interface LigusAuthStartDto {
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string | null;
  interval: number;
  expiresIn: number;
}
export const ligusAuthStatus = () => invoke<LigusAuthStatusDto | null>("ligus_auth_status");
export const ligusAuthStart = (url: string) => invoke<LigusAuthStartDto>("ligus_auth_start", { url });
/** "pending" | "slowDown" | "denied" | "expired" | "success" | "none" */
export const ligusAuthPoll = () => invoke<string>("ligus_auth_poll");
export const ligusAuthSignOut = () => invoke<void>("ligus_auth_sign_out");

/// What's installed/available on this machine, to drive first-run defaults.
export interface EnvDetectDto {
  claudeCode: boolean;
  codex: boolean;
  ollama: boolean;
  anthropicEnv: boolean;
  openaiEnv: boolean;
  gitName?: string | null;
  gitEmail?: string | null;
}
export const detectEnvironment = () => invoke<EnvDetectDto>("detect_environment");

/// A provider Ligus can reach right now (creds present or none needed), for the
/// one-click "detect & configure" setup flow.
export interface DetectedProviderDto {
  kind: string;
  label: string;
  source: string; // "saved" | "env" | "local" | "path"
  needsKey: boolean;
  addable: boolean; // can be turned into a runtime directly (hosted + ollama)
}
export const detectProviders = () => invoke<DetectedProviderDto[]>("detect_providers");

/// A subscription CLI agent on this machine (Google `agy`, GitHub `copilot`,
/// or a legacy `gemini` explained): installed, version, sign-in state, and
/// the exact login / install command. Detection never changes auth state;
/// `probe` also runs `agy models` (read-only) to confirm the Google sign-in.
export interface DetectedCliDto {
  id: string; // "antigravity" | "copilot" | "gemini"
  provider: string | null; // add_runtime provider; null = can't be driven
  label: string;
  binary: string;
  installed: boolean;
  path: string | null;
  version: string | null;
  login: "loggedIn" | "notLoggedIn" | "unknown";
  loginDetail: string;
  loginCommand: string;
  installCommand: string;
  supported: boolean;
  note: string;
  models: string[];
}
export const detectCliRuntimes = (probe = false) =>
  invoke<DetectedCliDto[]>("detect_cli_runtimes", { probe });

/// Portable config (ligus.toml): export the current runtime/agent/MCP setup +
/// defaults as TOML (no secrets), or import one to stamp a setup. import returns
/// a human summary.
export const exportConfig = () => invoke<string>("export_config");
export const importConfig = (tomlText: string) => invoke<string>("import_config", { tomlText });

/// LLM providers (connections): a backend kind + optional API key + base URL.
/// Runtimes (models) reference a provider for credentials/endpoint.
export interface ProviderDto {
  kind: string;
  name: string;
  needsKey: boolean;
  hasKey: boolean;
  supportsBaseUrl: boolean;
  baseUrl: string;
  note: string;
}
export const listProviders = () => invoke<ProviderDto[]>("list_providers");

/// A known OpenAI-compatible backend preset (Gemini, LM Studio, Groq, Azure, …)
/// for one-click runtime setup.
export interface ProviderPresetDto {
  label: string;
  provider: string; // the value `addRuntime` expects
  endpoint: string; // prefills the chat-completions URL
  needsKey: boolean;
  tools: boolean; // start the runtime with "Supports tools" on
}
export const listProviderPresets = () =>
  invoke<ProviderPresetDto[]>("list_provider_presets");

/// Ligus's defaults for a model family (role hint in the add-runtime form).
export interface ModelProfileDto {
  family: string;
  /// "agent" | "chat" | "utility" | "quality" | "embedding" | "rerank"; null
  /// when the family isn't a good default for any role.
  role: string | null;
  roleLabel: string | null;
  reasoning: "none" | "toggle" | "always-effort" | "always";
  tools: boolean;
  contextWindow: number;
  note: string;
}
/// The profile for a model id, or null when Ligus has none for its family.
export const modelProfileHint = (model: string) =>
  invoke<ModelProfileDto | null>("model_profile_hint", { model });
export const setProviderKey = (kind: string, key: string) =>
  invoke<void>("set_provider_key", { kind, key });
export const setProviderBaseUrl = (kind: string, baseUrl: string) =>
  invoke<void>("set_provider_base_url", { kind, baseUrl });
