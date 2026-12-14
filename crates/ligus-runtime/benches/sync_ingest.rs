//! Timings for the sync ingest path, without a bench framework: each case
//! builds its fixture (signed events, sealed relay bodies) untimed, then
//! times the call and prints the median and spread over the runs.
//!
//! ```sh
//! cargo bench -p ligus-runtime --bench sync_ingest
//! LIGUS_BENCH_RUNS=30 cargo bench -p ligus-runtime --bench sync_ingest
//! ```
//!
//! - `ingest_page`: one relay page of 500 chat messages through
//!   `SyncEngine::apply_fetched` (decode, judge, store) into a store on disk.
//! - `ingest_page_20k_cfg`: the same, on a workspace whose config log holds
//!   20,000 events (host heartbeats), one fresh page per run.
//! - `rosters_for_batch_20k_cfg`: the trust roster for one 500-event page of
//!   chat messages on that workspace, first call and then page after page.

use std::time::{Duration, Instant};

use ligus_core::crypto::sign_envelope;
use ligus_core::testkit::SignedWorld;
use ligus_core::{CfgFrontier, SessionEvent, SessionEventEnvelope};
use ligus_runtime::event_store::EventStore;
use ligus_runtime::relay_client::RelayClient;
use ligus_runtime::sync_engine::SyncEngine;
use serde_json::Value;
use uuid::Uuid;

const PAGE: usize = 500;
const CONFIG_EVENTS: usize = 20_000;

fn runs() -> usize {
    std::env::var("LIGUS_BENCH_RUNS").ok().and_then(|s| s.parse().ok()).filter(|n| *n > 0).unwrap_or(10)
}

fn key() -> [u8; 32] {
    static KEY: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();
    *KEY.get_or_init(|| ligus_core::derive_workspace_key("sync ingest bench"))
}

fn seal(envs: &[SessionEventEnvelope], first_seq: u64) -> Vec<(u64, Value)> {
    envs.iter()
        .zip(first_seq..)
        .map(|(e, seq)| {
            let sealed = ligus_core::seal_symmetric(&key(), 0, &serde_json::to_vec(e).expect("serialize")).expect("seal");
            (seq, serde_json::to_value(sealed).expect("sealed body"))
        })
        .collect()
}

fn report(name: &str, mut samples: Vec<Duration>, events: Option<usize>) {
    samples.sort();
    let median = samples[samples.len() / 2];
    let (min, max) = (samples[0], samples[samples.len() - 1]);
    let rate = events.map(|n| format!(", {:.0} events/s", n as f64 / median.as_secs_f64())).unwrap_or_default();
    println!(
        "{name:<34} median {:>9.3} ms  (min {:.3}, max {:.3}, n={}){rate}",
        median.as_secs_f64() * 1e3,
        min.as_secs_f64() * 1e3,
        max.as_secs_f64() * 1e3,
        samples.len()
    );
}

/// A founded workspace with one chat, and `n` messages on it by its owner.
fn world_with_messages(n: usize) -> (SignedWorld, Uuid, Vec<SessionEventEnvelope>) {
    let mut w = SignedWorld::genesis(&["owner"], None);
    let chat = w.chat("owner", "bench");
    let msgs = messages(&mut w, chat, n);
    (w, chat, msgs)
}

fn messages(w: &mut SignedWorld, chat: Uuid, n: usize) -> Vec<SessionEventEnvelope> {
    let start = w.chats[&chat].len();
    for i in 0..n {
        w.say(
            chat,
            "owner",
            SessionEvent::MessageAppended {
                message: ligus_core::ChatMessage::new(ligus_core::MessageRole::User, "owner", format!("message {i} of the page")),
            },
        );
    }
    w.chats[&chat][start..].to_vec()
}

