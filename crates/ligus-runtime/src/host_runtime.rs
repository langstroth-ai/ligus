//! One host runtime: the loop every always-on host runs, in one place.
//!
//! A round is: beat, sync, the post-sync hooks (deferred completions,
//! admissions, blob renewals, apply requests), then a dispatch pass (find
//! the turns this host may answer, gate them, claim them through
//! [`ChatService::dispatch_turn`]), then each claimed turn through
//! [`turn_engine::run`], then the workflow wakers. While a turn runs the
//! host keeps syncing, so a Stop pressed on another device (a signed stop
//! request) or a claim another device won reaches the turn.
//!
//! What differs per host comes from its [`HostProfile`]: the transport,
//! where agents are placed, how a claimed turn's runtime resolves, the repo
//! gate, the MCP catalogue and the notification sink ([`TurnSink`]), and
//! the hooks a host with its own sync task needs: whether the runtime drives
//! the sync at all ([`HostProfile::drives_sync`]), who finishes deferred
//! completions, what wakes a round early ([`HostProfile::wake`]), who
//! enforces the shutdown grace ([`HostProfile::enforces_stop_grace`]) and
//! whether the runtime runs the dispatch pass at all
//! ([`HostProfile::dispatches`]).
//!
//! `ligus worker` and `ligus serve` run on it end to end. The desktop runs
//! its post-sync hooks and workflow wakers on it; it still finds and runs
//! its turns on its own path, so its profile skips the dispatch pass.

use std::collections::HashSet;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use ligus_core::{workspace_config_session_id, ChatSession, WorkspaceAgent, WorkspaceRuntime};
use uuid::Uuid;

use crate::ligus_mcp::LigusMcp;
use crate::turn_engine::{self, Checkout, TurnHost, TurnInput, TurnStops};
use crate::{pending_turns, ChatService, McpServerSpec, PendingMention, ResolvedRuntime};

/// Lifecycle of one agent turn, as reported to a [`TurnSink`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnState {
    Queued,
    Running,
    Done,
    Error,
}

impl TurnState {
    pub fn as_str(self) -> &'static str {
        match self {
            TurnState::Queued => "queued",
            TurnState::Running => "running",
            TurnState::Done => "done",
            TurnState::Error => "error",
        }
    }
}

/// Live observer of a host's turns (the notification sink). Every method
/// defaults to a no-op.
pub trait TurnSink: Send + Sync {
    /// A turn changed state.
    fn status(&self, _chat: Uuid, _agent: Uuid, _state: TurnState, _detail: Option<&str>) {}
    /// A streamed reply fragment for message `message` in `chat`.
    fn delta(&self, _chat: Uuid, _message: Uuid, _text: &str) {}
    /// The store changed (a reply began or completed, a proposal was filed).
    fn changed(&self) {}
}

/// The silent sink `ligus worker` uses.
pub struct NoSink;
impl TurnSink for NoSink {}

/// What the dispatch pass remembers between rounds.
#[derive(Default)]
pub struct DrainState {
    /// Turns (mention, agent) that hard-failed here (not retried). Keyed
    /// by agent too: "@coder @reviewer …" is two turns, and one failing
    /// doesn't drop the other.
    pub failed: HashSet<(Uuid, Uuid)>,
}

/// Where agents run, as this host sees it for one dispatch pass.
#[derive(Default)]
pub struct Placement {
    /// Agents placed here that this host will run.
    pub hosted: HashSet<Uuid>,
    /// Of those, the pool agents (contested: a claim runs only once it has
    /// settled over the relay).
    pub pooled: HashSet<Uuid>,
    /// The runtimes this host resolves agents against (the profile's own
    /// order: workspace runtimes first).
    pub runtimes: Vec<WorkspaceRuntime>,
}

/// The repo gate's answer for a claimed turn.
pub struct GatedRepo {
    /// Which checkout (and branch) the turn's files come from, for the
    /// system prompt.
    pub context: String,
    /// Where the turn runs.
    pub checkout: Checkout,
}

/// A claimed turn the profile has prepared, ready for the engine.
pub struct PreparedTurn {
    /// Everything but the stop signal, which the runtime registers.
    pub input: TurnInput,
    /// Whether the turn lists MCP servers (its tools are allowed and its
    /// runtime runs the tool loop). `true` makes the runtime load
    /// [`HostProfile::mcp_catalogue`] and fail the turn on a config error.
    pub wants_mcp: bool,
}

