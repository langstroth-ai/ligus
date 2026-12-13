//! Model Context Protocol client.
//!
//! Hand-rolled JSON-RPC rather than a heavy SDK dependency: `initialize` →
//! `notifications/initialized` → `tools/list` / `tools/call`, over stdio
//! (spawned server) or streamable HTTP.
//!
//! **Security gate:** an installed MCP server is
//! *inert until explicitly enabled*. Enabling is what launches the command /
//! opens the connection — [`McpRegistry`] never connects a disabled server.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use thiserror::Error;

const PROTOCOL_VERSION: &str = "2024-11-05";

#[derive(Debug, Error)]
pub enum McpError {
    #[error("server is disabled (enable it to connect)")]
    Disabled,
    #[error("transport error: {0}")]
    Transport(String),
    #[error("protocol error: {0}")]
    Protocol(String),
}

/// How to reach an MCP server.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum McpTransport {
    Stdio { command: String, args: Vec<String> },
    Http { url: String },
}

/// A configured MCP server. `enabled` defaults to `false` — the gate.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerSpec {
    pub id: String,
    pub transport: McpTransport,
    #[serde(default)]
    pub enabled: bool,
    /// Optional bearer token for an authenticated HTTP server. Sent as
    /// `Authorization: Bearer`. `None` for open/stdio servers. Resolved when
    /// the registry is assembled, from device-local secrets (a static token
    /// the user saved, or an OAuth token — see [`resolve_bearer`]).
    ///
    /// **Never serialized**: specs are written to workspace catalogs and
    /// portable exports, so the secret is skipped on the way out. It is still
    /// accepted on the way in, for back-compat with hand-edited catalogs.
    /// `Debug` redacts it too.
    #[serde(default, skip_serializing)]
    pub auth: Option<String>,
    /// The workspace agents whose turns may reach it; empty: every agent.
    /// Device-local (the host copies it from [`McpReach`] when it assembles
    /// its servers) and **never read from or written to** a catalog, so no
    /// commit can widen it. [`crate::turn_engine::mcp::tool_set`] drops a
    /// server whose list doesn't name the turn's agent.
    #[serde(skip)]
    pub agents: Vec<uuid::Uuid>,
}

impl McpServerSpec {
    /// A disabled server with no token and every agent's reach.
    pub fn new(id: impl Into<String>, transport: McpTransport) -> Self {
        McpServerSpec { id: id.into(), transport, enabled: false, auth: None, agents: Vec::new() }
    }

    /// Whether a turn of `agent` (`None`: not a workspace agent, the
    /// default agent) may be offered this server. Fail-closed: a server
    /// limited to some agents is never offered to a turn without one.
    pub fn reaches(&self, agent: Option<uuid::Uuid>) -> bool {
        self.agents.is_empty() || agent.is_some_and(|a| self.agents.contains(&a))
    }
}

/// Which agents may reach which MCP server, per workspace: device-local
/// (`<data dir>/mcp-reach.json`), never synced or committed. A server not
/// listed reaches every agent.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpReach(pub std::collections::BTreeMap<uuid::Uuid, std::collections::BTreeMap<String, Vec<uuid::Uuid>>>);

impl McpReach {
    pub const FILE: &'static str = "mcp-reach.json";

    /// The file in `data_dir`. A missing file is empty. An unreadable or
    /// malformed one is an error: the caller must not fall back to "every
    /// agent" (that would widen what the person chose).
    pub fn load(data_dir: &std::path::Path) -> Result<Self, String> {
        match std::fs::read(data_dir.join(Self::FILE)) {
            Ok(b) => serde_json::from_slice(&b).map_err(|e| format!("{}: {e}", Self::FILE)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(format!("{}: {e}", Self::FILE)),
        }
    }

    /// Write it (owner-only, atomically).
    pub fn save(&self, data_dir: &std::path::Path) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        crate::private_file::write_private_atomic(&data_dir.join(Self::FILE), &bytes).map_err(|e| e.to_string())
    }

    pub fn get(&self, ws: uuid::Uuid, server: &str) -> Vec<uuid::Uuid> {
        self.0.get(&ws).and_then(|m| m.get(server)).cloned().unwrap_or_default()
    }

    /// Set (empty: every agent) one server's reach.
    pub fn set(&mut self, ws: uuid::Uuid, server: &str, agents: &[uuid::Uuid]) {
        let m = self.0.entry(ws).or_default();
        if agents.is_empty() {
            m.remove(server);
        } else {
            let mut a = agents.to_vec();
            a.sort();
            a.dedup();
            m.insert(server.to_string(), a);
        }
        if m.is_empty() {
            self.0.remove(&ws);
        }
    }

    /// Copy the reach onto `servers` of workspace `ws`.
    pub fn apply(&self, ws: uuid::Uuid, servers: &mut [McpServerSpec]) {
        for s in servers {
            s.agents = self.get(ws, &s.id);
        }
    }
}

impl std::fmt::Debug for McpServerSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("McpServerSpec")
            .field("id", &self.id)
            .field("transport", &self.transport)
            .field("enabled", &self.enabled)
            .field("auth", &self.auth.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}

