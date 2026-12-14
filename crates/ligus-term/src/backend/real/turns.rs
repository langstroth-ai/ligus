//! Turns this device answers.
//!
//! Both gates go through `ligus_runtime::turn_dispatch` with the same inputs
//! as the desktop: the **local-send** gate when the person posts here
//! ([`post_and_plan`]) and the **relay-sync** gate when a message arrives
//! through sync ([`plan_synced`]). A workspace with no relay, or with one
//! person in it, always answers here. A turn that runs here is claimed first
//! (`claim_turn`), so only one of the owner's devices answers.
//!
//! Before a turn runs, [`guard_turn`] applies what every Ligus host applies
//! (`turn_engine::decide_gate_with`): the author-role gate (H1: below the
//! floor a CLI runs read-only, or not at all), the shell rule (the workspace
//! Owner's, or granted), the chat's sandbox envelope (a lockdown or Guarded
//! mode, `dearth` in code, narrows egress, or refuses a runtime it can't confine), and this
//! host's OS sandbox (no sandbox: no CLI agent). The repo gate names the
//! checkout (`turn_engine::repo_checkout`).
//!
//! The turn then runs in the shared engine (`ligus_runtime::turn_engine`),
//! with this device as its host ([`TermHost`]): tools, edits in a per-turn
//! worktree filed as a proposal, hand-offs through this device's Ligus MCP
//! server, every child under the turn's policy. The reply streams as
//! `MessageDelta` events, tool calls as `ToolActivity`; the change feed
//! turns each append into `MessageAdded` / `MessageDelta` / `MessageDone`.

use std::future::Future;
use std::sync::{Arc, Mutex};

use ligus_core::{ChatSession, ModelProviderKind, WorkspaceAgent, WorkspaceRole, WorkspaceRuntime};
use ligus_runtime::ChatService;
use ligus_runtime::ResolvedRuntime;
use ligus_runtime::executor::HostKind;
use ligus_runtime::ligus_mcp::{LigusHost, LigusMcp};
use ligus_runtime::provider::dispatch::StreamActivity;
use ligus_runtime::turn_dispatch::{DispatchTarget, HostBinding, dispatch_target, host_binding, runs_here_linked, synced_user_triggers};
use ligus_runtime::turn_engine::{self, Checkout, EngineOptions, Gated, Responder, ToolOptions, TurnHost, TurnInput};
use uuid::Uuid;

use super::{Inner, one_line, views};
use crate::backend::model::{ChatId, Message, MessageId, ToolCall, WorkspaceId};
use crate::backend::{BackendError, Event, Result};

/// A turn this device will run.
pub struct Plan {
    pub ws: Uuid,
    pub sid: Uuid,
    /// The message it answers.
    pub trigger: Uuid,
    pub agent: Option<WorkspaceAgent>,
    pub runtime_id: String,
}

/// Who answers `target` in `s`: its agent, or the chat's primary runtime.
/// Returns (agent, runtime id, owner, host).
fn responder(s: &ChatSession, target: DispatchTarget) -> Option<(Option<WorkspaceAgent>, String, String, String)> {
    match target {
        DispatchTarget::Agent(id) => {
            let a = s.workspace_agents.iter().find(|a| a.id == id)?.clone();
            // Where it is placed: a host that is gone still names that host
            // (its turns run nowhere), never "its owner's devices".
            let (rt, owner, host) = (a.runtime_id.clone(), a.owner_actor_id.clone(), a.as_judged().host_id.clone());
            Some((Some(a), rt, owner, host))
        }
        DispatchTarget::Primary => Some((None, s.runtime_id.clone(), s.creator_actor_id.clone(), String::new())),
    }
}

/// What the gate decided about a message.
pub enum Gate {
    /// Nobody answers it here: no agent addressed, or the turn is another
    /// device's (its host's, or its owner's devices'). It is never answered
    /// here after a wait; the sender's chat says where it waits.
    None,
    /// This device answers it (the turn is claimed).
    Run(Box<Plan>),
}

/// Whether this computer runs a turn of an agent owned by `owner` placed on
/// it: its own person's always; anyone else's only with `run_others_agents`
/// in its `host.toml` (host-local; workers and boxes run any agent placed
/// on them).
pub(crate) fn runs_owner_here(local: &str, links: &ligus_core::DeviceLinks, owner: &str) -> bool {
    owner.is_empty() || links.person(owner) == links.person(local) || ligus_runtime::host_config::host().run_others_agents
}

/// [`host_binding`] with this computer's host policy: another person's agent
/// placed here is someone else's work unless the person opted in.
pub(crate) fn binding_for(device: &str, local: &str, links: &ligus_core::DeviceLinks, owner: &str, host: &str) -> HostBinding {
    let b = host_binding(host, device);
    if b == HostBinding::ThisDevice && !runs_owner_here(local, links, owner) {
        return HostBinding::Elsewhere;
    }
    b
}

/// The gate both paths share: what `message` triggers, and whether it runs
/// here. Claims the turn when it does.
fn gate(i: &Inner, ws: Uuid, sid: Uuid, trigger: Uuid, body: &str) -> Result<Gate> {
    let core = i.core()?;
    let local = core.author.id.clone();
    let device = core.identity.device.id.to_string();
    let local_only = i.local_only(ws);
    let (session, links) = i.read(ws, |svc| Ok((svc.load_in(ws, sid)?, svc.device_links(ws).unwrap_or_default())))?;
    let Some(session) = session else { return Ok(Gate::None) };
    let Some(target) = dispatch_target(body, &session, local_only, &links) else { return Ok(Gate::None) };
    let Some((agent, runtime_id, owner, host)) = responder(&session, target) else { return Ok(Gate::None) };
    if !runs_here_linked(local_only, &links, &session, &local, &owner, binding_for(&device, &local, &links, &owner, &host)) {
        return Ok(Gate::None);
    }
    // This device would run it, but not as the agent asks (a runtime it
    // doesn't have, or no key): never a stand-in. The sender's chat says why.
    if let Some(a) = &agent
        && agent_resolves(i, ws, a).is_err()
    {
        return Ok(Gate::None);
    }
    if access_refusal(i, ws, sid, trigger, agent.as_ref())?.is_some() {
        return Ok(Gate::None);
    }
    if !i.write(ws, |svc| svc.claim_turn(sid, ws, trigger))? {
        return Ok(Gate::None);
    }
    Ok(Gate::Run(Box::new(Plan { ws, sid, trigger, agent, runtime_id })))
}

