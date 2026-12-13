//! End-to-end stdio MCP round trip against a real child process (the
//! `mcp_stdio_fixture` bin). The unit tests in `mcp.rs` cover the gate and
//! wire parsing with fakes; this is the only place the actual subprocess
//! spawn + line-framed JSON-RPC handshake is exercised.

use ligus_runtime::mcp::McpError;
use ligus_runtime::{McpRegistry, McpServerSpec, McpTransport};
use serde_json::json;

fn fixture_spec(enabled: bool) -> McpServerSpec {
    McpServerSpec {
        id: "fixture".into(),
        transport: McpTransport::Stdio {
            command: env!("CARGO_BIN_EXE_mcp_stdio_fixture").into(),
            args: Vec::new(),
        },
        enabled,
        auth: None,
        agents: Vec::new(),
    }
}

/// A stdio MCP server runs in the agent sandbox. A host without one
/// (Windows) refuses to start it, fail closed, and says why: `true` when
/// that is this host (after checking the refusal).
async fn refused_without_sandbox(registry: &McpRegistry) -> bool {
    if !ligus_runtime::executor::skip_without_sandbox("stdio MCP round trip") {
        return false;
    }
    let err = registry.list_tools("fixture").await.expect_err("no sandbox, no stdio MCP server");
    assert!(matches!(&err, McpError::Transport(m) if m.contains("no agent sandbox")), "{err:?}");
    true
}

#[tokio::test]
async fn stdio_list_tools_round_trip() {
    let registry = McpRegistry::new(vec![fixture_spec(true)]);
    if refused_without_sandbox(&registry).await {
        return;
    }
    let tools = registry.list_tools("fixture").await.expect("tools/list");
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].name, "echo");
    assert_eq!(tools[0].description, "Echo a message back");
    assert_eq!(tools[0].input_schema["properties"]["msg"]["type"], "string");
}

#[tokio::test]
async fn stdio_call_tool_round_trip() {
    let registry = McpRegistry::new(vec![fixture_spec(true)]);
    if refused_without_sandbox(&registry).await {
        return;
    }
    let text = registry
        .call_tool("fixture", "echo", &json!({ "msg": "hi ligus" }))
        .await
        .expect("tools/call");
    assert_eq!(text, "echo: hi ligus");
}

#[tokio::test]
async fn stdio_disabled_server_stays_inert() {
    // The install-is-inert-until-enabled gate, at the integration level: the
    // fixture binary exists and works, but a disabled spec must never launch it.
    let registry = McpRegistry::new(vec![fixture_spec(false)]);
    assert!(matches!(
        registry.list_tools("fixture").await,
        Err(McpError::Disabled)
    ));
    assert!(matches!(
        registry.call_tool("fixture", "echo", &json!({ "msg": "x" })).await,
        Err(McpError::Disabled)
    ));
}

fn fixture_with_args(args: &[&str]) -> McpServerSpec {
    McpServerSpec {
        id: "fixture".into(),
        transport: McpTransport::Stdio {
            command: env!("CARGO_BIN_EXE_mcp_stdio_fixture").into(),
            args: args.iter().map(|s| s.to_string()).collect(),
        },
        enabled: true,
        auth: None,
        agents: Vec::new(),
    }
}

#[tokio::test]
async fn stdio_session_reuses_running_process_across_calls() {
    let registry = McpRegistry::new(vec![fixture_with_args(&["--stateful"])]);
    if refused_without_sandbox(&registry).await {
        return;
    }
    let tools = registry.list_tools("fixture").await.expect("list_tools");
    assert_eq!(tools.len(), 1);
    let first = registry.call_tool("fixture", "echo", &json!({ "msg": "a" })).await.expect("first call");
    let second = registry.call_tool("fixture", "echo", &json!({ "msg": "b" })).await.expect("second call");
    assert!(first.contains("count=1: a"), "{first}");
    assert!(second.contains("count=2: b"), "{second}");
    let pid1 = first.split_whitespace().next();
    let pid2 = second.split_whitespace().next();
    assert_eq!(pid1, pid2, "stateful stdio MCP server must reuse one process across calls: {first} vs {second}");
}

#[tokio::test]
async fn stdio_surfaces_initialize_error_instead_of_pipelining() {
    let registry = McpRegistry::new(vec![fixture_with_args(&["--fail-init"])]);
    if refused_without_sandbox(&registry).await {
        return;
    }
    let err = registry.list_tools("fixture").await.expect_err("init error must fail");
    assert!(matches!(&err, McpError::Protocol(m) if m.contains("init denied")), "expected init denied protocol error, got {err:?}");
}

#[tokio::test]
async fn stdio_times_out_on_hung_server() {
    let registry = McpRegistry::new(vec![fixture_with_args(&["--hang"])])
        .with_stdio_timeout(std::time::Duration::from_millis(250));
    if refused_without_sandbox(&registry).await {
        return;
    }
    let t0 = std::time::Instant::now();
    let err = registry.list_tools("fixture").await.expect_err("hung server must time out");
    assert!(matches!(&err, McpError::Transport(m) if m.contains("timed out")), "expected timeout error, got {err:?}");
    assert!(t0.elapsed() < std::time::Duration::from_secs(5), "took {:?}", t0.elapsed());
}

#[tokio::test]
async fn stdio_reconnects_when_the_server_exited_between_calls() {
    let registry = McpRegistry::new(vec![fixture_with_args(&["--stateful", "--exit-after-call"])]);
    if refused_without_sandbox(&registry).await {
        return;
    }
    let first = registry.call_tool("fixture", "echo", &json!({ "msg": "a" })).await.expect("first call");
    // Let the server finish exiting: the next request then provably never
    // reaches it, so it goes to a fresh server instead of failing.
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let second = registry.call_tool("fixture", "echo", &json!({ "msg": "b" })).await.expect("second call reconnects");
    assert!(first.contains("count=1: a"), "{first}");
    assert!(second.contains("count=1: b"), "a fresh server answers: {second}");
    assert_ne!(first.split_whitespace().next(), second.split_whitespace().next(), "{first} vs {second}");
}
