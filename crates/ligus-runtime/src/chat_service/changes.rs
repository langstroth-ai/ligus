//! Change subscription for [`ChatService`]: a broadcast of what changed.
//!
//! Every event this service appends is published to its [`ChangeFeed`] as a
//! [`ChatChange`] with [`ChangeOrigin::Local`]. A sync loop that ingests
//! through its own store connection publishes what it pulled into the same
//! feed ([`ChangeFeed::synced`]), so a client subscribes once and learns about
//! both, without diffing projections. Publishing never blocks or fails: with
//! no subscriber it is a no-op, and a subscriber that falls behind gets
//! `Lagged` and reloads.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;

use ligus_core::{EventScope, SessionEvent, SessionEventEnvelope};
use ligus_proto::{ChangeKind, WorkspaceChangedEvent};
use tokio::sync::broadcast;
use uuid::Uuid;

use super::ChatService;

/// How many changes a subscriber may fall behind before it lags.
pub const CHANGE_FEED_CAPACITY: usize = 1024;

/// Where a change came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChangeOrigin {
    /// Appended by this device.
    Local,
    /// Pulled from a relay or a peer.
    Synced,
}

/// One change to a session's log.
#[derive(Debug, Clone)]
pub struct ChatChange {
    pub session_id: Uuid,
    pub workspace_id: Uuid,
    pub origin: ChangeOrigin,
    /// The appended event (local changes). A synced change names only the
    /// session; reload it.
    pub event: Option<Arc<SessionEventEnvelope>>,
}

impl ChatChange {
    /// The event kind (`messageAppended`, `assistantChunk`, …), when known.
    pub fn kind(&self) -> Option<&'static str> {
        self.event.as_ref().map(|e| e.payload.kind_str())
    }
}

/// The broadcast a [`ChatService`] publishes to. Cheap to clone; clones
/// share subscribers.
#[derive(Debug, Clone)]
pub struct ChangeFeed(broadcast::Sender<ChatChange>);

impl Default for ChangeFeed {
    fn default() -> Self {
        Self(broadcast::channel(CHANGE_FEED_CAPACITY).0)
    }
}

impl ChangeFeed {
    pub fn subscribe(&self) -> broadcast::Receiver<ChatChange> {
        self.0.subscribe()
    }

    pub fn publish(&self, change: ChatChange) {
        if self.0.receiver_count() > 0 {
            let _ = self.0.send(change);
        }
    }

    /// An event this device appended.
    pub fn local(&self, env: &SessionEventEnvelope) {
        if self.0.receiver_count() > 0 {
            self.publish(ChatChange {
                session_id: env.session_id,
                workspace_id: env.workspace_id,
                origin: ChangeOrigin::Local,
                event: Some(Arc::new(env.clone())),
            });
        }
    }

    /// Session `session_id` of `workspace_id` gained synced events.
    pub fn synced(&self, session_id: Uuid, workspace_id: Uuid) {
        self.publish(ChatChange { session_id, workspace_id, origin: ChangeOrigin::Synced, event: None });
    }
}

