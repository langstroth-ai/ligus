//! `ligus_detect_mcp_servers` and `ligus_add_mcp_server` on the host: the
//! checks, the card to this device's person, and the Connect a tool flow
//! run only after their Allow.

use std::sync::Arc;
use std::time::Duration;

use ligus_core::flow::AskState;
use ligus_core::WorkspaceRole;
use serde_json::{json, Value};
use uuid::Uuid;

use super::server::{Budgets, CascadeBudgets};
use super::tests::{spec, world, World};
use crate::mcp::McpTransport;
use crate::mcp_detect::DetectedMcp;
use crate::setup::fake::Fake;
use crate::setup::SandboxFact;

fn body(r: &super::server::ToolResult) -> Value {
    serde_json::from_str(&r.text).unwrap_or(Value::Null)
}

fn detected(id: &str, command: &str, args: &[&str]) -> DetectedMcp {
    DetectedMcp {
        id: id.into(),
        name: id.into(),
        transport: McpTransport::Stdio {
            command: command.into(),
            args: args.iter().map(|s| s.to_string()).collect(),
        },
        source: "Claude Code".into(),
        path: "~/.claude.json".into(),
        already_added: false,
        env_keys: Vec::new(),
        has_headers: false,
        needs_token: false,
        problem: None,
    }
}

/// A host that looks for servers and connects them on `fake`.
fn host_with(w: &World, list: Vec<DetectedMcp>, fake: Fake) {
    *w.host.detected.lock().unwrap() = Some(list);
    *w.host.setup.lock().unwrap() = Some(fake);
}

fn writes(w: &World) -> Vec<String> {
    w.host
        .setup
        .lock()
        .unwrap()
        .as_ref()
        .map(|f| f.writes.clone())
        .unwrap_or_default()
}

fn connect_cards(w: &World) -> Vec<AskState> {
    let s = w.host.svc.lock().unwrap().load(w.chat).unwrap().unwrap();
    s.flow
        .asks
        .values()
        .filter(|a| {
            a.ask.effect.as_ref().is_some_and(|e| {
                e.tool
                    .starts_with(ligus_proto::ask_text::CONNECT_TOOL_PREFIX)
            })
        })
        .cloned()
        .collect()
}

async fn card(w: &World) -> AskState {
    for _ in 0..250 {
        tokio::time::sleep(Duration::from_millis(20)).await;
        if let Some(a) = connect_cards(w).into_iter().find(|a| a.is_open()) {
            return a;
        }
    }
    panic!("no connect card was posted");
}

fn answer(w: &World, ask_id: Uuid, option: Option<u32>, decline: bool) {
    let mut svc = w.host.svc.lock().unwrap();
    svc.answer_ask(
        w.chat,
        w.wid,
        ask_id,
        crate::chat_service::AskChoice {
            option,
            text: String::new(),
            decline,
        },
    )
    .unwrap();
}

