//! The dispatch outcome on the desktop (workspace model v3, 5.4 and 8.1).
//!
//! - **No silent substitution.** An agent whose runtime this device doesn't
//!   have, or has without its key, doesn't run here on Claude Code instead:
//!   its turn is "can't run here" with the reason, and the person may pick
//!   "Use Claude Code instead" for that one turn ([`AppState::resolve_runtime_strict`]).
//! - **No answer-locally fallback.** A turn this device isn't eligible for
//!   (another person's agent, an agent on another host) is never answered
//!   here after a wait. The sender sees where it waits instead
//!   ([`add_routes`]), and the agent's owner may pick "Run here this time"
//!   ([`run_turn_here`]): under rules 3 only the owner's own devices.
//! - **Host policy (D16).** This computer runs only its own person's agents
//!   placed on it unless Settings turns on "Run other people's agents on this
//!   computer" ([`binding_for`]); its beat says which it refuses
//!   ([`host_refusals`]).

use ligus_core::outcome::{AgentRefusal, RefusalKind, TurnRoute, Why};
use ligus_core::{ChatSession, DeviceLinks, MessageRole, WorkspaceAgent};
use ligus_proto::ChatSessionDto;
use ligus_runtime::turn_dispatch::{host_binding, runs_here_linked, HostBinding};
use ligus_runtime::turn_route::{self as tr, Here, HostFacts};
use ligus_runtime::{ChatService, ResolvedRuntime};
use tauri::{AppHandle, State};
use uuid::Uuid;

use crate::{map_err, AppState};

/// The runtime id of the Claude Code CLI this device always has (the
/// synthesized entry, not a config one).
pub(crate) const CLAUDE_CODE_RUNTIME: &str = "claude-code";

impl AppState {
    /// Resolve `runtime_id` exactly, or say why it can't run here: a
    /// runtime this device doesn't have is [`Why::SourceNotOffered`] on
    /// `this_host`, one without its key [`Why::NoKeyHere`]. Never the
    /// Claude Code fallback [`AppState::resolve_runtime`] takes (that is the
    /// explicit "Use Claude Code instead"). The Claude Code CLI itself, and
    /// the chat default with nothing configured, resolve as they are.
    pub(crate) fn resolve_runtime_strict(&self, runtime_id: &str, this_host: &str) -> Result<ResolvedRuntime, Why> {
        let runtimes = self.combined_runtimes();
        let resolved = self.resolve_runtime_in(&runtimes, runtime_id);
        // A full run spec (rules 4) counts as found when this computer
        // offers its source.
        let found = runtimes.iter().find(|r| r.id == runtime_id).map(|r| r.provider_kind).or_else(|| self.spec_runtime(&runtimes, runtime_id).map(|r| r.provider_kind));
        strict_verdict(found, resolved.provider, runtime_id, this_host).map(|()| resolved)
    }

    /// The Claude Code CLI as this device runs it ("Use Claude Code
    /// instead").
    pub(crate) fn claude_code_runtime(&self) -> ResolvedRuntime {
        self.resolve_runtime(CLAUDE_CODE_RUNTIME)
    }
}

/// [`AppState::resolve_runtime_strict`]'s verdict: `found` is the provider
/// of the catalog entry with that id (if any), `resolved` what resolving it
/// gave. A found runtime that resolved to another provider fell back (a
/// hosted API with no key here); an id with no entry is a runtime this
/// device doesn't have, except Claude Code itself and the chat default.
pub(crate) fn strict_verdict(found: Option<ligus_core::ModelProviderKind>, resolved: ligus_core::ModelProviderKind, runtime_id: &str, this_host: &str) -> Result<(), Why> {
    match found {
        Some(p) if p != resolved => Err(Why::NoKeyHere { source: runtime_id.to_string() }),
        Some(_) => Ok(()),
        None if runtime_id.is_empty() || runtime_id == CLAUDE_CODE_RUNTIME => Ok(()),
        None => Err(Why::SourceNotOffered {
            host: this_host.to_string(),
            source: runtime_id.to_string(),
            detail: format!("this device doesn't have runtime '{}'", ligus_proto::names::clean_display_name(runtime_id)),
        }),
    }
}