/// Normalize a user-entered static bearer token: trims whitespace and strips a
/// pasted `Bearer ` prefix. `Ok(None)` = empty (clear the token). Rejects a
/// token with inner whitespace/control characters (never a valid header value;
/// a line break would be header injection). The error never echoes the token.
pub fn normalize_bearer_token(raw: &str) -> Result<Option<String>, String> {
    let mut t = raw.trim();
    if t.len() >= 7 && t.is_char_boundary(7) && t[..7].eq_ignore_ascii_case("bearer ") {
        t = t[7..].trim_start();
    }
    if t.is_empty() || t.eq_ignore_ascii_case("bearer") {
        return Ok(None);
    }
    if t.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("bearer token must not contain spaces or line breaks".into());
    }
    Ok(Some(t.to_string()))
}

/// Pick the bearer token for one HTTP MCP server. Precedence:
///
/// 1. a **static token** the user saved for this server (device-local) — an
///    explicit choice, so it wins;
/// 2. a token already on the spec (legacy hand-edited catalog, or the
///    headless worker's `token_env`);
/// 3. an **OAuth** access token from the Connect flow.
///
/// Blank values count as unset at every level.
pub fn resolve_bearer(
    static_token: Option<&str>,
    spec_auth: Option<&str>,
    oauth_token: Option<&str>,
) -> Option<String> {
    [static_token, spec_auth, oauth_token]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|t| !t.is_empty())
        .map(str::to_string)
}

/// A tool advertised by a server.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpTool {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub input_schema: Value,
}

// ---------------------------------------------------------------------------
// JSON-RPC helpers (pure)
// ---------------------------------------------------------------------------

/// Build a JSON-RPC 2.0 request object.
pub fn jsonrpc_request(id: u64, method: &str, params: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
}

fn initialize_params() -> Value {
    json!({
        "protocolVersion": PROTOCOL_VERSION,
        "capabilities": {},
        "clientInfo": { "name": "ligus", "version": env!("CARGO_PKG_VERSION") }
    })
}

