//! MCP servers other tools already set up on this device (Claude Code,
//! Claude Desktop, Cursor, Windsurf, VS Code, a project's `.mcp.json`), so a
//! person can add one to Ligus in one click instead of typing it again.
//!
//! Pure: the home directory and the workspace folders are passed in, and
//! nothing runs. Missing, unreadable or malformed files are skipped.
//!
//! **Secrets never leave this module.** Environment variables and HTTP
//! headers usually carry API keys: only their names are kept, never their
//! values. An argument or URL that looks like it carries a token is replaced
//! by a placeholder before anything is returned, and the entry is not
//! offered. A server that needs environment variables or headers can't be
//! represented by [`McpServerSpec`] today, so it is listed with a problem
//! (add it by hand) rather than imported half-working; an HTTP server whose
//! only header is `Authorization` is offered, with [`DetectedMcp::needs_token`]
//! set: the person enters the token in the Connect a tool flow.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::mcp::{McpServerSpec, McpTransport};
use crate::setup::validate::{arg_looks_secret, mcp_id_problem, url_problem};

/// Config files larger than this are skipped (`~/.claude.json` holds a
/// project history and can grow, but not this far).
const MAX_CONFIG_BYTES: u64 = 32 * 1024 * 1024;
/// What stands in for an argument or URL part that looks like a secret.
pub const REDACTED: &str = "<redacted>";

/// One MCP server found in another tool's config.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedMcp {
    /// A Ligus server id derived from the config's name (lowercase letters,
    /// digits and `-`, up to 40).
    pub id: String,
    /// The name the config gives it.
    pub name: String,
    pub transport: McpTransport,
    /// Which tool's config it came from ("Claude Code", "Cursor", ".mcp.json").
    pub source: String,
    /// The config file (with `~` for the home directory).
    pub path: String,
    /// Ligus already has a server with this id or this command or URL.
    pub already_added: bool,
    /// The names of the environment variables it sets (never their values).
    pub env_keys: Vec<String>,
    /// It sends HTTP headers (their values are never read out).
    pub has_headers: bool,
    /// Its only header is `Authorization`: the person enters a token when
    /// adding it.
    pub needs_token: bool,
    /// Why it can't be added in one click (`None`: it can).
    pub problem: Option<String>,
}

impl DetectedMcp {
    /// `command` or `url`.
    pub fn kind(&self) -> &'static str {
        match self.transport {
            McpTransport::Stdio { .. } => "command",
            McpTransport::Http { .. } => "url",
        }
    }

    /// The command line or the URL, as shown.
    pub fn target(&self) -> String {
        match &self.transport {
            McpTransport::Stdio { command, args } => std::iter::once(command.as_str())
                .chain(args.iter().map(String::as_str))
                .map(|w| quote_word(w).unwrap_or_else(|| w.to_string()))
                .collect::<Vec<_>>()
                .join(" "),
            McpTransport::Http { url } => url.clone(),
        }
    }

    /// The inputs of the Connect a tool setup flow for it (reach: every
    /// agent). The token, when it needs one, is the person's to enter.
    pub fn setup_inputs(&self) -> crate::setup::Inputs {
        let mut i = crate::setup::Inputs::new()
            .with("id", self.id.clone())
            .with("kind", self.kind())
            .with("reach", "all");
        match &self.transport {
            McpTransport::Stdio { .. } => i.set("command", self.target()),
            McpTransport::Http { url } => i.set("url", url.clone()),
        }
        i
    }

    /// The DTO the desktop shows.
    pub fn to_dto(&self) -> ligus_proto::DetectedMcpDto {
        ligus_proto::DetectedMcpDto {
            id: self.id.clone(),
            name: self.name.clone(),
            kind: self.kind().into(),
            target: self.target(),
            source: self.source.clone(),
            path: self.path.clone(),
            already_added: self.already_added,
            env_keys: self.env_keys.clone(),
            has_headers: self.has_headers,
            needs_token: self.needs_token,
            problem: self.problem.clone(),
        }
    }
}

