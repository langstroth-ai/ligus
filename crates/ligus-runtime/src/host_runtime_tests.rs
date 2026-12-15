//! The order of a host runtime round, as each host shape sees it: a host the
//! runtime syncs (`ligus worker`) and one that syncs from its own task and
//! is woken by its own kicks (`ligus serve`), and one that also runs its
//! turns on its own path (the desktop).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{bail, Result};
use ligus_core::crypto::SigningKeypair;
use ligus_core::{ActorIdentity, ActorKind, ChatSession, WorkspaceAgent};
use tokio::sync::{watch, Notify};
use uuid::Uuid;

use super::{
    GatedRepo, HostProfile, HostRuntime, HostTiming, NoSink, Placement, PreparedTurn, TurnSink,
};
use crate::ligus_mcp::LigusMcp;
use crate::turn_engine::TurnStops;
use crate::{ChatService, EventStore, McpServerSpec, PendingMention, ResolvedRuntime};

/// Which host shape the fake plays.
#[derive(Clone, Copy)]
enum Shape {
    /// `ligus worker`: the runtime syncs, beats, finishes deferred
    /// completions, and enforces the shutdown grace.
    Worker,
    /// `ligus serve`: its own task syncs and beats, a kick wakes a round,
    /// its handle enforces the shutdown grace.
    Serve,
    /// The desktop: as serve, and it dispatches on its own path (no
    /// dispatch pass).
    Desktop,
}

struct Fake {
    shape: Shape,
    ws: Uuid,
    svc: Mutex<ChatService>,
    stops: Arc<TurnStops>,
    log: Arc<Mutex<Vec<&'static str>>>,
    kick: Arc<Notify>,
    /// Set by `apply_requests` when present: a shutdown that lands mid-round.
    stop_in_apply: Option<watch::Sender<bool>>,
}

impl Fake {
    fn new(shape: Shape) -> Self {
        let store = EventStore::open_in_memory().unwrap();
        let mut svc = ChatService::new(
            store,
            SigningKeypair::generate().unwrap(),
            SigningKeypair::generate().unwrap(),
            ActorIdentity::new("h", "Host", ActorKind::Human),
        );
        svc.disable_test_presence();
        let ws = Uuid::new_v4();
        svc.ensure_workspace_config(ws).unwrap();
        Fake {
            shape,
            ws,
            svc: Mutex::new(svc),
            stops: TurnStops::new(),
            log: Arc::new(Mutex::new(Vec::new())),
            kick: Arc::new(Notify::new()),
            stop_in_apply: None,
        }
    }
    fn note(&self, what: &'static str) {
        self.log.lock().unwrap().push(what);
    }
}

impl HostProfile for Fake {
    fn name(&self) -> &str {
        "fake"
    }
    fn workspace(&self) -> Uuid {
        self.ws
    }
    fn service(&self) -> &Mutex<ChatService> {
        &self.svc
    }
    fn stops(&self) -> Option<&Arc<TurnStops>> {
        Some(&self.stops)
    }
    fn ligus(&self) -> Option<Arc<LigusMcp>> {
        None
    }
    fn sink(&self) -> &dyn TurnSink {
        &NoSink
    }
    fn syncs(&self) -> bool {
        // Both have a relay.
        true
    }
    fn drives_sync(&self) -> bool {
        matches!(self.shape, Shape::Worker)
    }
    async fn sync_round(&self) -> Result<()> {
        self.note("sync");
        Ok(())
    }
    async fn beat(&self) {
        self.note("beat");
    }
    fn deferred_completions(&self) -> usize {
        self.note("deferred");
        0
    }
    fn admissions(&self) {
        self.note("admissions");
    }
    fn blob_renewals(&self) {
        self.note("blobs");
    }
    fn apply_requests(&self) {
        self.note("apply");
        if let Some(stop) = &self.stop_in_apply {
            let _ = stop.send(true);
        }
    }
    fn wake_workflows(&self) {
        self.note("workflows");
    }
    async fn wake(&self) {
        match self.shape {
            Shape::Worker => std::future::pending::<()>().await,
            Shape::Serve | Shape::Desktop => self.kick.notified().await,
        }
    }
    fn enforces_stop_grace(&self) -> bool {
        matches!(self.shape, Shape::Worker)
    }
    fn dispatches(&self) -> bool {
        !matches!(self.shape, Shape::Desktop)
    }
    fn placement(&self, _svc: &mut ChatService) -> Result<Placement> {
        self.note("dispatch");
        Ok(Placement::default())
    }
    fn resolve_runtime(
        &self,
        _s: &ChatSession,
        _a: &WorkspaceAgent,
        _p: &Placement,
    ) -> Result<(ResolvedRuntime, String)> {
        bail!("no turns in this test")
    }
    async fn repo_gate(&self, _s: &ChatSession) -> std::result::Result<GatedRepo, String> {
        Err("no turns in this test".into())
    }
    async fn prepare_turn(
        &self,
        _s: &ChatSession,
        _a: &WorkspaceAgent,
        _pm: &PendingMention,
        _rt: (ResolvedRuntime, String),
        _r: &GatedRepo,
    ) -> Result<PreparedTurn> {
        bail!("no turns in this test")
    }
    fn mcp_catalogue(&self) -> Result<Vec<McpServerSpec>> {
        Ok(Vec::new())
    }
}

