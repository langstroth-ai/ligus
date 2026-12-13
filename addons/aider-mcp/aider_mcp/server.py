"""MCP stdio server that wraps aider.

Ligus talks to this process over stdin/stdout in JSON-RPC 2.0 (the MCP
wire format). Each `tools/call` request gets translated into an aider
CLI invocation; aider's stdout/stderr come back as the tool result.
"""

from __future__ import annotations

import json
import math
import os
import signal
import subprocess
import sys
from dataclasses import dataclass
from typing import Any


# ---------------------------------------------------------------------------
# Tool registry
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ToolDescriptor:
    name: str
    description: str
    input_schema: dict[str, Any]


TOOLS: list[ToolDescriptor] = [
    ToolDescriptor(
        name="aider_edit",
        description=(
            "Run aider against one or more files with a natural-language "
            "prompt. aider plans the edit, applies it, and (by default) "
            "commits. Requires user approval on the Ligus side."
        ),
        input_schema={
            "type": "object",
            "properties": {
                "files": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Workspace-relative paths to give aider as context.",
                },
                "prompt": {
                    "type": "string",
                    "description": "Instruction for aider, e.g. 'add a regression test for the off-by-one in parseRange'.",
                },
                "auto_commit": {
                    "type": "boolean",
                    "description": "If false, aider will edit but not commit. Defaults to true.",
                },
            },
            "required": ["files", "prompt"],
        },
    ),
    ToolDescriptor(
        name="aider_review",
        description=(
            "Ask aider to review a file and surface issues. Read-only — "
            "no edits are written."
        ),
        input_schema={
            "type": "object",
            "properties": {
                "file": {
                    "type": "string",
                    "description": "Workspace-relative path to review.",
                },
                "focus": {
                    "type": "string",
                    "description": "Optional area of concern (security, performance, style, ...).",
                },
            },
            "required": ["file"],
        },
    ),
    ToolDescriptor(
        name="aider_commit",
        description=(
            "Have aider craft a commit message for the currently-staged "
            "changes and commit them. Requires user approval."
        ),
        input_schema={
            "type": "object",
            "properties": {
                "hint": {
                    "type": "string",
                    "description": "Optional context for the commit message.",
                },
            },
        },
    ),
    ToolDescriptor(
        name="aider_undo",
        description="Revert aider's most recent commit. Requires user approval.",
        input_schema={
            "type": "object",
            "properties": {},
        },
    ),
]

TOOLS_BY_NAME = {t.name: t for t in TOOLS}


# ---------------------------------------------------------------------------
# aider invocation
# ---------------------------------------------------------------------------


def _aider_binary() -> str:
    return os.environ.get("AIDER_BINARY", "aider")


DEFAULT_TIMEOUT_SECONDS = 600.0
TIMEOUT_ENV = "AIDER_MCP_TIMEOUT_SECONDS"


def _timeout_seconds() -> float:
    """aider's wall-clock limit: AIDER_MCP_TIMEOUT_SECONDS if it is a
    positive finite number, otherwise the 600 s default."""
    raw = os.environ.get(TIMEOUT_ENV)
    if raw is None or not raw.strip():
        return DEFAULT_TIMEOUT_SECONDS
    try:
        value = float(raw)
    except ValueError:
        sys.stderr.write(
            f"aider-mcp: ignoring {TIMEOUT_ENV}={raw!r} (not a number); "
            f"using {DEFAULT_TIMEOUT_SECONDS:g} s\n"
        )
        return DEFAULT_TIMEOUT_SECONDS
    if not math.isfinite(value) or value <= 0:
        sys.stderr.write(
            f"aider-mcp: ignoring {TIMEOUT_ENV}={raw!r} (must be positive); "
            f"using {DEFAULT_TIMEOUT_SECONDS:g} s\n"
        )
        return DEFAULT_TIMEOUT_SECONDS
    return value


def _workspace_dir() -> str:
    """The directory aider runs in and that tool paths are confined to."""
    return os.getcwd()


def _kill_process_tree(proc: subprocess.Popen) -> None:
    """Kill aider and anything it started (git, linters, test commands)."""
    if os.name == "posix":
        try:
            os.killpg(proc.pid, signal.SIGKILL)
            return
        except ProcessLookupError:
            return
        except PermissionError as exc:
            sys.stderr.write(f"aider-mcp: killpg failed ({exc}); killing aider only\n")
    proc.kill()


def _run_aider(args: list[str], cwd: str | None = None) -> dict[str, Any]:
    """Run aider with the given args; return MCP content blocks.

    aider gets no stdin (the MCP stream is ours, and a prompt it waits on
    would hang the call) and is killed, with its process group, after
    _timeout_seconds()."""
    timeout = _timeout_seconds()
    try:
        proc = subprocess.Popen(
            [_aider_binary(), *args],
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=(os.name == "posix"),
        )
    except FileNotFoundError as exc:
        return _text_block(
            f"aider not on PATH ({exc}). Install with `pip install aider-chat`."
        )

    try:
        stdout, stderr = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill_process_tree(proc)
        try:
            proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            sys.stderr.write("aider-mcp: aider's output pipes stayed open after kill\n")
        return _text_block(
            f"aider timed out after {timeout:g} s and was stopped. "
            f"Set {TIMEOUT_ENV} to allow longer runs."
        )

    body = (stdout or "").strip() or (stderr or "").strip()
    if proc.returncode != 0:
        return _text_block(f"aider exited {proc.returncode}\n\n{body}")
    return _text_block(body or "(aider produced no output)")