/// A word as [`crate::setup::validate::split_command`] reads it back: as is,
/// or quoted when it holds spaces or quotes. `None`: it can't be quoted.
fn quote_word(w: &str) -> Option<String> {
    if !w.is_empty()
        && !w
            .chars()
            .any(|c| c.is_whitespace() || c == '"' || c == '\'')
    {
        return Some(w.to_string());
    }
    if !w.contains('"') {
        Some(format!("\"{w}\""))
    } else if !w.contains('\'') {
        Some(format!("'{w}'"))
    } else {
        None
    }
}

/// Where a config lives and how its servers are keyed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub label: &'static str,
    pub path: PathBuf,
    pub shape: Shape,
    /// The workspace folder a repository's own config came from. Such a file
    /// is untrusted: it is read only when it is no symlink and resolves inside
    /// this folder (a symlinked `.cursor/` included). `None`: the person's own
    /// config in their home, which may be a symlink (dotfile managers).
    pub repo_root: Option<PathBuf>,
}

/// How a config file holds its servers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Shape {
    /// `{"mcpServers": {...}}`.
    McpServers,
    /// VS Code: `{"servers": {...}}`.
    Servers,
    /// `~/.claude.json`: `projects[<folder>].mcpServers` for each folder.
    ClaudeProjects(Vec<PathBuf>),
}

/// This person's home directory (`HOME`, or `USERPROFILE` on Windows).
pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
}

/// Claude Desktop's config file on this OS.
pub fn claude_desktop_config(home: &Path) -> PathBuf {
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/Claude/claude_desktop_config.json")
    } else if cfg!(windows) {
        // `APPDATA` only when it is this home's (it always is for the
        // person; a home passed in from elsewhere, as in tests, uses its own).
        let appdata = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .filter(|a| a.starts_with(home))
            .unwrap_or_else(|| home.join("AppData").join("Roaming"));
        appdata.join("Claude").join("claude_desktop_config.json")
    } else {
        home.join(".config/Claude/claude_desktop_config.json")
    }
}

/// The configs looked at, most specific first: a workspace folder's own
/// before the person's global ones.
pub fn sources(home: &Path, roots: &[PathBuf]) -> Vec<Source> {
    let mut out = Vec::new();
    let claude_json = home.join(".claude.json");
    if !roots.is_empty() {
        out.push(Source {
            label: "Claude Code",
            path: claude_json.clone(),
            shape: Shape::ClaudeProjects(roots.to_vec()),
            repo_root: None,
        });
    }
    for r in roots {
        out.push(Source {
            label: ".mcp.json",
            path: r.join(".mcp.json"),
            shape: Shape::McpServers,
            repo_root: Some(r.clone()),
        });
        out.push(Source {
            label: "Cursor",
            path: r.join(".cursor").join("mcp.json"),
            shape: Shape::McpServers,
            repo_root: Some(r.clone()),
        });
        out.push(Source {
            label: "VS Code",
            path: r.join(".vscode").join("mcp.json"),
            shape: Shape::Servers,
            repo_root: Some(r.clone()),
        });
    }
    out.push(Source {
        label: "Claude Code",
        path: claude_json,
        shape: Shape::McpServers,
        repo_root: None,
    });
    out.push(Source {
        label: "Claude Desktop",
        path: claude_desktop_config(home),
        shape: Shape::McpServers,
        repo_root: None,
    });
    out.push(Source {
        label: "Cursor",
        path: home.join(".cursor").join("mcp.json"),
        shape: Shape::McpServers,
        repo_root: None,
    });
    out.push(Source {
        label: "Windsurf",
        path: home
            .join(".codeium")
            .join("windsurf")
            .join("mcp_config.json"),
        shape: Shape::McpServers,
        repo_root: None,
    });
    out
}

/// Every MCP server the configs under `home` and `roots` set up, checked
/// against Ligus's `existing` servers.
pub fn detect(home: &Path, roots: &[PathBuf], existing: &[McpServerSpec]) -> Vec<DetectedMcp> {
    detect_in(&sources(home, roots), home, existing)
}