/// Rounds start only on a wake: the idle pause and the beat are an hour.
fn slow() -> HostTiming {
    HostTiming {
        idle: Duration::from_secs(3600),
        beat_every: Duration::from_secs(3600),
        ..HostTiming::default()
    }
}

fn switch() -> (
    watch::Sender<bool>,
    impl Fn() -> std::pin::Pin<Box<dyn std::future::Future<Output = ()>>>,
) {
    let (tx, rx) = watch::channel(false);
    let shutdown = move || {
        let mut rx = rx.clone();
        Box::pin(async move {
            let _ = rx.wait_for(|s| *s).await;
        }) as std::pin::Pin<Box<dyn std::future::Future<Output = ()>>>
    };
    (tx, shutdown)
}

async fn until_len(log: &Mutex<Vec<&'static str>>, n: usize) -> Vec<&'static str> {
    for _ in 0..500 {
        let l = log.lock().unwrap().clone();
        if l.len() >= n {
            return l;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!(
        "the log never reached {n} entries: {:?}",
        log.lock().unwrap()
    );
}

const WORKER_ROUND: [&str; 9] = [
    "beat",
    "sync",
    "deferred",
    "admissions",
    "blobs",
    "apply",
    "dispatch",
    "workflows",
    "sync",
];
/// Serve's round: never a sync (its own task's), the beat a no-op of its own
/// presence loop's, the deferred completions its sync loop's (0 here).
const SERVE_ROUND: [&str; 7] = [
    "beat",
    "deferred",
    "admissions",
    "blobs",
    "apply",
    "dispatch",
    "workflows",
];
const SERVE_WOKEN_ROUND: [&str; 6] = [
    "deferred",
    "admissions",
    "blobs",
    "apply",
    "dispatch",
    "workflows",
];

#[tokio::test(flavor = "current_thread")]
async fn a_worker_round_syncs_around_the_pass() {
    let fake = Fake::new(Shape::Worker);
    let log = fake.log.clone();
    let (stop, shutdown) = switch();
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async move {
            let run = tokio::task::spawn_local(async move {
                HostRuntime::new(fake)
                    .with_timing(slow())
                    .run(shutdown)
                    .await
            });
            assert_eq!(until_len(&log, WORKER_ROUND.len()).await, WORKER_ROUND);
            stop.send(true).unwrap();
            run.await.unwrap().unwrap();
            assert_eq!(
                *log.lock().unwrap(),
                WORKER_ROUND,
                "a shutdown between rounds starts none"
            );
        })
        .await;
}

#[tokio::test(flavor = "current_thread")]
async fn a_serve_round_applies_then_dispatches_and_a_kick_starts_the_next() {
    let fake = Fake::new(Shape::Serve);
    let (log, kick) = (fake.log.clone(), fake.kick.clone());
    let (stop, shutdown) = switch();
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async move {
            let run = tokio::task::spawn_local(async move {
                HostRuntime::new(fake)
                    .with_timing(slow())
                    .run(shutdown)
                    .await
            });
            assert_eq!(until_len(&log, SERVE_ROUND.len()).await, SERVE_ROUND);
            // Idle for an hour unless kicked: a kick runs the next round now.
            tokio::time::sleep(Duration::from_millis(50)).await;
            assert_eq!(
                log.lock().unwrap().len(),
                SERVE_ROUND.len(),
                "no round without a kick"
            );
            kick.notify_one();
            let both: Vec<&str> = SERVE_ROUND
                .iter()
                .chain(SERVE_WOKEN_ROUND.iter())
                .copied()
                .collect();
            assert_eq!(until_len(&log, both.len()).await, both);
            // A stop also kicks (ServeHandle::shutdown): the stop wins, no
            // round starts after it.
            stop.send(true).unwrap();
            kick.notify_one();
            run.await.unwrap().unwrap();
            assert_eq!(*log.lock().unwrap(), both);
        })
        .await;
}

#[tokio::test(flavor = "current_thread")]
async fn a_serve_shutdown_mid_round_finishes_the_pass_and_leaves_the_stops_to_its_handle() {
    let mut fake = Fake::new(Shape::Serve);
    let (stop, shutdown) = switch();
    fake.stop_in_apply = Some(stop);
    let (log, stops) = (fake.log.clone(), fake.stops.clone());
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async move {
            HostRuntime::new(fake)
                .with_timing(slow())
                .run(shutdown)
                .await
                .unwrap();
            let l = log.lock().unwrap().clone();
            assert_eq!(&l[..6], &SERVE_ROUND[..6], "the pass still ran: {l:?}");
            assert_eq!(
                l.iter().filter(|e| **e == "dispatch").count(),
                1,
                "one round only: {l:?}"
            );
            assert!(!l.contains(&"sync"), "serve's runtime never syncs: {l:?}");
            assert!(!stops.is_closed(), "the runtime never closes serve's stops");
        })
        .await;
}

