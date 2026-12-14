//! A `tools/call` that may have reached a stdio MCP server is never sent a
//! second time. Its own test binary: the fixture counts executions in a file,
//! which the sandbox lets it write only through `LIGUS_SANDBOX_WRITE_ALLOW`,
//! read once per process before any spawn.

use ligus_runtime::mcp::McpError;
use ligus_runtime::{McpRegistry, McpServerSpec, McpTransport};
use serde_json::json;

#[tokio::test]
async fn stdio_tool_call_that_crashed_the_server_runs_once() {
    let dir = tempfile::tempdir().expect("tempdir");
    let dir_path = dir.path().canonicalize().expect("canonical tempdir");
    std::env::set_var("LIGUS_SANDBOX_WRITE_ALLOW", &dir_path);
    let counter = dir_path.join("calls");
    let registry = McpRegistry::new(vec![McpServerSpec {
        id: "fixture".into(),
        transport: McpTransport::Stdio {
            command: env!("CARGO_BIN_EXE_mcp_stdio_fixture").into(),
            args: vec!["--crash-on-call".into(), counter.to_string_lossy().into_owned()],
        },
        enabled: true,
        auth: None,
        agents: Vec::new(),
    }]);
    if ligus_runtime::executor::skip_without_sandbox("stdio MCP once-only tools/call") {
        return;
    }
    // Start the session first, so the call goes out on a reused one.
    registry.list_tools("fixture").await.expect("tools/list");
    let err = registry
        .call_tool("fixture", "echo", &json!({ "msg": "x" }))
        .await
        .expect_err("the server crashed mid-call");
    assert!(matches!(&err, McpError::Transport(m) if m.contains("server closed stdout")), "{err:?}");
    assert!(matches!(&err, McpError::Transport(m) if m.contains("crashing on tools/call")), "stderr tail in the error: {err:?}");
    let runs = std::fs::read_to_string(&counter).expect("the fixture ran the call");
    assert_eq!(runs.lines().count(), 1, "tools/call must execute exactly once");
}
