//! Provider adapters — ported from `Providers.swift` / `RuntimeChatClient.swift`.
//!
//! - `anthropic` — Anthropic Messages API streaming (Phase 3)
//! - `openai` — OpenAI-compatible streaming: OpenAI/OpenRouter/custom gateways
//! - `ollama` — native Ollama API (`/api/chat`, `/api/show`, `/api/tags`, `/api/ps`, `/api/pull`, `/api/delete`): num_ctx, keep_alive, think, capability probe, model management
//! - `http` — connect/idle/retry policy shared by the HTTP clients
//! - `subprocess` — external CLI agents: aider/pi/claude-code (Phase 5 follow-up)
//! - `antigravity` / `copilot` — Google's `agy` and GitHub's `copilot` CLIs
//!   (subscription logins), on the shared `cli_agent` plumbing
//! - `thinking` — splits a reasoning model's `<think>` output from its reply
//! - `dispatch` — resolves + routes a turn to the right client by runtime

use std::time::Duration;

pub mod acp;
pub mod anthropic;
pub mod antigravity;
pub mod bounded;
pub mod claude_code;
pub mod cli_agent;
pub mod codex;
pub mod copilot;
pub mod dispatch;
pub mod http;
pub mod ollama;
pub mod openai;
pub mod subprocess;
pub mod thinking;
pub mod utf8_stream;

pub use anthropic::{AnthropicClient, ChatTurn, ProviderError};
pub use dispatch::{default_endpoint, stream, ResolvedRuntime, StreamActivity};
pub use ollama::{LocalModel, ModelCapabilities, OllamaClient, PullProgress, RunningModel};
pub use openai::{endpoint_host, OpenAiClient};

/// TCP connect timeout for HTTP providers. A remote box that is off, or a
/// Tailscale peer whose tunnel is down, should surface as an error in seconds —
/// not sit on the OS default (minutes) while the UI shows "thinking".
pub const HTTP_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

/// Env var overriding the per-turn *idle* timeout (seconds).
pub const IDLE_TIMEOUT_ENV: &str = "LIGUS_TURN_IDLE_TIMEOUT_SECS";

/// Idle timeout for a turn: how long a provider may produce *nothing* before
/// the turn is declared wedged. Any activity (a byte, a tool event) resets it,
/// so a long-but-active turn never trips it. Shared by the Claude Code bridge
/// and the HTTP providers so one knob (`LIGUS_TURN_IDLE_TIMEOUT_SECS`, default
/// 300) governs both. (#100)
pub fn turn_idle_timeout() -> Duration {
    env_secs(IDLE_TIMEOUT_ENV, 300)
}

/// A whole-second timeout from env var `name` (a positive integer), else
/// `default` seconds. Zero, junk or unset fall back to the default.
pub fn env_secs(name: &str, default: u64) -> Duration {
    Duration::from_secs(
        ligus_core::names::var(name)
            .ok()
            .and_then(|v| v.trim().parse().ok())
            .filter(|&s| s > 0)
            .unwrap_or(default),
    )
}