/// Agent access controls (`ligus_runtime::agent_access`), checked by the
/// device that would run the agent before it claims the turn: who may use
/// it (every person behind the turn) and its daily budgets. A refused turn
/// is answered with a short note in the agent's name (no model call, no
/// claim) and the note is returned (at most one note per member and agent
/// every few minutes; later refusals are silent). The chat's primary
/// runtime runs on this device's credentials: in a shared room it answers
/// only this device's person (lt has no setting to open it). The turn
/// engine checks again before any model call.
pub(crate) fn access_refusal(i: &Inner, ws: Uuid, sid: Uuid, trigger: Uuid, agent: Option<&WorkspaceAgent>) -> Result<Option<String>> {
    match agent {
        Some(a) => Ok(i.write(ws, |svc| svc.gate_agent_turn(sid, ws, trigger, a.id))?.err()),
        None => Ok(i.write(ws, |svc| svc.gate_primary_turn(sid, ws, trigger, false))?.err()),
    }
}

/// The local-send gate: post the person's message, then decide whether this
/// device answers it.
pub fn post_and_plan(i: &Inner, ws: Uuid, sid: Uuid, text: &str) -> Result<(Message, Gate)> {
    let posted = i.write(ws, |svc| svc.post_user_message(sid, ws, text))?;
    let s = i.read(ws, |svc| svc.load_in(ws, sid))?.ok_or_else(|| BackendError("no such chat".into()))?;
    let message = views::message(&s, &posted);
    let plan = gate(i, ws, sid, posted.id, text)?;
    Ok((message, plan))
}

/// The relay-sync gate: a user message that arrived through sync, answered
/// here when it is unanswered, unclaimed by another device, and ours.
pub fn plan_synced(i: &Inner, ws: Uuid, sid: Uuid, trigger: Uuid) -> Result<Option<Plan>> {
    let Some(s) = i.read(ws, |svc| svc.load_in(ws, sid))? else { return Ok(None) };
    if synced_user_triggers(&s, &[trigger]).is_empty() {
        return Ok(None);
    }
    // This device already took it (its own post's local-send gate): the
    // claim would answer "ours" again and run it twice.
    let device = i.core()?.identity.device.id;
    if s.turn_claims.get(&trigger) == Some(&device) {
        return Ok(None);
    }
    let Some(m) = s.messages.iter().find(|m| m.id == trigger) else { return Ok(None) };
    Ok(match gate(i, ws, sid, trigger, &m.body.clone())? {
        Gate::Run(plan) => Some(*plan),
        Gate::None => None,
    })
}

/// Whether a workspace runtime of workspace `ws` can be dispatched here (its
/// key resolves, or it needs none). A secret resolves only when this data
/// dir's `host.toml` declares its name for `ws`.
pub fn configured(r: &WorkspaceRuntime, ws: Uuid) -> bool {
    !needs_key(r.provider, &r.endpoint) || ligus_runtime::resolve_workspace_credential(&r.credential, ws).is_some()
}

fn needs_key(p: ModelProviderKind, endpoint: &str) -> bool {
    matches!(
        p,
        ModelProviderKind::Anthropic
            | ModelProviderKind::OpenAI
            | ModelProviderKind::OpenRouter
            | ModelProviderKind::Azure
            | ModelProviderKind::Custom
    ) && !ligus_core::endpoint::endpoint_is_local_server(endpoint)
}

fn resolved(wr: &WorkspaceRuntime, ws: Uuid) -> Result<ResolvedRuntime> {
    let api_key = ligus_runtime::resolve_workspace_credential(&wr.credential, ws);
    if api_key.is_none() && needs_key(wr.provider, &wr.endpoint) {
        // A host resolves only the secret names its host.toml declares for
        // this workspace, never one a string on the log picks.
        if let Some(name) = ligus_runtime::undeclared_secret(&wr.credential, ws) {
            return Err(BackendError(format!(
                "the runtime '{}' uses secret '{name}', which this device hasn't declared for this workspace; \
                 add it to {} in the data dir: [workspaces.\"{ws}\"] secrets = [\"{name}\"]",
                wr.name,
                ligus_runtime::host_config::HOST_CONFIG_FILE
            )));
        }
        return Err(BackendError(format!("the runtime '{}' has no key on this device", wr.name)));
    }
    let mut rt = base_runtime(wr.provider, wr.model.clone(), wr.endpoint.clone(), api_key, wr.driver);
    // Workspace runtimes carry no "Supports tools" switch (it is
    // device-local on the desktop): like `ligus worker`, this device opts its
    // local-capable runtimes into the tool loop unless `LT_AGENT_TOOLS=0`.
    // Hosted APIs never get it (`ResolvedRuntime::runs_agent_tools`), and
    // the file tools go only to a private endpoint.
    rt.tools = agent_tools_enabled();
    Ok(rt)
}

/// `LT_AGENT_TOOLS` (default on): whether agents' turns here may use tools.
fn agent_tools_enabled() -> bool {
    env_on("LT_AGENT_TOOLS", true)
}

/// A yes/no environment switch.
fn env_on(name: &str, default: bool) -> bool {
    match std::env::var(name).map(|v| v.trim().to_ascii_lowercase()).as_deref() {
        Ok("1" | "true" | "on" | "yes") => true,
        Ok("0" | "false" | "off" | "no") => false,
        _ => default,
    }
}

fn base_runtime(
    provider: ModelProviderKind,
    model: String,
    endpoint: String,
    api_key: Option<String>,
    driver: ligus_core::Driver,
) -> ResolvedRuntime {
    ResolvedRuntime {
        provider,
        model,
        endpoint,
        api_key,
        args: Vec::new(),
        model_provider_id: None,
        model_base_url: None,
        context_window_tokens: None,
        keep_alive: None,
        think: None,
        tools: false,
        max_tool_rounds: None,
        allow_remote_file_tools: false,
        driver,
        gateway: None,
    }
}

/// The runtime a turn of the chat's default agent runs on: the workspace
/// runtime it names, else (when allowed) the keyless Claude Code CLI, as the
/// desktop falls back for its default agent.
pub(crate) fn runtime_for(i: &Inner, ws: Uuid, runtime_id: &str) -> Result<(ResolvedRuntime, String)> {
    resolve(i, ws, runtime_id, true)
}

/// The runtime an agent's turn runs on: exactly the one it names (a
/// workspace runtime, this device's own, or the workspace's `*` entry for an
/// older agent's runtime id), never Claude Code or another model in its
/// place.
pub(crate) fn agent_runtime(i: &Inner, ws: Uuid, runtime_id: &str) -> Result<(ResolvedRuntime, String)> {
    resolve(i, ws, runtime_id, false)
}

/// Whether this device can run `a` as it asks, or why not (for the chat's
/// line and this device's beat).
pub(crate) fn agent_resolves(i: &Inner, ws: Uuid, a: &WorkspaceAgent) -> std::result::Result<(), ligus_core::outcome::Why> {
    use ligus_core::outcome::Why;
    match agent_runtime(i, ws, &a.runtime_id) {
        Ok(_) => Ok(()),
        Err(_) if has_runtime(i, ws, &a.runtime_id) => Err(Why::NoKeyHere { source: a.runtime_id.clone() }),
        Err(_) => Err(Why::SourceNotOffered {
            host: String::new(),
            source: a.runtime_id.clone(),
            detail: format!("this device doesn't have runtime '{}'", ligus_runtime::human_presence::clean_display_name(&a.runtime_id)),
        }),
    }
}