/// The kinds of change an event is, by its kind (`messageAppended`, …) and,
/// for `flowRecorded`, its record's type (`humanAsk`, …). Every event maps to
/// at least one kind; one this build doesn't name is [`ChangeKind::Other`],
/// so a newer peer's event still makes views refetch.
pub fn change_kinds(kind: &str, flow: Option<&str>) -> &'static [ChangeKind] {
    use ChangeKind::*;
    match kind {
        "messageAppended" | "messageRemoved" | "messageReactionAdded" | "messageReactionRemoved" | "attachmentShared" | "attachmentDeleted" => &[Messages],
        "messageChunkReceived" | "messageCompleted" => &[Messages, Turns],
        "turnClaimed" | "turnDelegated" => &[Turns],
        "sessionSnapshot" => &[Messages, Turns, Asks, Proposals, Chats],
        "proposalUpserted" | "proposalVoteCast" | "proposalDismissed" | "proposalRefined" | "proposalSetOpened" | "proposalSetAlternativeAdded"
        | "scoutAssessmentPosted" | "proposalSetRoundAdvanced" | "proposalSetQuorumReached" | "proposalSetAlternativeStopped" | "proposalSetTuned"
        | "proposalSetPreflightRecorded" | "proposalSetDecided" | "proposalReverted" | "proposalMarkedStale" | "proposalApplied"
        | "proposalApplyRequested" | "proposalApplyFailed" | "proposalApplyWithdrawn" => &[Proposals],
        "proposalArchivePolicySet" => &[Proposals, Config],
        "sessionRuntimeChanged" | "sessionTitleChanged" | "sessionArchivedChanged" | "chatChannelChanged" | "chatLockdownRaised"
        | "chatLockdownCleared" | "chatRepoSet" | "chatBasePinned" | "chatBaseRepinned" | "channelCreated" | "channelRenamed" | "channelReordered"
        | "channelArchived" => &[Chats],
        "memberAdded" | "memberRemoved" | "memberRoleChanged" | "memberRetired" | "memberLeft" | "agentRosterUpdated" | "agentUpserted"
        | "agentRemoved" | "agentKeyCertified" | "accountKeyRegistered" | "accountKeyRotated" | "deviceCertificateAdded" | "deviceRevoked"
        | "deviceKeyAgreementPublished" | "deviceHybridKeyPublished" | "passkeyRegistered" | "passkeyRemoved" | "identityLinkPublished"
        | "identityLinkRemoved" | "profileUpdated" | "deviceLabelSet" | "joinApproved" | "admissionClosed" => &[Roster],
        "workspaceRuntimesUpdated" | "workspaceRuntimeUpserted" | "workspaceRuntimeRemoved" | "workspaceHostsUpdated" | "workspaceHostUpserted"
        | "workspaceHostRemoved" | "workspaceHostAliasSet" | "workspaceRepoAdded" | "workspaceRepoUpdated" | "workspaceRepoRemoved"
        | "workspaceRepoAliasesSet" | "workspaceRulesSet" | "workspaceSandboxSet" | "workspaceKeyRotated" | "postQuantumSealsRequired"
        | "attachmentPolicySet" | "attachmentHashBlocked" | "attachmentHashUnblocked" | "dearthModeChanged" | "coordinatorLeaseClaimed"
        | "coordinatorLeaseReleased" | "vaultSourcesUpdated" | "skillsUpdated" => &[Config],
        "workflowDefinitionsUpdated" | "workflowRunUpserted" => &[Runs],
        "flowRecorded" => match flow {
            Some("humanAsk" | "humanAnswered") => &[Asks],
            Some("memoryWritten" | "memoryRemoved" | "memoryProposed" | "memoryProposalDecided" | "taskState") => &[Memory],
            Some(
                "routeDecision" | "turnTagged" | "handoff" | "touch" | "progress" | "edgeWait" | "recruit" | "turnToolSummary"
                | "turnStopRequested",
            ) => &[Turns],
            Some("agentProfile") => &[Roster],
            Some("routeStop" | "mark" | "markCleared" | "zone" | "zoneRemoved" | "beacon" | "agentOutcomeSummary") => &[Config],
            _ => &[Other],
        },
        _ => &[Other],
    }
}

/// The scoped summary of a batch of stored events: which kinds changed and
/// which chats' own logs did. A workspace- or run-scoped event (the config
/// log, a workflow run) adds its kinds and no chat.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ScopedChange {
    pub kinds: BTreeSet<ChangeKind>,
    pub session_ids: BTreeSet<Uuid>,
}

impl ScopedChange {
    pub fn is_empty(&self) -> bool {
        self.kinds.is_empty()
    }

    /// One stored event, by its kind, flow record type and, for an event on
    /// a chat's own log (session scope), that chat.
    pub fn note(&mut self, kind: &str, flow: Option<&str>, chat: Option<Uuid>) {
        self.kinds.extend(change_kinds(kind, flow).iter().copied());
        self.session_ids.extend(chat);
    }

    /// One event envelope.
    pub fn note_envelope(&mut self, env: &SessionEventEnvelope) {
        let flow = match &env.payload {
            SessionEvent::FlowRecorded { record } => Some(record.type_str()),
            _ => None,
        };
        let chat = (env.scope == EventScope::Session).then_some(env.session_id);
        self.note(env.payload.kind_str(), flow, chat);
    }

    /// One change from a [`ChangeFeed`]. A synced change names only its
    /// session, so it counts as [`ChangeKind::Other`] in that chat.
    pub fn note_change(&mut self, change: &ChatChange) {
        match &change.event {
            Some(env) => self.note_envelope(env),
            None => {
                self.kinds.insert(ChangeKind::Other);
                self.session_ids.insert(change.session_id);
            }
        }
    }

    /// Anything may have changed (a subscriber fell behind).
    pub fn note_unknown(&mut self) {
        self.kinds.insert(ChangeKind::Other);
    }

