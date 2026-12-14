//! `ligus worker` end to end on the host runtime: a desktop and a worker box
//! synced through the in-process test relay, the worker's agent on a fake
//! OpenAI-wire model. The worker claims and answers a mention, a Stop
//! pressed on the desktop stops its turn mid-stream, and a reply whose
//! completion failed is completed on a later round. A shutdown mid-turn
//! stops the turn once its grace runs out, a claim another device won stops
//! the turn running here, and a relay outage backs off and recovers.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::middleware::Next;
use axum::response::IntoResponse;
use axum::routing::post;
use axum::Router;
use ligus_core::outcome::ReplyStatus;
use ligus_core::{workspace_config_session_id, MessageRole, ModelProviderKind, WorkspaceAgent, WorkspaceRuntime};
use ligus_runtime::host_runtime::HostTiming;
use ligus_runtime::turn_engine::TurnStops;
use ligus_runtime::ChatService;
use uuid::Uuid;

use crate::approvals_cmd_tests::{config, spawn};
use crate::serve::tests::test_relay;
use crate::{open_service, sync_once, Config};

/// A request whose transcript contains this stalls (the Stop test).
const STALL: &str = "take your time";
const ANSWER: &str = "hello from the box";

/// The fake model: every request is recorded; one asking to stall hangs,
/// any other is answered with [`ANSWER`].
#[derive(Clone, Default)]
struct Model {
    bodies: Arc<Mutex<Vec<String>>>,
}

async fn chat(State(m): State<Model>, body: String) -> axum::response::Response {
    m.bodies.lock().unwrap().push(body.clone());
    if body.contains(STALL) {
        tokio::time::sleep(Duration::from_secs(120)).await;
    }
    let delta = serde_json::json!({"choices": [{"index": 0, "delta": {"content": ANSWER}}]});
    let out = format!("data: {delta}\n\ndata: [DONE]\n\n");
    axum::response::Response::builder().header("content-type", "text/event-stream").body(Body::from(out)).unwrap()
}

async fn desk_sync(desk: &Config) {
    tokio::time::timeout(Duration::from_secs(30), sync_once(desk)).await.expect("the desktop's sync finished").unwrap();
}