/// `n` host heartbeats on the config log after its current head, chained
/// the way an honest device writes them (each names the one before it as
/// its log head and its own previous event as `prev`). Built directly:
/// `SignedWorld::draft` scans the whole log for every event.
fn heartbeats(w: &mut SignedWorld, n: usize) -> Vec<SessionEventEnvelope> {
    let template = w.draft("owner", None, SessionEvent::WorkspaceRuntimeRemoved { runtime_id: "bench".into() }, None);
    let people = w.people.clone();
    let (device_id, device) = (people["owner"].device_id, &people["owner"].device);
    let mut head = w.head();
    let mut prev = w.cfg.iter().rev().find(|e| e.signer_device_id == Some(device_id)).map(|e| e.event_id);
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let mut env = template.clone();
        env.id = Uuid::new_v4();
        env.event_id = Uuid::new_v4();
        env.payload = SessionEvent::WorkspaceRuntimeRemoved { runtime_id: format!("heartbeat-{i}") };
        env.sequence = (w.cfg.len() + i + 1) as i64;
        if let Some(s) = env.actor_stamp.as_mut() {
            s.prev = prev;
            s.cfg_frontier = head;
        }
        ligus_core::lamport::stamp_next(&mut env, head);
        env.clear_raw();
        sign_envelope(&mut env, device_id, device);
        head = Some(CfgFrontier { lamport: env.lamport, event_id: env.event_id });
        prev = Some(env.event_id);
        out.push(env);
    }
    w.cfg.extend(out.iter().cloned());
    out
}

fn engine(w: &SignedWorld) -> SyncEngine {
    SyncEngine::new(RelayClient::new("http://127.0.0.1:0"), Uuid::new_v4().to_string()).with_room_workspace(w.wid).with_key(key())
}

fn bench_ingest_page() {
    let (w, chat, msgs) = world_with_messages(PAGE);
    let mut setup: Vec<SessionEventEnvelope> = w.cfg.clone();
    setup.extend(w.chats[&chat][..w.chats[&chat].len() - PAGE].iter().cloned());
    let setup_page = seal(&setup, 1);
    let page = seal(&msgs, setup_page.len() as u64 + 1);
    let mut samples = Vec::new();
    for _ in 0..runs() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = EventStore::open(dir.path().join("events.db")).expect("open store");
        let mut engine = engine(&w);
        engine.apply_fetched(&mut store, &setup_page).expect("setup page");
        let t = Instant::now();
        let applied = engine.apply_fetched(&mut store, &page).expect("page");
        samples.push(t.elapsed());
        assert_eq!(applied, PAGE, "every message applies");
    }
    report("ingest_page (500)", samples, Some(PAGE));
}

fn bench_with_config_log() {
    let mut w = SignedWorld::genesis(&["owner"], None);
    let chat = w.chat("owner", "bench");
    let beats = heartbeats(&mut w, CONFIG_EVENTS);
    let dir = tempfile::tempdir().expect("tempdir");
    let mut store = EventStore::open(dir.path().join("events.db")).expect("open store");
    for e in w.cfg.iter().chain(&w.chats[&chat]) {
        store.ingest(e).expect("ingest");
    }
    assert_eq!(beats.len(), CONFIG_EVENTS);

    // The roster for one page of messages: the first call, then page after
    // page (nothing on the config log changed in between).
    let page_msgs = messages(&mut w, chat, PAGE);
    let refs: Vec<&SessionEventEnvelope> = page_msgs.iter().collect();
    let mut first = Vec::new();
    let mut again = Vec::new();
    for _ in 0..runs() {
        let fresh = EventStore::open(dir.path().join("events.db")).expect("reopen store");
        let t = Instant::now();
        let rosters = ligus_runtime::envelope_verifier::rosters_for_batch(&fresh, &refs).expect("rosters");
        first.push(t.elapsed());
        assert_eq!(rosters.len(), 1);
        let t = Instant::now();
        let rosters = ligus_runtime::envelope_verifier::rosters_for_batch(&fresh, &refs).expect("rosters");
        again.push(t.elapsed());
        assert_eq!(rosters.len(), 1);
    }
    report("rosters_for_batch_20k_cfg (first)", first, None);
    report("rosters_for_batch_20k_cfg (next)", again, None);
    for e in &page_msgs {
        store.ingest(e).expect("ingest");
    }

    // Whole pages through the sync engine on that workspace.
    let mut engine = engine(&w);
    let mut seq = 1u64;
    let mut samples = Vec::new();
    for _ in 0..runs() {
        let msgs = messages(&mut w, chat, PAGE);
        let page = seal(&msgs, seq);
        seq += PAGE as u64;
        let t = Instant::now();
        let applied = engine.apply_fetched(&mut store, &page).expect("page");
        samples.push(t.elapsed());
        assert_eq!(applied, PAGE, "every message applies");
    }
    report("ingest_page_20k_cfg (500)", samples, Some(PAGE));
}

fn main() {
    bench_ingest_page();
    bench_with_config_log();
}