    pub fn merge(&mut self, other: ScopedChange) {
        self.kinds.extend(other.kinds);
        self.session_ids.extend(other.session_ids);
    }

    /// The `workspace://changed` payload.
    pub fn to_event(&self, origin: ChangeOrigin) -> WorkspaceChangedEvent {
        WorkspaceChangedEvent {
            kinds: self.kinds.iter().copied().collect(),
            session_ids: self.session_ids.iter().map(Uuid::to_string).collect(),
            origin: match origin {
                ChangeOrigin::Local => "local",
                ChangeOrigin::Synced => "synced",
            }
            .to_string(),
        }
    }
}

/// Read `rx` until it closes, handing `emit` one [`ScopedChange`] per burst:
/// the first change after a quiet spell opens a `window`, and everything that
/// arrives inside it goes out together. A subscriber that falls behind
/// reports [`ChangeKind::Other`] (refetch everything) rather than guess.
pub async fn coalesce_changes(mut rx: broadcast::Receiver<ChatChange>, window: Duration, mut emit: impl FnMut(ScopedChange)) {
    loop {
        let mut batch = ScopedChange::default();
        match rx.recv().await {
            Ok(c) => batch.note_change(&c),
            Err(broadcast::error::RecvError::Lagged(_)) => batch.note_unknown(),
            Err(broadcast::error::RecvError::Closed) => return,
        }
        tokio::time::sleep(window).await;
        let mut closed = false;
        loop {
            match rx.try_recv() {
                Ok(c) => batch.note_change(&c),
                Err(broadcast::error::TryRecvError::Lagged(_)) => batch.note_unknown(),
                Err(broadcast::error::TryRecvError::Empty) => break,
                Err(broadcast::error::TryRecvError::Closed) => {
                    closed = true;
                    break;
                }
            }
        }
        emit(batch);
        if closed {
            return;
        }
    }
}

impl ChatService {
    /// Subscribe to this service's changes.
    pub fn subscribe(&self) -> broadcast::Receiver<ChatChange> {
        self.changes.subscribe()
    }

    /// The feed this service publishes to (hand it to a sync loop).
    pub fn change_feed(&self) -> ChangeFeed {
        self.changes.clone()
    }