/// Whether this device knows runtime `id` at all (it may still lack a key).
fn has_runtime(i: &Inner, ws: Uuid, id: &str) -> bool {
    super::detect::parse_local_id(id).is_some()
        || spec_runtime(id, ws).is_some()
        || i.read(ws, |svc| svc.list_workspace_runtimes(ws))
            .unwrap_or_default()
            .iter()
            .any(|r| r.id == id || (r.id == "*" && !ligus_core::agent_run::is_full_spec_id(id)))
}

/// A rules-4 agent's own run spec (`run:…`) as this computer runs it: from
/// its own offers only (a CLI it has, a model server in its `host.toml`, a
/// gateway its operator listed), never a stand-in.
fn spec_runtime(runtime_id: &str, ws: Uuid) -> Option<ligus_core::WorkspaceRuntime> {
    if !ligus_core::agent_run::is_full_spec_id(runtime_id) {
        return None;
    }
    let run = ligus_core::agent_run::from_legacy_id(runtime_id);
    // What this computer has, listed on its host record or not.
    let offers = ligus_runtime::host_offers::own_offers(ligus_runtime::host_offers::HostRole::OwnComputer, ws);
    let gateways = ligus_runtime::model_gateway::host().offers();
    ligus_runtime::host_offers::runtime_for_spec(&ligus_runtime::host_config::host(), ws, &run, &offers, &gateways)
}

fn resolve(i: &Inner, ws: Uuid, runtime_id: &str, fallback: bool) -> Result<(ResolvedRuntime, String)> {
    let rts = i.read(ws, |svc| svc.list_workspace_runtimes(ws))?;
    if !rts.iter().any(|r| r.id == runtime_id)
        && let Some(wr) = spec_runtime(runtime_id, ws)
    {
        return Ok((resolved(&wr, ws)?, runtime_id.to_string()));
    }
    // A runtime of this device (`local:…`, an agent added from "Available on
    // this device"), unless a workspace runtime has that id.
    if !rts.iter().any(|r| r.id == runtime_id)
        && let Some(rt) = local_runtime(i, runtime_id)?
    {
        return Ok((rt, runtime_id.to_string()));
    }
    // The `*` entry stands in only for an older agent's runtime id, never
    // for a run spec that names a source and model.
    let catch_all = !ligus_core::agent_run::is_full_spec_id(runtime_id);
    let found = rts
        .iter()
        .find(|r| r.id == runtime_id)
        .or_else(|| rts.iter().find(|r| r.id == "*" && catch_all))
        .or(if runtime_id.is_empty() && fallback { rts.first() } else { None });
    match found {
        Some(wr) => Ok((resolved(wr, ws)?, wr.id.clone())),
        None if fallback && i.cfg.cli_fallback => Ok((
            base_runtime(ModelProviderKind::ClaudeCode, String::new(), String::new(), None, ligus_core::Driver::default()),
            "claude-code".into(),
        )),
        None if fallback => Err(BackendError("no runtime answers here: add a workspace runtime".into())),
        None => Err(BackendError(format!("this device doesn't have runtime '{runtime_id}'"))),
    }
}

/// A device-local runtime (`local:<provider>[/<model>]`): a CLI by its
/// program, Ollama at the configured server, a hosted API with its key from
/// this device's environment (read now, never stored).
fn local_runtime(i: &Inner, runtime_id: &str) -> Result<Option<ResolvedRuntime>> {
    use super::detect;
    let Some((provider, model)) = detect::parse_local_id(runtime_id) else { return Ok(None) };
    let (endpoint, api_key) = match provider {
        ModelProviderKind::Ollama => {
            let base = i.cfg.ollama_url.clone().unwrap_or_else(|| detect::OLLAMA_DEFAULT.into());
            (ligus_runtime::provider::ollama::base_url(&base), None)
        }
        p if detect::key_var(p).is_some() => {
            let var = detect::key_var(p).unwrap_or_default();
            let key = std::env::var(var).ok().filter(|k| !k.trim().is_empty());
            let Some(key) = key else { return Err(BackendError(format!("{var} isn't set on this device"))) };
            (detect::api_endpoint(p).to_string(), Some(key))
        }
        p => (detect::program(p).to_string(), None),
    };
    let mut rt = base_runtime(provider, model, endpoint, api_key, ligus_core::Driver::default());
    rt.tools = agent_tools_enabled();
    Ok(Some(rt))
}

/// The runtime and policy a turn runs under, as the desktop and the worker
/// decide them (`turn_engine::decide_gate_with`): the author gate on `rt`'s
/// args for the trigger's author (`author_role`, the role they held when
/// they posted; `None` fails closed), the shell rule (the workspace Owner's:
/// `shell_role`, or granted to the agent), the chat's envelope (its extra
/// flags for `rt`, or a refusal), and this host's OS sandbox. `Err` is why
/// the turn doesn't run.
pub fn guard_turn(
    session: &ChatSession,
    rt: ResolvedRuntime,
    author_role: Option<WorkspaceRole>,
    shell_role: Option<WorkspaceRole>,
    shell_granted: bool,
    grants: ligus_core::sandbox::PathGrants,
) -> std::result::Result<Gated, String> {
    turn_engine::decide_gate_with(session, rt, author_role, shell_role, shell_granted, grants)
}

/// Run `plan` in the background.
/// Start agent `agent`'s hand-off turn answering `trigger` in chat `sid`,
/// when it is this device's to run ([`plan_handoff`]: placement, access,
/// the turn claim), at most once while it runs here.
pub fn start_handoff(inner: Arc<Inner>, ws: Uuid, sid: Uuid, agent: Uuid, trigger: Uuid) {
    let key = (sid, agent, trigger);
    if !super::lock(&inner.handoffs_running).insert(key) {
        return;
    }
    tokio::spawn(async move {
        match blocking(&inner, move |i| plan_handoff(i, ws, sid, agent, trigger)).await {
            Ok(Some(plan)) => {
                if let Err(e) = run_turn(&inner, &plan).await {
                    tracing_like(&inner, &plan, &e.0);
                }
            }
            Ok(None) => {}
            Err(e) => inner.emit(Event::Sync { workspace: WorkspaceId::new(ws.to_string()), status: format!("hand-off failed: {e}") }),
        }
        super::lock(&inner.handoffs_running).remove(&key);
    });
}

