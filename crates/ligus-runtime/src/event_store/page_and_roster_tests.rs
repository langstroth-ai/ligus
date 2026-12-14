//! A page of ingests in one transaction, and the cached trust roster.

use ligus_core::testkit::SignedWorld;
use ligus_core::{SessionEvent, SessionEventEnvelope, WorkspaceRole};
use uuid::Uuid;

use super::*;
use crate::envelope_verifier::{roster_with_batch, rosters_for_batch, FounderPin};

fn say(w: &mut SignedWorld, chat: Uuid, body: &str) -> Uuid {
    w.say(
        chat,
        "owner",
        SessionEvent::MessageAppended { message: ligus_core::ChatMessage::new(ligus_core::MessageRole::User, "owner", body) },
    )
}

fn event(w: &SignedWorld, chat: Option<Uuid>, id: Uuid) -> SessionEventEnvelope {
    let log = match chat {
        None => &w.cfg,
        Some(c) => &w.chats[&c],
    };
    log.iter().find(|e| e.event_id == id).cloned().expect("event on its log")
}

#[test]
fn a_page_commits_once_and_a_failed_event_keeps_the_ones_before_it() {
    let mut w = SignedWorld::genesis(&["owner"], None);
    let chat = w.chat("owner", "c");
    let mut store = EventStore::open_in_memory().unwrap();
    for e in w.cfg.iter().chain(&w.chats[&chat]) {
        store.ingest(e).unwrap();
    }
    let a = say(&mut w, chat, "a");
    let a = event(&w, Some(chat), a);
    // Drafted from the log before `a`: the same chain link as `a`, so
    // storing it as authored here would fork the owner's chain.
    let stale = {
        let mut x = w.clone();
        x.chats.get_mut(&chat).unwrap().pop();
        let id = say(&mut x, chat, "stale");
        event(&x, Some(chat), id)
    };
    let b = say(&mut w, chat, "b");
    let b = event(&w, Some(chat), b);

    let page = store.begin_page().unwrap();
    assert!(!store.in_autocommit(), "the page is one transaction");
    assert!(store.ingest_sealed(&a, None).unwrap());
    assert!(matches!(store.ingest_authored(&stale), Err(EventStoreError::StaleDraft)));
    assert!(!store.in_autocommit(), "a failed event rolls back only its own savepoint");
    assert!(store.ingest_sealed(&b, None).unwrap());
    assert!(!store.ingest_sealed(&a, None).unwrap(), "seen inside the page");
    store.end_page(page).unwrap();
    assert!(store.in_autocommit());
    assert!(store.has_event(a.event_id).unwrap());
    assert!(store.has_event(b.event_id).unwrap());
    assert!(!store.has_event(stale.event_id).unwrap());

    // Inside a write this connection holds, a page is a savepoint of it.
    let c = say(&mut w, chat, "c");
    let c = event(&w, Some(chat), c);
    store.begin_write().unwrap();
    let page = store.begin_page().unwrap();
    assert!(store.ingest_sealed(&c, None).unwrap());
    store.end_page(page).unwrap();
    assert!(!store.in_autocommit(), "the outer write is still open");
    store.end_write(false).unwrap();
    assert!(!store.has_event(c.event_id).unwrap(), "rolled back with the outer write");
}

/// Ingest every event of `w` this store doesn't hold yet.
fn sync(store: &mut EventStore, w: &SignedWorld) {
    for e in w.cfg.iter().chain(w.chats.values().flatten()) {
        if !store.has_event(e.event_id).unwrap() {
            store.ingest(e).unwrap();
        }
    }
}