/// Sync the desktop until `ok` holds for the chat as it sees it.
async fn until(desk: &Config, ws: Uuid, chat: Uuid, what: &str, ok: impl Fn(&ligus_core::ChatSession) -> bool) -> ligus_core::ChatSession {
    let deadline = std::time::Instant::now() + Duration::from_secs(90);
    loop {
        desk_sync(desk).await;
        let s = open_service(desk).unwrap().load_in(ws, chat).unwrap().unwrap();
        if ok(&s) {
            return s;
        }
        assert!(std::time::Instant::now() < deadline, "{what}: never seen; chat: {:?}", s.messages);
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// A relay outage for one client: while `down`, its log requests (not
/// presence) answer 503, each counted in `refused`.
#[derive(Clone, Default)]
struct Outage {
    down: Arc<AtomicBool>,
    refused: Arc<AtomicUsize>,
}

async fn outage(State(o): State<Outage>, req: Request, next: Next) -> axum::response::Response {
    if o.down.load(Ordering::SeqCst) && !req.uri().path().ends_with("/presence") {
        o.refused.fetch_add(1, Ordering::SeqCst);
        return axum::http::StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    next.run(req).await
}

/// A desktop and an admitted worker box on one test relay, `@coder` placed
/// on the box, and a fresh chat. The box reaches the relay through
/// [`Outage`]; the desktop directly.
struct Rig {
    _tmp: tempfile::TempDir,
    model: Model,
    desk: Config,
    wcfg: Config,
    ws: Uuid,
    agent_id: Uuid,
    chat: Uuid,
    svc: Arc<Mutex<ChatService>>,
    host: String,
    worker_device: Uuid,
    outage: Outage,
}

async fn rig() -> Rig {
    let tmp = tempfile::tempdir().unwrap();
    let router = test_relay::router();
    let outage_state = Outage::default();
    let relay = spawn(router.clone()).await;
    let box_relay = spawn(router.layer(axum::middleware::from_fn_with_state(outage_state.clone(), outage))).await;
    let model = Model::default();
    let base = spawn(Router::new().route("/v1/chat/completions", post(chat)).with_state(model.clone())).await;
    let room = format!("worker-runtime-{}", Uuid::new_v4());
    let ws = crate::uuid_of_room(&room);

    // The desktop founds the workspace with `@coder` on the fake model, and
    // issues this box's admission.
    let desk = config(&tmp.path().join("desktop"), &relay, &room);
    let (agent_id, admission) = {
        let mut svc = open_service(&desk).unwrap();
        // The fake model's address is a workspace runtime's endpoint, which
        // rules 4 keeps off the log: found on rules 3.
        svc.set_founding_rules(ligus_core::authz::RULES_V3);
        svc.ensure_self_member(workspace_config_session_id(ws), ws).unwrap();
        let mut wr = WorkspaceRuntime::new("gw", "Lab gateway", ModelProviderKind::Custom, "m");
        wr.endpoint = format!("{base}/v1/chat/completions");
        svc.add_workspace_runtime(ws, wr).unwrap();
        let mut agent = WorkspaceAgent::new("coder", "gw");
        agent.owner_actor_id = svc.author().id.clone();
        // The box is another member: the desktop's person's agent is open
        // to it.
        agent.access = ligus_core::agent::ACCESS_EVERYONE.into();
        let id = agent.id;
        svc.add_agent(ws, ws, agent).unwrap();
        let (inv, seed) = svc.issue_box_admission(ws, 3_600_000, None).unwrap();
        (id, crate::serve::admission_code(&desk, &svc, inv, &seed).unwrap())
    };
    desk_sync(&desk).await;

    // The box joins with it and registers as a worker host.
    let mut wcfg = config(&tmp.path().join("worker"), &box_relay, &room);
    crate::admit::redeem(&mut wcfg, &admission).unwrap();
    let (svc, host) = crate::worker_start(&mut wcfg, "box", None).await.unwrap();
    let worker_device = svc.device_id();
    let svc = Arc::new(Mutex::new(svc));

    // The desktop's Owner places `@coder` on the box.
    let deadline = std::time::Instant::now() + Duration::from_secs(60);
    loop {
        desk_sync(&desk).await;
        let mut d = open_service(&desk).unwrap();
        if d.list_hosts(ws).unwrap().iter().any(|h| h.id == host) {
            d.set_agent_host(ws, agent_id, &host).unwrap();
            break;
        }
        assert!(std::time::Instant::now() < deadline, "the box's host never reached the desktop");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    desk_sync(&desk).await;
    let chat = {
        let mut d = open_service(&desk).unwrap();
        d.create_chat("work", ws, "").unwrap().id
    };
    Rig { _tmp: tmp, model, desk, wcfg, ws, agent_id, chat, svc, host, worker_device, outage: outage_state }
}

/// A shutdown signal the test fires.
fn shutdown_switch() -> (tokio::sync::watch::Sender<bool>, impl Fn() -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>) {
    let (tx, rx) = tokio::sync::watch::channel(false);
    let shutdown = move || {
        let mut rx = rx.clone();
        Box::pin(async move {
            let _ = rx.wait_for(|v| *v).await;
        }) as std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>
    };
    (tx, shutdown)
}

/// Quick rounds and in-turn syncs, so a test doesn't wait on the defaults.
fn quick() -> HostTiming {
    HostTiming { idle: Duration::from_millis(200), turn_sync: Duration::from_millis(500), ..HostTiming::default() }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_worker_claims_runs_stops_and_completes_deferred_replies() {
    let Rig { model, desk, wcfg, ws, agent_id, chat, svc, host, worker_device, _tmp, .. } = rig().await;
    let (stop_tx, shutdown) = shutdown_switch();
    let ready = Arc::new(AtomicBool::new(false));
    let worker = crate::run_worker(&wcfg, svc.clone(), host.clone(), "box".into(), ready.clone(), HostTiming::default(), shutdown);

    let drive = async {
        // 1. A mention: the box claims the turn and answers it.
        let ask = open_service(&desk).unwrap().post_user_message(chat, ws, "@coder say hello").unwrap().id;
        let s = until(&desk, ws, chat, "the box's answer", |s| {
            s.messages.iter().any(|m| m.reply_to_message_id == Some(ask) && !m.is_streaming && m.body.contains(ANSWER))
        })
        .await;
        assert!(ready.load(Ordering::Relaxed), "the worker said it is ready");
        let reply = s.messages.iter().find(|m| m.reply_to_message_id == Some(ask)).unwrap();
        assert_eq!(reply.origin_device_id, Some(worker_device), "the box answered");
        assert!(s.turn_claims.values().any(|d| *d == worker_device), "the box claimed the turn: {:?}", s.turn_claims);
        assert_eq!(s.messages.iter().filter(|m| m.reply_to_message_id == Some(ask)).count(), 1, "answered once");

        // 2. A turn that stalls: a Stop pressed on the desktop (a signed stop
        // request) reaches the box mid-turn and stops it.
        let slow = open_service(&desk).unwrap().post_user_message(chat, ws, format!("@coder {STALL}")).unwrap().id;
        until(&desk, ws, chat, "the stalled turn's placeholder", |s| {
            s.messages.iter().any(|m| m.reply_to_message_id == Some(slow) && m.is_streaming)
        })
        .await;
        assert!(model.bodies.lock().unwrap().iter().any(|b| b.contains(STALL)), "the stalled turn reached the model");
        let asked = open_service(&desk).unwrap().request_remote_stops(chat, None, &TurnStops::new()).unwrap();
        assert_eq!(asked, 1, "one stop request signed");
        let stopped_at = std::time::Instant::now();
        let s = until(&desk, ws, chat, "the stopped reply", |s| {
            s.messages.iter().any(|m| m.reply_to_message_id == Some(slow) && !m.is_streaming)
        })
        .await;
        assert!(stopped_at.elapsed() < Duration::from_secs(60), "stopped well before the model's stall ended");
        let stopped = s.messages.iter().find(|m| m.reply_to_message_id == Some(slow)).unwrap();
        assert_eq!(stopped.outcome.as_ref().map(|o| o.status), Some(ReplyStatus::Canceled), "{stopped:?}");
        assert!(!s.messages.iter().any(|m| m.body.contains("shutting down")), "a person's Stop isn't a shutdown: {:?}", s.messages);

        // 3. A reply whose completion couldn't be written: completed after
        // the box's next sync round.
        let late = {
            let mut g = svc.lock().unwrap();
            let mid = g.begin_assistant_message(chat, ws, "coder", "gw", Some(agent_id), None).unwrap();
            g.defer_completion(chat, ws, mid, "finished later".into(), ReplyStatus::Ok);
            mid
        };
        let s = until(&desk, ws, chat, "the deferred completion", |s| s.messages.iter().any(|m| m.id == late && !m.is_streaming)).await;
        let m = s.messages.iter().find(|m| m.id == late).unwrap();
        assert_eq!(m.role, MessageRole::Assistant);
        assert_eq!(m.body, "finished later");

        stop_tx.send(true).unwrap();
    };
    let (ran, ()) = tokio::time::timeout(Duration::from_secs(300), async { tokio::join!(worker, drive) })
        .await
        .expect("the worker stopped on its shutdown");
    ran.unwrap();
}

/// A shutdown while a turn streams: the turn gets `stop_grace` to finish,
/// then is stopped; its reply ends Canceled, and the chat says the host is
/// shutting down so the asker knows to ask again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_shutdown_mid_turn_stops_the_turn_once_its_grace_runs_out() {
    let Rig { model, desk, wcfg, ws, chat, svc, host, _tmp, .. } = rig().await;
    let (stop_tx, shutdown) = shutdown_switch();
    let ready = Arc::new(AtomicBool::new(false));
    let timing = HostTiming { stop_grace: Duration::from_secs(1), stop_wind_down: Duration::from_secs(10), ..quick() };
    let worker = crate::run_worker(&wcfg, svc.clone(), host, "box".into(), ready, timing, shutdown);
    tokio::pin!(worker);

    let slow = open_service(&desk).unwrap().post_user_message(chat, ws, format!("@coder {STALL}")).unwrap().id;
    let streaming = until(&desk, ws, chat, "the stalled turn's placeholder", |s| {
        s.messages.iter().any(|m| m.reply_to_message_id == Some(slow) && m.is_streaming)
    });
    tokio::select! {
        r = &mut worker => panic!("the worker exited before the turn streamed: {r:?}"),
        _ = streaming => {}
    }
    assert!(model.bodies.lock().unwrap().iter().any(|b| b.contains(STALL)), "the stalled turn reached the model");

    let asked_at = std::time::Instant::now();
    stop_tx.send(true).unwrap();
    tokio::time::timeout(Duration::from_secs(60), &mut worker).await.expect("the worker exited after its grace and wind-down").unwrap();
    assert!(asked_at.elapsed() < Duration::from_secs(30), "exited well before the model's stall ended");

    // The box's own copy: the worker is gone, so nothing more is pushed.
    let s = svc.lock().unwrap().load_in(ws, chat).unwrap().unwrap();
    let reply = s.messages.iter().find(|m| m.reply_to_message_id == Some(slow)).expect("the turn's reply");
    assert!(!reply.is_streaming, "the stopped reply was completed: {reply:?}");
    assert_eq!(reply.outcome.as_ref().map(|o| o.status), Some(ReplyStatus::Canceled), "{reply:?}");
    assert!(
        s.messages.iter().any(|m| m.body.contains("@coder stopped: the host is shutting down")),
        "the chat says why the turn stopped: {:?}",
        s.messages
    );
}

/// Another device's claim wins the turn while the box is answering it (a
/// claim made across a relay outage, sorting first): after its next in-turn
/// sync the box stops the turn, whose reply would never be shown.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_claim_another_device_won_stops_the_turn_running_here() {
    let Rig { model, desk, wcfg, ws, chat, svc, host, worker_device, _tmp, .. } = rig().await;
    let (stop_tx, shutdown) = shutdown_switch();
    let ready = Arc::new(AtomicBool::new(false));
    let worker = crate::run_worker(&wcfg, svc.clone(), host, "box".into(), ready, quick(), shutdown);
    tokio::pin!(worker);

    let drive = async {
        // The desktop claims the turn at the moment it asks, but its claim
        // reaches the relay only after the box has claimed and begun.
        let (slow, racing) = {
            let mut d = open_service(&desk).unwrap();
            let slow = d.post_user_message(chat, ws, format!("@coder {STALL}")).unwrap().id;
            (slow, d.draft_racing_claim(chat, ws, slow).unwrap())
        };
        until(&desk, ws, chat, "the box's placeholder", |s| {
            s.messages.iter().any(|m| m.reply_to_message_id == Some(slow) && m.is_streaming && m.origin_device_id == Some(worker_device))
        })
        .await;
        assert!(model.bodies.lock().unwrap().iter().any(|b| b.contains(STALL)), "the turn reached the model");
        assert!(open_service(&desk).unwrap().ingest_drafted(&racing).unwrap(), "the racing claim stored");
        let raced_at = std::time::Instant::now();
        let s = until(&desk, ws, chat, "the box's stopped reply", |s| {
            s.messages.iter().any(|m| m.reply_to_message_id == Some(slow) && !m.is_streaming)
        })
        .await;
        assert!(raced_at.elapsed() < Duration::from_secs(60), "stopped well before the model's stall ended");
        let reply = s.messages.iter().find(|m| m.reply_to_message_id == Some(slow)).unwrap();
        assert_eq!(reply.origin_device_id, Some(worker_device));
        assert!(reply.superseded, "the desktop's claim won: {reply:?}");
        assert!(!s.messages.iter().any(|m| m.body.contains("shutting down")), "not a shutdown: {:?}", s.messages);
    };
    tokio::select! {
        r = &mut worker => panic!("the worker exited mid-test: {r:?}"),
        done = tokio::time::timeout(Duration::from_secs(240), drive) => done.expect("the test finished in time"),
    }
    stop_tx.send(true).unwrap();
    tokio::time::timeout(Duration::from_secs(60), worker).await.expect("the worker stopped on its shutdown").unwrap();
}

/// A relay outage: the box's sync rounds fail, the loop backs off instead
/// of hammering the relay or exiting, and once the relay answers again it
/// picks up a mention made meanwhile.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_failing_sync_backs_off_and_recovers() {
    let Rig { desk, wcfg, ws, chat, svc, host, worker_device, outage, _tmp, .. } = rig().await;
    let (stop_tx, shutdown) = shutdown_switch();
    let ready = Arc::new(AtomicBool::new(false));
    let worker = crate::run_worker(&wcfg, svc.clone(), host, "box".into(), ready.clone(), quick(), shutdown);
    tokio::pin!(worker);

    let drive = async {
        while !ready.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        outage.down.store(true, Ordering::SeqCst);
        while outage.refused.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        // A few quick rounds in, a round's own sync has failed: the loop
        // now waits out its backoff (6 s) instead of retrying every round.
        tokio::time::sleep(Duration::from_secs(1)).await;
        let before = outage.refused.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_secs(3)).await;
        let during = outage.refused.load(Ordering::SeqCst) - before;
        assert!(during <= 2, "backed off, not hammering the relay: {during} requests in 3 s");

        // The relay is back; a mention made meanwhile is answered.
        outage.down.store(false, Ordering::SeqCst);
        let ask = open_service(&desk).unwrap().post_user_message(chat, ws, "@coder say hello").unwrap().id;
        let s = until(&desk, ws, chat, "the box's answer after the outage", |s| {
            s.messages.iter().any(|m| m.reply_to_message_id == Some(ask) && !m.is_streaming && m.body.contains(ANSWER))
        })
        .await;
        let reply = s.messages.iter().find(|m| m.reply_to_message_id == Some(ask)).unwrap();
        assert_eq!(reply.origin_device_id, Some(worker_device), "the box answered");
    };
    tokio::select! {
        r = &mut worker => panic!("the worker exited during the outage: {r:?}"),
        done = tokio::time::timeout(Duration::from_secs(240), drive) => done.expect("the test finished in time"),
    }
    stop_tx.send(true).unwrap();
    tokio::time::timeout(Duration::from_secs(60), worker).await.expect("the worker stopped on its shutdown").unwrap();
}
