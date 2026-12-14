//! A store's chat load, extended in place as events are appended, equals
//! the fold of everything the store holds, whatever order the chat's and
//! the config log's events are ingested in (each log's in turn: the
//! config log in its own order) and however the loads fall between them.

use ligus_core::testkit::{ChatWriter, SignedWorld};
use ligus_core::{project_authorized, CfgFrontier, ChatMessage, MessageRole, SessionEvent, SessionEventEnvelope, WorkspaceAuthz, WorkspaceRole};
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
    // Ids a held event named as its chain link before they exist.
    let mut forward: Vec<Uuid> = Vec::new();
    for (i, &(kind, who)) in ops.iter().enumerate() {
        let by = PEOPLE[who as usize % PEOPLE.len()];
        let title = SessionEvent::SessionTitleChanged { title: format!("t{i}") };
        let head = wr.head;
        match kind % 10 {
            6 => {
                // A chain link naming an id that only arrives later.
                let x = Uuid::new_v4();
                forward.push(x);
                log.push(wr.draft_edited(&w, by, title, head, |e| {
                    if let Some(s) = e.actor_stamp.as_mut() {
                        s.prev = Some(x);
                    }
                }));
                continue;
            }
            7 => {
                // The id named earlier, at the newest head; or, with none
                // named, a head past what is held.
                log.push(match forward.pop() {
                    Some(x) => wr.draft_edited(&w, by, title, head, |e| e.event_id = x),
                    None => {
                        let lamport = head.map_or(0, |h| h.lamport) + 2;
                        wr.draft_after(&w, by, title, Some(CfgFrontier { lamport, event_id: Uuid::new_v4() }))
                    }
                });
                continue;
            }
            8 => {
                // An event this device refused: only its lamport witness.
                let e = wr.draft(&w, by, title);
                log.push(ligus_core::lamport::inert_witness(&e));
                continue;
            }
            9 => {
                // Another copy of a held id, at the newest head (its own
                // signer's: an equivocation, or another's).
                let orig = log[i % log.len()].clone();
                if !ligus_core::lamport::is_witness(&orig) {
                    log.push(wr.draft_edited(&w, by, title, head, |e| e.event_id = orig.event_id));
                }
                continue;
            }
            _ => {}
        }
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
    for x in forward {
        let head = wr.head;
        log.push(wr.draft_edited(&w, "ana", SessionEvent::SessionTitleChanged { title: "named".into() }, head, |e| e.event_id = x));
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
        if ligus_core::lamport::is_witness(e) {
            store.note_lamport_witness(e).unwrap();
        } else {
            store.ingest(e).unwrap();
        }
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
        // The fold state no reader serializes too (authorization facts,
        // attachments, transcript order, each message's signer and post
        // position): what later writes are judged with.
        assert!(got == want, "fold state differs after {} events", i + 1);
        let shared = store.load_session_shared(w.wid, chat, None, None, ws).unwrap();
        assert!(shared.as_deref() == want.as_ref(), "shared fold state differs after {} events", i + 1);
    }
}

#[test]
fn a_streamed_reply_loads_alike_after_every_chunk() {
    let ops: Vec<(u8, u8)> = (0..80).map(|i| (if i % 10 == 0 { 0 } else { 1 + (i % 2) as u8 }, (i % 2) as u8)).collect();
    let (w, chat, log) = written(&ops);
    let events: Vec<SessionEventEnvelope> = w.cfg.iter().chain(&log).cloned().collect();
    check(&w, chat, &events, 1);
}

/// A store holding `log` and `w`'s config log, the chat loaded once; then
/// `then` stored (a witness noted as one) and the chat loaded again: equal
/// to the whole fold of all of it.
fn loads_alike_after(w: &SignedWorld, chat: Uuid, log: &[SessionEventEnvelope], then: &[SessionEventEnvelope]) {
    let mut store = EventStore::open_in_memory().unwrap();
    let store_it = |store: &mut EventStore, e: &SessionEventEnvelope| {
        if ligus_core::lamport::is_witness(e) {
            store.note_lamport_witness(e).unwrap();
        } else {
            store.ingest(e).unwrap();
        }
    };
    for e in w.cfg.iter().chain(log) {
        store_it(&mut store, e);
    }
    let (_, t) = store.load_config(w.wid, None, None).unwrap();
    let ws = WorkspaceAuthz::Timeline(&t);
    let before = store.load_session_shared(w.wid, chat, None, None, ws).unwrap();
    assert!(before.as_deref() == project_authorized(log, None, None, ws).as_ref());
    for e in then {
        store_it(&mut store, e);
    }
    let all: Vec<SessionEventEnvelope> = log.iter().chain(then).cloned().collect();
    let want = project_authorized(&all, None, None, ws);
    assert!(want.as_ref() != before.as_deref(), "what was stored changes the chat");
    let got = store.load_session_shared(w.wid, chat, None, None, ws).unwrap();
    assert!(got.as_deref() == want.as_ref(), "the load folds what was stored beside the new event");
}