/// The roster for a page of one new chat message, through the cache and
/// folded afresh, compared field by field (twice: built, then reused).
fn check(store: &EventStore, w: &mut SignedWorld, chat: Uuid, step: &str) {
    let ws = w.wid;
    let probe_id = say(w, chat, step);
    let probe = event(w, Some(chat), probe_id);
    let pin = store.workspace_pin(ws).unwrap();
    let fresh = roster_with_batch(store.trust_envelopes(ws).unwrap(), &[&probe], pin.as_ref()).canonical();
    for pass in ["built", "reused"] {
        let roster = rosters_for_batch(store, &[&probe]).unwrap().remove(&ws).expect("a roster for the workspace");
        // Asked of first, as a judge asks: the key index's lazy caches,
        // shared with the cached roster, fill, and the roster still equals
        // a fresh fold.
        crate::envelope_verifier::verdict_for(&roster, &probe);
        roster.warm_key_index();
        let got = roster.canonical();
        assert_eq!(got, fresh, "{step} ({pass})");
        assert_eq!(store.trust_roster(ws, pin.as_ref()).unwrap().canonical(), fresh, "{step} ({pass}, trust_roster)");
    }
    let cached = store.rosters.lock().unwrap_or_else(|e| e.into_inner());
    let (sig, cached_pin, _) = cached.get(&ws).expect("kept after a read of committed rows");
    assert_eq!(*sig, store.trust_sig(ws).unwrap(), "{step}: keyed on the current rows");
    assert_eq!(cached_pin.as_ref(), pin.as_ref(), "{step}: keyed on the pin");
}

/// The cached roster equals a fresh fold of the same rows after every step:
/// trust events, config-log events, chat events, a lamport witness, an
/// equivocating copy, and a founder pin recorded later.
#[test]
fn the_cached_trust_roster_matches_a_fresh_fold_after_every_ingest() {
    let mut w = SignedWorld::genesis(&["owner", "con", "vic"], None);
    let ws = w.wid;
    let mut store = EventStore::open_in_memory().unwrap();
    // Nothing stored yet.
    let chat = w.chat("owner", "c");
    check(&store, &mut w, chat, "empty");

    sync(&mut store, &w);
    check(&store, &mut w, chat, "genesis");
    let before = store.trust_roster(ws, None).unwrap().canonical();

    // A member admitted (membership, account key, certificate, recovery).
    w.admit("owner", "con", WorkspaceRole::Contributor);
    sync(&mut store, &w);
    check(&store, &mut w, chat, "con admitted");
    assert_ne!(store.trust_roster(ws, None).unwrap().canonical(), before, "the admission reaches the cached roster");

    // Chat messages only: the trust rows are unchanged.
    let sig = store.trust_sig(ws).unwrap();
    sync(&mut store, &w);
    assert_eq!(store.trust_sig(ws).unwrap(), sig, "chat events are not trust rows");
    check(&store, &mut w, chat, "chat messages");

    // A config-log event that isn't a trust kind.
    w.push_bare("owner", SessionEvent::WorkspaceRuntimeRemoved { runtime_id: "r".into() });
    sync(&mut store, &w);
    check(&store, &mut w, chat, "config event");

    // A second member.
    w.admit("owner", "vic", WorkspaceRole::Contributor);
    sync(&mut store, &w);
    check(&store, &mut w, chat, "vic admitted");

    // A refused config event kept as a lamport witness.
    let sig = store.trust_sig(ws).unwrap();
    let mut x = w.clone();
    let refused = x.push_bare("vic", SessionEvent::WorkspaceRuntimeRemoved { runtime_id: "x".into() });
    store.note_lamport_witness(&event(&x, None, refused)).unwrap();
    assert_ne!(store.trust_sig(ws).unwrap(), sig, "a config-log witness is folded into the roster");
    check(&store, &mut w, chat, "lamport witness");

    // Another copy of a stored config event under its id.
    let mut copy = w.cfg.last().cloned().unwrap();
    copy.payload = SessionEvent::WorkspaceRuntimeRemoved { runtime_id: "equivocated".into() };
    copy.clear_raw();
    ligus_core::crypto::sign_envelope(&mut copy, w.people["owner"].device_id, &w.people["owner"].device);
    let sig = store.trust_sig(ws).unwrap();
    assert!(!store.ingest(&copy).unwrap());
    assert_ne!(store.trust_sig(ws).unwrap(), sig, "an equivocating copy is folded into the roster");
    check(&store, &mut w, chat, "equivocating copy");

    // A founder pin recorded after the roster was cached.
    let fk = FounderPin::fingerprint_hex(&w.people["owner"].account.public_key_bytes());
    store.set_workspace_pin(ws, &w.people["owner"].account_id.to_string(), &fk).unwrap();
    check(&store, &mut w, chat, "founder pin");

    // Removed.
    let vic = w.member_of("vic", WorkspaceRole::Contributor);
    w.push("owner", SessionEvent::MemberRemoved { member_id: vic.id, watermark: Vec::new() });
    sync(&mut store, &w);
    check(&store, &mut w, chat, "vic removed");
}