/// The fan-out turns waiting in a chat (`ligus_core::flow::fan_out`), as
/// (agent, trigger): each worker that hasn't answered its coordinator's
/// message, and the coordinator's gathering turn once all have. Read from
/// the synced chat, so every device agrees; [`start_handoff`] runs the ones
/// placed here.
pub fn fan_out_turns(s: &ligus_core::ChatSession) -> Vec<(Uuid, Uuid)> {
    use ligus_core::flow::fan_out;
    if s.cascade_depth() >= ligus_core::MAX_CASCADE_DEPTH {
        return Vec::new();
    }
    let mut out: Vec<(Uuid, Uuid)> =
        fan_out::groups(s).iter().flat_map(|g| g.workers.iter().filter(|w| w.reply.is_none()).map(|w| (w.agent, g.anchor))).collect();
    // A worker whose reply is streaming has started somewhere.
    out.retain(|(agent, anchor)| {
        !s.messages.iter().any(|m| m.responder_id == Some(*agent) && m.reply_to_message_id == Some(*anchor) && !m.superseded)
    });
    out.extend(fan_out::pending_joins(s).into_iter().map(|j| (j.coordinator, j.trigger)));
    out
}

pub fn spawn_turn(inner: Arc<Inner>, plan: Plan) {
    tokio::spawn(async move {
        if let Err(e) = run_turn(&inner, &plan).await {
            tracing_like(&inner, &plan, &e.0);
        }
    });
}

fn tracing_like(inner: &Inner, plan: &Plan, error: &str) {
    inner.emit(Event::Sync {
        workspace: crate::backend::model::WorkspaceId::new(plan.ws.to_string()),
        status: format!("turn failed: {error}"),
    });
}

async fn blocking<T: Send + 'static>(inner: &Arc<Inner>, f: impl FnOnce(&Inner) -> Result<T> + Send + 'static) -> Result<T> {
    let i = inner.clone();
    tokio::task::spawn_blocking(move || f(&i)).await.map_err(one_line)?
}

/// Run `plan` here; the reply's id and its final body.
///
/// The turn runs in the shared engine (`ligus_runtime::turn_engine`), as on
/// the desktop and the worker: tools (Ligus's built-in file tools for a
/// runtime that runs the tool loop, the folded Ligus tools), edits in a
/// per-turn worktree of this device's checkout filed as a proposal,
/// hand-offs, and every child confined by this host's sandbox.
pub async fn run_turn(inner: &Arc<Inner>, plan: &Plan) -> Result<(Uuid, String)> {
    let (ws, sid, trigger) = (plan.ws, plan.sid, plan.trigger);
    let agent = plan.agent.clone();
    let runtime_id = plan.runtime_id.clone();
    let who = agent.as_ref().map(|a| format!("@{}", a.name)).unwrap_or_else(|| "@primary".into());
    let wsid = WorkspaceId::new(ws.to_string());
    let chat = ChatId::new(sid.to_string());
    inner.emit(Event::Thinking { workspace: wsid.clone(), chat: chat.clone(), agent: who.clone(), on: true });
    let prepared = blocking(inner, move |i| prepare(i, ws, sid, trigger, agent.as_ref(), &runtime_id)).await;
    let (mut input, checkout) = match prepared {
        Ok(p) => p,
        Err(e) => {
            inner.emit(Event::Thinking { workspace: wsid, chat, agent: who, on: false });
            return Err(e);
        }
    };
    let host = TermHost {
        inner: inner.clone(),
        ws,
        svc: {
            let core = inner.core()?;
            inner.may_sign(&core, ws)?;
            core.svc.clone()
        },
        founder: inner.founder(ws),
        ligus: ligus_server(inner, ws),
        checkout,
        wsid: wsid.clone(),
        chat: chat.clone(),
        who,
        calls: Default::default(),
    };
    // Registered while it runs, so a shutdown (or a Stop) reaches it, even
    // one that lands before the engine first waits.
    let stop = inner.turn_stops.register(sid);
    input.stop = Some(stop.signal());
    let result = turn_engine::run(&host, input).await;
    drop(stop);
    host.thinking(false);
    match result {
        Ok(o) => Ok((o.message_id, o.body)),
        // A stopped turn's reply is empty; a failed one says why.
        Err(e) if e.stopped => Ok((e.message_id.unwrap_or_default(), String::new())),
        Err(e) => match e.message_id {
            Some(mid) => Ok((mid, if e.message.starts_with("[error]") { e.message } else { format!("[error] {}", e.message) })),
            None => Err(BackendError(e.message)),
        },
    }
}

/// Everything the engine needs, decided here: the runtime, the gate and
/// the shell rule, the context, the checkout.
fn prepare(
    i: &Inner,
    ws: Uuid,
    sid: Uuid,
    trigger: Uuid,
    agent: Option<&WorkspaceAgent>,
    runtime_id: &str,
) -> Result<(TurnInput, Checkout)> {
    // An agent runs exactly on its own runtime; only the default agent
    // keeps the Claude Code fallback.
    let (rt, rt_id) = if agent.is_some() { agent_runtime(i, ws, runtime_id)? } else { runtime_for(i, ws, runtime_id)? };
    let author = agent.map(|a| a.name.clone()).unwrap_or_else(|| "Ligus".into());
    let agent_id = agent.map(|a| a.id);
    let s = i.read(ws, |svc| svc.load_in(ws, sid))?.ok_or_else(|| BackendError("no such chat".into()))?;
    let provider = rt.provider;
    // The author's role is recognized from the signed log, never from the
    // message's self-asserted identity; so is the shell rule's.
    let (role, shell_role, grants) = i.read(ws, |svc| {
        Ok((
            svc.trigger_author_role(sid, trigger)?,
            svc.trigger_shell_role(sid, trigger)?,
            svc.sandbox_grants_here(ws, ligus_runtime::sandbox::grants_setting_from_env()).0,
        ))
    })?;
    let granted = agent_id.is_some_and(|id| grants.shell_granted(id));
    let gated = match guard_turn(&s, rt, role, shell_role, granted, grants.paths_for(agent_id)) {
        Ok(g) => g,
        Err(reason) => {
            let _ = i.write(ws, |svc| svc.post_system_note(sid, ws, format!("A {provider:?} turn was not run: {reason}")));
            return Err(BackendError(reason));
        }
    };
    // The repo gate: a chat with a repo runs only in this device's checkout
    // of it; one without, in the checkout bound for the workspace (if any).
    let legacy = i.workspace_folder(ws);
    let checkout = {
        let core = i.core()?;
        core.svc.lock().unwrap_or_else(|e| e.into_inner()).set_trusted_founder(i.founder(ws));
        match turn_engine::repo_checkout(&core.svc, &s, &i.label(), legacy) {
            Ok(c) => c,
            Err(reason) => {
                let _ = i.write(ws, |svc| svc.post_system_note(sid, ws, format!("{author} did not run: {reason}")));
                return Err(BackendError(reason));
            }
        }
    };
    let through = s.messages.iter().position(|m| m.id == trigger).map(|n| n + 1).unwrap_or(s.messages.len());
    let mut upto = s.clone();
    upto.messages.truncate(through);
    let turns = ligus_runtime::turns_for(&upto, agent_id, &author);
    let system = match agent {
        Some(a) if !a.role.is_empty() => format!("You are @{}, an agent in a Ligus workspace chat. Your role: {}.", a.name, a.role),
        Some(a) => format!("You are @{}, an agent in a Ligus workspace chat.", a.name),
        None => "You are the assistant in a Ligus workspace chat.".to_string(),
    };
    let system = match ligus_runtime::prompt::requester_guidance(&upto, Some(trigger)) {
        g if g.is_empty() => system,
        g => format!("{system}\n\n{g}"),
    };
    // A CLI agent writes only at a raised tier, and only in a worktree.
    let write_capable = gated.gate.allows_writes() && ligus_runtime::author_gate::turn_writes(gated.runtime.provider, &gated.runtime.args);
    let input = TurnInput {
        workspace_id: ws,
        chat_id: sid,
        session: upto,
        reply_to: Some(trigger),
        responder: Responder { author: author.clone(), effect_author: author, runtime_id: rt_id, agent_id, runtime: gated.runtime.clone() },
        system,
        turns,
        gate: gated.gate.clone(),
        envelope: gated.envelope.clone(),
        shell_allowed: gated.shell_allowed,
        policy: gated.policy(HostKind::Desktop),
        executor: ligus_runtime::executor::default_executor(),
        // `run_command` is a shell: opt-in (`LT_RUN_COMMAND=1`), and only
        // where the envelope and the shell rule allow one.
        tools: ToolOptions {
            builtin: true,
            write_in_place: false,
            run_command: env_on("LT_RUN_COMMAND", false) && gated.allow_run_command && gated.shell_allowed,
            ..Default::default()
        },
        write_capable,
        require_isolation: true,
        stop: None,
        timeout: turn_engine::turn_timeout(),
        options: EngineOptions { empty_reply_notice: true, scan_injections: true, detailed_report: true, ..Default::default() },
    };
    Ok((input, checkout))
}

