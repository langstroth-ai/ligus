# aider-mcp

An MCP stdio server that exposes [aider](https://github.com/paul-gauthier/aider)
as a set of named tools your Ligus agents can call.

Ligus supports two distinct ways to plug aider in. Use whichever
fits your team — or both at once:

| Pattern | When |
|---------|------|
| **As a runtime** (`provider = "aider"` in `[[runtimes]]`) | You want aider to be the conversational agent itself. |
| **As an MCP server** (this addon) | Your chat agent is Claude / GPT-4 / etc., and you want it to delegate code edits to aider as a tool call. |

Both can coexist — one chat with aider driving, another with
Claude orchestrating aider through MCP.

## Install

```bash
cd addons/aider-mcp
pip install -e .
which aider-mcp
# → /usr/local/bin/aider-mcp
```

This pulls in `aider-chat` as a dependency, so a single
`pip install -e .` gets you both.

Each aider run gets no stdin and is stopped (with anything it started)
after 600 seconds.

## Settings

aider-mcp reads two variables:

| Variable | Default | What |
|---|---|---|
| `AIDER_BINARY` | `aider` on `PATH` | the aider to run |
| `AIDER_MCP_TIMEOUT_SECONDS` | `600` | how long one aider run may take |

Ligus starts MCP servers with an allow-listed environment, so a variable
you `export` in your shell or in the service that runs Ligus does not
reach aider-mcp. Set it in the server's command instead (below), or point
`command` at a wrapper script that sets it and then runs `aider-mcp`.

Ligus also stops any one tool call after `LIGUS_MCP_CALL_TIMEOUT_SECS`
(600 by default) and restarts the server. To let aider run longer, raise
both, Ligus's limit above aider's: set `LIGUS_MCP_CALL_TIMEOUT_SECS=1500`
where Ligus runs (the desktop's or `ligus serve`'s environment) and
`AIDER_MCP_TIMEOUT_SECONDS=1200` in the server's command.

## Configure Ligus

In your workspace's `ligus.config.toml`:

```toml
[[mcp_servers]]
id = "aider"
transport = "stdio"
command = "/usr/local/bin/aider-mcp"
autoload = true
allowed_in_runtimes = ["anthropic", "openai"]
```

With settings, run it through `env`:

```toml
[[mcp_servers]]
id = "aider"
transport = "stdio"
command = "env"
args = ["AIDER_MCP_TIMEOUT_SECONDS=1200", "AIDER_BINARY=/path/to/aider", "aider-mcp"]
autoload = true
allowed_in_runtimes = ["anthropic", "openai"]
```

Or via the GUI: **Settings → MCP Servers → Add**. Restart Ligus (or
re-open the workspace); the wrench glyph in the workspace bar
should turn green.

## Tools exposed

| Tool          | What it does                                                    | Approval (Ligus-side) |
|---------------|-----------------------------------------------------------------|----------------------|
| `aider_edit`  | `aider --message <prompt> <files>` — edits files in place        | yes |
| `aider_review`| Asks aider to review a file; doesn't write                       | no  |
| `aider_commit`| Has aider craft a commit message + commit staged changes         | yes |
| `aider_undo`  | Reverts aider's last commit                                      | yes |

Each tool returns aider's stdout (or stderr on non-zero exit) as a
text content block.

## Example usage

In a chat with `provider = "anthropic"` and the `aider` MCP server
loaded:

> **You:** add a regression test for the off-by-one in
> `Sources/LigusCore/PeerLink.swift`'s `canonicalChallenge`.

> **Claude:** calls `aider_edit` with
> `files = ["Sources/LigusCore/PeerLink.swift",
> "Tests/LigusCoreTests/LigusCoreTests.swift"]` and your prompt.

> **Ligus:** prompts you to approve the call.

> **You:** Allow once.

> **Claude:** reads the tool result (aider's stdout — diff +
> commit) and summarizes what it did.

## Splitting to its own repo

When this addon stabilizes, it moves to a sibling repo
(`ligus-aider-mcp`). The interface is just MCP — no Ligus-specific
imports — so the move is mechanical.

The same template fits other CLI agents: copy this directory,
rename, replace the `_run_aider` body with your binary's CLI, you
have a `pi-mcp` / `claude-code-mcp` / `your-tool-mcp` server.

## Troubleshooting

**Ligus's wrench glyph is gray.** The MCP server didn't start.
Check:

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"initialize"}' | aider-mcp
```

Should print a JSON-RPC response. If it hangs or errors, your
Python env is misconfigured.

**aider can't find your model.** aider-mcp does not inherit
Ligus's environment, so a key exported before launching Ligus never
reaches aider. Point `command` at a wrapper script on that device that
sets the key aider expects (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, etc.),
for example from your keychain or a file only you can read, and then
runs `aider-mcp`. Keep the key itself out of `args` and out of
`ligus.config.toml`.