/// A roster built inside a transaction is never kept: its rows can still
/// roll back.
#[test]
fn a_roster_built_inside_a_write_is_not_kept() {
    let w = SignedWorld::genesis(&["owner"], None);
    let mut store = EventStore::open_in_memory().unwrap();
    sync(&mut store, &w);
    store.begin_write().unwrap();
    store.trust_roster(w.wid, None).unwrap();
    assert!(store.rosters.lock().unwrap_or_else(|e| e.into_inner()).is_empty());
    store.end_write(false).unwrap();
    store.trust_roster(w.wid, None).unwrap();
    assert_eq!(store.rosters.lock().unwrap_or_else(|e| e.into_inner()).len(), 1);
}

/// A panic inside a page rolls it back before unwinding: the connection
/// leaves the transaction (and the file's write lock) and the page's writes
/// are gone; a later page commits as usual.
#[test]
fn a_panic_inside_a_page_rolls_it_back() {
    let mut w = SignedWorld::genesis(&["owner"], None);
    let chat = w.chat("owner", "c");
    let mut store = EventStore::open_in_memory().unwrap();
    sync(&mut store, &w);
    let a = say(&mut w, chat, "a");
    let a = event(&w, Some(chat), a);

    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        store
            .with_page(|store| {
                assert!(store.ingest_sealed(&a, None).unwrap());
                panic!("judge failed");
            })
            .map(|_: ((), _)| ())
    }));
    assert!(panicked.is_err());
    assert!(store.in_autocommit(), "out of the page's transaction");
    assert!(!store.has_event(a.event_id).unwrap(), "the page rolled back");

    // Nested in a write this connection holds: only the page's savepoint.
    let b = say(&mut w, chat, "b");
    let b = event(&w, Some(chat), b);
    store.begin_write().unwrap();
    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        store
            .with_page(|store| {
                assert!(store.ingest_sealed(&a, None).unwrap());
                panic!("judge failed");
            })
            .map(|_: ((), _)| ())
    }));
    assert!(panicked.is_err());
    assert!(!store.in_autocommit(), "the outer write is still open");
    assert!(!store.has_event(a.event_id).unwrap(), "the page's savepoint rolled back");
    assert!(store.ingest_sealed(&b, None).unwrap());
    store.end_write(true).unwrap();
    assert!(store.has_event(b.event_id).unwrap());

    let (stored, ended) = store.with_page(|store| store.ingest_sealed(&a, None).unwrap()).unwrap();
    assert!(stored);
    ended.unwrap();
    assert!(store.in_autocommit());
    assert!(store.has_event(a.event_id).unwrap());
}

/// Every trust kind names a real event kind (one this build decodes, not
/// the catch-all), and the trust rows the store reads are exactly the
/// config log and the events [`crate::envelope_verifier::is_trust_kind`]
/// picks: one list feeds both.
#[test]
fn the_trust_rows_are_the_config_log_and_the_trust_kinds() {
    for k in crate::envelope_verifier::TRUST_KINDS {
        let decoded = serde_json::from_value::<SessionEvent>(serde_json::json!({ "kind": k }));
        if let Ok(e) = decoded {
            assert_eq!(e.kind_str(), *k, "{k} decodes as itself");
        }
        // (An error means a known kind missing its fields: fine.)
        assert!(super::trust_rows_where().contains(&format!("'{k}'")), "{k} is in the stored trust rows");
    }
    let mut w = SignedWorld::genesis(&["owner", "con"], None);
    let chat = w.chat("owner", "c");
    w.admit("owner", "con", WorkspaceRole::Contributor);
    say(&mut w, chat, "hello");
    let mut store = EventStore::open_in_memory().unwrap();
    sync(&mut store, &w);
    let cfg = ligus_core::workspace_config_session_id(w.wid);
    let got: std::collections::BTreeSet<Uuid> = store.trust_envelopes(w.wid).unwrap().iter().map(|e| e.event_id).collect();
    let want: std::collections::BTreeSet<Uuid> = w
        .cfg
        .iter()
        .chain(w.chats.values().flatten())
        .filter(|e| e.session_id == cfg || crate::envelope_verifier::is_trust_kind(&e.payload))
        .map(|e| e.event_id)
        .collect();
    assert_eq!(got, want);
    assert!(w.chats[&chat].iter().any(|e| !crate::envelope_verifier::is_trust_kind(&e.payload)), "a chat-only event is left out");
}