/// Parse the `result` of a `tools/list` response into [`McpTool`]s.
pub fn parse_tools(result: &Value) -> Vec<McpTool> {
    result
        .get("tools")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|t| {
                    Some(McpTool {
                        name: t.get("name")?.as_str()?.to_string(),
                        description: t
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                        input_schema: t.get("inputSchema").cloned().unwrap_or(Value::Null),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Whether an MCP tool, by its name, runs shell commands (`bash`, `shell`,
/// `exec`, `run_command`, `terminal`, ...). A server offering one is a shell
/// as much as `run_command` is, so a turn without the shell (Phase C, the
/// Owner's) doesn't get it. Names only: a server can always call a shell
/// something else, so this flags the common ones, it doesn't prove absence.
pub fn is_shell_tool(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    let words: Vec<&str> = n.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect();
    const WORDS: &[&str] = &["bash", "sh", "zsh", "fish", "shell", "powershell", "pwsh", "cmd", "terminal", "exec", "subprocess", "repl"];
    if words.iter().any(|w| WORDS.contains(w)) {
        return true;
    }
    // Joined forms (`runcommand`, `executecommand`, `runshell`, `shellexec`).
    let joined: String = words.concat();
    [
        "runcommand",
        "runcmd",
        "executecommand",
        "execcommand",
        "runshell",
        "shellexec",
        "runterminal",
        "terminalcommand",
        "runscript",
        "runprocess",
        "startprocess",
    ]
    .iter()
    .any(|f| joined == *f || joined.starts_with(f) || joined.ends_with(f))
        || joined == "execute"
        || ["bash", "shell", "terminal", "powershell"].iter().any(|f| joined.contains(f))
}

/// The tools in `tools` that run shell commands ([`is_shell_tool`]).
pub fn shell_tool_names(tools: &[McpTool]) -> Vec<String> {
    tools.iter().filter(|t| is_shell_tool(&t.name)).map(|t| t.name.clone()).collect()
}

// ---------------------------------------------------------------------------
// Registry + gate
// ---------------------------------------------------------------------------

/// Env var overriding how long a stdio MCP server may take to answer
/// `initialize` (seconds). Generous by default: a first `npx -y` run
/// downloads the package before the server can answer.
pub const MCP_INIT_TIMEOUT_ENV: &str = "LIGUS_MCP_INIT_TIMEOUT_SECS";
const STDIO_INIT_DEFAULT_SECS: u64 = 180;
/// Env var overriding how long one stdio MCP request (`tools/list`,
/// `tools/call`) may take (seconds).
pub const MCP_CALL_TIMEOUT_ENV: &str = "LIGUS_MCP_CALL_TIMEOUT_SECS";
const STDIO_CALL_DEFAULT_SECS: u64 = 600;
/// How much of a stdio MCP server's stderr (its tail) an error carries.
const STDERR_TAIL_BYTES: usize = 2048;

/// Methods that are safe to send again on a fresh session after the first
/// attempt may have reached the server. `tools/call` is never one: a tool
/// may have side effects.
fn retry_safe(method: &str) -> bool {
    matches!(method, "tools/list" | "resources/list" | "prompts/list" | "ping")
}

type SessionSlot = std::sync::Arc<tokio::sync::Mutex<Option<StdioMcpSession>>>;
type SessionPool = std::sync::Arc<tokio::sync::Mutex<std::collections::HashMap<String, SessionSlot>>>;

/// The set of configured MCP servers. Only enabled servers may be connected.
/// Keeps persistent stdio MCP sessions alive per server id so stateful servers
/// preserve state across `list_tools` and `call_tool` invocations.
#[derive(Clone)]
pub struct McpRegistry {
    pub servers: Vec<McpServerSpec>,
    stdio_init_timeout: std::time::Duration,
    stdio_timeout: std::time::Duration,
    sessions: SessionPool,
}

impl std::fmt::Debug for McpRegistry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("McpRegistry")
            .field("servers", &self.servers)
            .field("stdio_init_timeout", &self.stdio_init_timeout)
            .field("stdio_timeout", &self.stdio_timeout)
            .finish_non_exhaustive()
    }
}

impl Default for McpRegistry {
    fn default() -> Self {
        Self::new(Vec::new())
    }
}

impl McpRegistry {
    pub fn new(servers: Vec<McpServerSpec>) -> Self {
        Self {
            servers,
            stdio_init_timeout: crate::provider::env_secs(MCP_INIT_TIMEOUT_ENV, STDIO_INIT_DEFAULT_SECS),
            stdio_timeout: crate::provider::env_secs(MCP_CALL_TIMEOUT_ENV, STDIO_CALL_DEFAULT_SECS),
            sessions: std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        }
    }

    /// Override the timeout for stdio MCP handshakes and requests (both).
    pub fn with_stdio_timeout(mut self, timeout: std::time::Duration) -> Self {
        self.stdio_init_timeout = timeout;
        self.stdio_timeout = timeout;
        self
    }

    /// Servers the user has explicitly enabled — the only ones we ever connect.
    pub fn enabled(&self) -> impl Iterator<Item = &McpServerSpec> {
        self.servers.iter().filter(|s| s.enabled)
    }

    /// List tools for a server. Enforces the gate: a disabled server is never
    /// launched/connected.
    pub async fn list_tools(&self, id: &str) -> Result<Vec<McpTool>, McpError> {
        let spec = self.enabled_spec(id)?;
        match &spec.transport {
            McpTransport::Http { url } => list_tools_http(url, spec.auth.as_deref()).await,
            McpTransport::Stdio { command, args } => {
                let result = self.stdio_request(id, command, args, "tools/list", json!({})).await?;
                Ok(parse_tools(&result))
            }
        }
    }

    /// List every tool across all enabled servers, tagged with their server id
    /// (so a tool call can be routed back). Errors from one server are logged
    /// and skipped so a single bad server doesn't break the rest.
    pub async fn list_all_tools(&self) -> Vec<(String, McpTool)> {
        let mut out = Vec::new();
        for spec in self.enabled() {
            match self.list_tools(&spec.id).await {
                Ok(tools) => {
                    for tool in tools {
                        out.push((spec.id.clone(), tool));
                    }
                }
                Err(e) => {
                    tracing::warn!(target: "mcp", server = %spec.id, "couldn't list tools of MCP server {}: {e}", spec.id);
                }
            }
        }
        out
    }

    /// Call a tool on an enabled server (gate-enforced) and return its text
    /// result.
    pub async fn call_tool(
        &self,
        server_id: &str,
        tool: &str,
        arguments: &Value,
    ) -> Result<String, McpError> {
        Ok(parse_tool_result(&self.call_tool_result(server_id, tool, arguments).await?))
    }

    /// Call a tool on an enabled server (gate-enforced) and return the whole
    /// `tools/call` result object (`content`, `structuredContent`, `isError`),
    /// for callers that read structured output. A JSON-RPC `error` reply is
    /// an [`McpError::Protocol`] carrying the server's message.
    pub async fn call_tool_result(
        &self,
        server_id: &str,
        tool: &str,
        arguments: &Value,
    ) -> Result<Value, McpError> {
        let spec = self.enabled_spec(server_id)?;
        match &spec.transport {
            McpTransport::Http { url } => {
                call_tool_http(url, spec.auth.as_deref(), tool, arguments).await
            }
            McpTransport::Stdio { command, args } => {
                self.stdio_request(server_id, command, args, "tools/call", tools_call_params(tool, arguments))
                    .await
            }
        }
    }

    async fn session_slot(&self, id: &str) -> SessionSlot {
        let mut pool = self.sessions.lock().await;
        pool.entry(id.to_string())
            .or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(None)))
            .clone()
    }

    async fn stdio_request(
        &self,
        id: &str,
        command: &str,
        args: &[String],
        method: &str,
        params: Value,
    ) -> Result<Value, McpError> {
        let slot = self.session_slot(id).await;
        let mut guard = slot.lock().await;
        // Reuse a live session when present. Send again on a fresh session
        // only when the request provably never reached the old one (it had
        // exited, or the write failed), or when the method is safe to repeat.
        // A `tools/call` that may have run is never sent twice.
        if let Some(session) = guard.as_mut() {
            match session.request(method, params.clone(), self.stdio_timeout).await {
                Ok(v) => return Ok(v),
                Err(SessionError::NotSent(_)) => *guard = None,
                Err(SessionError::Failed(McpError::Protocol(msg))) => return Err(McpError::Protocol(msg)),
                Err(SessionError::TimedOut(e)) => {
                    *guard = None;
                    return Err(e);
                }
                Err(SessionError::Failed(e)) => {
                    *guard = None;
                    if !retry_safe(method) {
                        return Err(e);
                    }
                }
            }
        }
        let mut session = StdioMcpSession::connect(command, args, self.stdio_init_timeout).await?;
        match session.request(method, params, self.stdio_timeout).await {
            Ok(v) => {
                *guard = Some(session);
                Ok(v)
            }
            Err(SessionError::Failed(McpError::Protocol(msg))) => {
                // Server is still healthy; keep the initialized session alive.
                *guard = Some(session);
                Err(McpError::Protocol(msg))
            }
            // Transport/timeout error: dropping the session ends its process group.
            Err(e) => Err(e.into_inner()),
        }
    }

    fn enabled_spec(&self, id: &str) -> Result<&McpServerSpec, McpError> {
        let spec = self
            .servers
            .iter()
            .find(|s| s.id == id)
            .ok_or_else(|| McpError::Transport(format!("unknown server {id}")))?;
        if !spec.enabled {
            return Err(McpError::Disabled);
        }
        Ok(spec)
    }
}

/// Extract the text from a `tools/call` result (`result.content[].text`).
pub fn parse_tool_result(result: &Value) -> String {
    result
        .get("content")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|c| c.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

fn tools_call_params(tool: &str, arguments: &Value) -> Value {
    json!({ "name": tool, "arguments": arguments })
}

// ---------------------------------------------------------------------------
// Transports (integration-only; the JSON-RPC handshake mirrors the spec)
// ---------------------------------------------------------------------------

/// One JSON-RPC round-trip over Streamable HTTP. Sends the request with bearer
/// auth + session id (when present), accepts either a plain JSON body or an SSE
/// (`text/event-stream`) reply, and returns the JSON-RPC response plus any
/// session id the server assigned (`Mcp-Session-Id` response header, e.g. on
/// `initialize`).
async fn http_send(
    http: &reqwest::Client,
    url: &str,
    auth: Option<&str>,
    session: Option<&str>,
    request: &Value,
) -> Result<(Value, Option<String>), McpError> {
    let mut req = http
        .post(url)
        .header(reqwest::header::ACCEPT, "application/json, text/event-stream")
        .json(request);
    if let Some(token) = auth {
        req = req.bearer_auth(token);
    }
    if let Some(sid) = session {
        req = req.header("Mcp-Session-Id", sid);
    }
    // Without the URL: a check or a log line must never carry a path or query.
    let resp = req.send().await.map_err(|e| McpError::Transport(e.without_url().to_string()))?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        // OAuth hook (task #147): a 401 here is where we'd run the auth flow.
        return Err(McpError::Transport(
            "unauthorized (401) — this server requires authentication".into(),
        ));
    }
    if !resp.status().is_success() {
        return Err(McpError::Transport(format!("http {}", resp.status())));
    }
    let new_session = resp
        .headers()
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let is_sse = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|c| c.contains("text/event-stream"))
        .unwrap_or(false);
    let want_id = request.get("id").and_then(Value::as_u64);
    let body = resp.text().await.map_err(|e| McpError::Transport(e.without_url().to_string()))?;
    let value = if is_sse {
        parse_sse_jsonrpc(&body, want_id)
            .ok_or_else(|| McpError::Protocol("no matching JSON-RPC response in SSE stream".into()))?
    } else {
        serde_json::from_str(&body).map_err(|e| McpError::Protocol(e.to_string()))?
    };
    Ok((value, new_session))
}

