//! Minimal MCP stdio server used by the `mcp_stdio` integration test — the
//! only thing in the workspace that exercises the *real* subprocess spawn +
//! line-framed JSON-RPC round trip (`initialize` → `notifications/initialized`
//! → `tools/list` / `tools/call`). Advertises one tool, `echo`, which returns
//! `echo: <msg>`. Std-only; exits when stdin closes.

use std::io::{BufRead, Write};

use serde_json::{json, Value};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let stateful = args.iter().any(|a| a == "--stateful");
    let fail_init = args.iter().any(|a| a == "--fail-init");
    let hang = args.iter().any(|a| a == "--hang");
    // `--crash-on-call FILE`: on `tools/call`, append a line to FILE (one per
    // execution), say why on stderr and exit without answering.
    let crash_on_call = args.iter().position(|a| a == "--crash-on-call").and_then(|i| args.get(i + 1)).cloned();
    // `--exit-after-call`: answer the first `tools/call`, then exit.
    let exit_after_call = args.iter().any(|a| a == "--exit-after-call");
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    let mut calls: u64 = 0;

    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if hang {
            std::thread::sleep(std::time::Duration::from_secs(60));
            break;
        }
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
        let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
        let id = msg.get("id").cloned();

        if method == "initialize" && fail_init {
            if let Some(id) = id {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32000, "message": "init denied" }
                });
                let _ = writeln!(out, "{err}");
                let _ = out.flush();
            }
            continue;
        }

        let result = match method {
            "initialize" => json!({
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "mcp-stdio-fixture", "version": "0.0.0" }
            }),
            // Notification — no id, no response.
            "notifications/initialized" => continue,
            "tools/list" => json!({
                "tools": [{
                    "name": "echo",
                    "description": "Echo a message back",
                    "inputSchema": {
                        "type": "object",
                        "properties": { "msg": { "type": "string" } },
                        "required": ["msg"]
                    }
                }]
            }),
            "tools/call" => {
                if let Some(path) = &crash_on_call {
                    let mut f = std::fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(path)
                        .expect("open counter file");
                    writeln!(f, "call").expect("append to counter file");
                    eprintln!("fixture: crashing on tools/call");
                    std::process::exit(3);
                }
                calls += 1;
                let msg_arg = msg
                    .pointer("/params/arguments/msg")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let text = if stateful {
                    format!("pid={} count={calls}: {msg_arg}", std::process::id())
                } else {
                    format!("echo: {msg_arg}")
                };
                json!({ "content": [{ "type": "text", "text": text }] })
            }
            _ => continue,
        };

        let Some(id) = id else { continue };
        let reply = json!({ "jsonrpc": "2.0", "id": id, "result": result });
        if writeln!(out, "{reply}").is_err() {
            break;
        }
        let _ = out.flush();
        if exit_after_call && method == "tools/call" {
            break;
        }
    }
}