/// Whether this computer runs a turn of an agent owned by `owner` placed on
/// it: its own person's always; anyone else's only with "Run other people's
/// agents on this computer" (D16, host-local).
pub(crate) fn runs_owner_here(local_actor: &str, links: &DeviceLinks, owner: &str) -> bool {
    owner.is_empty() || links.person(owner) == links.person(local_actor) || ligus_runtime::host_config::host().run_others_agents
}

/// [`host_binding`] with this computer's host policy applied: an agent of
/// another person placed on this computer is someone else's work unless the
/// person opted in (it never runs here, and the beat says so). Both dispatch
/// gates and the workflow stage gate take their binding here.
pub(crate) fn binding_for(local_host: &str, local_actor: &str, links: &DeviceLinks, owner: &str, host_id: &str) -> HostBinding {
    let b = host_binding(host_id, local_host);
    if b == HostBinding::ThisDevice && !runs_owner_here(local_actor, links, owner) {
        return HostBinding::Elsewhere;
    }
    b
}

/// The agents placed on this computer that it won't run in `workspace`,
/// with why, for its beat: another person's (unless opted in), or one whose
/// runtime this device doesn't have or has without its key.
pub(crate) fn host_refusals(state: &AppState, workspace: Uuid) -> Vec<AgentRefusal> {
    let (agents, me, my_name, here, links) = {
        let svc = state.service.lock().unwrap();
        let agents = svc
            .load_in(workspace, ligus_core::workspace_config_session_id(workspace))
            .ok()
            .flatten()
            .map(|s| s.workspace_agents)
            .unwrap_or_default();
        (agents, svc.author().id.clone(), svc.author().display_name.clone(), svc.device_id().to_string(), svc.device_links(workspace).unwrap_or_default())
    };
    let mine = ligus_proto::names::clean_display_name(&my_name);
    agents
        .iter()
        .filter(|a| a.as_judged().host_id == here)
        .filter_map(|a| {
            if !runs_owner_here(&me, &links, &a.owner_actor_id) {
                let why = if mine.trim().is_empty() { "it runs only its own person's agents".to_string() } else { format!("it runs only {mine}'s agents") };
                return Some(AgentRefusal { agent_id: a.id, kind: RefusalKind::NotAllowed, why });
            }
            match state.resolve_runtime_strict(&a.runtime_id, &here) {
                // A harness that can't run on this computer at all (agy on
                // a Mac) is refused with the reason, before any turn.
                Ok(r) => ligus_runtime::host_offers::platform_refusal(a.id, Some(r.provider)),
                Err(Why::NoKeyHere { source }) => Some(AgentRefusal {
                    agent_id: a.id,
                    kind: RefusalKind::NoKey,
                    why: format!("it has no key for '{}'", ligus_proto::names::clean_display_name(&source)),
                }),
                Err(_) => Some(AgentRefusal {
                    agent_id: a.id,
                    kind: RefusalKind::SourceNotOffered,
                    why: format!("it doesn't have '{}'", ligus_proto::names::clean_display_name(&a.runtime_id)),
                }),
            }
        })
        .collect()
}

/// The chat line for a turn of `agent_name` this device can't run, and why.
pub(crate) fn cant_run_line(agent_name: &str, why: &Why) -> String {
    let host = |h: &str| if h.is_empty() { "this device".to_string() } else { format!("host {}", h.get(..8).unwrap_or(h)) };
    tr::line(&TurnRoute::Unrunnable(why.clone()), &tr::Names { agent: agent_name, owner: "", host: &host })
}

/// Whether `m` was written by this device's person (on any of their devices).
fn written_by_me(svc: &ChatService, links: &DeviceLinks, m: &ligus_core::ChatMessage) -> bool {
    if m.role != MessageRole::User {
        return false;
    }
    let me = svc.author();
    let Some(a) = m.actor_identity.as_ref() else { return false };
    a.id == me.id || (me.account_id.is_some() && a.account_id == me.account_id) || links.person(&a.id) == links.person(&me.id)
}

