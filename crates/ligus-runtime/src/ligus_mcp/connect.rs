//! `ligus_detect_mcp_servers` and `ligus_add_mcp_server`: an agent finds
//! the MCP servers other tools set up on this device, and asks to add one.
//!
//! Adding a server means this device will run an arbitrary command (or
//! reach a URL) whenever an agent uses it, so the agent only asks: this
//! host checks the request first with a dry run of the Connect a tool setup
//! flow (role, agent sandbox, Guarded mode, the id, a token in the
//! arguments, a server already there), refuses repeats of a recent "Not
//! now", and only then posts a card to this device's own person with the
//! command, the agent's reason, Allow and Not now. The tool call waits. On
//! Allow (counted only from this device's person) the host runs the same
//! flow for real (its handshake, then one write) and returns what it did.
//! An agent never passes a secret: a server that needs a token is the
//! person's to add.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use ligus_core::flow::{self, AskAudience, AskEffect, HumanAsk, ASK_V2, EFFECT_PERMISSION};
use ligus_proto::ask_text;
use serde_json::{json, Value};
use uuid::Uuid;

use super::access::{parse_reason, DECLINED_FOR_MS, MAX_CARDS_PER_PERSON_HOUR};
use super::decision::{self, CardOutcome};
use super::{LigusHost, LigusMcp, Outcome, ToolResult, TurnState};
use crate::checks::Status;
use crate::effects::EffectCtx;
use crate::mcp_detect::DetectedMcp;
use crate::setup::{Inputs, Outcome as SetupOutcome};

/// How long a connect card waits.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(600);
/// The longest command or URL a card carries.
const MAX_TARGET_CHARS: usize = 2000;

fn refusal(code: &str, message: impl Into<String>) -> ToolResult {
    ToolResult::err(
        Outcome::Denied,
        json!({"status": code, "message": message.into()}),
    )
}

/// The card's effect tool for server `id`.
pub fn tool_key(id: &str) -> String {
    format!("{}{id}", ask_text::CONNECT_TOOL_PREFIX)
}

/// A detected server as an agent reads it (no path, never a secret).
fn view(d: &DetectedMcp) -> Value {
    let mut v = json!({
        "id": d.id,
        "name": d.name,
        "source": d.source,
        "alreadyAdded": d.already_added,
    });
    v[d.kind()] = json!(d.target());
    if !d.env_keys.is_empty() {
        v["envKeys"] = json!(d.env_keys);
    }
    if d.needs_token {
        v["needsToken"] = json!(true);
    }
    if let Some(p) = &d.problem {
        v["problem"] = json!(p);
    }
    v
}

/// The first check that stopped a run, as the agent reads it.
fn failing_check(o: &SetupOutcome) -> Value {
    let c = o
        .report
        .checks
        .iter()
        .find(|c| c.status == Status::Fail)
        .or_else(|| {
            o.report
                .checks
                .iter()
                .rev()
                .find(|c| c.status == Status::Warn)
        });
    match c {
        Some(c) => json!({"id": c.id, "detail": c.detail, "fix": c.fix}),
        None => json!({"id": "setup", "detail": "the setup flow didn't finish"}),
    }
}

/// What the agent asked to add: the flow's inputs, and the server id and
/// the command or URL the card shows.
struct Request {
    id: String,
    target: String,
    inputs: Inputs,
}

/// Run a blocking host call off the async worker.
async fn blocking<T: Send + 'static>(
    host: &Arc<dyn LigusHost>,
    f: impl FnOnce(&dyn LigusHost) -> T + Send + 'static,
) -> Option<T> {
    let host = host.clone();
    tokio::task::spawn_blocking(move || f(&*host)).await.ok()
}

/// Clears the turn's open-request flag when a request ends.
struct OpenGuard(Arc<TurnState>);

impl Drop for OpenGuard {
    fn drop(&mut self) {
        self.0.access_open.store(false, Ordering::SeqCst);
    }
}