#[tokio::test(flavor = "current_thread")]
async fn a_worker_shutdown_mid_round_ends_a_turnless_pass_inside_its_grace() {
    let mut fake = Fake::new(Shape::Worker);
    let (stop, shutdown) = switch();
    fake.stop_in_apply = Some(stop);
    let (log, stops) = (fake.log.clone(), fake.stops.clone());
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async move {
            HostRuntime::new(fake)
                .with_timing(slow())
                .run(shutdown)
                .await
                .unwrap();
            let l = log.lock().unwrap().clone();
            assert!(
                l.starts_with(&["beat", "sync", "deferred", "admissions", "blobs", "apply"]),
                "{l:?}"
            );
            assert!(
                !stops.is_closed(),
                "a pass with no turn ends inside the grace"
            );
        })
        .await;
}

/// The desktop's round: serve's without the dispatch pass.
const DESKTOP_ROUND: [&str; 6] = [
    "beat",
    "deferred",
    "admissions",
    "blobs",
    "apply",
    "workflows",
];
const DESKTOP_WOKEN_ROUND: [&str; 5] = ["deferred", "admissions", "blobs", "apply", "workflows"];

#[tokio::test(flavor = "current_thread")]
async fn a_desktop_round_runs_its_hooks_without_a_dispatch_pass() {
    let fake = Fake::new(Shape::Desktop);
    let (log, kick) = (fake.log.clone(), fake.kick.clone());
    let (stop, shutdown) = switch();
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async move {
            let run = tokio::task::spawn_local(async move {
                HostRuntime::new(fake)
                    .with_timing(slow())
                    .run(shutdown)
                    .await
            });
            assert_eq!(until_len(&log, DESKTOP_ROUND.len()).await, DESKTOP_ROUND);
            kick.notify_one();
            let both: Vec<&str> = DESKTOP_ROUND
                .iter()
                .chain(DESKTOP_WOKEN_ROUND.iter())
                .copied()
                .collect();
            assert_eq!(until_len(&log, both.len()).await, both);
            stop.send(true).unwrap();
            run.await.unwrap().unwrap();
            let l = log.lock().unwrap().clone();
            assert!(!l.contains(&"dispatch"), "no placement, no pass: {l:?}");
            assert!(
                !l.contains(&"sync"),
                "the desktop's runtime never syncs: {l:?}"
            );
        })
        .await;
}
