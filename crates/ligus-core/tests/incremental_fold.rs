//! A chat fold extended with newly arrived events equals the fold of the
//! whole log (`ChatFold` against `project_authorized`), whatever order and
//! batches the events arrive in: messages, streamed chunks, completions,
//! removals, proposals and votes, concurrent writers, and a member removed
//! (with a watermark) or demoted between them.

use std::collections::BTreeSet;

use ligus_core::testkit::{ChatWriter, SignedWorld};
use ligus_core::{
    project_authorized, ActionProposal, CfgFrontier, ChatFold, ChatMessage, ChatSession, MessageRole, ProposalApproval, SessionEvent,
    SessionEventEnvelope, WorkspaceAuthz, WorkspaceRole,
};
use proptest::prelude::*;
use uuid::Uuid;

const PEOPLE: [&str; 4] = ["owner", "ana", "bo", "cy"];

fn world() -> (SignedWorld, ChatWriter, Vec<SessionEventEnvelope>) {
    let mut w = SignedWorld::genesis(&PEOPLE, None);
    w.admit("owner", "ana", WorkspaceRole::Contributor);
    w.admit("owner", "bo", WorkspaceRole::Contributor);
    w.admit("owner", "cy", WorkspaceRole::Admin);
    let chat = w.chat("owner", "c");
    let log = w.chats[&chat].clone();
    let wr = ChatWriter::new(&w, chat);
    (w, wr, log)
}