/// What differs per host.
#[allow(async_fn_in_trait)]
pub trait HostProfile {
    /// The prefix of this host's log lines ("worker").
    fn name(&self) -> &str;
    /// The workspace this host serves.
    fn workspace(&self) -> Uuid;
    /// The chat service, locked only for short store calls.
    fn service(&self) -> &Mutex<ChatService>;
    /// This host's running turns, each with its own stop signal. `None`:
    /// turns can't be stopped.
    fn stops(&self) -> Option<&Arc<TurnStops>>;
    /// This host's Ligus MCP server. `None`: agents use the reply
    /// directives only.
    fn ligus(&self) -> Option<Arc<LigusMcp>>;
    /// Where turn events go.
    fn sink(&self) -> &dyn TurnSink;

    /// Whether this host syncs with a relay. Also decides whether a pool
    /// agent's turn is contested (its claim settles over the relay first).
    fn syncs(&self) -> bool;
    /// Whether the runtime drives [`HostProfile::sync_round`] itself: at the
    /// top of each round (with its backoff), while a turn runs (so a Stop
    /// reaches it) and after each pass. `false`: the host syncs from its own
    /// task (`ligus serve`'s push-stream loop), which also honours stop
    /// requests and finishes deferred completions after each sync, and the
    /// runtime never calls `sync_round`.
    fn drives_sync(&self) -> bool {
        true
    }
    /// One sync round with the relay.
    async fn sync_round(&self) -> Result<()> {
        Ok(())
    }
    /// Publish this host's liveness (called on the beat cadence).
    async fn beat(&self) {}

    /// Post-sync hook: replies whose completion couldn't be written when
    /// their turn ended (a storage error), completed now. Returns how many.
    /// A host whose own sync task does this returns 0.
    fn deferred_completions(&self) -> usize {
        finish_deferred(self.service())
    }
    /// Post-sync hook: box admissions waiting on this host.
    fn admissions(&self) {}
    /// Post-sync hook: attachment blobs to renew.
    fn blob_renewals(&self) {}
    /// Post-sync hook: apply requests that name this host.
    fn apply_requests(&self) {}
    /// After a dispatch pass: wake the workflow runs waiting on this host.
    fn wake_workflows(&self) {}
    /// Resolves when the next round should start before
    /// [`HostTiming::idle`] runs out (a local write, a hand-off, a pull that
    /// brought work). Never, by default.
    async fn wake(&self) {
        std::future::pending::<()>().await
    }
    /// Whether the runtime enforces the shutdown grace on a turn in flight
    /// ([`HostTiming::stop_grace`], then close the stops and give it
    /// [`HostTiming::stop_wind_down`]). `false`: the host's owner enforces it
    /// from outside (`ligus serve`'s `ServeHandle::stop` closes the stops),
    /// and after a shutdown the runtime drives the pass to its end, then
    /// returns.
    fn enforces_stop_grace(&self) -> bool {
        true
    }
    /// Whether the runtime runs its dispatch pass each round. `false`: the
    /// host finds, claims and runs its turns on its own path (the desktop,
    /// for now), and the runtime never calls [`HostProfile::placement`] or
    /// takes a turn.
    fn dispatches(&self) -> bool {
        true
    }

    /// The agents this host runs and the runtimes it resolves them against.
    fn placement(&self, svc: &mut ChatService) -> Result<Placement>;
    /// Hosts currently live, by device id, when this host knows (presence).
    /// `None`: every holder counts as live.
    fn live_hosts(&self, _svc: &ChatService) -> Option<HashSet<Uuid>> {
        None
    }