/// This device's Ligus MCP server for `ws` (one per workspace, so its
/// effects are judged under that workspace's founder pin).
fn ligus_server(inner: &Arc<Inner>, ws: Uuid) -> Option<Arc<LigusMcp>> {
    let mut map = super::lock(&inner.ligus);
    let s = map.entry(ws).or_insert_with(|| LigusMcp::new(Arc::new(TermLigusHost { inner: Arc::downgrade(inner), ws })));
    Some(s.clone())
}

/// `lt` as the Ligus MCP server's host: agent effects go through the write
/// service pinned to the workspace's founder; a hand-off runs the receiver
/// here when it is this device's to answer.
struct TermLigusHost {
    inner: std::sync::Weak<Inner>,
    ws: Uuid,
}

impl LigusHost for TermLigusHost {
    fn with_service(&self, f: &mut dyn FnMut(&mut ChatService)) {
        let Some(inner) = self.inner.upgrade() else { return };
        let Ok(core) = inner.core() else { return };
        if inner.may_sign(&core, self.ws).is_err() {
            return;
        }
        let mut svc = core.svc.lock().unwrap_or_else(|e| e.into_inner());
        svc.set_trusted_founder(inner.founder(self.ws));
        f(&mut svc);
    }

    fn start_turn(&self, chat: Uuid, agent: Uuid, trigger: Uuid) {
        let Some(inner) = self.inner.upgrade() else { return };
        start_handoff(inner, self.ws, chat, agent, trigger);
    }

    fn ask_posted(&self, chat: Uuid, _ask: &ligus_core::flow::HumanAsk) {
        if let Some(inner) = self.inner.upgrade() {
            let _ = chat;
            inner.emit(Event::ChatsChanged { workspace: WorkspaceId::new(self.ws.to_string()) });
        }
    }
}

/// What this device knows about running the turn of `agent` (`None`: the
/// chat's default agent) in `s`: whether both gates put it here, and
/// whether it could run the agent as it asks.
fn here_for(
    i: &Inner,
    ws: Uuid,
    s: &ChatSession,
    links: &ligus_core::DeviceLinks,
    local: &str,
    device: &str,
    agent: Option<&WorkspaceAgent>,
) -> ligus_runtime::turn_route::Here {
    let (owner, host) = match agent {
        Some(a) => (a.owner_actor_id.clone(), a.as_judged().host_id.clone()),
        None => (s.creator_actor_id.clone(), String::new()),
    };
    let eligible = runs_here_linked(i.local_only(ws), links, s, local, &owner, binding_for(device, local, links, &owner, &host));
    let resolves = match agent {
        Some(a) => agent_resolves(i, ws, a),
        None => Ok(()),
    };
    ligus_runtime::turn_route::Here { eligible, resolves }
}

/// Whether `m` is the person's own message (from any of their devices).
fn written_by(core_author: &ligus_core::ActorIdentity, links: &ligus_core::DeviceLinks, m: &ligus_core::ChatMessage) -> bool {
    let Some(a) = m.actor_identity.as_ref().filter(|_| m.role == ligus_core::MessageRole::User) else { return false };
    a.id == core_author.id
        || (core_author.account_id.is_some() && a.account_id == core_author.account_id)
        || links.person(&a.id) == links.person(&core_author.id)
}

/// The waiting turns of the person's own messages in `s`, as lines under
/// them: queued for a host that is offline, the host offline for a while or
/// gone, or can't run and why, with whether "Run here this time" fits. Only
/// this person's devices show them; nothing is written.
pub(crate) fn route_notes(i: &Inner, ws: Uuid, s: &ChatSession, messages: &mut [Message]) -> Result<()> {
    use crate::backend::model::{NoteKind, TurnNote};
    use ligus_runtime::turn_route::{self as tr, HostFacts};
    if i.local_only(ws) {
        return Ok(());
    }
    let core = i.core()?;
    let author = core.author.clone();
    let device = core.identity.device.id.to_string();
    let (facts, links) = i.read(ws, |svc| Ok((HostFacts::load(svc, ws), svc.device_links(ws).unwrap_or_default())))?;
    let beats = i.beats(ws);
    let now = ligus_core::Timestamp::now();
    let online = |h: &ligus_core::WorkspaceHost| h.id == device || beats.is_online(h, &now);
    let status = |h: &str| if h == device { ligus_runtime::host_offers::beat_status(ws) } else { beats.status_of(h) };
    let view = facts.view(&online, &status);
    let here = |a: Option<&WorkspaceAgent>| here_for(i, ws, s, &links, &author.id, &device, a);
    let label = |h: &str| if h == device { "this device".to_string() } else { facts.label(h) };
    let me = links.person(&author.id).to_string();
    // Only the rows `messages` holds (one page of a long chat).
    let shown: std::collections::HashSet<String> = messages.iter().map(|m| m.id.0.clone()).collect();
    for m in s.messages.iter().filter(|m| shown.contains(&m.id.to_string()) && written_by(&author, &links, m)) {
        let Some(p) = tr::pending_route(s, m, &links, false, &here, &view, now) else { continue };
        let agent = p.agent.as_ref();
        let name = agent.map(|a| a.name.clone()).unwrap_or_else(|| "Ligus".into());
        let owner_id = agent.map(|a| a.owner_actor_id.clone()).unwrap_or_else(|| s.creator_actor_id.clone());
        let owner =
            s.members.iter().find(|x| x.id == owner_id || x.actor.id == owner_id).map(|x| x.actor.display_name.clone()).unwrap_or_default();
        let kind = match p.route.state() {
            // Queued for an offline host, or NotPickedUp: online but not
            // taking it yet (both read "queued").
            Some("queued") => NoteKind::Waiting,
            Some("hostGone") => NoteKind::HostGone,
            Some(_) => NoteKind::CantRun,
            None => continue,
        };
        let run_here = tr::run_here_allowed(agent, &p.route, &me, &links, &here(agent).resolves).is_ok();
        let text = tr::line(&p.route, &tr::Names { agent: &name, owner: &owner, host: &label });
        if let Some(out) = messages.iter_mut().find(|x| x.id.as_str() == m.id.to_string()) {
            out.note = Some(TurnNote { kind, text, run_here });
        }
    }
    Ok(())
}