/// Extract the JSON-RPC response with `id` from an SSE (`text/event-stream`)
/// body: split into events on blank lines, concatenate each event's `data:`
/// lines, parse as JSON, and return the first object whose `id` matches (or the
/// first JSON object when `id` is `None`). Pure — unit-tested.
pub fn parse_sse_jsonrpc(body: &str, id: Option<u64>) -> Option<Value> {
    let mut events: Vec<String> = Vec::new();
    let mut data = String::new();
    for line in body.lines() {
        if let Some(rest) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(rest.strip_prefix(' ').unwrap_or(rest));
        } else if line.trim().is_empty() && !data.is_empty() {
            events.push(std::mem::take(&mut data));
        }
    }
    if !data.is_empty() {
        events.push(data);
    }
    for ev in events {
        let Ok(v) = serde_json::from_str::<Value>(&ev) else { continue };
        match id {
            None => return Some(v),
            Some(want) if v.get("id").and_then(Value::as_u64) == Some(want) => return Some(v),
            _ => {}
        }
    }
    None
}

async fn list_tools_http(url: &str, auth: Option<&str>) -> Result<Vec<McpTool>, McpError> {
    let http = ligus_forge::new_http_client();
    let (_, session) =
        http_send(&http, url, auth, None, &jsonrpc_request(1, "initialize", initialize_params())).await?;
    let (value, _) =
        http_send(&http, url, auth, session.as_deref(), &jsonrpc_request(2, "tools/list", json!({}))).await?;
    let result = value
        .get("result")
        .ok_or_else(|| McpError::Protocol("missing result".into()))?;
    Ok(parse_tools(result))
}