    /// The runtime a claimed turn of `agent` runs on here, and its label.
    /// A refusal the chat already shows is a [`told`] error.
    fn resolve_runtime(&self, session: &ChatSession, agent: &WorkspaceAgent, placement: &Placement) -> Result<(ResolvedRuntime, String)>;
    /// The repo gate: where the turn runs. `Err` is the reason it doesn't.
    async fn repo_gate(&self, session: &ChatSession) -> std::result::Result<GatedRepo, String>;
    /// Build the turn: prompt, author and shell gates, sandbox policy. A
    /// refusal the chat already shows is a [`told`] error.
    async fn prepare_turn(
        &self,
        session: &ChatSession,
        agent: &WorkspaceAgent,
        pm: &PendingMention,
        runtime: (ResolvedRuntime, String),
        repo: &GatedRepo,
    ) -> Result<PreparedTurn>;
    /// The MCP servers this host offers its turns (before the envelope
    /// narrows them). Loaded only for a turn with
    /// [`PreparedTurn::wants_mcp`] set; an error fails that turn.
    fn mcp_catalogue(&self) -> Result<Vec<McpServerSpec>>;
}

/// How often things happen in [`HostRuntime::run`].
#[derive(Debug, Clone, Copy)]
pub struct HostTiming {
    /// The pause between rounds.
    pub idle: Duration,
    /// How often a turn in flight syncs (so a Stop reaches it).
    pub turn_sync: Duration,
    /// How long a shutdown lets a turn in flight finish before stopping it
    /// (under a systemd unit's default 90 s stop timeout).
    pub stop_grace: Duration,
    /// How long a stopped turn gets to wind down.
    pub stop_wind_down: Duration,
    /// The presence beat's cadence.
    pub beat_every: Duration,
}

impl Default for HostTiming {
    fn default() -> Self {
        HostTiming {
            idle: Duration::from_secs(3),
            turn_sync: Duration::from_secs(5),
            stop_grace: Duration::from_secs(12),
            stop_wind_down: Duration::from_secs(3),
            beat_every: Duration::from_secs(crate::host_presence::HOST_BEAT_EVERY_SECS as u64),
        }
    }
}

/// Backoff after `fails` consecutive relay-sync failures: 6,12,24,48,96,120… s.
pub fn sync_backoff_secs(fails: u32) -> u64 {
    (3u64 << fails.min(5)).min(120)
}

/// A host's loop over its [`HostProfile`].
pub struct HostRuntime<P> {
    profile: P,
    timing: HostTiming,
    drain: DrainState,
}

impl<P: HostProfile> HostRuntime<P> {
    pub fn new(profile: P) -> Self {
        HostRuntime { profile, timing: HostTiming::default(), drain: DrainState::default() }
    }

    pub fn with_timing(mut self, timing: HostTiming) -> Self {
        self.timing = timing;
        self
    }

    pub fn profile(&self) -> &P {
        &self.profile
    }