/// The agent lists what is on the device (no secrets), asks for one; the
/// card goes to this device's person with the command, the reason and
/// Ligus's labels; nothing is written until they allow it; then the setup
/// flow connects it and the agent gets its tool names.
#[tokio::test]
async fn allow_connects_through_the_setup_flow() {
    let w = world();
    let mut with_env = detected("weather", "npx", &["weather-mcp"]);
    with_env.env_keys = vec!["API_KEY".into()];
    with_env.problem = Some("needs environment variable API_KEY: add it by hand".into());
    host_with(
        &w,
        vec![
            detected(
                "memory",
                "npx",
                &["-y", "@modelcontextprotocol/server-memory"],
            ),
            with_env,
        ],
        Fake::default(),
    );
    let turn = Arc::new(w.mcp.begin_turn(spec(&w, Budgets::default())));

    let list = turn.call("ligus_detect_mcp_servers", &json!({})).await;
    assert!(!list.is_error, "{}", list.text);
    let servers = body(&list)["servers"].as_array().cloned().unwrap();
    assert_eq!(servers[0]["id"], "memory");
    assert_eq!(
        servers[0]["command"],
        "npx -y @modelcontextprotocol/server-memory"
    );
    assert_eq!(servers[1]["envKeys"], json!(["API_KEY"]));
    assert!(servers[1]["problem"].as_str().unwrap().contains("by hand"));

    let t2 = turn.clone();
    let task = tokio::spawn(async move {
        t2.call(
            "ligus_add_mcp_server",
            &json!({"detected": "memory", "reason": "to remember the plan across chats"}),
        )
        .await
    });
    let st = card(&w).await;
    let me = w.host.svc.lock().unwrap().author().id.clone();
    assert_eq!(
        st.ask.audience.as_ref().and_then(|a| a.single()),
        Some(me.as_str()),
        "this device's person"
    );
    assert!(st.ask.permission);
    let e = st.ask.effect.clone().unwrap();
    assert_eq!(e.detail, "npx -y @modelcontextprotocol/server-memory");
    assert_eq!(e.title, "to remember the plan across chats");
    assert!(
        st.ask
            .question
            .starts_with("@coder wants to connect tool memory: `npx"),
        "{}",
        st.ask.question
    );
    let session = w.host.svc.lock().unwrap().load(w.chat).unwrap().unwrap();
    let v = crate::ask_view::view(&session, &st, &me, ligus_core::flow::now_ms(), &|_| None);
    assert_eq!(v.options, vec!["Allow", "Not now"], "Ligus's labels");
    assert!(writes(&w).is_empty(), "nothing written before the Allow");

    answer(&w, st.ask.ask_id, Some(0), false);
    let r = task.await.unwrap();
    assert!(!r.is_error, "{}", r.text);
    assert_eq!(body(&r)["status"], "connected");
    assert_eq!(body(&r)["tools"], json!(["search", "fetch"]));
    assert_eq!(
        writes(&w),
        vec![
            "handshake memory",
            "add_mcp_server memory enabled=true reach=0"
        ],
        "started once, then saved for every agent"
    );

    // Asked again: it is there now, and no card is posted.
    let again = turn.call("ligus_add_mcp_server", &json!({"id": "memory", "command": "npx -y @modelcontextprotocol/server-memory", "reason": "x"})).await;
    assert_eq!(body(&again)["status"], "already_added", "{}", again.text);
    assert_eq!(connect_cards(&w).len(), 1);
    turn.finish();
}

/// Not now declines and writes nothing; asking again for the same server
/// in the chat is refused without a card; one open request per turn.
#[tokio::test]
async fn not_now_declines_and_stands() {
    let w = world();
    host_with(
        &w,
        vec![detected("memory", "npx", &["mem"])],
        Fake::default(),
    );
    let many = Budgets {
        max_asks: 20,
        cascade: CascadeBudgets {
            max_asks: 20,
            ..Default::default()
        },
        ..Budgets::default()
    };
    let turn = Arc::new(w.mcp.begin_turn(spec(&w, many)));
    let t2 = turn.clone();
    let task = tokio::spawn(async move {
        t2.call("ligus_add_mcp_server", &json!({"id": "notes", "url": "https://notes.example.com/mcp", "reason": "read the notes"})).await
    });
    let st = card(&w).await;
    assert_eq!(
        st.ask.effect.as_ref().unwrap().detail,
        "https://notes.example.com/mcp"
    );
    let open = turn
        .call(
            "ligus_add_mcp_server",
            &json!({"detected": "memory", "reason": "again"}),
        )
        .await;
    assert_eq!(body(&open)["status"], "too_many_open", "{}", open.text);
    answer(&w, st.ask.ask_id, None, true);
    let r = task.await.unwrap();
    assert_eq!(body(&r)["status"], "declined", "{}", r.text);
    assert!(writes(&w).is_empty());
    let r = turn
        .call(
            "ligus_add_mcp_server",
            &json!({"id": "notes", "url": "https://notes.example.com/mcp", "reason": "please"}),
        )
        .await;
    assert_eq!(body(&r)["status"], "declined_recently", "{}", r.text);
    assert_eq!(connect_cards(&w).len(), 1);

    // "Not now" as the card's second button declines the same way.
    let t2 = turn.clone();
    let task = tokio::spawn(async move {
        t2.call(
            "ligus_add_mcp_server",
            &json!({"detected": "memory", "reason": "remember"}),
        )
        .await
    });
    let st = card(&w).await;
    answer(&w, st.ask.ask_id, Some(1), false);
    assert_eq!(body(&task.await.unwrap())["status"], "declined");
    assert!(writes(&w).is_empty());
    turn.finish();
}

