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
    for (i, &(kind, who, arg)) in ops.iter().enumerate() {
        let by = PEOPLE[who as usize % PEOPLE.len()];
        let pick = |v: &[Uuid]| (!v.is_empty()).then(|| v[arg as usize % v.len()]);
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

proptest! {
    #[test]
    fn extended_fold_equals_the_whole_fold(
        ops in prop::collection::vec((0u8..10, 0u8..4, any::<u8>()), 1..60),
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
