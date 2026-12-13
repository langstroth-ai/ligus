//! How long a chat takes to fold: from scratch (`cold`), and loaded again
//! after one more event lands (`append`), which is what every streamed
//! reply's checkpoints and every incoming message cost a reader.
//!
//! ```sh
//! cargo bench -p ligus-runtime --bench fold_chat
//! ```

use std::time::{Duration, Instant};

use criterion::{criterion_group, criterion_main, BenchmarkId, Criterion};
use ligus_core::testkit::{ChatWriter, SignedWorld};
use ligus_core::{ChatMessage, MessageRole, SessionEvent, SessionEventEnvelope, WorkspaceAuthz, WorkspaceRole};
use ligus_runtime::event_store::EventStore;
use uuid::Uuid;

const SIZES: [usize; 2] = [1_000, 10_000];

/// A workspace with three members and one chat of `n` events: messages,
/// each followed by a few streamed chunks and a completion.
fn chat_of(n: usize) -> (SignedWorld, ChatWriter, Vec<SessionEventEnvelope>) {
    let mut w = SignedWorld::genesis(&["owner", "ana", "bo"], None);
    w.admit("owner", "ana", WorkspaceRole::Contributor);
    w.admit("owner", "bo", WorkspaceRole::Contributor);
    let chat = w.chat("owner", "bench");
    let mut out = w.chats[&chat].clone();
    let mut wr = ChatWriter::new(&w, chat);
    let people = ["owner", "ana", "bo"];
    let mut current: Option<Uuid> = None;
    while out.len() < n {
        let i = out.len();
        let by = people[i % people.len()];
        let payload = match (i % 5, current) {
            (0, _) | (_, None) => {
                let m = ChatMessage::new(MessageRole::User, by, format!("message {i}"));
                current = Some(m.id);
                SessionEvent::MessageAppended { message: m }
            }
            (4, Some(id)) => SessionEvent::MessageCompleted { message_id: id, body: format!("reply {i}"), outcome: None },
            (_, Some(id)) => SessionEvent::MessageChunkReceived { message_id: id, chunk: format!("chunk {i} ") },
        };
        out.push(wr.draft(&w, by, payload));
    }
    (w, wr, out)
}

fn store_with(w: &SignedWorld, chat: &[SessionEventEnvelope]) -> EventStore {
    let mut store = EventStore::open_in_memory().unwrap();
    for e in w.cfg.iter().chain(chat) {
        store.ingest(e).unwrap();
    }
    store
}

fn bench(c: &mut Criterion) {
    let mut g = c.benchmark_group("fold_chat");
    g.sample_size(10).measurement_time(Duration::from_secs(5));
    for n in SIZES {
        let (w, mut wr, log) = chat_of(n);
        let chat = wr.chat;
        let timeline = w.timeline();
        // The fold alone, over envelopes already decoded.
        g.bench_with_input(BenchmarkId::new("core_cold", n), &log, |b, log| {
            b.iter(|| ligus_core::project_authorized(log, None, None, WorkspaceAuthz::Timeline(&timeline)).unwrap())
        });
        let store = store_with(&w, &log);
        // A store load with nothing cached: read, decode and fold every row.
        g.bench_function(BenchmarkId::new("store_cold", n), |b| {
            b.iter(|| {
                store.forget_projections();
                store.load_session_authorized(w.wid, chat, None, None, WorkspaceAuthz::Timeline(&timeline)).unwrap().unwrap()
            })
        });
        // A store load after one more event (a streamed chunk) landed.
        let mut store = store;
        let msg = ChatMessage::new(MessageRole::Assistant, "owner", "");
        let id = msg.id;
        store.ingest(&wr.draft(&w, "owner", SessionEvent::MessageAppended { message: msg })).unwrap();
        store.load_session_authorized(w.wid, chat, None, None, WorkspaceAuthz::Timeline(&timeline)).unwrap().unwrap();
        g.bench_function(BenchmarkId::new("store_append", n), |b| {
            b.iter_custom(|iters| {
                let mut total = Duration::ZERO;
                for _ in 0..iters {
                    let e = wr.draft(&w, "owner", SessionEvent::MessageChunkReceived { message_id: id, chunk: "x".into() });
                    store.ingest(&e).unwrap();
                    let t = Instant::now();
                    let s = store.load_session_authorized(w.wid, chat, None, None, WorkspaceAuthz::Timeline(&timeline)).unwrap();
                    total += t.elapsed();
                    assert!(s.is_some());
                }
                total
            })
        });
        // The same, shared: the cached fold without a copy.
        g.bench_function(BenchmarkId::new("store_append_shared", n), |b| {
            b.iter_custom(|iters| {
                let mut total = Duration::ZERO;
                for _ in 0..iters {
                    let e = wr.draft(&w, "owner", SessionEvent::MessageChunkReceived { message_id: id, chunk: "x".into() });
                    store.ingest(&e).unwrap();
                    let t = Instant::now();
                    let s = store.load_session_shared(w.wid, chat, None, None, WorkspaceAuthz::Timeline(&timeline)).unwrap();
                    total += t.elapsed();
                    assert!(s.is_some());
                }
                total
            })
        });
    }
    g.finish();
}

criterion_group!(benches, bench);
criterion_main!(benches);