    /// Run until `shutdown()` resolves. `shutdown` is called afresh for
    /// each wait (a signal listener per wait). A shutdown mid-turn lets the
    /// turn finish for [`HostTiming::stop_grace`], then stops it.
    pub async fn run<S, F>(&mut self, shutdown: S) -> Result<()>
    where
        S: Fn() -> F,
        F: Future<Output = ()>,
    {
        let HostRuntime { profile: p, timing, drain } = self;
        let name = p.name().to_string();
        // Exponential backoff on repeated relay-sync failures, so a relay
        // outage isn't hammered every round. Resets on the first success.
        let mut sync_fails: u32 = 0;
        // Liveness beat on the relay's presence channel (not the event log).
        let mut last_beat: Option<std::time::Instant> = None;
        // Whether the runtime syncs, or the host's own task does.
        let syncs = p.syncs() && p.drives_sync();
        loop {
            if last_beat.is_none_or(|t| t.elapsed() >= timing.beat_every) {
                p.beat().await;
                last_beat = Some(std::time::Instant::now());
            }
            if syncs {
                match p.sync_round().await {
                    Ok(()) => sync_fails = 0,
                    Err(e) => {
                        sync_fails = sync_fails.saturating_add(1);
                        let secs = sync_backoff_secs(sync_fails);
                        eprintln!("sync: {e} — retrying in {secs}s");
                        tokio::time::sleep(Duration::from_secs(secs)).await;
                        continue;
                    }
                }
            }
            after_sync(p, &name);
            // A transient store error inside a pass must not kill the host:
            // it is logged and the next round retries.
            let tick = async {
                if p.dispatches() {
                    dispatch_pass(p, drain).await
                } else {
                    Ok(())
                }
            };
            tokio::pin!(tick);
            let stop_now = shutdown();
            tokio::pin!(stop_now);
            // While a turn runs, keep syncing so a Stop pressed on a desktop
            // (a signed stop request) reaches it. The sync is polled as its
            // own branch, never awaited in a handler: the turn keeps running
            // while a slow relay answers.
            let mut in_turn_sync = tokio::time::interval_at(tokio::time::Instant::now() + timing.turn_sync, timing.turn_sync);
            in_turn_sync.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            let mut syncing = None;
            let ticked = loop {
                tokio::select! {
                    r = &mut tick => break r,
                    _ = &mut stop_now => {
                        println!("{name}: shutdown signal received — letting the turn in flight finish.");
                        if !p.enforces_stop_grace() {
                            // The host's owner stops the turn once its grace
                            // runs out; the pass ends when its turns do.
                            if let Err(e) = (&mut tick).await {
                                eprintln!("{name}: tick failed (retrying): {e}");
                            }
                            return Ok(());
                        }
                        if tokio::time::timeout(timing.stop_grace, &mut tick).await.is_err() {
                            if let Some(stops) = p.stops() {
                                stops.close();
                            }
                            println!("{name}: stopping the turn in flight.");
                            let _ = tokio::time::timeout(timing.stop_wind_down, &mut tick).await;
                        }
                        return Ok(());
                    }
                    _ = in_turn_sync.tick(), if syncs && syncing.is_none() => {
                        syncing = Some(Box::pin(p.sync_round()));
                    }
                    synced = async { syncing.as_mut().expect("guarded by is_some").await }, if syncing.is_some() => {
                        syncing = None;
                        if synced.is_ok() {
                            stop_requested_turns(p, &name);
                        }
                    }
                }
            };
            if let Err(e) = ticked {
                eprintln!("{name}: tick failed (retrying): {e}");
            }
            p.wake_workflows();
            if syncs {
                let _ = p.sync_round().await;
            }
            // Sleep until the next round (or the profile's wake), but stop at
            // once on a shutdown so a redeploy or Ctrl-C exits cleanly between
            // rounds. Shutdown first: a stop that also wakes the host never
            // starts another round.
            tokio::select! {
                biased;
                _ = shutdown() => {
                    println!("{name}: shutdown signal received — stopping.");
                    return Ok(());
                }
                _ = tokio::time::sleep(timing.idle) => {}
                _ = p.wake() => {}
            }
        }
    }
}

/// The post-sync hooks of a round: replies whose completion failed earlier,
/// admissions, blob renewals, then apply requests.
fn after_sync<P: HostProfile>(p: &P, name: &str) {
    // Replies whose completion couldn't be written when their turn ended
    // (a storage error): completed now.
    let finished = p.deferred_completions();
    if finished > 0 {
        println!("{name}: completed {finished} reply(s) whose completion failed earlier");
    }
    p.admissions();
    p.blob_renewals();
    p.apply_requests();
}

/// After a sync while turns run: stop each one a synced stop request names,
/// and each one another device's claim won (its reply is fenced).
fn stop_requested_turns<P: HostProfile>(p: &P, name: &str) {
    let Some(stops) = p.stops() else { return };
    let stopped = lock(p.service()).honour_stop_requests(stops);
    if stopped > 0 {
        println!("{name}: stopped {stopped} turn(s) on a stop request");
    }
    let fenced = lock(p.service()).stop_superseded_turns(stops);
    if !fenced.is_empty() {
        println!("{name}: stopped {} turn(s) another device answers", fenced.len());
    }
}

/// The default [`HostProfile::deferred_completions`]: complete the replies
/// whose completion failed earlier. Returns how many.
pub fn finish_deferred(svc: &Mutex<ChatService>) -> usize {
    lock(svc).finish_deferred_completions()
}

fn lock(svc: &Mutex<ChatService>) -> MutexGuard<'_, ChatService> {
    svc.lock().unwrap_or_else(|e| e.into_inner())
}