/// A chat written by `ops` (kind, who, arg), with config changes between.
fn written(ops: &[(u8, u8, u8)]) -> (SignedWorld, Vec<SessionEventEnvelope>) {
    let (mut w, mut wr, mut log) = world();
    let mut messages: Vec<Uuid> = Vec::new();
    let mut proposals: Vec<Uuid> = Vec::new();
    let mut keys: Vec<CfgFrontier> = log.iter().map(|e| CfgFrontier { lamport: e.lamport, event_id: e.event_id }).collect();
    let (mut removed, mut demoted) = (false, false);
    // Ids a held event named as its chain link or head before they exist.
    let mut forward: Vec<Uuid> = Vec::new();
    for (i, &(kind, who, arg)) in ops.iter().enumerate() {
        let by = PEOPLE[who as usize % PEOPLE.len()];
        let pick = |v: &[Uuid]| (!v.is_empty()).then(|| v[arg as usize % v.len()]);
        let title = SessionEvent::SessionTitleChanged { title: format!("t{i}") };
        let forged: Option<SessionEventEnvelope> = match kind % 15 {
            10 => {
                // A chain link naming an id that only arrives later, sorting
                // after this event.
                let x = Uuid::new_v4();
                forward.push(x);
                let head = wr.head;
                Some(wr.draft_edited(&w, by, title.clone(), head, |e| {
                    if let Some(s) = e.actor_stamp.as_mut() {
                        s.prev = Some(x);
                    }
                }))
            }
            11 => Some(match forward.pop() {
                // The id named earlier, at the newest head.
                Some(x) => {
                    let head = wr.head;
                    wr.draft_edited(&w, by, title.clone(), head, |e| e.event_id = x)
                }
                // A head past what is held, naming an id that arrives later
                // at another lamport.
                None => {
                    let y = Uuid::new_v4();
                    forward.push(y);
                    let lamport = wr.head.map_or(0, |h| h.lamport) + 1 + arg as u64 % 3;
                    wr.draft_after(&w, by, title.clone(), Some(CfgFrontier { lamport, event_id: y }))
                }
            }),
            12 => {
                // A lamport witness: of an event this device refused (held
                // as its witness only), or of one it holds.
                let e = wr.draft(&w, by, title.clone());
                let of = if arg % 2 == 0 { &e } else { &log[arg as usize % log.len()] };
                log.push(ligus_core::lamport::inert_witness(of));
                None
            }
            13 => {
                // Another copy of a held id, stamped at the newest head:
                // signed by its own signer (an equivocation) or another.
                let orig = log[arg as usize % log.len()].clone();
                let own = PEOPLE.iter().copied().find(|p| Some(w.people[*p].device_id) == orig.signer_device_id);
                let signer = if arg % 2 == 0 { own.unwrap_or(by) } else { by };
                let head = wr.head;
                (!ligus_core::lamport::is_witness(&orig)).then(|| wr.draft_edited(&w, signer, title.clone(), head, |e| e.event_id = orig.event_id))
            }
            14 => {
                // What the fold reads of the whole log in advance.
                let payload = match arg % 3 {
                    0 => Some(SessionEvent::WorkspaceRulesSet { version: 3, presence: None }),
                    1 => Some(SessionEvent::AccountKeyRegistered {
                        account_id: w.people[by].account_id,
                        signing_public_key: w.people[by].account.public_key_bytes().to_vec(),
                    }),
                    _ => project_authorized(&log, None, None, WorkspaceAuthz::Unchecked).map(|s| SessionEvent::SessionSnapshot { session: Box::new(s) }),
                };
                payload.map(|p| wr.draft(&w, by, p))
            }
            _ => None,
        };
        if let Some(e) = forged {
            keys.push(CfgFrontier { lamport: e.lamport, event_id: e.event_id });
            log.push(e);
            continue;
        }
        if kind % 15 >= 10 {
            continue;
        }
        let payload = match kind % 10 {
            1 => pick(&messages).map(|id| SessionEvent::MessageChunkReceived { message_id: id, chunk: format!("c{i} ") }),
            2 => pick(&messages).map(|id| SessionEvent::MessageCompleted { message_id: id, body: format!("done {i}"), outcome: None }),
            3 => Some(SessionEvent::SessionTitleChanged { title: format!("t{i}") }),
            4 => {
                let p = ActionProposal::file_diff(format!("p{i}"), by, "diff --git a/f b/f\n+1\n".into(), vec!["f".into()]);
                proposals.push(p.id);
                Some(SessionEvent::ProposalUpserted { proposal: p })
            }
            5 => pick(&proposals).map(|pid| SessionEvent::ProposalVoteCast {
                proposal_id: pid,
                approval: ProposalApproval {
                    actor_id: by.into(),
                    role: WorkspaceRole::Admin,
                    approved: arg % 2 == 0,
                    created_at: ligus_core::time_util::Timestamp::epoch(),
                    diff_digest: None,
                },
            }),
            6 => pick(&messages).map(|id| SessionEvent::MessageRemoved { message_id: id }),
            7 if !keys.is_empty() => {
                // A writer that hadn't seen the newest events: an older head.
                let head = keys[keys.len() - 1 - (arg as usize % keys.len().min(4))];
                let m = ChatMessage::new(MessageRole::User, by, format!("late {i}"));
                messages.push(m.id);
                let e = wr.draft_after(&w, by, SessionEvent::MessageAppended { message: m }, Some(head));
                keys.push(CfgFrontier { lamport: e.lamport, event_id: e.event_id });
                log.push(e);
                None
            }
            8 if !removed => {
                // bo is removed, with a watermark of what the owner held of
                // bo's chain; bo's later writes keep an older frontier.
                removed = true;
                let bo = w.people["bo"].device_id;
                let signers: BTreeSet<Uuid> = [bo].into();
                let mut wm = ligus_core::watermark::heads_of(&w.cfg, ligus_core::workspace_config_session_id(w.wid), &signers);
                let held = &log[..log.len() - (arg as usize % 3).min(log.len() - 1)];
                wm.extend(ligus_core::watermark::heads_of(held, wr.chat, &signers));
                w.push("owner", SessionEvent::MemberRemoved { member_id: "bo".into(), watermark: wm });
                if arg % 2 == 0 {
                    wr.follow(&w);
                }
                None
            }
            9 if !demoted => {
                demoted = true;
                let change = ligus_core::MemberRoleChange { member_id: "cy".into(), old_role: WorkspaceRole::Admin, new_role: WorkspaceRole::Contributor };
                w.push("owner", SessionEvent::MemberRoleChanged { change, watermark: Vec::new() });
                wr.follow(&w);
                None
            }
            _ => {
                let m = ChatMessage::new(MessageRole::User, by, format!("m{i}"));
                messages.push(m.id);
                Some(SessionEvent::MessageAppended { message: m })
            }
        };
        if let Some(p) = payload {
            let e = wr.draft(&w, by, p);
            keys.push(CfgFrontier { lamport: e.lamport, event_id: e.event_id });
            log.push(e);
        }
    }
    // The ids named but not written yet arrive last.
    for x in forward {
        let head = wr.head;
        log.push(wr.draft_edited(&w, "ana", SessionEvent::SessionTitleChanged { title: "named".into() }, head, |e| e.event_id = x));
    }
    (w, log)
}