/// What this device knows about running the turn of `agent` (`None`: the
/// chat's primary) in `s`: whether both gates put it here, and whether it
/// could run the agent's own runtime.
fn here_for(state: &AppState, svc: &ChatService, s: &ChatSession, links: &DeviceLinks, agent: Option<&WorkspaceAgent>) -> Here {
    let me = svc.author().id.clone();
    let local_host = svc.device_id().to_string();
    let local_only = state.is_local_only_ws(s.workspace_id);
    let (owner, host) = match agent {
        Some(a) => (a.owner_actor_id.clone(), a.as_judged().host_id.clone()),
        None => (s.creator_actor_id.clone(), String::new()),
    };
    let binding = binding_for(&local_host, &me, links, &owner, &host);
    let eligible = runs_here_linked(local_only, links, s, &me, &owner, binding);
    let resolves = match agent {
        Some(a) => state.resolve_runtime_strict(&a.runtime_id, &local_host).map(|_| ()),
        None => Ok(()),
    };
    Here { eligible, resolves }
}

/// Whether "Use Claude Code instead" fits `route`: the turn can't run on
/// this device because of its runtime, and it is the agent owner's.
fn claude_code_fits(route: &TurnRoute, agent: Option<&WorkspaceAgent>, links: &DeviceLinks, me: &str, local_host: &str) -> bool {
    let mine = agent.is_some_and(|a| !a.owner_actor_id.is_empty() && links.person(&a.owner_actor_id) == links.person(me));
    mine && match route {
        TurnRoute::Unrunnable(Why::NoKeyHere { .. }) => true,
        TurnRoute::Unrunnable(Why::SourceNotOffered { host, .. }) => host.is_empty() || host == local_host,
        _ => false,
    }
}

/// The quiet rows under this person's own messages whose turn doesn't run
/// (yet): queued, host offline or gone, or can't run, with "Run here this
/// time" when it fits (5.4). Only the sender's devices show them; nothing
/// is written.
pub(crate) fn add_routes(state: &AppState, svc: &ChatService, s: &ChatSession, dto: &mut ChatSessionDto) {
    if state.is_local_only_ws(s.workspace_id) {
        return;
    }
    let links = svc.device_links(s.workspace_id).unwrap_or_default();
    let me = svc.author().id.clone();
    let my_person = links.person(&me).to_string();
    let local_host = svc.device_id().to_string();
    let facts = HostFacts::load(svc, s.workspace_id);
    let now = ligus_core::Timestamp::now();
    let online = |h: &ligus_core::WorkspaceHost| h.id == local_host || state.host_presence.is_online(h, &now);
    let status = |h: &str| {
        if h == local_host {
            ligus_runtime::host_offers::beat_status(s.workspace_id)
        } else {
            state.host_presence.status_of(h)
        }
    };
    let view = facts.view(&online, &status);
    let here = |a: Option<&WorkspaceAgent>| here_for(state, svc, s, &links, a);
    let label = |h: &str| if h == local_host { "this device".to_string() } else { facts.label(h) };
    // Only the rows this page holds (all of them when unpaged).
    let shown: std::collections::HashSet<String> = dto.messages.iter().map(|d| d.id.clone()).collect();
    for m in s.messages.iter().filter(|m| shown.contains(&m.id.to_string()) && written_by_me(svc, &links, m)) {
        let Some(p) = tr::pending_route(s, m, &links, false, &here, &view, now) else {
            // "Run here this time" that couldn't confirm the host hadn't
            // claimed it first: the row asks "Run anyway".
            if let Some(row) = unconfirmed_row(s, m.id, svc.device_id()) {
                if let Some(d) = dto.messages.iter_mut().find(|d| d.id == m.id.to_string()) {
                    d.route = Some(row);
                }
            }
            continue;
        };
        let agent = p.agent.as_ref();
        let name = agent.map(|a| a.name.clone()).unwrap_or_else(|| "Ligus".to_string());
        let owner_id = agent.map(|a| a.owner_actor_id.clone()).unwrap_or_else(|| s.creator_actor_id.clone());
        let owner = s.members.iter().find(|x| x.id == owner_id || x.actor.id == owner_id).map(|x| x.actor.display_name.clone()).unwrap_or_default();
        let resolves = here(agent).resolves;
        let run_here = tr::run_here_allowed(agent, &p.route, &my_person, &links, &resolves).is_ok();
        let use_cc = claude_code_fits(&p.route, agent, &links, &me, &local_host);
        let names = tr::Names { agent: &name, owner: &owner, host: &label };
        if let Some(row) = tr::route_dto(&p.route, &names, run_here, use_cc) {
            if let Some(d) = dto.messages.iter_mut().find(|d| d.id == m.id.to_string()) {
                d.route = Some(row);
            }
        }
    }
}