async fn call_tool_http(
    url: &str,
    auth: Option<&str>,
    tool: &str,
    arguments: &Value,
) -> Result<Value, McpError> {
    let http = ligus_forge::new_http_client();
    let (_, session) =
        http_send(&http, url, auth, None, &jsonrpc_request(1, "initialize", initialize_params())).await?;
    let (value, _) = http_send(
        &http,
        url,
        auth,
        session.as_deref(),
        &jsonrpc_request(2, "tools/call", tools_call_params(tool, arguments)),
    )
    .await?;
    rpc_result(value)
}

/// The `result` of a JSON-RPC reply, or its `error` message.
fn rpc_result(mut value: Value) -> Result<Value, McpError> {
    if let Some(result) = value.get_mut("result") {
        return Ok(result.take());
    }
    match value.get("error") {
        Some(e) => Err(McpError::Protocol(
            e.get("message").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| e.to_string()),
        )),
        None => Err(McpError::Protocol("missing result".into())),
    }
}

/// Why a request on a live stdio session failed, and whether it can have
/// reached the server.
#[derive(Debug)]
enum SessionError {
    /// The server never got the request: it had exited, or the write to its
    /// stdin failed before a whole line went through.
    NotSent(McpError),
    /// The request went out and no answer came in time.
    TimedOut(McpError),
    /// The request went out (it may have run), then the session failed, or
    /// the server answered with a JSON-RPC error (`Protocol`).
    Failed(McpError),
}

impl SessionError {
    fn into_inner(self) -> McpError {
        match self {
            SessionError::NotSent(e) | SessionError::TimedOut(e) | SessionError::Failed(e) => e,
        }
    }
}

/// The last [`STDERR_TAIL_BYTES`] a stdio MCP server wrote to stderr, kept
/// while the server runs so an error can say what the server said.
#[derive(Clone, Default)]
struct StderrTail(std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<u8>>>);

impl StderrTail {
    fn push(&self, bytes: &[u8]) {
        let mut q = self.0.lock().unwrap_or_else(|e| e.into_inner());
        q.extend(bytes);
        let over = q.len().saturating_sub(STDERR_TAIL_BYTES);
        q.drain(..over);
    }

    /// The tail as text, secrets masked; `None` when the server wrote nothing.
    fn text(&self) -> Option<String> {
        let q = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let (a, b) = q.as_slices();
        let raw = String::from_utf8_lossy(&[a, b].concat()).into_owned();
        let t = raw.trim();
        (!t.is_empty()).then(|| crate::secret_redact::redacted(t))
    }
}

struct StdioMcpSession {
    child: tokio::process::Child,
    group: crate::executor::ProcessGroup,
    _sandbox: crate::executor::TurnGuard,
    stdin: tokio::process::ChildStdin,
    lines: crate::provider::bounded::BoundedLines<tokio::io::BufReader<tokio::process::ChildStdout>>,
    stderr_task: Option<tokio::task::JoinHandle<()>>,
    stderr_tail: StderrTail,
    next_id: u64,
}

impl Drop for StdioMcpSession {
    fn drop(&mut self) {
        self.group.end();
        if let Some(t) = self.stderr_task.take() {
            t.abort();
        }
    }
}

impl StdioMcpSession {
    async fn connect(
        command: &str,
        args: &[String],
        timeout: std::time::Duration,
    ) -> Result<Self, McpError> {
        use tokio::io::{AsyncReadExt, BufReader};

        // Confined like an agent's child: no Ligus data or keys, an allow-listed
        // env, writes only in its scratch dir (its cwd). Dropping the session
        // ends its whole process group (`ProcessGroup`).
        let spec = crate::executor::SpawnSpec::new(crate::executor::Purpose::McpServer, command, args);
        let (mut cmd, sandbox) = crate::executor::tokio_command(spec)
            .map_err(|e| McpError::Transport(format!("sandbox {command}: {e}")))?;
        cmd.stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        crate::provider::subprocess::suppress_console_window(&mut cmd);
        let mut child = cmd
            .spawn()
            .map_err(|e| McpError::Transport(format!("spawn {command}: {e}")))?;
        let group = crate::executor::ProcessGroup::of(&child);
        let stdin = child.stdin.take().ok_or_else(|| McpError::Transport("no stdin".into()))?;
        let stdout = child.stdout.take().ok_or_else(|| McpError::Transport("no stdout".into()))?;
        let stderr_tail = StderrTail::default();
        // Drain stderr for the server's whole life (a full pipe would block
        // it), keeping only the tail.
        let stderr_task = child.stderr.take().map(|mut e| {
            let tail = stderr_tail.clone();
            tokio::spawn(async move {
                let mut chunk = vec![0u8; 8 * 1024];
                while let Ok(n) = e.read(&mut chunk).await {
                    if n == 0 {
                        break;
                    }
                    tail.push(&chunk[..n]);
                }
            })
        });
        let mut session = Self {
            child,
            group,
            _sandbox: sandbox,
            stdin,
            lines: crate::provider::bounded::BoundedLines::new(BufReader::new(stdout)),
            stderr_task,
            stderr_tail,
            next_id: 2,
        };

        // Strict MCP handshake: send `initialize` (id 1), await the server's
        // `initialize` response before sending `notifications/initialized`.
        let handshake = async {
            session.write_json(&jsonrpc_request(1, "initialize", initialize_params())).await?;
            let init_val = session.read_response(1, timeout, "initialize").await.map_err(SessionError::into_inner)?;
            rpc_result(init_val)?;
            session
                .write_json(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized", "params": {} }))
                .await
        };
        match handshake.await {
            Ok(()) => Ok(session),
            Err(McpError::Transport(msg)) => Err(McpError::Transport(session.with_stderr(msg).await)),
            Err(e) => Err(e),
        }
    }

    /// `msg` with the tail of the server's stderr appended, when it wrote any.
    /// Waits briefly for a server that just exited to finish writing it.
    async fn with_stderr(&mut self, msg: String) -> String {
        if let Some(t) = self.stderr_task.as_mut() {
            if tokio::time::timeout(std::time::Duration::from_millis(250), t).await.is_ok() {
                self.stderr_task = None;
            }
        }
        match self.stderr_tail.text() {
            Some(tail) => format!("{msg}; server stderr (tail): {tail}"),
            None => msg,
        }
    }

    async fn write_json(&mut self, msg: &Value) -> Result<(), McpError> {
        use tokio::io::AsyncWriteExt;
        let line = format!("{}\n", serde_json::to_string(msg).map_err(|e| McpError::Protocol(e.to_string()))?);
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| McpError::Transport(format!("write to MCP server: {e}")))?;
        self.stdin
            .flush()
            .await
            .map_err(|e| McpError::Transport(format!("write to MCP server: {e}")))?;
        Ok(())
    }