fn json(s: Option<&ChatSession>) -> serde_json::Value {
    serde_json::to_value(s).unwrap()
}

/// Deliver `log` in `order`, in batches of `sizes`, to a `ChatFold`
/// (folded again from scratch whenever it can't extend), and check it
/// against the whole fold after every batch. Returns how many batches
/// extended the kept fold.
fn check(log: &[SessionEventEnvelope], order: &[usize], sizes: &[usize], ws: WorkspaceAuthz<'_>) -> usize {
    let mut held: Vec<SessionEventEnvelope> = Vec::new();
    let mut fold: Option<ChatFold> = None;
    let mut extended = 0;
    let mut next = 0;
    let mut sizes = sizes.iter().cycle();
    while next < order.len() {
        let n = (*sizes.next().unwrap()).clamp(1, order.len() - next);
        let batch: Vec<SessionEventEnvelope> = order[next..next + n].iter().map(|&i| log[i].clone()).collect();
        next += n;
        held.extend(batch.iter().cloned());
        let whole = project_authorized(&held, None, None, ws);
        let ok = fold.as_mut().is_some_and(|f| f.extend(&batch, ws));
        if ok {
            extended += 1;
        } else {
            fold = Some(ChatFold::new(&held, None, None, ws));
        }
        let got = fold.as_ref().and_then(|f| f.session());
        assert_eq!(json(got.as_deref()), json(whole.as_ref()), "after {next} of {} events (extended: {ok})", order.len());
        // The fold state no reader serializes too (authorization facts,
        // attachments, transcript order, each message's signer and post
        // position): what later writes are judged with.
        assert!(got.as_deref() == whole.as_ref(), "fold state differs after {next} of {} events (extended: {ok})", order.len());
    }
    extended
}

fn shuffled(n: usize, seed: u64) -> Vec<usize> {
    let mut v: Vec<usize> = (0..n).collect();
    if seed == 0 {
        return v;
    }
    let mut x = seed;
    for i in (1..n).rev() {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        v.swap(i, (x % (i as u64 + 1)) as usize);
    }
    v
}

#[test]
fn appended_messages_extend_the_kept_fold() {
    let ops: Vec<(u8, u8, u8)> = (0..60).map(|i| ((i % 4) as u8, (i % 3) as u8, i as u8)).collect();
    let (w, log) = written(&ops);
    let t = w.timeline();
    let order: Vec<usize> = (0..log.len()).collect();
    let batches = check(&log, &order, &[1], WorkspaceAuthz::Timeline(&t));
    assert!(batches >= log.len() - 2, "only {batches} of {} single-event batches extended the fold", log.len());
}

#[test]
fn an_event_sorting_before_the_kept_head_folds_the_log_again() {
    let (w, mut wr, mut log) = world();
    for i in 0..5 {
        let m = ChatMessage::new(MessageRole::User, "ana", format!("m{i}"));
        log.push(wr.draft(&w, "ana", SessionEvent::MessageAppended { message: m }));
    }
    let t = w.timeline();
    let ws = WorkspaceAuthz::Timeline(&t);
    let mut fold = ChatFold::new(&log, None, None, ws);
    assert!(fold.is_resumable());
    let seed_key = CfgFrontier { lamport: log[0].lamport, event_id: log[0].event_id };
    let late = wr.draft_after(&w, "bo", SessionEvent::SessionTitleChanged { title: "late".into() }, Some(seed_key));
    assert!(!fold.extend(std::slice::from_ref(&late), ws), "an event sorting before the kept head can't extend it");
    log.push(late);
    assert_eq!(json(ChatFold::new(&log, None, None, ws).session().as_deref()), json(project_authorized(&log, None, None, ws).as_ref()));
}

