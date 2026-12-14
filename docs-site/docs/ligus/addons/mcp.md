# MCP servers

Ligus speaks **Model Context Protocol** — the spec for LLM tool
servers Anthropic standardized. Each MCP server is a separate
process (or HTTP endpoint) that exposes named tools the agent can call.

Use MCP when you want to:

- Surface a *new tool* to your agents (file-system, HTTP, database,
  proprietary internal API).
- Share a tool set across many agents and workspaces.
- Run a long-lived tool process separately from Ligus.

![Settings, Tools & MCP: two MCP servers, one on and one off (demo data)](../images/desktop-settings-tools-light.png#only-light){ width="800" loading=lazy }
![Settings, Tools & MCP: two MCP servers, one on and one off (demo data)](../images/desktop-settings-tools-dark.png#only-dark){ width="800" loading=lazy }

Don't use MCP when:

- You want a *whole agent* (wire a CLI-agent runtime instead —
  aider, pi, or Claude Code; see [BYO agents](byo-agents.md)).

## Configuration

```toml
[[mcp_servers]]
id = "filesystem"
transport = "stdio"
command = "/usr/local/bin/mcp-filesystem"
args = ["--workspace", "."]
enabled = false
```

Or HTTP:

```toml
[[mcp_servers]]
id = "github"
transport = "http"
url = "https://mcp.example.com"
enabled = false
```

| Field | What |
|-------|------|
| `id` | Workspace-unique identifier |
| `transport` | `stdio` or `http` |
| `command` / `args` | For stdio — Ligus spawns it |
| `url` | For HTTP — the endpoint Ligus talks to |
| `enabled` | Inert until true (default `false`); enabling launches/connects it |

## Install from the internet

You don't have to hand-edit TOML. In the inspector's
[Agents & tools](../features/right-rail.md#agents-and-tools) pane,
**⋯ → Install an MCP server…** fetches a server's JSON manifest and adds it to a
per-workspace catalog (`.ligus/mcp-servers.json`). Accepted references:

```text
https://raw.githubusercontent.com/owner/repo/main/server.json
https://github.com/owner/repo/blob/main/server.json   # blob URLs become raw
owner/repo/path/server.json                            # shorthand, ref defaults to main
```

The manifest can be a flat object or the Claude-desktop shape:

```json
{ "id": "git", "transport": "stdio", "command": "uvx", "args": ["mcp-server-git"] }
```

```json
{ "mcpServers": { "git": { "command": "uvx", "args": ["mcp-server-git"] } } }
```

An `http` server uses `url` (or `endpoint`) instead of `command`:

```json
{ "name": "remote", "url": "https://mcp.example/sse" }
```

### Install is inert — enabling launches it {#install-is-inert-enabling-launches-it}

!!! warning "Installing never runs anything"
    A freshly installed server is **disabled**. Ligus does not touch its
    command or endpoint until you flip **Enable**. *Enabling* is the step
    that launches a stdio command or connects to an endpoint — only enable
    servers you trust.

Enabling registers the server with the live runtime so its tools connect;
disabling reverses that; Remove deletes it from the workspace catalog.
Enablement is **per server** — an enabled server exposes all of its tools to
the model. To narrow what an agent can reach, enable only the servers whose
tools you want available (or split a broad tool set across separate servers).

## Static bearer tokens

Some HTTP MCP servers are protected by a fixed API token instead of OAuth.
In **Settings → Tools**, open **Add HTTP server** and fill in **Name**,
**URL** and **Bearer token (optional)**. For a server you already added,
click **Set token** (or **Clear token**) on its row. Ligus sends the token as
`Authorization: Bearer <token>`.

The token is a device-local secret, stored like provider API keys in this
device's `settings.json`:

- It is never written to `ligus.config.toml`, `.ligus/mcp-servers.json` or a
  config export, and never synced to the relay. Set it again on each device.
- Settings shows only **token set**; the value is never shown again.

If a server has both a static token and an OAuth token from **Connect**, the
static token wins. Clear it to go back to OAuth. Removing a server also
removes its saved token.

## Remote MCP servers (OAuth)

Beyond `stdio` and static-token `http` servers, Ligus speaks the modern
**Streamable-HTTP** transport with **OAuth 2.1 + PKCE** — for hosted MCP
services that authenticate you in the browser and hand back short-lived,
auto-refreshing tokens. There's a one-click **Add Linear (issues)** preset
and a per-server **Connect** button that runs the browser flow (loopback
redirect `http://127.0.0.1:51736/callback`).

See **[Linear & remote MCP servers (OAuth)](linear.md)** for the full
walkthrough, including creating a Linear OAuth app and the `/linear`
composer command.

## Local models: at most 16 tools a turn

Runtimes that use Ligus's own tool loop (Ollama, and `custom` or
`ligus-daemon` OpenAI-compatible endpoints with **Supports tools** on; see
[Offline setup with local models](../getting-started/offline-local-models.md#tools-and-mcp))
are offered **at most 16 tools per turn**. Small open models choose worse
from a long list, and every tool definition costs prompt tokens on every
round. When Ligus's built-in file tools and your enabled MCP servers add up
to more than that, Ligus picks:

1. **Built-in tools first, but up to 4 slots are held for MCP tools**
   whenever any MCP tool is enabled (never more than half the cap), so the
   built-ins can't crowd your servers out. MCP tools also get every slot
   the built-ins leave free.
2. **MCP tools named in the turn come first**: tools named in the agent's
   instructions, its loaded skills, or the user's latest message. Write the
   full name (`github__list_pull_requests`, the server id, two
   underscores, then the tool) or, when it contains `_` or `-`, just the
   tool's own name (`list_pull_requests`). A plain word such as "search"
   doesn't count.
3. **The rest go round-robin across servers**: each server's first tool,
   then each server's second, and so on, so one large server can't push
   another out entirely.

On the desktop, a turn whose message asks for a workflow also offers
`propose_workflow`, which takes one of the 16 slots.

Nothing is dropped silently. When the cap leaves tools out, Ligus logs a
warning (target `dispatch`) that reads `tool cap reached: these tools are
NOT offered this turn`, with the names it dropped. On the desktop, open
the log file from **Settings → Diagnostics**; on a `ligus serve` or
`ligus worker` host, look at that process's log output. An MCP tool whose
name collides with a built-in tool is dropped and logged too.

To make sure a tool is offered:

- Name it in the agent's instructions or in a skill the agent uses (for
  example *"Use `search_docs` for questions about our docs"*), or in your
  message.
- Disable servers the agent doesn't need, or split a large server's tools
  across smaller ones.

The cap doesn't apply to CLI agents such as Claude Code, which bring their
own tools.

## Stdio servers during a turn {#stdio-sessions}

A turn starts each enabled stdio server once, the first time it needs it,
and keeps that process for the rest of the turn: listing its tools and every
call go to the same server, so a server that keeps state between calls (an
open browser page, a database session) keeps it. When the turn ends, or you
stop it, Ligus ends the server and everything it started (see
[Ending what a turn started](../concepts/security.md#ending-processes)).

| Limit | Default | Setting (on the device that runs the turn) |
|---|---|---|
| Starting and answering `initialize` | 180 s, room for a first `npx -y` download | `LIGUS_MCP_INIT_TIMEOUT_SECS` |
| One request (`tools/list`, a tool call) | 600 s | `LIGUS_MCP_CALL_TIMEOUT_SECS` |

## When a tool call fails

If an MCP server answers a call with an error, Ligus passes on the server's
own message (for example `unknown tool`) and keeps the server running. A
request that runs past its limit fails and the server is stopped; the next
request starts a fresh one. When a server exits or breaks its connection,
the error carries the last 2 KiB of what it wrote to stderr, which usually
says why.

**A tool call is never sent twice.** If a server dies after a call may have
reached it, the call fails rather than being repeated on a new server,
because the tool may already have done its work. Only a call that provably
never reached the server, and listing calls (`tools/list` and the like),
are tried again on a fresh server.

## Health & status

The **Tools** pane shows MCP connectivity:

- Green: all enabled servers connected.
- Warm tint: some connected, some failed.
- Gray: none enabled.

Open the **Agents & tools** pane (its icon is in the row at the bottom of
the sidebar) to inspect
per-server status.

## Recommended ecosystem

- **aider as a tool.** `addons/aider-mcp` in the Ligus repository is a
  stdio server that lets an agent hand code edits to
  [aider](https://github.com/paul-gauthier/aider). Each aider run gets no
  stdin and is stopped, with anything it started, after 600 s. Its README
  has the setup.

  Ligus starts a stdio server with an allow-listed environment, so
  variables you export in your shell or service (such as
  `AIDER_MCP_TIMEOUT_SECONDS` or a model API key) don't reach it. Set
  them in the server's command instead, for example
  `command = "env"` with
  `args = ["AIDER_MCP_TIMEOUT_SECONDS=1200", "aider-mcp"]`, or a wrapper
  script on that device. A longer aider limit also needs a longer Ligus
  limit: one tool call may take `LIGUS_MCP_CALL_TIMEOUT_SECS` (600 s by
  default, see [Stdio servers during a turn](#stdio-sessions)), so raise
  that above aider's.

- [Anthropic's reference servers](https://github.com/modelcontextprotocol/servers)
  — filesystem, github, gitlab, postgres, etc.
- Community servers — search GitHub for `mcp-server-*`.
- Wrappers around your own tools — the
  [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
  makes new servers cheap to spin up.