/// One dispatch pass: answer every queued turn for an agent this host runs
/// that another device hasn't already claimed. Returns `Err` only on a
/// pass-fatal store error (the caller logs and retries); a failing turn is
/// isolated so one bad mention can't abort the pass.
pub async fn dispatch_pass<P: HostProfile>(p: &P, drain: &mut DrainState) -> Result<()> {
    let name = p.name();
    let ws = p.workspace();
    let svc = p.service();
    let sink = p.sink();
    let failed = &mut drain.failed;
    // Bound the hard-failed set over a long uptime: past a generous cap,
    // drop it so transiently-failed mentions get another chance and memory
    // can't creep unbounded.
    if failed.len() >= 8192 {
        failed.clear();
    }
    let (work, placement, refused) = {
        let mut svc = lock(svc);
        // A box that can't write (revoked, or awaiting its owner's approval)
        // can't claim or answer anything either.
        if svc.write_block().is_some() {
            return Ok(());
        }
        let placement = p.placement(&mut svc)?;
        let mut candidates: Vec<PendingMention> = Vec::new();
        // This workspace's chats, each read as (workspace, chat).
        for id in svc.store().sessions_of_workspace(ws)? {
            // Skip a session that fails to load rather than aborting the pass.
            let s = match svc.load_in(ws, id) {
                Ok(Some(s)) => s,
                Ok(None) => continue,
                Err(e) => {
                    eprintln!("{name}: load {id} failed: {e}");
                    continue;
                }
            };
            // Only this workspace's chats: the store may still hold another
            // workspace's events (an older client pushed them into the room).
            if s.workspace_id != ws || id == workspace_config_session_id(s.workspace_id) {
                continue;
            }
            // Mentions, @mention cascades and Ligus hand-offs.
            candidates.extend(
                pending_turns(&s)
                    .into_iter()
                    .filter(|pm| placement.hosted.contains(&pm.agent_id) && !failed.contains(&(pm.message_id, pm.agent_id))),
            );
        }
        // The device-keyed dispatcher: this host is eligible for every
        // mention of an agent it hosts. It claims with its signed coverage of
        // the chat's repo (the repo gate's own check, read-only, before
        // claiming), waits while a covering host goes first, and hands over a
        // turn whose holder went silent. It backs off when another device
        // holds it.
        let roster = svc.workspace_roster(ws).ok();
        let online = p.live_hosts(&svc);
        let live = |d: Uuid| online.as_ref().is_none_or(|o| o.contains(&d));
        let mut work = Vec::new();
        let mut refused = false;
        for pm in candidates {
            let Some(s) = svc.load_in(ws, pm.session_id)? else { continue };
            // Agent access controls: this host runs the agent on its own
            // credentials, so who may use it (and its daily budgets) is
            // decided here, before claiming. A refused turn is answered with
            // a short note and drops out of the queue.
            match svc.gate_agent_turn(pm.session_id, s.workspace_id, pm.message_id, pm.agent_id) {
                Ok(Ok(_)) => {}
                Ok(Err(note)) => {
                    eprintln!("{name}: @{} in {} refused: {note}", pm.agent_name, pm.session_id);
                    // Told after the service is released (the sink reads it).
                    refused = true;
                    continue;
                }
                Err(e) => {
                    eprintln!("{name}: access check for {} failed: {e}", pm.message_id);
                    continue;
                }
            }
            let coverage = match roster.as_ref() {
                Some(r) => crate::repos::dispatch_coverage(svc.store(), svc.device_id(), &s, r, &crate::repos::cloning()),
                None => ligus_core::dispatch::Coverage::NoRepo,
            };
            // The same claim key the desktop uses (a hand-off is keyed by
            // its receiver), and the service's own wait clock per holder.
            let receiver = crate::claim_receiver(&s, &pm);
            let contested = p.syncs() && placement.pooled.contains(&pm.agent_id);
            let dctx = crate::DispatchCtx { eligible: true, coverage, waited: Duration::ZERO, holder_live: &live, contested };
            match svc.dispatch_turn(pm.session_id, s.workspace_id, pm.message_id, receiver, dctx) {
                Ok(ligus_core::dispatch::Step::Run) => work.push(pm),
                Ok(_) => {}
                Err(e) => eprintln!("{name}: claim {} failed: {e}", pm.message_id),
            }
        }
        (work, placement, refused)
    };
    if refused {
        sink.changed();
    }
    for pm in &work {
        sink.status(pm.session_id, pm.agent_id, TurnState::Queued, None);
    }
    for pm in work {
        // Shutting down: the rest waits for the next start.
        if p.stops().is_some_and(|s| s.is_closed()) {
            sink.status(pm.session_id, pm.agent_id, TurnState::Done, Some("the host is shutting down"));
            continue;
        }
        if let Err(e) = run_turn(p, &placement, &pm).await {
            eprintln!("{name}: @{} in {} failed: {e:#}", pm.agent_name, pm.session_id);
            failed.insert((pm.message_id, pm.agent_id));
            sink.status(pm.session_id, pm.agent_id, TurnState::Error, Some(&e.to_string()));
        }
    }
    Ok(())
}