def _text_block(text: str) -> dict[str, Any]:
    return {"content": [{"type": "text", "text": text}]}


def _validate_workspace_path(raw: Any, root: str | None = None) -> str:
    """Validate a single workspace-relative path: non-empty, no leading '-',
    no NUL bytes, not absolute, and confined inside the workspace root."""
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError("invalid file path: must be a non-empty string")
    if "\x00" in raw or raw.startswith("-"):
        raise ValueError(f"invalid file path: {raw!r}")
    if os.path.isabs(raw):
        raise ValueError(f"invalid file path (absolute paths not allowed): {raw!r}")
    base = os.path.realpath(root or os.getcwd())
    resolved = os.path.realpath(os.path.join(base, raw))
    if os.path.commonpath([base, resolved]) != base or resolved == base:
        raise ValueError(f"invalid file path (escapes workspace): {raw!r}")
    return raw


def _call_aider_edit(args: dict[str, Any]) -> dict[str, Any]:
    raw_files = args.get("files") or []
    prompt = args.get("prompt") or ""
    auto_commit = args.get("auto_commit", True)

    if not isinstance(raw_files, list) or not raw_files:
        return _text_block("invalid files: must provide at least one workspace-relative path")
    cwd = _workspace_dir()
    try:
        files = [_validate_workspace_path(p, cwd) for p in raw_files]
    except ValueError as exc:
        return _text_block(str(exc))

    cli = [
        "--no-pretty",
        "--yes-always",
        "--no-stream",
        "--message",
        prompt,
    ]
    if auto_commit is False:
        cli.append("--no-auto-commits")
    cli.append("--")
    cli.extend(files)
    return _run_aider(cli, cwd=cwd)


def _call_aider_review(args: dict[str, Any]) -> dict[str, Any]:
    cwd = _workspace_dir()
    try:
        file = _validate_workspace_path(args.get("file"), cwd)
    except ValueError as exc:
        return _text_block(str(exc))
    focus = args.get("focus") or "general"
    prompt = (
        f"Review {file} focusing on {focus}. Do not modify the file — list "
        "issues only as a bulleted summary."
    )
    return _run_aider(
        [
            "--no-pretty",
            "--no-stream",
            "--no-auto-commits",
            "--chat-mode",
            "ask",
            "--dry-run",
            "--message",
            prompt,
            "--",
            file,
        ],
        cwd=cwd,
    )


def _call_aider_commit(args: dict[str, Any]) -> dict[str, Any]:
    hint = args.get("hint")
    cli = ["--commit"]
    if hint:
        cli.extend(["--message", hint])
    return _run_aider(cli, cwd=_workspace_dir())


def _call_aider_undo(_args: dict[str, Any]) -> dict[str, Any]:
    return _run_aider(["--undo"], cwd=_workspace_dir())


DISPATCH = {
    "aider_edit": _call_aider_edit,
    "aider_review": _call_aider_review,
    "aider_commit": _call_aider_commit,
    "aider_undo": _call_aider_undo,
}


# ---------------------------------------------------------------------------
# MCP JSON-RPC loop
# ---------------------------------------------------------------------------


def _reply(message_id: Any, result: dict[str, Any]) -> str:
    return json.dumps({"jsonrpc": "2.0", "id": message_id, "result": result})


def _error(message_id: Any, code: int, message: str) -> str:
    return json.dumps(
        {
            "jsonrpc": "2.0",
            "id": message_id,
            "error": {"code": code, "message": message},
        }
    )


def _handle(payload: dict[str, Any]) -> str | None:
    method = payload.get("method")
    message_id = payload.get("id")
    params = payload.get("params") or {}

    if method == "initialize":
        return _reply(
            message_id,
            {
                "protocolVersion": "2024-11-05",
                "serverInfo": {"name": "aider-mcp", "version": "0.1.0"},
                "capabilities": {"tools": {}},
            },
        )

    if method == "tools/list":
        return _reply(
            message_id,
            {
                "tools": [
                    {
                        "name": t.name,
                        "description": t.description,
                        "inputSchema": t.input_schema,
                    }
                    for t in TOOLS
                ]
            },
        )

    if method == "tools/call":
        name = params.get("name")
        arguments = params.get("arguments") or {}
        if name not in DISPATCH:
            return _error(message_id, -32602, f"unknown tool: {name}")
        result = DISPATCH[name](arguments)
        return _reply(message_id, result)

    if method == "ping":
        return _reply(message_id, {})

    if message_id is None:
        # Notification — no reply expected.
        return None

    return _error(message_id, -32601, f"method not found: {method}")


def serve() -> None:
    """Read line-delimited JSON-RPC from stdin, reply on stdout."""
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError as exc:
            sys.stdout.write(
                _error(None, -32700, f"parse error: {exc}") + "\n"
            )
            sys.stdout.flush()
            continue
        response = _handle(payload)
        if response is not None:
            sys.stdout.write(response + "\n")
            sys.stdout.flush()
