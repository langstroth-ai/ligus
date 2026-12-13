//! A store's chat load, extended in place as events are appended, equals
//! the fold of everything the store holds, whatever order the chat's and
//! the config log's events are ingested in (each log's in turn: the
//! config log in its own order) and however the loads fall between them.

use ligus_core::testkit::{ChatWriter, SignedWorld};
use ligus_core::{project_authorized, ChatMessage, MessageRole, SessionEvent, SessionEventEnvelope, WorkspaceAuthz, WorkspaceRole};
use ligus_runtime::event_store::EventStore;
use proptest::prelude::*;
use uuid::Uuid;

const PEOPLE: [&str; 3] = ["owner", "ana", "bo"];

/// The config log (with a demotion and a new member partway) and a chat
/// written across it; `ops` are (kind, who).
fn written(ops: &[(u8, u8)]) -> (SignedWorld, Uuid, Vec<SessionEventEnvelope>) {
    let mut w = SignedWorld::genesis(&PEOPLE, None);
    w.admit("owner", "ana", WorkspaceRole::Admin);
    let chat = w.chat("owner", "c");
    let mut log = w.chats[&chat].clone();
    let mut wr = ChatWriter::new(&w, chat);
    let mut messages: Vec<Uuid> = Vec::new();
    for (i, &(kind, who)) in ops.iter().enumerate() {
        let by = PEOPLE[who as usize % PEOPLE.len()];
        let payload = match kind % 6 {
            1 if !messages.is_empty() => SessionEvent::MessageChunkReceived { message_id: messages[i % messages.len()], chunk: format!("c{i}") },
            2 if !messages.is_empty() => {
                SessionEvent::MessageCompleted { message_id: messages[i % messages.len()], body: format!("done {i}"), outcome: None }
            }
            3 => SessionEvent::SessionTitleChanged { title: format!("t{i}") },
            4 => {
                if !w.config().members.iter().any(|m| m.id == "bo") {
                    w.admit("owner", "bo", WorkspaceRole::Contributor);
                } else {
                    let change = ligus_core::MemberRoleChange { member_id: "ana".into(), old_role: WorkspaceRole::Admin, new_role: WorkspaceRole::Contributor };
                    w.push("owner", SessionEvent::MemberRoleChanged { change, watermark: Vec::new() });
                }
                wr.follow(&w);
                continue;
            }
            _ => {
                let m = ChatMessage::new(MessageRole::User, by, format!("m{i}"));
                messages.push(m.id);
                SessionEvent::MessageAppended { message: m }
            }
        };
        log.push(wr.draft(&w, by, payload));
    }
    (w, chat, log)
}

fn shuffled<T>(v: &mut [T], seed: u64) {
    if seed == 0 {
        return;
    }
    let mut x = seed;
    for i in (1..v.len()).rev() {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        v.swap(i, (x % (i as u64 + 1)) as usize);
    }
}

/// Ingest `events` in order, loading the chat every `every` events, and
/// check each load against the whole fold of what the store holds.
fn check(w: &SignedWorld, chat: Uuid, events: &[SessionEventEnvelope], every: usize) {
    let mut store = EventStore::open_in_memory().unwrap();
    let mut held: Vec<SessionEventEnvelope> = Vec::new();
    for (i, e) in events.iter().enumerate() {
        store.ingest(e).unwrap();
        if e.session_id == chat {
            held.push(e.clone());
        }
        if i % every != every - 1 && i + 1 != events.len() {
            continue;
        }
        let (cfg, t) = store.load_config(w.wid, None, None).unwrap();
        let ws = if cfg.is_some() { WorkspaceAuthz::Timeline(&t) } else { WorkspaceAuthz::NoConfigLog };
        let got = store.load_session_authorized(w.wid, chat, None, None, ws).unwrap();
        let want = project_authorized(&held, None, None, ws);
        let (g, wv) = (serde_json::to_value(&got).unwrap(), serde_json::to_value(&want).unwrap());
        assert_eq!(g, wv, "after {} events", i + 1);
        let shared = store.load_session_shared(w.wid, chat, None, None, ws).unwrap();
        assert_eq!(serde_json::to_value(shared.as_deref()).unwrap(), serde_json::to_value(&want).unwrap());
    }
}

#[test]
fn a_streamed_reply_loads_alike_after_every_chunk() {
    let ops: Vec<(u8, u8)> = (0..80).map(|i| (if i % 10 == 0 { 0 } else { 1 + (i % 2) as u8 }, (i % 2) as u8)).collect();
    let (w, chat, log) = written(&ops);
    let events: Vec<SessionEventEnvelope> = w.cfg.iter().chain(&log).cloned().collect();
    check(&w, chat, &events, 1);
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 64, ..ProptestConfig::default() })]
    #[test]
    fn store_loads_equal_the_whole_fold(
        ops in prop::collection::vec((0u8..6, 0u8..3), 1..40),
        seed in prop_oneof![Just(0u64), any::<u64>()],
        cfg_first in any::<bool>(),
        every in 1usize..4,
    ) {
        let (w, chat, log) = written(&ops);
        // The chat's events in any order; the config log's in its own
        // order (as its writers push it), between them anywhere or first.
        let mut chat_events = log.clone();
        shuffled(&mut chat_events, seed);
        let mut slots: Vec<bool> = std::iter::repeat_n(true, w.cfg.len()).chain(std::iter::repeat_n(false, chat_events.len())).collect();
        if !cfg_first {
            shuffled(&mut slots, seed.rotate_left(17) | 1);
        }
        let (mut cfg, mut chat_iter) = (w.cfg.iter(), chat_events.into_iter());
        let events: Vec<SessionEventEnvelope> =
            slots.into_iter().map(|c| if c { cfg.next().cloned().unwrap() } else { chat_iter.next().unwrap() }).collect();
        check(&w, chat, &events, every);
    }
}