/// A "Run here this time" whose claim couldn't be confirmed (no relay round
/// trip within `dispatch::SETTLE_TIMEOUT`): this device holds the claim but
/// didn't run the turn. Kept in this process until the person picks "Run
/// anyway", or the turn moves on (answered, or another device holds it).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Unconfirmed {
    /// The waiting agent (`None`: the primary).
    pub agent: Option<Uuid>,
    /// The claim's receiver ([`ligus_runtime::turn_dispatch::claim_receiver_of`]).
    pub receiver: Option<Uuid>,
    /// It was "Use Claude Code instead".
    pub use_claude_code: bool,
}

static UNCONFIRMED: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<(Uuid, Uuid), Unconfirmed>>> = std::sync::OnceLock::new();

fn unconfirmed_map() -> std::sync::MutexGuard<'static, std::collections::HashMap<(Uuid, Uuid), Unconfirmed>> {
    UNCONFIRMED.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Remember that the turn `trigger` started in `chat` waits on "Run anyway".
pub(crate) fn note_unconfirmed(chat: Uuid, trigger: Uuid, u: Unconfirmed) {
    let mut map = unconfirmed_map();
    if map.len() >= 1024 {
        map.clear();
    }
    map.insert((chat, trigger), u);
}

/// The unconfirmed run of `trigger` in `s`, while this device (`device`)
/// still holds its claim and nothing answered it; else it is forgotten.
fn unconfirmed_in(s: &ChatSession, trigger: Uuid, device: Uuid) -> Option<Unconfirmed> {
    let u = unconfirmed_map().get(&(s.id, trigger)).copied()?;
    let waiting = s.turn(trigger, u.receiver).is_some_and(|t| t.state == ligus_core::turn::TurnState::Claimed && t.claim.is_some_and(|(d, _)| d == device));
    if !waiting {
        unconfirmed_map().remove(&(s.id, trigger));
        return None;
    }
    Some(u)
}

/// The row under a message whose "Run here this time" couldn't confirm the
/// host hadn't claimed the turn first.
fn unconfirmed_row(s: &ChatSession, trigger: Uuid, device: Uuid) -> Option<ligus_proto::TurnRouteDto> {
    unconfirmed_in(s, trigger, device)?;
    Some(ligus_proto::TurnRouteDto {
        state: "unconfirmed".into(),
        reason: "unconfirmed".into(),
        text: "Couldn't confirm the host isn't already running this.".into(),
        host: None,
        since: None,
        run_here: true,
        use_claude_code: false,
    })
}

/// What [`run_turn_here`] did: `"ran"`; `"unconfirmed"` (its claim didn't
/// settle, so nothing ran: the row asks "Run anyway", which calls again
/// with `run_anyway`); or `"stopped"` (Stop was pressed while it waited).
pub(crate) const RAN: &str = "ran";
pub(crate) const UNCONFIRMED_RUN: &str = "unconfirmed";
pub(crate) const STOPPED_RUN: &str = "stopped";