/// A short chat by ana, its fold kept, and the authorization it was folded
/// against.
fn kept() -> (SignedWorld, ChatWriter, Vec<SessionEventEnvelope>) {
    let (w, mut wr, mut log) = world();
    for i in 0..5 {
        let m = ChatMessage::new(MessageRole::User, "ana", format!("m{i}"));
        log.push(wr.draft(&w, "ana", SessionEvent::MessageAppended { message: m }));
    }
    (w, wr, log)
}

/// Whether `new` extends the kept fold of `log`; either way the result
/// equals the whole fold.
fn extends(w: &SignedWorld, log: &[SessionEventEnvelope], new: &[SessionEventEnvelope]) -> bool {
    let t = w.timeline();
    let ws = WorkspaceAuthz::Timeline(&t);
    let mut fold = ChatFold::new(log, None, None, ws);
    assert!(fold.is_resumable());
    let ok = fold.extend(new, ws);
    let all: Vec<SessionEventEnvelope> = log.iter().chain(new).cloned().collect();
    let fold = if ok { fold } else { ChatFold::new(&all, None, None, ws) };
    assert!(fold.session().as_deref() == project_authorized(&all, None, None, ws).as_ref());
    ok
}

fn title(t: &str) -> SessionEvent {
    SessionEvent::SessionTitleChanged { title: t.into() }
}

#[test]
fn an_id_a_held_event_named_before_it_arrived_folds_the_log_again() {
    // C names X as its chain link while X isn't held: plausible. X then
    // arrives at a higher lamport, so C no longer is.
    let (w, mut wr, mut log) = kept();
    let x = Uuid::new_v4();
    let head = wr.head;
    log.push(wr.draft_edited(&w, "bo", title("c"), head, |e| {
        if let Some(s) = e.actor_stamp.as_mut() {
            s.prev = Some(x);
        }
    }));
    let head = wr.head;
    let named = wr.draft_edited(&w, "ana", title("x"), head, |e| e.event_id = x);
    assert!(named.canonical_key() > log.iter().map(|e| e.canonical_key()).max().unwrap());
    assert!(!extends(&w, &log, &[named]));
    // The same event under an id nobody named extends it.
    let (w, mut wr, log) = kept();
    let plain = wr.draft(&w, "ana", title("x"));
    assert!(extends(&w, &log, &[plain]));
}

#[test]
fn a_witness_or_another_copy_folds_the_log_again() {
    let (w, mut wr, log) = kept();
    let refused = wr.draft(&w, "ana", title("w"));
    assert!(!extends(&w, &log, &[ligus_core::lamport::inert_witness(&refused)]), "a lamport witness");

    let (w, mut wr, log) = kept();
    let held = log.last().unwrap().event_id;
    let head = wr.head;
    let copy = wr.draft_edited(&w, "ana", title("copy"), head, |e| e.event_id = held);
    assert!(!extends(&w, &log, &[copy]), "another copy of a held id");

    // The newest held event, which nothing held names, copied by bo
    // after a new event (its head and chain link both allow it).
    let (w, mut wr, log) = kept();
    let held = log.last().unwrap().event_id;
    let n = wr.draft(&w, "ana", title("n"));
    let head = wr.head;
    let copy = wr.draft_edited(&w, "bo", title("copy"), head, |e| e.event_id = held);
    assert!(!extends(&w, &log, &[n, copy]), "another copy of the newest held id");

    let (w, mut wr, log) = kept();
    let a = wr.draft(&w, "ana", title("a"));
    let n = wr.draft(&w, "ana", title("n"));
    let head = wr.head;
    let b = wr.draft_edited(&w, "bo", title("b"), head, |e| e.event_id = a.event_id);
    assert!(!extends(&w, &log, &[a, n, b]), "two copies of one new id");
}