#[test]
fn a_witness_stored_with_an_appended_event_folds_the_log_again() {
    // ana's C names X as its chain link while nothing holds X: plausible.
    // A witness of X at a higher lamport, stored with a new event, makes C
    // implausible.
    let (w, chat, mut log) = written(&[(0, 0), (0, 1)]);
    let mut wr = ChatWriter::new(&w, chat);
    wr.head = ligus_core::lamport::head(&log);
    let x = Uuid::new_v4();
    let head = wr.head;
    let c = ChatMessage::new(MessageRole::User, "ana", "c");
    log.push(wr.draft_edited(&w, "ana", SessionEvent::MessageAppended { message: c }, head, |e| {
        if let Some(s) = e.actor_stamp.as_mut() {
            s.prev = Some(x);
        }
    }));
    // Both after C, concurrent: the new event doesn't name X.
    let head = wr.head;
    let refused = wr.draft_edited(&w, "bo", SessionEvent::SessionTitleChanged { title: "x".into() }, head, |e| e.event_id = x);
    let n = wr.draft_after(&w, "owner", SessionEvent::MessageAppended { message: ChatMessage::new(MessageRole::User, "owner", "n") }, head);
    loads_alike_after(&w, chat, &log, &[ligus_core::lamport::inert_witness(&refused), n]);
}

#[test]
fn another_copy_stored_with_an_appended_event_folds_the_log_again() {
    // The newest message, copied by its own signer (an equivocation:
    // neither copy counts), stored with a new event after it.
    let (w, chat, log) = written(&[(0, 0), (0, 1)]);
    let mut wr = ChatWriter::new(&w, chat);
    wr.head = ligus_core::lamport::head(&log);
    let newest = log.last().unwrap().clone();
    let signer = PEOPLE.iter().copied().find(|p| Some(w.people[*p].device_id) == newest.signer_device_id).unwrap();
    let n = wr.draft(&w, "owner", SessionEvent::SessionTitleChanged { title: "n".into() });
    let head = wr.head;
    let copy = wr.draft_edited(&w, signer, SessionEvent::SessionTitleChanged { title: "copy".into() }, head, |e| e.event_id = newest.event_id);
    loads_alike_after(&w, chat, &log, &[n, copy]);
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 64, ..ProptestConfig::default() })]
    #[test]
    fn store_loads_equal_the_whole_fold(
        ops in prop::collection::vec((0u8..10, 0u8..3), 1..40),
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

#[test]
fn a_late_config_event_that_changes_no_roster_is_read_on_the_next_load() {
    // X and Y on the config log change no roster. The chat's M is stamped
    // at X. Held without X, behind Y's lamport, M can't be waited for and
    // is left out; once X arrives, M folds.
    let mut w = SignedWorld::genesis(&PEOPLE, None);
    w.admit("owner", "ana", WorkspaceRole::Admin);
    let chat = w.chat("owner", "c");
    let x = w.push_bare("owner", SessionEvent::SessionTitleChanged { title: "x".into() });
    w.push_bare("owner", SessionEvent::SessionTitleChanged { title: "y".into() });
    let at_x = w.cfg.iter().find(|e| e.event_id == x).map(|e| CfgFrontier { lamport: e.lamport, event_id: x }).unwrap();
    let m = ChatMessage::new(MessageRole::User, "ana", "m");
    w.write("ana", Some(chat), SessionEvent::MessageAppended { message: m.clone() }, Some(at_x), ligus_core::testkit::Proof::None);

    let mut store = EventStore::open_in_memory().unwrap();
    for e in w.cfg.iter().filter(|e| e.event_id != x).chain(&w.chats[&chat]) {
        store.ingest(e).unwrap();
    }
    let (_, before) = store.load_config(w.wid, None, None).unwrap();
    let left_out = store.load_session_shared(w.wid, chat, None, None, WorkspaceAuthz::Timeline(&before)).unwrap().unwrap();
    assert!(!left_out.messages.iter().any(|g| g.id == m.id), "M waits for X");

    store.ingest(w.cfg.iter().find(|e| e.event_id == x).unwrap()).unwrap();
    let (_, after) = store.load_config(w.wid, None, None).unwrap();
    assert_ne!(after.fingerprint(), before.fingerprint(), "a config event appended changes the fingerprint");
    let ws = WorkspaceAuthz::Timeline(&after);
    let want = project_authorized(&w.chats[&chat], None, None, ws).unwrap();
    assert!(want.messages.iter().any(|g| g.id == m.id), "M folds once X is held");
    let got = store.load_session_shared(w.wid, chat, None, None, ws).unwrap().unwrap();
    assert!(*got == want, "the load reads the config event that arrived");
}