    async fn read_response(
        &mut self,
        want_id: u64,
        timeout: std::time::Duration,
        what: &str,
    ) -> Result<Value, SessionError> {
        let fut = async {
            while let Some(line) = self
                .lines
                .next_line()
                .await
                .map_err(|e| McpError::Transport(e.to_string()))?
            {
                if let Ok(value) = serde_json::from_str::<Value>(&line) {
                    if value.get("id").and_then(Value::as_u64) == Some(want_id) {
                        return Ok(value);
                    }
                }
            }
            Err(McpError::Transport(format!("no {what} response (server closed stdout)")))
        };
        match tokio::time::timeout(timeout, fut).await {
            Ok(Ok(v)) => Ok(v),
            Ok(Err(e)) => Err(SessionError::Failed(e)),
            Err(_) => Err(SessionError::TimedOut(McpError::Transport(format!(
                "MCP {what} timed out after {}ms",
                timeout.as_millis()
            )))),
        }
    }

    async fn request(
        &mut self,
        method: &str,
        params: Value,
        timeout: std::time::Duration,
    ) -> Result<Value, SessionError> {
        // A server that already exited can't have seen this request.
        if let Ok(Some(status)) = self.child.try_wait() {
            let msg = self.with_stderr(format!("MCP server exited ({status})")).await;
            return Err(SessionError::NotSent(McpError::Transport(msg)));
        }
        let id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);
        // A failed write never delivered a whole line, and the server reads
        // line-framed JSON-RPC, so it can't have acted on it.
        if let Err(e) = self.write_json(&jsonrpc_request(id, method, params)).await {
            return Err(match e {
                McpError::Transport(msg) => SessionError::NotSent(McpError::Transport(self.with_stderr(msg).await)),
                other => SessionError::NotSent(other),
            });
        }
        let value = match self.read_response(id, timeout, method).await {
            Ok(v) => v,
            Err(SessionError::Failed(McpError::Transport(msg))) => {
                return Err(SessionError::Failed(McpError::Transport(self.with_stderr(msg).await)))
            }
            Err(SessionError::TimedOut(McpError::Transport(msg))) => {
                return Err(SessionError::TimedOut(McpError::Transport(self.with_stderr(msg).await)))
            }
            Err(e) => return Err(e),
        };
        rpc_result(value).map_err(SessionError::Failed)
    }
}