impl LigusMcp {
    /// `ligus_detect_mcp_servers`: the servers other tools set up here.
    pub(super) async fn detect_mcp_servers(&self, ctx: &EffectCtx) -> ToolResult {
        let (ws, chat) = (ctx.workspace_id, ctx.session_id);
        match blocking(&self.host, move |h| h.detect_mcp(ws, chat))
            .await
            .flatten()
        {
            None => refusal(
                "not_available_here",
                "this agent's host doesn't look for MCP servers set up by other tools",
            ),
            Some(list) => ToolResult::ok(json!({
                "header": super::READ_HEADER,
                "servers": list.iter().map(view).collect::<Vec<_>>(),
                "message": "Add one with ligus_add_mcp_server {\"detected\": \"<id>\", \"reason\": \"…\"}; the person allows it on a card. A server with a problem, or one that needs a token, is the person's to add.",
            })),
        }
    }

    /// `ligus_add_mcp_server`: check, post the card, wait, connect.
    pub(super) async fn add_mcp_server(
        &self,
        st: &Arc<TurnState>,
        ctx: &EffectCtx,
        args: &Value,
    ) -> (ToolResult, Option<Uuid>) {
        let r = Box::pin(self.add_mcp_server_inner(st, ctx, args)).await;
        if r.1 {
            // Refused before anything was posted: no question was asked.
            LigusMcp::refund_ask(st);
        }
        (r.0, None)
    }

    async fn request_of(&self, ctx: &EffectCtx, args: &Value) -> Result<Request, ToolResult> {
        let s = |k: &str| {
            args.get(k)
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_string()
        };
        if let Some(k) = args.as_object().and_then(|o| {
            o.keys()
                .find(|k| !["detected", "id", "command", "url", "reason"].contains(&k.as_str()))
                .cloned()
        }) {
            return Err(refusal(
                "invalid",
                format!("{k:?} isn't an argument of ligus_add_mcp_server"),
            ));
        }
        let detected = s("detected");
        if !detected.is_empty() {
            if !s("id").is_empty() || !s("command").is_empty() || !s("url").is_empty() {
                return Err(refusal(
                    "invalid",
                    "give detected alone, or id with command or url",
                ));
            }
            let (ws, chat) = (ctx.workspace_id, ctx.session_id);
            let Some(list) = blocking(&self.host, move |h| h.detect_mcp(ws, chat))
                .await
                .flatten()
            else {
                return Err(refusal(
                    "not_available_here",
                    "this agent's host doesn't look for MCP servers set up by other tools",
                ));
            };
            let Some(d) = list.into_iter().find(|d| d.id == detected) else {
                return Err(refusal(
                    "not_found",
                    format!("no detected server {detected:?}: ligus_detect_mcp_servers lists them"),
                ));
            };
            if d.already_added {
                return Err(ToolResult::ok(
                    json!({"status": "already_added", "message": format!("Ligus already has a server like {} (Settings → Tools & MCP)", d.id)}),
                ));
            }
            if let Some(p) = &d.problem {
                return Err(refusal("not_addable", format!("{}: {p}", d.id)));
            }
            if d.needs_token {
                return Err(refusal(
                    "needs_token",
                    format!("{} needs a token, which only the person can enter: ask them to add it under Found on this device in Settings → Tools & MCP", d.id),
                ));
            }
            return Ok(Request {
                id: d.id.clone(),
                target: d.target(),
                inputs: d.setup_inputs(),
            });
        }
        let id = s("id");
        let (command, url) = (s("command"), s("url"));
        if id.is_empty() || command.is_empty() == url.is_empty() {
            return Err(refusal(
                "invalid",
                "give detected, or id with exactly one of command or url",
            ));
        }
        let target = ask_text::clean_option(if command.is_empty() { &url } else { &command });
        if target.chars().count() > MAX_TARGET_CHARS {
            return Err(refusal(
                "invalid",
                format!("the command or URL is longer than {MAX_TARGET_CHARS} characters"),
            ));
        }
        let mut inputs = Inputs::new().with("id", id.clone()).with("reach", "all");
        if command.is_empty() {
            inputs.set("kind", "url");
            inputs.set("url", target.clone());
        } else {
            inputs.set("kind", "command");
            inputs.set("command", target.clone());
        }
        Ok(Request { id, target, inputs })
    }