/// "Run here this time": the person's own message `trigger`, whose agent is
/// theirs and waits for a host that is offline or gone, runs once on this
/// device with the agent's own runtime. Claimed first, so the host that
/// comes back sees it taken and doesn't answer it again.
pub fn plan_run_here(i: &Inner, ws: Uuid, sid: Uuid, trigger: Uuid) -> Result<Plan> {
    use ligus_runtime::turn_route::{self as tr, HostFacts};
    let core = i.core()?;
    let author = core.author.clone();
    let device = core.identity.device.id.to_string();
    let (s, facts, links) =
        i.read(ws, |svc| Ok((svc.load_in(ws, sid)?, HostFacts::load(svc, ws), svc.device_links(ws).unwrap_or_default())))?;
    let s = s.ok_or_else(|| BackendError("no such chat".into()))?;
    let m = s.messages.iter().find(|m| m.id == trigger).ok_or_else(|| BackendError("that message is gone".into()))?;
    let beats = i.beats(ws);
    let now = ligus_core::Timestamp::now();
    let online = |h: &ligus_core::WorkspaceHost| h.id == device || beats.is_online(h, &now);
    let status = |h: &str| beats.status_of(h);
    let view = facts.view(&online, &status);
    let here = |a: Option<&WorkspaceAgent>| here_for(i, ws, &s, &links, &author.id, &device, a);
    // Any age: the person asked now.
    let later = ligus_core::Timestamp::from_unix_seconds(now.inner().unix_timestamp() + 3600);
    let p = tr::pending_route(&s, m, &links, false, &here, &view, later)
        .ok_or_else(|| BackendError("that turn is already answered or running".into()))?;
    let agent = p.agent.clone();
    tr::run_here_allowed(agent.as_ref(), &p.route, links.person(&author.id), &links, &here(agent.as_ref()).resolves)
        .map_err(|why| BackendError(format!("couldn't run it here: {why}")))?;
    if let Some(note) = access_refusal(i, ws, sid, trigger, agent.as_ref())? {
        return Err(BackendError(note));
    }
    // Rules 4: a signed one-turn delegation lets this device's reply count
    // on every device (a no-op below rules 4, and for an agent placed here).
    if let Some(a) = agent.as_ref() {
        let id = a.id;
        i.write(ws, |svc| svc.delegate_turn(sid, ws, trigger, id))?;
    }
    if !i.write(ws, |svc| svc.claim_turn(sid, ws, trigger))? {
        return Err(BackendError("another device is answering it".into()));
    }
    let runtime_id = agent.as_ref().map(|a| a.runtime_id.clone()).unwrap_or_default();
    Ok(Plan { ws, sid, trigger, agent, runtime_id })
}

/// The agents placed on this device that it won't run in `ws`, with why,
/// for its beat: another person's (without the opt-in), or one whose
/// runtime this device doesn't have or has without its key.
pub(crate) fn host_refusals(i: &Inner, ws: Uuid) -> Vec<ligus_core::outcome::AgentRefusal> {
    use ligus_core::outcome::{AgentRefusal, RefusalKind, Why};
    let Ok(core) = i.core() else { return Vec::new() };
    let (me, name) = (core.author.id.clone(), core.author.display_name.clone());
    let device = core.identity.device.id.to_string();
    let (agents, links) = i
        .read(ws, |svc| {
            let cfg = svc.load_in(ws, ligus_core::workspace_config_session_id(ws))?;
            Ok((cfg.map(|c| c.workspace_agents).unwrap_or_default(), svc.device_links(ws).unwrap_or_default()))
        })
        .unwrap_or_default();
    let name = ligus_runtime::human_presence::clean_display_name(&name);
    agents
        .iter()
        .filter(|a| a.as_judged().host_id == device)
        .filter_map(|a| {
            if !runs_owner_here(&me, &links, &a.owner_actor_id) {
                let why = if name.trim().is_empty() {
                    "it runs only its own person's agents".to_string()
                } else {
                    format!("it runs only {name}'s agents")
                };
                return Some(AgentRefusal { agent_id: a.id, kind: RefusalKind::NotAllowed, why });
            }
            let shown = ligus_runtime::human_presence::clean_display_name(&a.runtime_id);
            match agent_resolves(i, ws, a) {
                Ok(()) => None,
                Err(Why::NoKeyHere { .. }) => {
                    Some(AgentRefusal { agent_id: a.id, kind: RefusalKind::NoKey, why: format!("it has no key for '{shown}'") })
                }
                Err(_) => {
                    Some(AgentRefusal { agent_id: a.id, kind: RefusalKind::SourceNotOffered, why: format!("it doesn't have '{shown}'") })
                }
            }
        })
        .collect()
}

/// A hand-off's receiver runs here when it is this device's to answer (the
/// same rule as a mention: its host binding, or its owner here), claimed
/// first so no other device answers it too.
fn plan_handoff(i: &Inner, ws: Uuid, sid: Uuid, agent_id: Uuid, trigger: Uuid) -> Result<Option<Plan>> {
    let core = i.core()?;
    let local = core.author.id.clone();
    let device = core.identity.device.id.to_string();
    let (session, links) = i.read(ws, |svc| Ok((svc.load_in(ws, sid)?, svc.device_links(ws).unwrap_or_default())))?;
    let Some(session) = session else { return Ok(None) };
    let Some(agent) = session.workspace_agents.iter().find(|a| a.id == agent_id).cloned() else { return Ok(None) };
    let binding = binding_for(&device, &local, &links, &agent.owner_actor_id, &agent.as_judged().host_id);
    if !runs_here_linked(i.local_only(ws), &links, &session, &local, &agent.owner_actor_id, binding)
        || agent_resolves(i, ws, &agent).is_err()
    {
        return Ok(None);
    }
    if access_refusal(i, ws, sid, trigger, Some(&agent))?.is_some() {
        return Ok(None);
    }
    if !i.write(ws, |svc| svc.claim_turn(sid, ws, trigger))? {
        return Ok(None);
    }
    let runtime_id = agent.runtime_id.clone();
    Ok(Some(Plan { ws, sid, trigger, agent: Some(agent), runtime_id }))
}