/// A turn failure the chat already shows (a gate's note, the reply's own
/// error, a shutdown), so [`run_turn`] posts nothing more.
#[derive(Debug)]
pub struct Told(String);

impl std::fmt::Display for Told {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Told {}

/// A failure the chat already shows.
pub fn told(why: impl Into<String>) -> anyhow::Error {
    anyhow::Error::new(Told(why.into()))
}

/// A claimed turn that failed before its reply existed (its runtime didn't
/// resolve, the MCP config is broken, the engine failed before the
/// placeholder): the host's status beat never reaches the relay, so every
/// device would show it thinking forever. Post "@x did not run: …" in the
/// chat, unless the failure is already shown there or the agent answered the
/// trigger after all (an access refusal answers it). The failed set keeps it
/// from running, and the note from repeating, every round. Returns whether a
/// note was posted.
pub fn note_untold_failure(svc: &Mutex<ChatService>, ws: Uuid, pm: &PendingMention, e: &anyhow::Error) -> bool {
    if e.downcast_ref::<Told>().is_some() {
        return false;
    }
    let mut g = lock(svc);
    let Ok(Some(s)) = g.load_in(ws, pm.session_id) else { return false };
    if !crate::turn_dispatch::turn_still_open_for(&s, pm.message_id, Some(pm.agent_id)) {
        return false;
    }
    // The outermost message only: its causes (a parse error quoting a config
    // line) stay in the host's log, never in the synced chat.
    let reason = e.to_string();
    let reason = reason.trim().trim_end_matches('.');
    g.post_system_note(s.id, s.workspace_id, format!("@{} did not run: {reason}", pm.agent_name)).is_ok()
}

async fn run_turn<P: HostProfile>(p: &P, placement: &Placement, pm: &PendingMention) -> Result<()> {
    let result = run_claimed_turn(p, placement, pm).await;
    if let Err(e) = &result {
        if note_untold_failure(p.service(), p.workspace(), pm, e) {
            p.sink().changed();
        }
    }
    result
}

/// Answer one claimed turn end to end: the profile resolves and prepares
/// it, then the engine posts the placeholder, streams the reply (with
/// crash-recovery checkpoints), writes the final body and files the turn's
/// file changes as a proposal.
async fn run_claimed_turn<P: HostProfile>(p: &P, placement: &Placement, pm: &PendingMention) -> Result<()> {
    let svc = p.service();
    let sink = p.sink();
    // `Queued` was already reported: every exit must end in Done or Error, or
    // the phone's turn strip waits forever.
    let Some(s) = lock(svc).load_in(p.workspace(), pm.session_id)? else {
        sink.status(pm.session_id, pm.agent_id, TurnState::Done, Some("chat no longer exists"));
        return Ok(());
    };
    let Some(agent) = s.workspace_agents.iter().find(|a| a.id == pm.agent_id).cloned() else {
        sink.status(pm.session_id, pm.agent_id, TurnState::Done, Some("agent no longer exists"));
        return Ok(());
    };
    let (mut rt, rt_label) = p.resolve_runtime(&s, &agent, placement)?;
    // The gateway's attribution (when its operator turned it on) hashes these.
    if let Some(g) = rt.gateway.as_mut() {
        g.workspace_id = Some(s.workspace_id);
        g.agent_id = Some(agent.id);
    }
    // The host-side repo gate: a chat with a repo runs only in this host's
    // confirmed checkout of it, never in other code; the turn is already
    // claimed, so waiting on a clone is safe.
    let repo = match p.repo_gate(&s).await {
        Ok(r) => r,
        Err(reason) => {
            let _ = lock(svc).post_system_note(s.id, s.workspace_id, format!("@{} did not run: {reason}", agent.name));
            sink.changed();
            return Err(told("refused by the repo gate"));
        }
    };
    let PreparedTurn { mut input, wants_mcp } = p.prepare_turn(&s, &agent, pm, (rt, rt_label), &repo).await?;
    // The MCP servers this turn may reach, narrowed by the envelope, read
    // only for a runtime that lists them: a broken config fails such a turn
    // and never a CLI agent's.
    let mcp_servers: Vec<McpServerSpec> = if wants_mcp {
        p.mcp_catalogue()
            .context("this host's MCP server config couldn't be loaded (see its log)")?
            .into_iter()
            .filter(|m| input.envelope.egress.allows_mcp(&m.id))
            .collect()
    } else {
        Vec::new()
    };

    sink.status(s.id, agent.id, TurnState::Running, None);
    println!("↳ @{} replying in {} …", crate::display::shown(&agent.name), s.id);
    let host = ProfileTurnHost { svc, sink, chat: s.id, ligus: p.ligus(), mcp_servers, checkout: repo.checkout, agent_name: agent.name.clone() };
    // This turn's own stop signal, registered while it runs.
    let stop_guard = p.stops().map(|t| t.register(s.id));
    input.stop = stop_guard.as_ref().map(|g| g.signal());
    // On the heap: the engine's future is large, and a host thread with a
    // current-thread runtime would carry it on its own stack.
    let result = Box::pin(turn_engine::run(&host, input)).await;
    drop(stop_guard);
    match result {
        Ok(outcome) => {
            sink.changed();
            if outcome.empty {
                sink.status(s.id, agent.id, TurnState::Error, Some("the model returned an empty reply"));
                println!("   @{} returned an empty reply", crate::display::shown(&agent.name));
            } else {
                sink.status(s.id, agent.id, TurnState::Done, None);
                println!("   @{} done", crate::display::shown(&agent.name));
            }
            Ok(())
        }
        Err(e) if e.stopped => {
            // A shutdown, or a person's Stop (a synced stop request): only
            // a shutdown needs saying, so the asker knows to ask again.
            let shutdown = p.stops().is_some_and(|s| s.is_closed());
            if e.message_id.is_some() && shutdown {
                let _ = lock(svc).post_system_note(s.id, s.workspace_id, format!("@{} stopped: the host is shutting down. Ask again to retry.", agent.name));
            }
            sink.changed();
            Err(told(e.message))
        }
        // The placeholder carries the error.
        Err(e) if e.message_id.is_some() => {
            sink.changed();
            Err(told(e.message))
        }
        Err(e) => {
            sink.changed();
            Err(anyhow!("{}", e.message))
        }
    }
}

/// A headless host as the turn engine's host.
struct ProfileTurnHost<'a> {
    svc: &'a Mutex<ChatService>,
    sink: &'a dyn TurnSink,
    chat: Uuid,
    ligus: Option<Arc<LigusMcp>>,
    mcp_servers: Vec<McpServerSpec>,
    checkout: Checkout,
    agent_name: String,
}