    /// The result, and whether it was refused before posting.
    async fn add_mcp_server_inner(
        &self,
        st: &Arc<TurnState>,
        ctx: &EffectCtx,
        args: &Value,
    ) -> (ToolResult, bool) {
        let reason = match parse_reason(args) {
            Ok(r) => r,
            Err(r) => return (r, true),
        };
        let req = match self.request_of(ctx, args).await {
            Ok(r) => r,
            Err(r) => return (r, true),
        };
        let (ws, chat, turn) = (ctx.workspace_id, ctx.session_id, st.spec.message_id);
        let now = flow::now_ms();

        // The chat: not locked down, and this device's person is in it to
        // answer.
        let mut early: Option<ToolResult> = None;
        let mut approver = String::new();
        let mut session_opt = None;
        self.host.with_service(&mut |svc| {
            let Some(session) = svc.load_in(ws, chat).ok().flatten() else {
                early = Some(refusal("failed", "the chat isn't here"));
                return;
            };
            if session.guards.lockdown_active() {
                early = Some(refusal("forbidden_now", "this chat is locked down: no tool can be connected from it now"));
                return;
            }
            let me = svc.author().id.clone();
            let member = session.members.iter().any(|m| m.id == me && m.actor.kind == ligus_core::ActorKind::Human && m.role.rank() >= ligus_core::WorkspaceRole::Contributor.rank());
            if !member {
                early = Some(refusal("no_approver", "the person of the device this agent runs on isn't in this chat, so nobody here can allow it"));
                return;
            }
            approver = me;
            session_opt = Some(session);
        });
        if let Some(r) = early {
            return (r, true);
        }
        let Some(session) = session_opt else {
            return (refusal("failed", "the chat isn't here"), true);
        };

        // The flow's own gates, writing nothing.
        let inputs = req.inputs.clone();
        let Some(dry) = blocking(&self.host, move |h| h.connect_tool(ws, &inputs, true))
            .await
            .flatten()
        else {
            return (
                refusal(
                    "not_available_here",
                    "this agent's host can't connect tools",
                ),
                true,
            );
        };
        if !dry.done || dry.exit != crate::setup::exit::OK {
            return (
                ToolResult::err(
                    Outcome::Denied,
                    json!({"status": "check_failed", "check": failing_check(&dry)}),
                ),
                true,
            );
        }
        if !dry.report.checks.iter().any(|c| c.id == "tool.handshake") {
            return (
                ToolResult::ok(
                    json!({"status": "already_added", "message": format!("{} is already connected", req.id)}),
                ),
                true,
            );
        }

        // A "Not now" for this server in this chat in the last day stands.
        let key = tool_key(&req.id);
        let declined = session.flow.asks.values().any(|a| {
            a.ask.at_ms >= now - DECLINED_FOR_MS
                && a.ask
                    .effect
                    .as_ref()
                    .is_some_and(|e| e.kind == EFFECT_PERMISSION && e.tool == key)
                && (a.declined || a.answer.as_ref().is_some_and(|x| x.option_index == Some(1)))
        });
        if declined {
            return (refusal("declined_recently", "the person said Not now to this server in this chat within the last day: carry on without it"), true);
        }
        // One open request per turn (an access card counts), the chat's
        // open caps, and the person's hourly cap across chats.
        if st.access_open.swap(true, Ordering::SeqCst) {
            return (
                refusal("too_many_open", "this turn already has a request open"),
                true,
            );
        }
        let _open = OpenGuard(st.clone());
        if let Err(r) = decision::open_caps(&session, &ctx.agent_key(), now) {
            return (refusal(r.code, r.message), true);
        }
        if !self.take_card_slot(&approver, now) {
            return (refusal("too_many_open", format!("{MAX_CARDS_PER_PERSON_HOUR} requests already went to this person in the last hour: carry on without it")), true);
        }

        let agent_label = ask_text::cut(&ligus_proto::names::clean_display_name(&ctx.author), 40);
        let who = if agent_label.is_empty() {
            "An agent".to_string()
        } else {
            format!("@{agent_label}")
        };
        let question: String = format!(
            "{who} wants to connect tool {}: `{}` — {reason}",
            req.id, req.target
        )
        .chars()
        .take(flow::MAX_ASK_QUESTION_CHARS)
        .collect();
        let ask = HumanAsk {
            ask_id: Uuid::new_v4(),
            turn_id: turn,
            agent_key: ctx.agent_key(),
            question,
            options: ask_text::CONNECT_LABELS
                .iter()
                .map(|s| s.to_string())
                .collect(),
            expires_at_ms: now + CONNECT_TIMEOUT.as_millis() as i64,
            at_ms: now,
            permission: true,
            v: ASK_V2,
            audience: Some(AskAudience::people(vec![approver.clone()])),
            effect: Some(AskEffect {
                kind: EFFECT_PERMISSION.into(),
                tool: key,
                title: reason,
                detail: req.target.clone(),
                host_device_id: Some(self.device_id()),
                presence: "none".into(),
                ..Default::default()
            }),
            ..Default::default()
        };
        let posted = match decision::post_card(&*self.host, ctx, ask) {
            Ok(p) => p,
            Err(e) => return (refusal("failed", e), true),
        };
        let _pause = crate::agent_turn::pause_counter(&st.paused);
        let outcome = Box::pin(decision::wait_card(
            &*self.host,
            chat,
            &posted,
            CONNECT_TIMEOUT,
            || st.revoked.load(Ordering::SeqCst),
        ))
        .await;
        match &outcome {
            CardOutcome::Answered(s) => decision::close_card(
                &*self.host,
                ctx,
                &posted.ask,
                decision::acted_on(s).and_then(|v| v.event_id),
            ),
            CardOutcome::Foreign => {}
            _ => decision::close_card(&*self.host, ctx, &posted.ask, None),
        }
        let answer = match outcome {
            CardOutcome::Answered(s) => s.answer,
            CardOutcome::Declined => {
                return (
                    ToolResult::err(Outcome::Ok, json!({"status": "declined"})),
                    false,
                )
            }
            CardOutcome::Cancelled => {
                return (
                    ToolResult::err(Outcome::Ok, json!({"status": "cancelled"})),
                    false,
                )
            }
            CardOutcome::NoAnswer(_) | CardOutcome::Foreign => {
                return (
                    ToolResult::err(Outcome::Ok, json!({"status": "no_answer"})),
                    false,
                )
            }
        };
        let Some(answer) = answer else {
            return (
                ToolResult::err(Outcome::Ok, json!({"status": "no_answer"})),
                false,
            );
        };
        // It runs a command on this device: only this device's person's
        // Allow counts.
        let mut by_approver = false;
        self.host.with_service(&mut |svc| {
            by_approver = svc
                .flow_answer_author(chat, &answer)
                .is_some_and(|a| a == approver)
        });
        if !by_approver {
            return (
                ToolResult::err(Outcome::Ok, json!({"status": "no_answer"})),
                false,
            );
        }
        if answer.option_index != Some(0) {
            return (
                ToolResult::err(Outcome::Ok, json!({"status": "declined"})),
                false,
            );
        }

        let inputs = req.inputs.clone();
        let Some(out) = blocking(&self.host, move |h| h.connect_tool(ws, &inputs, false))
            .await
            .flatten()
        else {
            return (
                ToolResult::err(
                    Outcome::Error,
                    json!({"status": "failed", "message": "the setup flow didn't run"}),
                ),
                false,
            );
        };
        let result = if out.done && out.exit == crate::setup::exit::OK {
            let tools: Vec<&str> = out
                .results
                .get("tools")
                .map(|t| t.split(',').filter(|s| !s.is_empty()).collect())
                .unwrap_or_default();
            ToolResult::ok(json!({
                "status": "connected",
                "id": req.id,
                "tools": tools,
                "message": "Connected for every agent. Its tools are offered from the next turn.",
            }))
        } else {
            ToolResult::err(
                Outcome::Error,
                json!({"status": "failed", "check": failing_check(&out)}),
            )
        };
        (result, false)
    }
}