    /// Publish to `feed` instead (several services, one subscription).
    pub fn set_change_feed(&mut self, feed: ChangeFeed) {
        self.changes = feed;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event_store::EventStore;
    use ligus_core::{ActorIdentity, ActorKind, SigningKeypair};

    fn service() -> ChatService {
        let kp = SigningKeypair::generate().unwrap();
        let account = SigningKeypair::generate().unwrap();
        let author = ActorIdentity::new("me".to_string(), "Me".to_string(), ActorKind::Human);
        ChatService::new(EventStore::open_in_memory().unwrap(), kp, account, author)
    }

    #[test]
    fn appends_are_published_to_subscribers() {
        let mut svc = service();
        let mut rx = svc.subscribe();
        let ws = Uuid::new_v4();
        let chat = svc.create_chat("hello", ws, "").unwrap();
        svc.post_user_message(chat.id, ws, "hi there").unwrap();
        let mut kinds = Vec::new();
        while let Ok(c) = rx.try_recv() {
            assert_eq!(c.origin, ChangeOrigin::Local);
            if c.session_id == chat.id {
                kinds.push(c.kind().unwrap());
            }
        }
        assert!(kinds.contains(&"messageAppended"), "{kinds:?}");
    }

    #[test]
    fn a_shared_feed_carries_synced_changes_and_no_subscriber_is_fine() {
        let mut svc = service();
        let ws = Uuid::new_v4();
        // No subscriber: appends still work.
        svc.create_chat("a", ws, "").unwrap();
        let feed = ChangeFeed::default();
        svc.set_change_feed(feed.clone());
        let mut rx = svc.subscribe();
        let sid = Uuid::new_v4();
        feed.synced(sid, ws);
        let c = rx.try_recv().unwrap();
        assert_eq!((c.session_id, c.workspace_id, c.origin, c.kind()), (sid, ws, ChangeOrigin::Synced, None));
    }

    /// `b` stores every event `a` holds after row `mark` as synced (each
    /// ingested, as a pull would), and returns `a`'s new mark.
    fn pull(a: &ChatService, b: &mut EventStore, mark: i64) -> i64 {
        let (last, envs) = a.store().envelopes_after_row(mark).unwrap();
        for env in &envs {
            b.ingest(env).unwrap();
        }
        last
    }

    #[test]
    fn an_ingested_message_names_messages_in_its_chat_only() {
        let mut a = service();
        let ws = Uuid::new_v4();
        let chat_a = a.create_chat("a", ws, "").unwrap().id;
        let chat_b = a.create_chat("b", ws, "").unwrap().id;
        a.post_user_message(chat_b, ws, "earlier").unwrap();
        let mut b = EventStore::open_in_memory().unwrap();
        let mark = pull(&a, &mut b, 0);

        let before = b.max_row_id().unwrap();
        a.post_user_message(chat_a, ws, "hello").unwrap();
        pull(&a, &mut b, mark);
        let change = b.changes_after_row(before).unwrap();
        assert_eq!(change.kinds.iter().copied().collect::<Vec<_>>(), vec![ChangeKind::Messages]);
        assert_eq!(change.session_ids.iter().copied().collect::<Vec<_>>(), vec![chat_a]);
        let ev = change.to_event(ChangeOrigin::Synced);
        assert_eq!(
            serde_json::to_value(&ev).unwrap(),
            serde_json::json!({ "kinds": ["messages"], "sessionIds": [chat_a.to_string()], "origin": "synced" })
        );
        // Nothing new: nothing changed.
        assert!(b.changes_after_row(b.max_row_id().unwrap()).unwrap().is_empty());
    }

    #[test]
    fn workspace_config_names_its_kinds_and_no_chat() {
        use ligus_core::flow::FlowRecord;
        let ws = Uuid::new_v4();
        let config = ligus_core::workspace_config_session_id(ws);
        let mut b = EventStore::open_in_memory().unwrap();
        let before = b.max_row_id().unwrap();
        for payload in [
            SessionEvent::WorkspaceRulesSet { version: 3, presence: None },
            SessionEvent::MemberRemoved { member_id: "someone".into(), watermark: vec![] },
            SessionEvent::FlowRecorded { record: FlowRecord::MarkCleared { mark_id: Uuid::new_v4() } },
        ] {
            let env = SessionEventEnvelope::new(config, ws, 0, payload);
            assert_eq!(env.scope, EventScope::Workspace);
            b.ingest_next(&env).unwrap();
        }
        let change = b.changes_after_row(before).unwrap();
        assert_eq!(change.kinds.iter().copied().collect::<Vec<_>>(), vec![ChangeKind::Roster, ChangeKind::Config]);
        assert!(change.session_ids.is_empty(), "{change:?}");
    }

    #[test]
    fn a_title_change_names_chats_in_its_chat() {
        let ws = Uuid::new_v4();
        let chat = Uuid::new_v4();
        let mut b = EventStore::open_in_memory().unwrap();
        let before = b.max_row_id().unwrap();
        b.ingest_next(&SessionEventEnvelope::new(chat, ws, 0, SessionEvent::SessionTitleChanged { title: "t".into() })).unwrap();
        let change = b.changes_after_row(before).unwrap();
        assert_eq!(change.kinds.iter().copied().collect::<Vec<_>>(), vec![ChangeKind::Chats]);
        assert_eq!(change.session_ids.iter().copied().collect::<Vec<_>>(), vec![chat]);
    }

    #[test]
    fn every_kind_is_classified_and_unknown_ones_are_other() {
        use ChangeKind::*;
        assert_eq!(change_kinds("flowRecorded", Some("humanAsk")), &[Asks]);
        assert_eq!(change_kinds("flowRecorded", Some("humanAnswered")), &[Asks]);
        assert_eq!(change_kinds("flowRecorded", Some("memoryWritten")), &[Memory]);
        assert_eq!(change_kinds("flowRecorded", Some("turnStopRequested")), &[Turns]);
        assert_eq!(change_kinds("flowRecorded", Some("somethingNewer")), &[Other]);
        assert_eq!(change_kinds("proposalVoteCast", None), &[Proposals]);
        assert_eq!(change_kinds("workflowRunUpserted", None), &[Runs]);
        assert_eq!(change_kinds("turnClaimed", None), &[Turns]);
        assert_eq!(change_kinds("aKindFromANewerPeer", None), &[Other]);
        assert_eq!(change_kinds("unknown", None), &[Other]);
    }

    /// A reply streamed here: begin, chunk flushes a couple of seconds apart,
    /// complete. Each burst of appends goes out as one change naming only
    /// the reply's chat, with messages and turn state.
    #[tokio::test]
    async fn a_streamed_reply_coalesces_into_one_change_per_burst() {
        let mut svc = service();
        let ws = Uuid::new_v4();
        let chat = svc.create_chat("hello", ws, "").unwrap().id;
        let user = svc.post_user_message(chat, ws, "hi").unwrap().id;
        let out = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = out.clone();
        let rx = svc.subscribe();
        let task = tokio::spawn(coalesce_changes(rx, Duration::from_millis(20), move |c| sink.lock().unwrap().push(c)));

        let gap = Duration::from_millis(120);
        let t0 = std::time::Instant::now();
        let reply = svc.begin_assistant_message(chat, ws, "Agent", "rt", None, Some(user)).unwrap();
        let mut appends = 1;
        tokio::time::sleep(gap).await;
        for i in 1..=5u32 {
            let before = svc.store().max_row_id().unwrap();
            svc.append_chunk_at(chat, ws, reply, "word ".repeat(40), t0 + super::super::CHUNK_EVERY * i).unwrap();
            appends += usize::from(svc.store().max_row_id().unwrap() > before);
            tokio::time::sleep(gap).await;
        }
        let before = svc.store().max_row_id().unwrap();
        svc.complete_assistant_message(chat, ws, reply, "word ".repeat(200)).unwrap();
        let tail = (svc.store().max_row_id().unwrap() - before) as usize;
        appends += tail;
        tokio::time::sleep(gap).await;
        drop(svc);
        task.await.unwrap();

        let out = out.lock().unwrap();
        // One change per burst: the begin, each chunk flush, the completion
        // (with whatever it writes alongside).
        assert_eq!(out.len(), 7, "{out:?}");
        assert!(appends >= out.len(), "{appends} appends, {} changes", out.len());
        for c in out.iter() {
            assert_eq!(c.session_ids.iter().copied().collect::<Vec<_>>(), vec![chat], "{c:?}");
            assert!(c.kinds.contains(&ChangeKind::Messages), "{c:?}");
            assert!(!c.kinds.contains(&ChangeKind::Other), "{c:?}");
        }
        eprintln!("streamed reply: {appends} appends -> {} scoped changes", out.len());
    }

    /// A reply streamed on another device and pulled here one burst per
    /// sync round: every round that stores rows is one `workspace://synced`
    /// (as before) and one scoped change, which names only the reply's chat
    /// and only messages and turn state, so no other view needs a refetch.
    #[test]
    fn a_reply_pulled_round_by_round_names_only_its_chat() {
        let mut a = service();
        let ws = Uuid::new_v4();
        let chat = a.create_chat("hello", ws, "").unwrap().id;
        let _other = a.create_chat("other", ws, "").unwrap().id;
        let user = a.post_user_message(chat, ws, "hi").unwrap().id;
        let mut b = EventStore::open_in_memory().unwrap();
        let mut mark = pull(&a, &mut b, 0);
        let t0 = std::time::Instant::now();
        let mut rounds = Vec::new();
        let mut round = |a: &ChatService, b: &mut EventStore, mark: &mut i64| {
            let before = b.max_row_id().unwrap();
            *mark = pull(a, b, *mark);
            let change = b.changes_after_row(before).unwrap();
            if !change.is_empty() {
                rounds.push(change);
            }
        };
        let reply = a.begin_assistant_message(chat, ws, "Agent", "rt", None, Some(user)).unwrap();
        round(&a, &mut b, &mut mark);
        for i in 1..=5u32 {
            a.append_chunk_at(chat, ws, reply, "word ".repeat(40), t0 + super::super::CHUNK_EVERY * i).unwrap();
            round(&a, &mut b, &mut mark);
        }
        a.complete_assistant_message(chat, ws, reply, "word ".repeat(200)).unwrap();
        round(&a, &mut b, &mut mark);
        assert_eq!(rounds.len(), 7, "{rounds:?}");
        for c in &rounds {
            assert_eq!(c.session_ids.iter().copied().collect::<Vec<_>>(), vec![chat], "{c:?}");
            assert!(c.kinds.iter().all(|k| matches!(k, ChangeKind::Messages | ChangeKind::Turns)), "{c:?}");
        }
    }

    #[tokio::test]
    async fn a_lagging_subscriber_reports_other() {
        let feed = ChangeFeed(broadcast::channel(2).0);
        let rx = feed.subscribe();
        let ws = Uuid::new_v4();
        for _ in 0..5 {
            feed.synced(Uuid::new_v4(), ws);
        }
        drop(feed);
        let mut out = Vec::new();
        coalesce_changes(rx, Duration::from_millis(1), |c| out.push(c)).await;
        assert!(out.iter().any(|c| c.kinds.contains(&ChangeKind::Other)), "{out:?}");
    }
}