impl TurnHost for ProfileTurnHost<'_> {
    fn service(&self) -> &Mutex<ChatService> {
        self.svc
    }
    fn mcp_servers(&self, _egress: &ligus_core::sandbox::EgressPolicy, _shell: bool) -> impl Future<Output = Vec<McpServerSpec>> + Send {
        let servers = self.mcp_servers.clone();
        async move { servers }
    }
    fn ligus(&self) -> Option<Arc<LigusMcp>> {
        self.ligus.clone()
    }
    fn checkout(&self, _session: &ChatSession, _message_id: Uuid) -> impl Future<Output = std::result::Result<Checkout, String>> + Send {
        // The host's repo gate ran before the turn was posted.
        let c = self.checkout.clone();
        async move { Ok(c) }
    }
    fn isolation_refusal(&self, _author: &str) -> String {
        format!(
            "[error] @{} can edit files, so it only runs in an isolated worktree of a repository bound on this host \
             (`ligus bind-repo`), and none could be cut for this chat",
            self.agent_name
        )
    }
    fn delta(&self, message_id: Uuid, text: &str) {
        self.sink.delta(self.chat, message_id, text);
    }
    fn changed(&self) {
        self.sink.changed();
    }
    fn error_text(&self, error: &str) -> String {
        format!("provider: {error}")
    }
    fn timeout_text(&self, secs: u64) -> String {
        format!("runtime timed out after {secs}s")
    }
}


#[cfg(test)]
#[path = "host_runtime_tests.rs"]
mod tests;