/// `lt` as the turn engine's host: the write service pinned to the
/// workspace's founder, the repo gate's checkout, and the live events the
/// UI renders (the streamed reply and the agent's tool calls).
struct TermHost {
    inner: Arc<Inner>,
    ws: Uuid,
    svc: Arc<Mutex<ChatService>>,
    founder: Option<String>,
    ligus: Option<Arc<LigusMcp>>,
    checkout: Checkout,
    wsid: WorkspaceId,
    chat: ChatId,
    who: String,
    /// Tool calls in flight: call id → (name, input preview).
    /// Tool calls in flight: name, input preview, when it started.
    calls: Mutex<std::collections::HashMap<String, (String, String, std::time::Instant)>>,
}

impl TermHost {
    fn thinking(&self, on: bool) {
        self.inner.emit(Event::Thinking { workspace: self.wsid.clone(), chat: self.chat.clone(), agent: self.who.clone(), on });
    }
}

/// A tool call's input, one line, short.
/// The first few lines of a tool's output, each cut to 200 characters,
/// for the transcript's expanded tool line.
fn output_excerpt(content: &str) -> String {
    content
        .lines()
        .filter(|l| !l.trim().is_empty())
        .take(6)
        .map(|l| if l.chars().count() > 200 { format!("{}…", l.chars().take(199).collect::<String>()) } else { l.to_string() })
        .collect::<Vec<_>>()
        .join("\n")
}

fn preview(input_json: &str) -> String {
    let one: String = input_json.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() > 80 { format!("{}…", one.chars().take(79).collect::<String>()) } else { one }
}

impl TurnHost for TermHost {
    fn service(&self) -> &Mutex<ChatService> {
        &self.svc
    }
    fn pin(&self, svc: &mut ChatService) {
        svc.set_trusted_founder(self.founder.clone());
    }
    fn ligus(&self) -> Option<Arc<LigusMcp>> {
        self.ligus.clone()
    }
    fn mcp_servers(
        &self,
        egress: &ligus_core::sandbox::EgressPolicy,
        _shell: bool,
    ) -> impl Future<Output = Vec<ligus_runtime::McpServerSpec>> + Send {
        // This device's tools (Connect a tool), narrowed by the chat's
        // envelope and each tool's reach; none when a file can't be read.
        let servers = super::mcp::for_turn(&self.inner.cfg.data_dir, self.inner.secrets.as_ref(), self.ws, egress);
        async move { servers }
    }
    fn checkout(&self, _session: &ChatSession, _message_id: Uuid) -> impl Future<Output = std::result::Result<Checkout, String>> + Send {
        // The repo gate ran before the turn started.
        let c = self.checkout.clone();
        async move { Ok(c) }
    }
    fn begun(&self, mid: Uuid) {
        self.thinking(false);
        super::lock(&self.inner.emitted).entry(mid).or_insert(0);
        let s = self.inner.read(self.ws, |svc| svc.load_in(self.ws, self.chat_uuid()));
        if let Some(m) = s.ok().flatten().and_then(|s| s.messages.iter().find(|m| m.id == mid).map(|m| views::message(&s, m))) {
            self.inner.emit(Event::MessageAdded { workspace: self.wsid.clone(), message: m });
        }
    }
    fn delta(&self, mid: Uuid, text: &str) {
        *super::lock(&self.inner.emitted).entry(mid).or_insert(0) += text.len();
        self.inner.emit(Event::MessageDelta {
            workspace: self.wsid.clone(),
            chat: self.chat.clone(),
            message: MessageId::new(mid.to_string()),
            delta: text.to_string(),
        });
    }
    fn activity(&self, mid: Uuid, act: &StreamActivity) {
        let call = match act {
            StreamActivity::Tool { id, name, input_json } => {
                super::lock(&self.calls).insert(id.clone(), (name.clone(), preview(input_json), std::time::Instant::now()));
                return;
            }
            StreamActivity::ToolResult { call_id, is_error, content } => {
                let (name, preview, started) =
                    super::lock(&self.calls).remove(call_id).unwrap_or_else(|| ("tool".into(), String::new(), std::time::Instant::now()));
                ToolCall {
                    name,
                    preview,
                    ok: !is_error,
                    duration_ms: Some(started.elapsed().as_millis() as u64),
                    output: output_excerpt(content),
                }
            }
            _ => return,
        };
        self.inner.emit(Event::ToolActivity {
            workspace: self.wsid.clone(),
            chat: self.chat.clone(),
            message: MessageId::new(mid.to_string()),
            call,
        });
    }
    fn proposal_filed(&self, _svc: &mut ChatService, _proposal: Uuid) {
        self.inner.emit(Event::ChatsChanged { workspace: self.wsid.clone() });
    }
}