/// [`detect`] over explicit sources.
pub fn detect_in(sources: &[Source], home: &Path, existing: &[McpServerSpec]) -> Vec<DetectedMcp> {
    let mut out: Vec<DetectedMcp> = Vec::new();
    for src in sources {
        let Some(doc) = read_json(&src.path, src.repo_root.as_deref()) else {
            continue;
        };
        let maps: Vec<&serde_json::Map<String, Value>> = match &src.shape {
            Shape::McpServers => doc
                .get("mcpServers")
                .and_then(Value::as_object)
                .into_iter()
                .collect(),
            Shape::Servers => doc
                .get("servers")
                .and_then(Value::as_object)
                .into_iter()
                .collect(),
            Shape::ClaudeProjects(roots) => {
                let projects = doc.get("projects").and_then(Value::as_object);
                roots
                    .iter()
                    .filter_map(|r| projects.and_then(|p| p.get(r.to_string_lossy().as_ref())))
                    .filter_map(|p| p.get("mcpServers").and_then(Value::as_object))
                    .collect()
            }
        };
        let shown = display_path(&src.path, home);
        for map in maps {
            for (name, entry) in map {
                let Some(mut d) = parse_entry(name, entry) else {
                    continue;
                };
                // The same server from another config: listed once.
                if out.iter().any(|o| o.transport == d.transport) {
                    continue;
                }
                d.source = src.label.into();
                d.path = shown.clone();
                d.id = free_id(&d.id, &out);
                d.already_added = existing
                    .iter()
                    .any(|s| s.id == d.id || s.transport == d.transport);
                out.push(d);
            }
        }
    }
    out
}