/// Convert MCP tools into the JSON tool definitions a provider's tool API
/// expects (Anthropic/OpenAI both accept name + description + JSON schema).
/// The actual tool-call execution loop is a Phase 6 follow-up.
pub fn tools_as_provider_json(tools: &[McpTool]) -> Vec<Value> {
    tools
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": t.description,
                "input_schema": t.input_schema,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_read_only_methods_are_resent() {
        assert!(retry_safe("tools/list"));
        assert!(!retry_safe("tools/call"));
        assert!(!retry_safe("initialize"));
    }

    #[test]
    fn stderr_tail_keeps_the_last_bytes() {
        let tail = StderrTail::default();
        assert_eq!(tail.text(), None);
        tail.push(&vec![b'a'; STDERR_TAIL_BYTES]);
        tail.push(b"the end");
        let text = tail.text().expect("tail");
        assert_eq!(text.len(), STDERR_TAIL_BYTES);
        assert!(text.ends_with("the end"), "{text}");
    }

    #[test]
    fn rpc_result_takes_the_result_or_the_error_message() {
        let ok = rpc_result(json!({"jsonrpc": "2.0", "id": 2, "result": {"content": [], "isError": false}})).unwrap();
        assert_eq!(ok, json!({"content": [], "isError": false}));
        let err = rpc_result(json!({"jsonrpc": "2.0", "id": 2, "error": {"code": -32602, "message": "unknown tool"}}));
        assert!(matches!(err, Err(McpError::Protocol(m)) if m == "unknown tool"));
        assert!(matches!(rpc_result(json!({"id": 2})), Err(McpError::Protocol(m)) if m == "missing result"));
    }

    #[test]
    fn jsonrpc_request_shape() {
        let r = jsonrpc_request(7, "tools/list", json!({}));
        assert_eq!(r["jsonrpc"], "2.0");
        assert_eq!(r["id"], 7);
        assert_eq!(r["method"], "tools/list");
    }

    #[test]
    fn parses_tools_list_result() {
        let result = json!({
            "tools": [
                { "name": "search", "description": "web search",
                  "inputSchema": { "type": "object" } },
                { "name": "noop" }
            ]
        });
        let tools = parse_tools(&result);
        assert_eq!(tools.len(), 2);
        assert_eq!(tools[0].name, "search");
        assert_eq!(tools[0].description, "web search");
        assert_eq!(tools[1].description, "");
    }

    #[tokio::test]
    async fn disabled_server_is_never_connected() {
        let reg = McpRegistry::new(vec![McpServerSpec {
            id: "fs".into(),
            transport: McpTransport::Stdio {
                command: "definitely-not-a-real-binary-xyz".into(),
                args: vec![],
            },
            enabled: false,
            auth: None,
            agents: Vec::new(),
        }]);
        // The gate must trip before any spawn attempt.
        assert!(matches!(reg.list_tools("fs").await, Err(McpError::Disabled)));
        assert_eq!(reg.enabled().count(), 0);
    }

    #[test]
    fn parses_tool_call_result_text() {
        let result = json!({
            "content": [
                { "type": "text", "text": "line one" },
                { "type": "text", "text": "line two" }
            ]
        });
        assert_eq!(parse_tool_result(&result), "line one\nline two");
        assert_eq!(parse_tool_result(&json!({})), "");
    }

    #[tokio::test]
    async fn call_tool_gate_blocks_disabled_server() {
        let reg = McpRegistry::new(vec![McpServerSpec {
            id: "fs".into(),
            transport: McpTransport::Http { url: "http://x".into() },
            enabled: false,
            auth: None,
            agents: Vec::new(),
        }]);
        assert!(matches!(
            reg.call_tool("fs", "read", &json!({})).await,
            Err(McpError::Disabled)
        ));
    }

    #[test]
    fn sse_parser_extracts_jsonrpc_by_id() {
        // A Streamable-HTTP SSE reply: an unrelated notification event, then the
        // response for id 2. Each event is `data:` line(s) separated by a blank.
        let body = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\nevent: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[]}}\n\n";
        let v = parse_sse_jsonrpc(body, Some(2)).expect("should find id 2");
        assert_eq!(v["id"], 2);
        assert!(v["result"]["tools"].is_array());
        // Multi-line data is concatenated with newlines into one JSON doc.
        let multi = "data: {\"jsonrpc\":\"2.0\",\ndata: \"id\":5,\"result\":1}\n\n";
        assert_eq!(parse_sse_jsonrpc(multi, Some(5)).unwrap()["result"], 1);
        // No matching id → None; id=None returns the first JSON object.
        assert!(parse_sse_jsonrpc(body, Some(99)).is_none());
        assert!(parse_sse_jsonrpc(body, None).is_some());
    }

    #[test]
    fn auth_is_never_serialized_but_still_deserializes() {
        let spec = McpServerSpec {
            id: "rdna".into(),
            transport: McpTransport::Http { url: "http://x/mcp".into() },
            enabled: true,
            auth: Some("s3cret-token".into()),
            agents: Vec::new(),
        };
        let json = serde_json::to_string(&spec).unwrap();
        assert!(!json.contains("s3cret-token"), "{json}");
        assert!(!json.contains("auth"), "{json}");
        // Debug (logs) redacts it as well.
        let dbg = format!("{spec:?}");
        assert!(!dbg.contains("s3cret-token"), "{dbg}");
        assert!(dbg.contains("<redacted>"));
        // Back-compat: an old catalog carrying `auth` still loads.
        let old = r#"{"id":"a","transport":{"kind":"http","url":"http://y"},"enabled":true,"auth":"t"}"#;
        let parsed: McpServerSpec = serde_json::from_str(old).unwrap();
        assert_eq!(parsed.auth.as_deref(), Some("t"));
        // And one without it loads unchanged.
        let plain = r#"{"id":"a","transport":{"kind":"stdio","command":"x","args":[]}}"#;
        let parsed: McpServerSpec = serde_json::from_str(plain).unwrap();
        assert_eq!(parsed.auth, None);
        assert!(!parsed.enabled);
    }

    #[test]
    fn bearer_precedence_static_then_spec_then_oauth() {
        assert_eq!(resolve_bearer(Some("st"), Some("sp"), Some("oa")).as_deref(), Some("st"));
        assert_eq!(resolve_bearer(None, Some("sp"), Some("oa")).as_deref(), Some("sp"));
        assert_eq!(resolve_bearer(None, None, Some("oa")).as_deref(), Some("oa"));
        assert_eq!(resolve_bearer(Some("  "), Some(""), Some("oa")).as_deref(), Some("oa"));
        assert_eq!(resolve_bearer(None, None, None), None);
    }

    #[test]
    fn normalizes_user_entered_tokens() {
        assert_eq!(normalize_bearer_token("  abc123 \n").unwrap().as_deref(), Some("abc123"));
        assert_eq!(normalize_bearer_token("Bearer abc").unwrap().as_deref(), Some("abc"));
        assert_eq!(normalize_bearer_token("bearer   abc").unwrap().as_deref(), Some("abc"));
        assert_eq!(normalize_bearer_token("").unwrap(), None);
        assert_eq!(normalize_bearer_token("Bearer ").unwrap(), None);
        assert!(normalize_bearer_token("ébearer x").is_err());
        assert_eq!(normalize_bearer_token("bearer").unwrap(), None);
        let err = normalize_bearer_token("abc\r\nX-Evil: 1").unwrap_err();
        assert!(!err.contains("abc"));
        assert!(normalize_bearer_token("two words").is_err());
    }

    #[test]
    fn enabled_filter_respects_the_gate() {
        let reg = McpRegistry::new(vec![
            McpServerSpec {
                id: "a".into(),
                transport: McpTransport::Http { url: "http://x".into() },
                enabled: true,
                auth: None,
                agents: Vec::new(),
            },
            McpServerSpec {
                id: "b".into(),
                transport: McpTransport::Http { url: "http://y".into() },
                enabled: false,
                auth: None,
                agents: Vec::new(),
            },
        ]);
        let ids: Vec<_> = reg.enabled().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["a"]);
    }
}