impl TermHost {
    fn chat_uuid(&self) -> Uuid {
        Uuid::parse_str(self.chat.as_str()).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ligus_core::{ActorIdentity, ActorKind, SigningKeypair};

    /// A coordinator's split, read from the chat: each worker's turn until it
    /// has started, then the coordinator's gathering turn once all have
    /// answered, and nothing once it has gathered.
    #[test]
    fn fan_out_turns_are_the_workers_then_the_gathering_turn() {
        use ligus_core::{ChatMessage, MessageRole, flow::FlowRecord};
        let mut s = ChatSession::new("t", Uuid::new_v4(), "rt");
        let (lead, a, b, group) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let reply = |agent: Uuid, to: Uuid, body: &str| {
            let mut m = ChatMessage::new(MessageRole::Agent, "x", body);
            (m.responder_id, m.reply_to_message_id) = (Some(agent), Some(to));
            m
        };
        let ask = ChatMessage::new(MessageRole::User, "ana", "@lead split it");
        let anchor = reply(lead, ask.id, "Splitting this.");
        let anchor_id = anchor.id;
        s.messages.extend([ask, anchor]);
        for (to, name) in [(a, "a"), (b, "b")] {
            let card: ligus_core::flow::HandoffCard = serde_json::from_value(serde_json::json!({
                "id": Uuid::new_v4(), "from": lead.to_string(), "to": to.to_string(), "fromName": "lead", "toName": name,
                "messageId": anchor_id, "task": "part", "taskClass": "general", "via": "tool", "atMs": 1,
                "fanOut": {"group": group, "workers": 2, "task": format!("part for {name}")}
            }))
            .unwrap();
            s.flow.apply(&FlowRecord::Handoff(card));
        }
        assert_eq!(fan_out_turns(&s), [(a, anchor_id), (b, anchor_id)]);
        // @a has started (its reply streams): only @b is still to start.
        let mut ra = reply(a, anchor_id, "");
        ra.is_streaming = true;
        let ra_id = ra.id;
        s.messages.push(ra);
        assert_eq!(fan_out_turns(&s), [(b, anchor_id)]);
        s.messages.iter_mut().find(|m| m.id == ra_id).unwrap().is_streaming = false;
        let rb = reply(b, anchor_id, "b done");
        let rb_id = rb.id;
        s.messages.push(rb);
        assert_eq!(fan_out_turns(&s), [(lead, rb_id)], "the coordinator gathers");
        s.messages.push(reply(lead, rb_id, "Both parts are in."));
        assert!(fan_out_turns(&s).is_empty(), "gathered once");
    }
    use ligus_runtime::author_gate::GatePlan;
    use ligus_runtime::{ChatService, EventStore};

    /// A person's own computer runs only its own person's agents placed on
    /// it; another person's is elsewhere's work (never here) unless the
    /// person opts in with `run_others_agents`.
    #[test]
    fn this_computer_runs_only_its_own_persons_agents() {
        let links = ligus_core::DeviceLinks::default();
        ligus_runtime::host_config::install(ligus_runtime::host_config::HostConfig::default());
        assert_eq!(binding_for("lt", "ana", &links, "ana", "lt"), HostBinding::ThisDevice);
        assert_eq!(binding_for("lt", "ana", &links, "ben", "lt"), HostBinding::Elsewhere);
        assert_eq!(binding_for("lt", "ana", &links, "ben", ""), HostBinding::Unbound);
        let opted = ligus_runtime::host_config::HostConfig { run_others_agents: true, ..Default::default() };
        ligus_runtime::host_config::install(opted);
        assert_eq!(binding_for("lt", "ana", &links, "ben", "lt"), HostBinding::ThisDevice);
        ligus_runtime::host_config::install(ligus_runtime::host_config::HostConfig::default());
    }

    fn claude() -> ResolvedRuntime {
        base_runtime(ModelProviderKind::ClaudeCode, String::new(), String::new(), None, ligus_core::Driver::default())
    }

    /// A chat, and the same chat locked down.
    fn chats() -> (ChatSession, ChatSession) {
        let author = ActorIdentity::new("ana".to_string(), "Ana".to_string(), ActorKind::Human);
        let kp = SigningKeypair::generate().unwrap();
        let account = SigningKeypair::generate().unwrap();
        let mut svc = ChatService::new(EventStore::open_in_memory().unwrap(), kp, account, author);
        let ws = Uuid::new_v4();
        svc.ensure_workspace_config(ws).unwrap();
        let chat = svc.create_chat("c", ws, "").unwrap();
        let open = svc.load_in(ws, chat.id).unwrap().unwrap();
        svc.self_medicate(ws, chat.id, None, &[(ligus_core::guard::LockdownSignal::Manual, "manual".into())]).unwrap();
        let locked = svc.load_in(ws, chat.id).unwrap().unwrap();
        assert!(locked.guards.lockdown_active());
        (open, locked)
    }

    /// This host has no OS sandbox: no CLI agent runs here at all.
    fn no_sandbox() -> bool {
        ligus_runtime::executor::refuses_writes()
    }

    fn guard(s: &ChatSession, rt: ResolvedRuntime, role: Option<WorkspaceRole>) -> std::result::Result<Gated, String> {
        guard_turn(s, rt, role, role, false, Default::default())
    }

    #[test]
    fn an_owner_runs_claude_code_inside_the_sandbox_policy() {
        let (open, _) = chats();
        match guard(&open, claude(), Some(WorkspaceRole::Owner)) {
            Ok(g) => {
                assert!(!no_sandbox());
                assert_eq!(g.gate, GatePlan::Full);
                assert!(g.envelope.egress.is_open());
                assert!(g.shell_allowed, "the workspace Owner keeps the shell");
                assert!(g.policy(HostKind::Desktop).shell_allowed);
                assert!(g.runtime.args.iter().any(|a| a == "--strict-mcp-config"), "{:?}", g.runtime.args);
            }
            Err(e) => assert!(no_sandbox(), "refused on a host with a sandbox: {e}"),
        }
    }

    /// An author below the floor, or one the log can't vouch for, never gets
    /// the runtime's configured tier (the desktop's H1 gate); a writing tier
    /// needs an Admin.
    #[test]
    fn a_low_or_unknown_author_never_gets_the_configured_tier() {
        let (open, _) = chats();
        for role in [None, Some(WorkspaceRole::Viewer)] {
            if let Ok(g) = guard(&open, claude(), role) {
                assert_ne!(g.gate, GatePlan::Full, "{role:?}");
                assert!(!g.shell_allowed);
            }
        }
        let mut writing = claude();
        writing.args = vec!["--permission-mode".into(), "acceptEdits".into()];
        if let Ok(g) = guard(&open, writing, Some(WorkspaceRole::Contributor)) {
            assert_eq!(g.gate, GatePlan::ReadOnly);
            assert!(!g.runtime.args.iter().any(|a| a == "acceptEdits"), "{:?}", g.runtime.args);
        }
    }

    /// The shell is the workspace Owner's: an Admin's turn runs at its tier
    /// but without the shell (bypass capped at accepting edits), unless an
    /// Owner granted it to the agent.
    #[test]
    fn an_admins_turn_has_no_shell_unless_granted() {
        let (open, _) = chats();
        let mut bypass = claude();
        bypass.args = vec!["--permission-mode".into(), "bypassPermissions".into()];
        if let Ok(g) = guard(&open, bypass.clone(), Some(WorkspaceRole::Admin)) {
            assert!(!g.shell_allowed);
            assert!(!g.policy(HostKind::Desktop).shell_allowed);
            assert!(!g.runtime.args.iter().any(|a| a == "bypassPermissions"), "{:?}", g.runtime.args);
        }
        if let Ok(g) = guard_turn(&open, bypass, Some(WorkspaceRole::Admin), Some(WorkspaceRole::Admin), true, Default::default()) {
            assert!(g.shell_allowed, "an Owner's grant gives the agent the shell");
        }
    }

    /// A locked-down chat closes the turn's egress and takes Claude Code's
    /// network and shell tools away.
    #[test]
    fn a_lockdown_closes_egress_for_the_turn() {
        let (_, locked) = chats();
        match guard(&locked, claude(), Some(WorkspaceRole::Owner)) {
            Ok(g) => {
                assert!(!g.envelope.egress.is_open());
                assert!(g.runtime.args.windows(2).any(|w| w[0] == "--disallowedTools" && w[1] == "WebFetch"), "{:?}", g.runtime.args);
            }
            Err(e) => assert!(no_sandbox(), "{e}"),
        }
    }
}