/// "Run here this time" (D3) and "Use Claude Code instead" for the turn
/// `trigger_id` started: runs it once on this device, after the same checks
/// the row's offer made, through the dispatcher's claim (so a host that comes
/// back sees the turn taken and backs off). Under rules 3 only the agent's
/// owner's own devices may.
///
/// The claim runs once it has settled over the relay. When nothing
/// confirmed it in time it isn't run silently: this returns
/// [`UNCONFIRMED_RUN`] and the row offers "Run anyway"; `run_anyway` is that
/// second word, and runs it on the claim this device already holds.
#[tauri::command]
pub(crate) async fn run_turn_here(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    trigger_id: String,
    use_claude_code: Option<bool>,
    run_anyway: Option<bool>,
) -> Result<String, String> {
    let sid = Uuid::parse_str(&session_id).map_err(map_err)?;
    let trigger = Uuid::parse_str(&trigger_id).map_err(map_err)?;
    if run_anyway == Some(true) {
        return run_unconfirmed(&app, &state, sid, trigger).await;
    }
    let use_cc = use_claude_code == Some(true);
    let (workspace_id, responder, receiver, person) = {
        let svc = state.service.lock().unwrap();
        let s = svc.load_resolving(sid).map_err(map_err)?.ok_or("unknown chat")?;
        let links = svc.device_links(s.workspace_id).unwrap_or_default();
        let m = s.messages.iter().find(|m| m.id == trigger).ok_or("that message is gone")?;
        let local_host = svc.device_id().to_string();
        let facts = HostFacts::load(&svc, s.workspace_id);
        let now = ligus_core::Timestamp::now();
        let online = |h: &ligus_core::WorkspaceHost| h.id == local_host || state.host_presence.is_online(h, &now);
        let status = |h: &str| state.host_presence.status_of(h);
        let view = facts.view(&online, &status);
        let here = |a: Option<&WorkspaceAgent>| here_for(&state, &svc, &s, &links, a);
        // Any age: the person asked now (the row's own timing doesn't matter).
        let later = ligus_core::Timestamp::from_unix_seconds(now.inner().unix_timestamp() + 3600);
        let Some(p) = tr::pending_route(&s, m, &links, false, &here, &view, later) else {
            return Err("that turn is already answered or running".into());
        };
        let me = svc.author().id.clone();
        let my_person = links.person(&me).to_string();
        let agent = p.agent.clone();
        // The waiting agent's own turn: a later agent the message mentions
        // is claimed under its own key.
        let receiver = ligus_runtime::turn_dispatch::claim_receiver_of(&s, m, agent.as_ref().map(|a| a.id));
        if use_cc {
            if !claude_code_fits(&p.route, agent.as_ref(), &links, &me, &local_host) {
                return Err("Claude Code stands in only for your own agent's turn that can't run here".into());
            }
        } else {
            tr::run_here_allowed(agent.as_ref(), &p.route, &my_person, &links, &here(agent.as_ref()).resolves).map_err(|why| format!("Couldn't run it here: {why}."))?;
        }
        drop(svc);
        let mut responder = crate::responder_for(&state, &s, agent.as_ref());
        responder.unrunnable = None;
        if use_cc {
            responder.runtime = state.claude_code_runtime();
        }
        (s.workspace_id, responder, receiver, my_person)
    };
    // One run of this turn on this device: a second click, or the row's
    // other action, while this one waits to settle is refused.
    let Some(running) = crate::RunningTurn::start(trigger, receiver) else {
        return Err("that turn is already running here".into());
    };
    if !crate::agent_turn_allowed(&state, sid, workspace_id, trigger, &responder, true) {
        return Err("this agent's access rules don't let it answer that here".into());
    }
    // The agent's host may hold a claim that hasn't synced yet: this one
    // runs only once it has settled. The chat's Stop reaches the wait.
    let stop_guard = state.turn_stops.register_as(sid, Some(person));
    let settled = crate::dispatch_here_settled(&state, sid, workspace_id, trigger, receiver, &stop_guard.signal()).await?;
    drop(stop_guard);
    match settled {
        crate::Settled::Step(ligus_core::dispatch::Step::Run) => {}
        crate::Settled::Step(_) => return Err("another device is answering it".into()),
        crate::Settled::Stopped => return Ok(STOPPED_RUN.into()),
        crate::Settled::Unconfirmed => {
            note_unconfirmed(sid, trigger, Unconfirmed { agent: responder.agent_id, receiver, use_claude_code: use_cc });
            return Ok(UNCONFIRMED_RUN.into());
        }
    }
    run_claimed(&app, &state, sid, workspace_id, trigger, &responder, use_cc, running).await
}

