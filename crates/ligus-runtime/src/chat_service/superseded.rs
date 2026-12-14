//! A turn running here whose reply the fold has fenced (`superseded`):
//! another device's claim won the turn, found out only after a sync (a
//! relay outage, a "Run here this time" racing its host). Its answer would
//! never be shown, so it is stopped instead of running on.

use uuid::Uuid;

use super::ChatService;
use crate::turn_engine::TurnStops;

impl ChatService {
    /// Stop each turn running here whose reply is now superseded by another
    /// device's answer or claim. Returns the `(chat, reply)` of each one
    /// stopped.
    pub fn stop_superseded_turns(&self, stops: &TurnStops) -> Vec<(Uuid, Uuid)> {
        let mut out = Vec::new();
        for (chat, message) in stops.running_replies() {
            let Ok(Some(ws)) = self.workspace_of(chat) else { continue };
            let Ok(Some(session)) = self.load_in(ws, chat) else { continue };
            let Some(m) = session.messages.iter().find(|m| m.id == message) else { continue };
            if !m.superseded || m.origin_device_id != Some(self.device_id()) {
                continue;
            }
            tracing::info!(target: "turn", %chat, %message, "stopping a turn another device answers");
            if stops.stop(chat, Some(message)) > 0 {
                out.push((chat, message));
            }
        }
        out
    }

    /// Tests only: this device's claim of `trigger_id`, drafted now (at the
    /// log head it holds) and delivered later, that sorts first among claims
    /// made at the same point (the lowest event id): a device racing the
    /// holder across a relay outage. Store it with [`Self::ingest_drafted`].
    #[cfg(any(test, feature = "test-presence"))]
    pub fn draft_racing_claim(
        &mut self,
        session_id: Uuid,
        workspace_id: Uuid,
        trigger_id: Uuid,
    ) -> super::Result<ligus_core::SessionEventEnvelope> {
        let claim =
            ligus_core::SessionEvent::TurnClaimed { trigger_id, device_id: self.device_id, epoch: 1, supersedes: None, repo_id: None };
        let mut env = self.draft_signed(session_id, workspace_id, claim)?;
        env.event_id = Uuid::from_u128(1);
        ligus_core::crypto::sign_envelope(&mut env, self.device_id, &self.keypair);
        Ok(env)
    }

    /// Tests only: store an envelope drafted earlier as if a peer sent it
    /// (the next sync pushes it).
    #[cfg(any(test, feature = "test-presence"))]
    pub fn ingest_drafted(&mut self, env: &ligus_core::SessionEventEnvelope) -> super::Result<bool> {
        Ok(self.store.ingest(env)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ligus_core::{SessionEvent, SigningKeypair};

    /// This device claimed and began its reply, then a sync brought another
    /// device's claim that sorts first: the turn running here is stopped; a
    /// turn whose reply still commits runs on.
    #[test]
    fn a_turn_whose_reply_was_fenced_after_sync_is_stopped() {
        let store = crate::event_store::EventStore::open_in_memory().unwrap();
        let author = ligus_core::ActorIdentity::new("ada", "ada", ligus_core::ActorKind::Human);
        let mut svc = ChatService::new(store, SigningKeypair::generate().unwrap(), SigningKeypair::generate().unwrap(), author);
        let wid = Uuid::new_v4();
        let chat = svc.create_chat("A", wid, "anthropic").unwrap().id;
        let trigger = svc.post_user_message(chat, wid, "go").unwrap().id;
        let other = svc.post_user_message(chat, wid, "and this").unwrap().id;
        // Device B claims at the same time; its claim sorts first.
        let (device_b, key_b) = (Uuid::new_v4(), SigningKeypair::generate().unwrap());
        let mut claim = svc
            .draft_signed(
                chat,
                wid,
                SessionEvent::TurnClaimed { trigger_id: trigger, device_id: device_b, epoch: 0, supersedes: None, repo_id: None },
            )
            .unwrap();
        claim.event_id = Uuid::from_u128(1);
        ligus_core::crypto::sign_envelope(&mut claim, device_b, &key_b);
        fn live(_: Uuid) -> bool {
            true
        }
        assert_eq!(svc.dispatch_turn(chat, wid, trigger, None, crate::DispatchCtx::plain(&live)).unwrap(), ligus_core::dispatch::Step::Run);
        let stops = TurnStops::new();
        let ours = svc.begin_assistant_message(chat, wid, "ligus", "rt", None, Some(trigger)).unwrap();
        let fine = svc.begin_assistant_message(chat, wid, "ligus", "rt", None, Some(other)).unwrap();
        let (g1, g2) = (stops.register(chat), stops.register(chat));
        g1.signal().bind_message(ours);
        g2.signal().bind_message(fine);
        assert!(svc.stop_superseded_turns(&stops).is_empty(), "nothing fenced yet");

        // The sync brings B's claim in.
        assert!(svc.store.ingest(&claim).unwrap());
        let s = svc.load(chat).unwrap().unwrap();
        let m = s.messages.iter().find(|m| m.id == ours).unwrap();
        assert!(m.superseded, "the fold fenced our reply");
        assert_eq!(ligus_core::dispatch::answered_instead(&s, m), Some(device_b));

        assert_eq!(svc.stop_superseded_turns(&stops), [(chat, ours)]);
        assert!(g1.signal().is_stopped());
        assert!(!g2.signal().is_stopped(), "its reply still commits");
    }
}