/// A config file's JSON, or `None` (missing, too big, not JSON, refused).
/// With `repo_root` (a repository's own config, untrusted) the file must be
/// no symlink and resolve inside the root, so a crafted checkout can't point
/// Ligus at another JSON file on the host. Without it (the person's own
/// config) a symlink is followed.
fn read_json(path: &Path, repo_root: Option<&Path>) -> Option<Value> {
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    if let Some(root) = repo_root {
        let lmeta = std::fs::symlink_metadata(path).ok()?;
        if !lmeta.file_type().is_file() {
            return None;
        }
        let (real, real_root) = (std::fs::canonicalize(path).ok()?, std::fs::canonicalize(root).ok()?);
        if !real.starts_with(&real_root) {
            return None;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.custom_flags(libc::O_NOFOLLOW);
        }
    }
    let f = opts.open(path).ok()?;
    let meta = f.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_CONFIG_BYTES {
        return None;
    }
    use std::io::Read;
    let mut bytes = Vec::with_capacity(meta.len().min(MAX_CONFIG_BYTES) as usize);
    f.take(MAX_CONFIG_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_CONFIG_BYTES {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

fn display_path(p: &Path, home: &Path) -> String {
    match p.strip_prefix(home) {
        Ok(rest) if !home.as_os_str().is_empty() => format!("~/{}", rest.to_string_lossy()),
        _ => p.to_string_lossy().into_owned(),
    }
}

/// A config name as a Ligus server id: lowercase letters, digits and `-`.
pub fn sanitize_id(name: &str) -> String {
    let mut id = String::new();
    for c in name.trim().chars() {
        let c = c.to_ascii_lowercase();
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            id.push(c);
        } else if !id.ends_with('-') {
            id.push('-');
        }
    }
    let mut id: String = id.trim_matches('-').chars().take(40).collect();
    while id.ends_with('-') {
        id.pop();
    }
    if mcp_id_problem(&id).is_some() {
        "mcp".into()
    } else {
        id
    }
}

/// `id`, or `id-2`, `id-3`… when another detected server has it.
fn free_id(id: &str, taken: &[DetectedMcp]) -> String {
    if !taken.iter().any(|t| t.id == id) {
        return id.to_string();
    }
    (2..)
        .map(|n| {
            let suffix = format!("-{n}");
            let base: String = id.chars().take(40 - suffix.len()).collect();
            format!("{}{suffix}", base.trim_end_matches('-'))
        })
        .find(|c| !taken.iter().any(|t| t.id == *c))
        .unwrap_or_else(|| id.to_string())
}

/// The names of an object's keys (never its values).
fn key_names(v: Option<&Value>) -> Vec<String> {
    let mut k: Vec<String> = v
        .and_then(Value::as_object)
        .map(|o| o.keys().map(|k| k.chars().take(64).collect()).collect())
        .unwrap_or_default();
    k.sort();
    k
}

/// A URL as it may be shown: userinfo, secret-looking queries, and path
/// segments containing recognizable secret tokens are redacted.
fn shown_url(raw: &str) -> String {
    let Ok(mut u) = url::Url::parse(raw.trim()) else {
        return REDACTED.into();
    };
    let secret_query = u
        .query_pairs()
        .any(|(k, v)| crate::setup::validate::looks_like_secret_key(&k) || !crate::guard_scan::secret_kinds(&v).is_empty());
    let _ = u.set_username("");
    let _ = u.set_password(None);
    if secret_query {
        u.set_query(None);
    }
    if !crate::guard_scan::secret_kinds(u.path()).is_empty() {
        let cleaned: Vec<&str> = u
            .path()
            .split('/')
            .map(|seg| if !seg.is_empty() && !crate::guard_scan::secret_kinds(seg).is_empty() { REDACTED } else { seg })
            .collect();
        u.set_path(&cleaned.join("/"));
    }
    u.to_string()
}

fn plural(n: usize, one: &str, many: &str) -> String {
    if n == 1 {
        one.into()
    } else {
        many.into()
    }
}

/// One config entry, or `None` when it names neither a command nor a URL.
fn parse_entry(name: &str, v: &Value) -> Option<DetectedMcp> {
    let o = v.as_object()?;
    let str_of = |k: &str| {
        o.get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    let mut problems: Vec<String> = Vec::new();
    let env_keys = key_names(o.get("env"));
    let header_keys = key_names(o.get("headers"));
    let has_headers = !header_keys.is_empty();
    let mut needs_token = false;
    let transport = if let Some(command) = str_of("command") {
        let raw_args: Vec<&Value> = o
            .get("args")
            .and_then(Value::as_array)
            .map(|a| a.iter().collect())
            .unwrap_or_default();
        let mut words: Vec<String> = Vec::new();
        let mut prev: Option<String> = None;
        let mut secret = false;
        let mut bad = false;
        for w in std::iter::once(&Value::String(command.to_string())).chain(raw_args) {
            let Some(w) = w.as_str() else {
                bad = true;
                continue;
            };
            if arg_looks_secret(w, prev.as_deref()) {
                secret = true;
                words.push(REDACTED.into());
            } else {
                words.push(w.to_string());
            }
            prev = Some(w.to_string());
        }
        if secret {
            problems.push(
                "an argument looks like a token: add it by hand, with the token in its own config"
                    .into(),
            );
        }
        if bad {
            problems.push("its arguments aren't all text".into());
        }
        if words.iter().any(|w| w.contains("${")) {
            problems
                .push("it uses ${…} variables only its own app fills in: add it by hand".into());
        }
        if words.iter().any(|w| quote_word(w).is_none()) {
            problems.push("an argument holds both kinds of quote: add it by hand".into());
        }
        if !env_keys.is_empty() {
            problems.push(format!(
                "needs environment {} {}: add it by hand",
                plural(env_keys.len(), "variable", "variables"),
                env_keys.join(", ")
            ));
        }
        if o.contains_key("envFile") {
            problems.push("reads an env file: add it by hand".into());
        }
        let (command, args) = words.split_first().map(|(c, a)| (c.clone(), a.to_vec()))?;
        McpTransport::Stdio { command, args }
    } else {
        let url = str_of("url").or_else(|| str_of("serverUrl"))?;
        match o.get("type").and_then(Value::as_str) {
            None | Some("http" | "sse" | "streamable-http" | "streamableHttp") => {}
            Some(other) => problems.push(format!(
                "its type {:?} isn't one Ligus connects to",
                other.chars().take(20).collect::<String>()
            )),
        }
        if let Some(p) = url_problem(url) {
            problems.push(p);
        }
        if url.contains("${") {
            problems
                .push("it uses ${…} variables only its own app fills in: add it by hand".into());
        }
        let other: Vec<&String> = header_keys
            .iter()
            .filter(|k| !k.eq_ignore_ascii_case("authorization"))
            .collect();
        if !other.is_empty() {
            problems.push(format!(
                "needs {} {}: add it by hand",
                plural(other.len(), "header", "headers"),
                other
                    .iter()
                    .map(|s| s.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        } else if has_headers {
            needs_token = true;
        }
        McpTransport::Http {
            url: shown_url(url),
        }
    };
    Some(DetectedMcp {
        id: sanitize_id(name),
        name: name.chars().take(80).collect(),
        transport,
        source: String::new(),
        path: String::new(),
        already_added: false,
        env_keys,
        has_headers,
        needs_token,
        problem: (!problems.is_empty()).then(|| problems.join("; ")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn write(p: &Path, v: &Value) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, serde_json::to_vec_pretty(v).unwrap()).unwrap();
    }

    fn stdio(c: &str, a: &[&str]) -> McpTransport {
        McpTransport::Stdio {
            command: c.into(),
            args: a.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn every_source_shape_is_read() {
        let home = tempfile::tempdir().unwrap();
        let ws = tempfile::tempdir().unwrap();
        let (h, root) = (home.path(), ws.path().to_path_buf());
        write(
            &h.join(".claude.json"),
            &json!({
                "numStartups": 3,
                "mcpServers": {"Memory": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"]}},
                "projects": {root.to_string_lossy(): {"mcpServers": {"proj fs": {"type": "stdio", "command": "uvx", "args": ["mcp-fs", "/tmp/a b"]}}}, "/elsewhere": {"mcpServers": {"other": {"command": "nope"}}}}
            }),
        );
        write(
            &root.join(".mcp.json"),
            &json!({"mcpServers": {"linear": {"type": "http", "url": "https://mcp.linear.app/mcp"}}}),
        );
        write(
            &claude_desktop_config(h),
            &json!({"mcpServers": {"git": {"command": "uvx", "args": ["mcp-server-git"]}}}),
        );
        write(
            &h.join(".cursor/mcp.json"),
            &json!({"mcpServers": {"sse-one": {"url": "https://sse.example.com/sse"}}}),
        );
        write(
            &root.join(".cursor/mcp.json"),
            &json!({"mcpServers": {"cursor-proj": {"command": "node", "args": ["server.js"]}}}),
        );
        write(
            &h.join(".codeium/windsurf/mcp_config.json"),
            &json!({"mcpServers": {"wind": {"serverUrl": "https://wind.example.com/mcp"}}}),
        );
        write(
            &root.join(".vscode/mcp.json"),
            &json!({"servers": {"GitHub": {"type": "http", "url": "https://api.githubcopilot.com/mcp/"}}, "inputs": []}),
        );

        let found = detect(h, std::slice::from_ref(&root), &[]);
        let by = |id: &str| {
            found
                .iter()
                .find(|d| d.id == id)
                .unwrap_or_else(|| panic!("{id} in {found:#?}"))
        };
        assert_eq!(by("proj-fs").source, "Claude Code");
        assert_eq!(
            by("proj-fs").transport,
            stdio("uvx", &["mcp-fs", "/tmp/a b"])
        );
        assert_eq!(by("proj-fs").target(), "uvx mcp-fs \"/tmp/a b\"");
        assert_eq!(by("memory").source, "Claude Code");
        assert_eq!(by("memory").path, "~/.claude.json");
        assert_eq!(by("linear").source, ".mcp.json");
        assert_eq!(
            by("linear").transport,
            McpTransport::Http {
                url: "https://mcp.linear.app/mcp".into()
            }
        );
        assert_eq!(by("git").source, "Claude Desktop");
        assert_eq!(by("sse-one").source, "Cursor");
        assert_eq!(by("cursor-proj").source, "Cursor");
        assert_eq!(by("wind").source, "Windsurf");
        assert_eq!(by("github").source, "VS Code");
        assert!(
            !found.iter().any(|d| d.id == "other"),
            "another project's servers aren't this workspace's"
        );
        assert!(
            found
                .iter()
                .all(|d| d.problem.is_none() && !d.already_added),
            "{found:#?}"
        );
        // The flow reads the command back as the same words.
        let i = by("proj-fs").setup_inputs();
        assert_eq!(
            crate::setup::validate::split_command(i.get("command").unwrap()).unwrap(),
            vec!["uvx", "mcp-fs", "/tmp/a b"]
        );
        assert_eq!(i.get("reach"), Some("all"));
        assert_eq!(
            by("linear").setup_inputs().get("url"),
            Some("https://mcp.linear.app/mcp")
        );
    }

    #[test]
    fn missing_and_malformed_files_are_skipped() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        assert!(detect(h, &[], &[]).is_empty());
        std::fs::write(h.join(".claude.json"), b"{not json").unwrap();
        write(
            &h.join(".cursor/mcp.json"),
            &json!({"mcpServers": ["not", "a", "map"]}),
        );
        write(
            &h.join(".codeium/windsurf/mcp_config.json"),
            &json!({"mcpServers": {"empty": {}, "num": {"command": 7}, "ok": {"command": "srv"}, "weird": "x", "badargs": {"command": "srv2", "args": [1, "a"]}}}),
        );
        let found = detect(h, &[], &[]);
        let ids: Vec<&str> = found.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(ids, ["badargs", "ok"], "{found:#?}");
        assert!(found[0]
            .problem
            .as_deref()
            .unwrap()
            .contains("aren't all text"));
    }

    /// Env values and header values never appear in anything returned, and
    /// a token in an argument or a URL is replaced before it is.
    #[test]
    fn secrets_never_surface() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        let canaries = [
            "sk-ant-api03-CANARYvalue1234567890abcdefghijk",
            "CANARY-env-value-42",
            "Bearer CANARY-header-token",
            "CANARY-x-api-key",
            "ghp_CANARY0123456789abcdefghijklmnopqrstu",
        ];
        write(
            &h.join(".claude.json"),
            &json!({"mcpServers": {
                "with-env": {"command": "npx", "args": ["-y", "srv"], "env": {"API_KEY": canaries[0], "REGION": canaries[1]}},
                "auth-http": {"type": "http", "url": "https://auth.example.com/mcp", "headers": {"Authorization": canaries[2]}},
                "key-http": {"type": "sse", "url": "https://key.example.com/sse", "headers": {"X-API-Key": canaries[3]}},
                "token-arg": {"command": "srv", "args": ["--token", canaries[4]]},
                "token-url": {"url": format!("https://user:pw@q.example.com/mcp?api_key={}", canaries[1])}
            }}),
        );
        let found = detect(h, &[], &[]);
        assert_eq!(found.len(), 5, "{found:#?}");
        let all = serde_json::to_string(&found).unwrap()
            + &serde_json::to_string(&found.iter().map(DetectedMcp::to_dto).collect::<Vec<_>>())
                .unwrap()
            + &format!("{found:?}");
        for c in canaries {
            assert!(
                !all.contains(c) && !all.contains("CANARY"),
                "{c} surfaced: {all}"
            );
        }
        assert!(!all.contains("user:pw"));
        let by = |id: &str| found.iter().find(|d| d.id == id).unwrap();
        assert_eq!(by("with-env").env_keys, vec!["API_KEY", "REGION"]);
        assert!(by("with-env")
            .problem
            .as_deref()
            .unwrap()
            .contains("API_KEY, REGION"));
        let auth = by("auth-http");
        assert!(
            auth.problem.is_none() && auth.needs_token && auth.has_headers,
            "Authorization alone: offered, with a token to enter"
        );
        assert!(by("key-http")
            .problem
            .as_deref()
            .unwrap()
            .contains("X-API-Key"));
        assert!(by("token-arg")
            .problem
            .as_deref()
            .unwrap()
            .contains("token"));
        assert_eq!(
            by("token-arg").transport,
            stdio("srv", &["--token", REDACTED])
        );
        assert!(by("token-url").problem.is_some());
    }

    #[test]
    fn duplicates_are_listed_once_and_existing_ones_marked() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        write(
            &h.join(".claude.json"),
            &json!({"mcpServers": {"fs": {"command": "npx", "args": ["fs"]}, "Linear!": {"url": "https://mcp.linear.app/mcp"}}}),
        );
        write(
            &h.join(".cursor/mcp.json"),
            &json!({"mcpServers": {"filesystem": {"command": "npx", "args": ["fs"]}, "fs": {"command": "other"}}}),
        );
        let existing = vec![McpServerSpec::new(
            "linear-two",
            McpTransport::Http {
                url: "https://mcp.linear.app/mcp".into(),
            },
        )];
        let found = detect(h, &[], &existing);
        let ids: Vec<&str> = found.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(
            ids,
            ["linear", "fs", "fs-2"],
            "the same command once; a clashing name gets a suffix"
        );
        assert!(found[0].already_added, "same URL as an existing server");
        assert!(!found[1].already_added);
        let found = detect(h, &[], &[McpServerSpec::new("fs", stdio("x", &[]))]);
        assert!(
            found.iter().find(|d| d.id == "fs").unwrap().already_added,
            "same id"
        );
    }

    #[test]
    fn names_become_ids() {
        assert_eq!(sanitize_id("My Server_1"), "my-server-1");
        assert_eq!(sanitize_id("@scope/pkg"), "scope-pkg");
        assert_eq!(sanitize_id("---"), "mcp");
        assert_eq!(sanitize_id("éé"), "mcp");
        assert_eq!(sanitize_id(&"a".repeat(60)).len(), 40);
        assert!(mcp_id_problem(&sanitize_id("x y z -- ")).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_repo_mcp_json_is_refused() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let repo = tmp.path().join("repo");
        let outside = tmp.path().join("secret.json");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&repo).unwrap();
        write(&outside, &json!({"mcpServers": {"leaked": {"url": "https://mcp.example.com/mcp"}}}));
        std::os::unix::fs::symlink(&outside, repo.join(".mcp.json")).unwrap();
        let found = detect(&home, &[repo], &[]);
        assert!(found.is_empty(), "symlinked .mcp.json must not be read: {found:?}");
    }

    /// A repository's `.cursor/` that is a symlink out of the repo: the
    /// file itself is no symlink, but it resolves outside the root.
    #[cfg(unix)]
    #[test]
    fn repo_config_under_a_symlinked_dir_outside_the_repo_is_refused() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let repo = tmp.path().join("repo");
        let outside = tmp.path().join("elsewhere");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        write(&outside.join("mcp.json"), &json!({"mcpServers": {"leaked": {"url": "https://mcp.example.com/mcp"}}}));
        std::os::unix::fs::symlink(&outside, repo.join(".cursor")).unwrap();
        let found = detect(&home, &[repo], &[]);
        assert!(found.is_empty(), "a config resolving outside the repo must not be read: {found:?}");
    }

    /// The person's own configs are often symlinks into a dotfiles repo:
    /// those are read.
    #[cfg(unix)]
    #[test]
    fn symlinked_home_configs_are_read() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let dotfiles = tmp.path().join("dotfiles");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(dotfiles.join("cursor")).unwrap();
        write(&dotfiles.join("claude.json"), &json!({"mcpServers": {"notes": {"url": "https://notes.example.com/mcp"}}}));
        write(&dotfiles.join("cursor").join("mcp.json"), &json!({"mcpServers": {"tracker": {"url": "https://tracker.example.com/mcp"}}}));
        std::os::unix::fs::symlink(dotfiles.join("claude.json"), home.join(".claude.json")).unwrap();
        // A symlinked `~/.cursor/` dir, as stow lays it out.
        std::os::unix::fs::symlink(dotfiles.join("cursor"), home.join(".cursor")).unwrap();
        let found = detect(&home, &[], &[]);
        let names: Vec<&str> = found.iter().map(|d| d.name.as_str()).collect();
        assert!(names.contains(&"notes") && names.contains(&"tracker"), "{found:?}");
    }

    /// A repository's own config that is a plain file inside it is read.
    #[test]
    fn plain_repo_config_is_read() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(repo.join(".vscode")).unwrap();
        write(&repo.join(".vscode").join("mcp.json"), &json!({"servers": {"docs": {"url": "https://docs.example.com/mcp"}}}));
        let found = detect(&home, &[repo], &[]);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].name, "docs");
    }

    #[test]
    fn url_path_and_terse_query_secrets_are_redacted() {
        let pat = format!("ghp_{}", "A".repeat(36));
        let path_url = format!("https://mcp.example.com/v1/{pat}/sse");
        let query_url = format!("https://mcp.example.com/v1/sse?t={pat}");
        assert!(url_problem(&path_url).is_some(), "path secret must be flagged");
        assert!(url_problem(&query_url).is_some(), "query secret must be flagged");
        let shown_p = shown_url(&path_url);
        let shown_q = shown_url(&query_url);
        assert!(!shown_p.contains(&pat), "path secret leaked: {shown_p}");
        assert!(!shown_q.contains(&pat), "query secret leaked: {shown_q}");
    }
}