/// The flow's gates refuse before any card: a role below Contributor, no
/// agent sandbox, Guarded mode, a token in the arguments, a bad id; and
/// what detection marks (a problem, a token to enter), a host that can't
/// connect tools, a missing reason. The ask is given back.
#[tokio::test]
async fn gates_refuse_before_any_card() {
    let w = world();
    let turn = w.mcp.begin_turn(spec(
        &w,
        Budgets {
            max_asks: 1,
            ..Budgets::default()
        },
    ));
    let add = json!({"id": "memory", "command": "npx mem", "reason": "x"});
    let r = turn.call("ligus_add_mcp_server", &add).await;
    assert_eq!(body(&r)["status"], "not_available_here", "{}", r.text);

    let gate = |fake: Fake, args: Value, check: &'static str| {
        let w = &w;
        let turn = &turn;
        async move {
            host_with(w, Vec::new(), fake);
            let r = turn.call("ligus_add_mcp_server", &args).await;
            assert_eq!(body(&r)["status"], "check_failed", "{args}: {}", r.text);
            assert_eq!(body(&r)["check"]["id"], check, "{}", r.text);
            assert!(writes(w).is_empty());
        }
    };
    gate(
        Fake {
            role: Some(WorkspaceRole::Viewer),
            ..Fake::default()
        },
        add.clone(),
        "tool.role",
    )
    .await;
    gate(
        Fake {
            sandbox: SandboxFact {
                tier: "unconfined".into(),
                summary: "none".into(),
            },
            ..Fake::default()
        },
        add.clone(),
        "tool.sandbox",
    )
    .await;
    gate(
        Fake {
            lockdown: true,
            ..Fake::default()
        },
        add.clone(),
        "tool.lockdown",
    )
    .await;
    gate(Fake::default(), json!({"id": "gh", "command": "gh-mcp --token ghp_0123456789abcdefghijklmnopqrstuvwxyz", "reason": "x"}), "tool.input.command").await;
    gate(
        Fake::default(),
        json!({"id": "Bad Id", "command": "x", "reason": "x"}),
        "tool.input.id",
    )
    .await;
    gate(
        Fake::default(),
        json!({"id": "plain", "url": "http://example.com/mcp", "reason": "x"}),
        "tool.input.url",
    )
    .await;

    let mut problem = detected("weather", "npx", &["weather"]);
    problem.problem = Some("needs environment variable API_KEY: add it by hand".into());
    let mut token = detected("linear", "x", &[]);
    token.transport = McpTransport::Http {
        url: "https://mcp.linear.app/mcp".into(),
    };
    token.needs_token = true;
    host_with(&w, vec![problem, token], Fake::default());
    for (args, code) in [
        (json!({"detected": "weather", "reason": "x"}), "not_addable"),
        (json!({"detected": "linear", "reason": "x"}), "needs_token"),
        (json!({"detected": "nope", "reason": "x"}), "not_found"),
        (
            json!({"detected": "weather", "id": "w", "reason": "x"}),
            "invalid",
        ),
        (
            json!({"id": "a", "command": "x", "url": "https://a.example.com", "reason": "x"}),
            "invalid",
        ),
        (
            json!({"id": "a", "command": "x", "token": "t", "reason": "x"}),
            "invalid",
        ),
        (json!({"id": "a", "command": "x"}), "invalid"),
    ] {
        let r = turn.call("ligus_add_mcp_server", &args).await;
        assert_eq!(body(&r)["status"], code, "{args}: {}", r.text);
    }
    assert!(connect_cards(&w).is_empty(), "nothing was posted");
    assert!(writes(&w).is_empty());
    // Every refusal gave its ask back: the one ask left still posts a card.
    let t = Arc::new(turn);
    let t2 = t.clone();
    let task = tokio::spawn(async move {
        t2.call(
            "ligus_add_mcp_server",
            &json!({"id": "memory", "command": "npx mem", "reason": "x"}),
        )
        .await
    });
    let st = card(&w).await;
    answer(&w, st.ask.ask_id, None, true);
    assert_eq!(body(&task.await.unwrap())["status"], "declined");
    t.finish();
}

/// A locked-down chat forbids it outright.
#[tokio::test]
async fn a_locked_down_chat_forbids_it() {
    let w = world();
    host_with(&w, Vec::new(), Fake::default());
    w.host
        .svc
        .lock()
        .unwrap()
        .self_medicate(
            w.wid,
            w.chat,
            None,
            &[(
                ligus_core::guard::LockdownSignal::SecretInDiff,
                "api key".into(),
            )],
        )
        .unwrap();
    let turn = w.mcp.begin_turn(spec(&w, Budgets::default()));
    let r = turn
        .call(
            "ligus_add_mcp_server",
            &json!({"id": "memory", "command": "npx mem", "reason": "x"}),
        )
        .await;
    assert_eq!(body(&r)["status"], "forbidden_now", "{}", r.text);
    assert!(connect_cards(&w).is_empty());
}