/// "Run anyway": the person's second word on an unconfirmed "Run here this
/// time" ([`Unconfirmed`]). Runs the turn on the claim this device holds,
/// after checking again that the agent is this person's own.
async fn run_unconfirmed(app: &AppHandle, state: &State<'_, AppState>, sid: Uuid, trigger: Uuid) -> Result<String, String> {
    let (workspace_id, responder, u) = {
        let svc = state.service.lock().unwrap();
        let s = svc.load_resolving(sid).map_err(map_err)?.ok_or("unknown chat")?;
        let u = unconfirmed_in(&s, trigger, svc.device_id()).ok_or("that turn is already answered, or no longer waits here")?;
        let links = svc.device_links(s.workspace_id).unwrap_or_default();
        let my_person = links.person(&svc.author().id).to_string();
        let agent = u.agent.and_then(|id| s.workspace_agents.iter().find(|a| a.id == id)).cloned().ok_or("only your own agent's turn runs here")?;
        if agent.owner_actor_id.is_empty() || links.person(&agent.owner_actor_id) != my_person {
            return Err(format!("@{} belongs to someone else; only their own devices run it", agent.name));
        }
        if !u.use_claude_code {
            here_for(state, &svc, &s, &links, Some(&agent)).resolves.map_err(|why| format!("Couldn't run it here: {}.", why.code()))?;
        }
        drop(svc);
        let mut responder = crate::responder_for(state, &s, Some(&agent));
        responder.unrunnable = None;
        if u.use_claude_code {
            responder.runtime = state.claude_code_runtime();
        }
        (s.workspace_id, responder, u)
    };
    let Some(running) = crate::RunningTurn::start(trigger, u.receiver) else {
        return Err("that turn is already running here".into());
    };
    if !crate::agent_turn_allowed(state, sid, workspace_id, trigger, &responder, true) {
        return Err("this agent's access rules don't let it answer that here".into());
    }
    // This device holds the claim: run it without waiting again.
    match crate::dispatch_here(state, sid, workspace_id, trigger, u.receiver, true, std::time::Duration::ZERO)? {
        ligus_core::dispatch::Step::Run => {}
        _ => return Err("another device is answering it".into()),
    }
    unconfirmed_map().remove(&(sid, trigger));
    run_claimed(app, state, sid, workspace_id, trigger, &responder, u.use_claude_code, running).await
}

/// Run the turn `trigger` started on this device, its claim held (and the
/// `running` guard taken).
#[allow(clippy::too_many_arguments)]
async fn run_claimed(
    app: &AppHandle,
    state: &State<'_, AppState>,
    sid: Uuid,
    workspace_id: Uuid,
    trigger: Uuid,
    responder: &crate::Responder,
    use_cc: bool,
    running: crate::RunningTurn,
) -> Result<String, String> {
    // Rules 4: a signed one-turn delegation, so every device accepts this
    // device's reply for an agent placed elsewhere (G14).
    if let Some(agent_id) = responder.agent_id {
        state.service.lock().unwrap().delegate_turn(sid, workspace_id, trigger, agent_id).map_err(map_err)?;
    }
    tracing::info!(target: "dispatch", responder = %responder.author, claude_code = use_cc, "running a turn here this time");
    let ran = crate::run_turn_answering(app, state, sid, workspace_id, responder, Some(trigger)).await;
    drop(running);
    ran.map(|_| RAN.to_string())
}

/// Whether this computer runs other people's agents placed on it (Settings:
/// "Run other people's agents on this computer"; `run_others_agents` in its
/// host.toml). Off by default.
#[tauri::command]
pub(crate) fn get_run_others_agents() -> bool {
    ligus_runtime::host_config::host().run_others_agents
}

/// Turn running other people's agents on this computer on or off. The next
/// beat carries the new refusals.
// Off the main thread: it takes the service lock, which a write holds
// while it waits for a passkey (command_thread_tests).
#[tauri::command]
pub(crate) async fn set_run_others_agents(ligus_app: tauri::AppHandle, run: bool) -> Result<(), String> {
    crate::off_main(ligus_app, move |app| set_run_others_agents_sync(tauri::Manager::state::<AppState>(app), run)).await
}