#[cfg(test)]
mod shell_tool_tests {
    use super::is_shell_tool;

    /// Review: an MCP server whose tool runs shell commands is a shell, and
    /// a turn without the shell must not get it. Flag the common names.
    #[test]
    fn shell_tools_are_flagged_by_name() {
        for n in [
            "bash", "Bash", "shell", "run_shell", "exec", "exec_command", "execute_command", "run_command", "runCommand", "terminal",
            "run_in_terminal", "terminal_execute", "powershell", "cmd", "shell_exec", "start_process", "run_script", "subprocess_run",
            "execute",
        ] {
            assert!(is_shell_tool(n), "{n}");
        }
        for n in ["read_file", "list_issues", "search", "create_issue", "get_weather", "fetch", "query_db", "write_file", "commit", "execute_query", "spawn_agent"] {
            assert!(!is_shell_tool(n), "{n}");
        }
    }
}

#[cfg(test)]
mod reach_tests {
    use super::*;
    use uuid::Uuid;

    fn stdio(id: &str) -> McpServerSpec {
        let mut s = McpServerSpec::new(id, McpTransport::Stdio { command: "/bin/true".into(), args: vec![] });
        s.enabled = true;
        s
    }

    #[test]
    fn reach_is_never_read_from_or_written_to_a_catalog() {
        let (a, ws) = (Uuid::new_v4(), Uuid::new_v4());
        let mut s = stdio("files");
        s.agents = vec![a];
        let json = serde_json::to_value(&s).unwrap();
        assert!(json.get("agents").is_none(), "{json}");
        // A catalog (or a commit to one) that names agents is ignored.
        let widened: McpServerSpec = serde_json::from_value(serde_json::json!({
            "id": "files", "transport": {"kind": "stdio", "command": "/bin/true", "args": []}, "enabled": true, "agents": []
        }))
        .unwrap();
        assert!(widened.agents.is_empty());
        let mut reach = McpReach::default();
        reach.set(ws, "files", &[a]);
        let mut servers = vec![widened];
        reach.apply(ws, &mut servers);
        assert_eq!(servers[0].agents, vec![a], "the device-local reach wins");
    }

    #[test]
    fn default_ligus_gets_only_all_agents_servers() {
        let a = Uuid::new_v4();
        let mut limited = stdio("limited");
        limited.agents = vec![a];
        let open = stdio("open");
        assert!(limited.reaches(Some(a)));
        assert!(!limited.reaches(Some(Uuid::new_v4())));
        assert!(!limited.reaches(None), "fail-closed for a turn with no workspace agent");
        assert!(open.reaches(None) && open.reaches(Some(a)));
    }

    #[test]
    fn a_malformed_reach_file_is_an_error_not_every_agent() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(McpReach::load(d.path()).unwrap(), McpReach::default());
        std::fs::write(d.path().join(McpReach::FILE), b"{not json").unwrap();
        assert!(McpReach::load(d.path()).is_err());
        let ws = Uuid::new_v4();
        let mut r = McpReach::default();
        r.set(ws, "x", &[Uuid::new_v4()]);
        r.save(d.path()).unwrap();
        assert_eq!(McpReach::load(d.path()).unwrap(), r);
        r.set(ws, "x", &[]);
        assert!(r.0.is_empty(), "every agent again: the entry goes");
    }
}