#[test]
fn what_the_fold_reads_in_advance_folds_the_log_again() {
    let (w0, _, _) = kept();
    let ana = &w0.people["ana"];
    let payloads = [
        SessionEvent::WorkspaceRulesSet { version: 3, presence: None },
        SessionEvent::AccountKeyRegistered { account_id: ana.account_id, signing_public_key: ana.account.public_key_bytes().to_vec() },
    ];
    for p in payloads {
        let (w, mut wr, log) = kept();
        let e = wr.draft(&w, "owner", p);
        assert!(!extends(&w, &log, &[e]));
    }
    let (w, mut wr, log) = kept();
    let t = w.timeline();
    let s = project_authorized(&log, None, None, WorkspaceAuthz::Timeline(&t)).unwrap();
    let e = wr.draft(&w, "owner", SessionEvent::SessionSnapshot { session: Box::new(s) });
    assert!(!extends(&w, &log, &[e]), "a late snapshot");
}

#[test]
fn another_logs_event_or_an_implausible_one_folds_the_log_again() {
    let (mut w, mut wr, log) = kept();
    let other = w.chat("owner", "d");
    let mut wr2 = ChatWriter::new(&w, other);
    // Naming this log's head, so only its log tells it apart.
    let head = wr.head;
    let e = wr2.draft_after(&w, "ana", title("elsewhere"), head);
    let t = w.timeline();
    let ws = WorkspaceAuthz::Timeline(&t);
    let mut fold = ChatFold::new(&log, None, None, ws);
    assert!(!fold.extend(&[e], ws), "another log's event");

    // A head one past an id that isn't held: implausible.
    let lamport = wr.head.unwrap().lamport + 2;
    let e = wr.draft_after(&w, "ana", title("ahead"), Some(CfgFrontier { lamport, event_id: Uuid::new_v4() }));
    assert!(!extends(&w, &log, &[e]), "a head that isn't held");
}

#[test]
fn a_head_far_ahead_coming_within_reach_folds_the_log_again() {
    // E names a head too far past the newest event to wait for: denied.
    // Once the log has grown within reach of it, it is held instead.
    let (w, mut wr, mut log) = kept();
    let lamport = wr.head.unwrap().lamport + ligus_core::lamport::HEAD_SLACK + 3;
    let head = wr.head;
    log.push(wr.draft_after(&w, "bo", title("ahead"), Some(CfgFrontier { lamport, event_id: Uuid::new_v4() })));
    // Honest writers never name it.
    wr.head = head;
    let mut fold = None;
    let mut new = Vec::new();
    for i in 0..ligus_core::lamport::HEAD_SLACK + 4 {
        let e = wr.draft(&w, "ana", title(&format!("n{i}")));
        if fold.is_none() {
            // The first of the new events: the fold of everything before.
            fold = Some(ChatFold::new(&log, None, None, WorkspaceAuthz::Unchecked));
        }
        new.push(e);
    }
    let all: Vec<SessionEventEnvelope> = log.iter().chain(&new).cloned().collect();
    let whole = project_authorized(&all, None, None, WorkspaceAuthz::Unchecked);
    let before = project_authorized(&log, None, None, WorkspaceAuthz::Unchecked).unwrap();
    assert_ne!(whole.as_ref().unwrap().authz.held, before.authz.held, "the far head is waited for once within reach");
    let mut fold = fold.unwrap();
    assert!(!fold.extend(&new, WorkspaceAuthz::Unchecked));
    assert!(ChatFold::new(&all, None, None, WorkspaceAuthz::Unchecked).session().as_deref() == whole.as_ref());
}

proptest! {
    #[test]
    fn extended_fold_equals_the_whole_fold(
        ops in prop::collection::vec((0u8..15, 0u8..4, any::<u8>()), 1..60),
        seed in prop_oneof![Just(0u64), any::<u64>()],
        sizes in prop::collection::vec(1usize..6, 1..4),
    ) {
        let (w, log) = written(&ops);
        let order = shuffled(log.len(), seed);
        let t = w.timeline();
        check(&log, &order, &sizes, WorkspaceAuthz::Timeline(&t));
        check(&log, &order, &sizes, WorkspaceAuthz::NoConfigLog);
        check(&log, &order, &sizes, WorkspaceAuthz::Unchecked);
    }
}