fn set_run_others_agents_sync(state: State<AppState>, run: bool) -> Result<(), String> {
    let cfg = ligus_runtime::host_config::set_run_others_agents(&state.data_dir, run).map_err(map_err)?;
    ligus_runtime::host_config::install(cfg);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A "Run here this time" whose claim didn't settle: the message's row
    /// asks "Run anyway" while this device holds the claim and nothing
    /// answered; once another device holds it, or it is answered, the row
    /// goes and the entry is forgotten.
    #[test]
    fn an_unconfirmed_run_asks_run_anyway_until_the_turn_moves_on() {
        let (here, there) = (Uuid::new_v4(), Uuid::new_v4());
        let mut s = ChatSession::new("c", Uuid::new_v4(), "rt");
        let ask = ligus_core::ChatMessage::new(MessageRole::User, "Mara", "@coder go");
        let trigger = ask.id;
        s.messages.push(ask);
        assert!(unconfirmed_row(&s, trigger, here).is_none(), "nothing waits");
        ligus_core::dispatch::fold_claim(&mut s, trigger, ligus_core::dispatch::Claim::first(here));
        note_unconfirmed(s.id, trigger, Unconfirmed { agent: Some(Uuid::new_v4()), receiver: None, use_claude_code: false });
        let row = unconfirmed_row(&s, trigger, here).expect("asks");
        assert_eq!((row.state.as_str(), row.run_here), ("unconfirmed", true));
        assert_eq!(row.text, "Couldn't confirm the host isn't already running this.");
        // Another device's view of the same fold: not its claim.
        let mut theirs = s.clone();
        theirs.turn_claims.insert(trigger, there);
        theirs.turn_dispatch.get_mut(&trigger).unwrap().holder = Some(there);
        assert!(unconfirmed_row(&theirs, trigger, here).is_none());
        assert!(unconfirmed_row(&s, trigger, here).is_none(), "forgotten once the turn moved on");
    }

    /// H2 on the desktop: no key, or no such runtime here, is a reason,
    /// never the Claude Code stand-in; Claude Code itself resolves.
    #[test]
    fn a_runtime_this_device_cant_run_as_asked_is_a_reason() {
        use ligus_core::ModelProviderKind as P;
        assert_eq!(strict_verdict(Some(P::Anthropic), P::Anthropic, "anthropic", ""), Ok(()));
        assert_eq!(strict_verdict(Some(P::Anthropic), P::ClaudeCode, "anthropic", ""), Err(Why::NoKeyHere { source: "anthropic".into() }));
        assert!(matches!(strict_verdict(None, P::ClaudeCode, "team-gw", "desk"), Err(Why::SourceNotOffered { host, .. }) if host == "desk"));
        assert_eq!(strict_verdict(None, P::ClaudeCode, CLAUDE_CODE_RUNTIME, ""), Ok(()));
        assert_eq!(strict_verdict(Some(P::ClaudeCode), P::ClaudeCode, "cc", ""), Ok(()));
    }

    /// H9: a desktop runs only its own person's agents placed on it; another
    /// person's runs elsewhere (never here) unless the person opts in.
    #[test]
    fn a_desktop_runs_only_its_own_persons_agents() {
        let links = DeviceLinks::default();
        ligus_runtime::host_config::install(ligus_runtime::host_config::HostConfig::default());
        assert_eq!(binding_for("desk", "ana", &links, "ana", "desk"), HostBinding::ThisDevice);
        assert_eq!(binding_for("desk", "ana", &links, "ben", "desk"), HostBinding::Elsewhere, "Ben's agent on Ana's desktop");
        assert_eq!(binding_for("desk", "ana", &links, "ben", ""), HostBinding::Unbound);
        assert_eq!(binding_for("desk", "ana", &links, "ben", "box"), HostBinding::Elsewhere);
        let session = {
            let mut s = ChatSession::new("t", Uuid::new_v4(), "");
            for id in ["ana", "ben"] {
                s.members.push(ligus_core::WorkspaceMember {
                    id: id.into(),
                    actor: ligus_core::ActorIdentity::new(id.to_string(), id.to_string(), ligus_core::ActorKind::Human),
                    role: ligus_core::WorkspaceRole::Contributor,
                    title: String::new(),
                    index: 1,
                    joined_at: ligus_core::Timestamp::now(),
                });
            }
            s
        };
        let b = binding_for("desk", "ana", &links, "ben", "desk");
        assert!(!runs_here_linked(false, &links, &session, "ana", "ben", b), "never on Ana's desktop");
        let mut opted = ligus_runtime::host_config::HostConfig::default();
        opted.run_others_agents = true;
        ligus_runtime::host_config::install(opted);
        assert_eq!(binding_for("desk", "ana", &links, "ben", "desk"), HostBinding::ThisDevice, "opted in");
        ligus_runtime::host_config::install(ligus_runtime::host_config::HostConfig::default());
    }
}
