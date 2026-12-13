//! Stopping a turn that runs on another device or host: a Stop pressed here
//! signs a [`TurnStopRequest`] on the chat's log, and the device running the
//! turn honours it after a sync, through its own [`TurnStops`], when the
//! requester may stop that turn.

use ligus_core::flow::{FlowRecord, TurnStopRequest};
use ligus_core::{MessageRole, WorkspaceRole};
use uuid::Uuid;

use super::{ChatService, Result};
use crate::turn_engine::TurnStops;

impl ChatService {
    /// Sign a stop request for each turn in `chat` that streams from another
    /// device: the one whose reply is `message` when given, else those
    /// started by this device's person. Turns running here (`here`) are
    /// left to the local Stop. Returns how many requests were signed.
    pub fn request_remote_stops(&mut self, chat: Uuid, message: Option<Uuid>, here: &TurnStops) -> Result<usize> {
        let Some(ws) = self.workspace_of(chat)? else { return Ok(0) };
        if self.is_local_workspace(ws) {
            return Ok(0);
        }
        let Some(session) = self.load_in(ws, chat)? else { return Ok(0) };
        let running: Vec<Uuid> = here.running_replies().into_iter().filter(|(c, _)| *c == chat).map(|(_, m)| m).collect();
        let me_device = self.device_id();
        let links = self.device_links(ws).unwrap_or_default();
        let me = links.person(&self.author().id).to_string();
        let asked: Vec<&TurnStopRequest> = session.flow.stop_requests.iter().filter(|r| r.requester == self.author().id).collect();
        let mut records = Vec::new();
        for m in session.messages.iter().filter(|m| m.is_streaming && !m.superseded && m.role != MessageRole::User) {
            if message.is_some_and(|id| id != m.id) || running.contains(&m.id) || m.origin_device_id == Some(me_device) {
                continue;
            }
            if asked.iter().any(|r| r.message_id == m.id) {
                continue;
            }
            // A chat-wide Stop reaches only the turns this person started.
            if message.is_none() {
                let Some(trigger) = m.reply_to_message_id else { continue };
                let behind = self.people_behind(ws, chat, trigger, &links).ok().flatten().unwrap_or_default();
                if !behind.contains(&me) {
                    continue;
                }
            }
            records.push(TurnStopRequest {
                message_id: m.id,
                trigger_id: m.reply_to_message_id,
                agent_id: m.responder_id,
                requester: self.author().id.clone(),
                at_ms: ligus_core::flow::now_ms(),
            });
        }
        let n = records.len();
        for r in records {
            self.record_flow(chat, ws, FlowRecord::TurnStopRequested(r))?;
        }
        Ok(n)
    }

    /// Whether `req` may stop its turn: its requester is the person whose
    /// message started the turn, the responding agent's owner, or a
    /// workspace Admin (or Owner).
    pub fn may_stop_turn(&self, ws: Uuid, chat: Uuid, req: &TurnStopRequest) -> bool {
        let Ok(Some(session)) = self.load_in(ws, chat) else { return false };
        let Some(reply) = session.messages.iter().find(|m| m.id == req.message_id) else { return false };
        let links = self.device_links(ws).unwrap_or_default();
        let person = links.person(&req.requester).to_string();
        // The trigger comes from the reply itself, never from the request:
        // a requester could otherwise name a message of their own.
        if let Some(trigger) = reply.reply_to_message_id {
            if self.people_behind(ws, chat, trigger, &links).ok().flatten().is_some_and(|p| p.contains(&person)) {
                return true;
            }
        }
        if let Some(agent) = reply.responder_id.and_then(|a| session.workspace_agents.iter().find(|x| x.id == a)) {
            if links.person(&agent.owner_actor_id) == person {
                return true;
            }
        }
        let roster = self.workspace_roster(ws).ok();
        crate::agent_access::person_role(roster.as_ref(), &links, &person).is_some_and(|r| r.rank() >= WorkspaceRole::Admin.rank())
    }

    /// Stop each turn running here that a synced, allowed stop request
    /// names. Returns how many were stopped.
    pub fn honour_stop_requests(&self, stops: &TurnStops) -> usize {
        let mut n = 0;
        for (chat, message) in stops.running_replies() {
            let Ok(Some(ws)) = self.workspace_of(chat) else { continue };
            let Ok(Some(session)) = self.load_in(ws, chat) else { continue };
            let Some(req) = session.flow.stop_requests.iter().find(|r| r.message_id == message && self.may_stop_turn(ws, chat, r)) else {
                continue;
            };
            tracing::info!(target: "turn", %chat, %message, requester = %req.requester, "stopping a turn on a synced stop request");
            n += stops.stop(chat, Some(message));
        }
        n
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ligus_core::Timestamp;

    fn named(name: &str) -> ChatService {
        let store = crate::event_store::EventStore::open_in_memory().unwrap();
        let author = ligus_core::ActorIdentity::new(name, name, ligus_core::ActorKind::Human);
        let mut svc = ChatService::new(
            store,
            ligus_core::SigningKeypair::generate().unwrap(),
            ligus_core::SigningKeypair::generate().unwrap(),
            author,
        );
        svc.set_founding_rules(2);
        svc
    }

    fn deliver(from: &ChatService, to: &mut ChatService) {
        for sid in from.store.list_session_ids().unwrap() {
            for env in from.store.list(sid).unwrap() {
                to.store.ingest(&env).unwrap();
            }
        }
    }

    fn member(svc: &ChatService, index: u32) -> ligus_core::WorkspaceMember {
        ligus_core::WorkspaceMember {
            id: svc.author().id.clone(),
            actor: svc.author().clone(),
            role: WorkspaceRole::Contributor,
            title: String::new(),
            index,
            joined_at: Timestamp::now(),
        }
    }

    /// bea's device runs a turn she started. A Stop cy presses on her own
    /// device (neither the starter, the agent's owner, nor an Admin) is
    /// refused there, as is one cy signs in ada's name; the Owner's (ada,
    /// another device) stops it.
    #[test]
    fn a_stop_on_another_device_reaches_the_host_running_the_turn() {
        let (mut ada, mut bea, mut cy) = (named("ada"), named("bea"), named("cy"));
        let ws = Uuid::new_v4();
        ada.ensure_workspace_config(ws).unwrap();
        let chat = ada.create_chat("c", ws, "anthropic").unwrap().id;
        ada.add_member(chat, ws, member(&bea, 2)).unwrap();
        ada.add_member(chat, ws, member(&cy, 3)).unwrap();
        deliver(&ada, &mut bea);
        let trigger = bea.post_user_message(chat, ws, "@ligus go").unwrap().id;
        let reply = bea.begin_assistant_message(chat, ws, "ligus", "anthropic", None, Some(trigger)).unwrap();
        let stops = TurnStops::new();
        let guard = stops.register(chat);
        guard.signal().bind_message(reply);
        deliver(&bea, &mut ada);
        deliver(&bea, &mut cy);

        let none = TurnStops::new();
        assert_eq!(cy.request_remote_stops(chat, None, &none).unwrap(), 0, "a chat-wide Stop leaves a teammate's turn");
        assert_eq!(cy.request_remote_stops(chat, Some(reply), &none).unwrap(), 1);
        let forged = TurnStopRequest { message_id: reply, trigger_id: None, agent_id: None, requester: "ada".into(), at_ms: 0 };
        let _ = cy.record_flow(chat, ws, FlowRecord::TurnStopRequested(forged));
        deliver(&cy, &mut bea);
        let s = bea.load_in(ws, chat).unwrap().unwrap();
        assert_eq!(s.flow.stop_requests.len(), 1);
        assert!(s.flow.stop_requests.iter().all(|r| r.requester == "cy"), "a forged requester isn't folded: {:?}", s.flow.stop_requests);
        assert_eq!(bea.honour_stop_requests(&stops), 0);
        assert!(!guard.signal().is_stopped());

        assert_eq!(ada.request_remote_stops(chat, Some(reply), &none).unwrap(), 1);
        assert_eq!(ada.request_remote_stops(chat, Some(reply), &none).unwrap(), 0, "asked once");
        deliver(&ada, &mut bea);
        assert_eq!(bea.honour_stop_requests(&stops), 1);
        assert!(guard.signal().is_stopped());
    }

    /// The person who started a turn may stop it, and so may the Owner; a
    /// turn running here isn't asked for remotely.
    #[test]
    fn an_admin_may_stop_and_local_turns_are_left_to_the_local_stop() {
        let (mut ada, mut bea) = (named("ada"), named("bea"));
        let ws = Uuid::new_v4();
        ada.ensure_workspace_config(ws).unwrap();
        let chat = ada.create_chat("c", ws, "anthropic").unwrap().id;
        ada.add_member(chat, ws, member(&bea, 2)).unwrap();
        deliver(&ada, &mut bea);
        let trigger = bea.post_user_message(chat, ws, "go").unwrap().id;
        deliver(&bea, &mut ada);
        let reply = bea.begin_assistant_message(chat, ws, "ligus", "anthropic", None, Some(trigger)).unwrap();
        let stops = TurnStops::new();
        let guard = stops.register(chat);
        guard.signal().bind_message(reply);
        assert_eq!(bea.request_remote_stops(chat, None, &stops).unwrap(), 0, "it runs here");
        let req = TurnStopRequest { message_id: reply, trigger_id: None, agent_id: None, requester: "ada".into(), at_ms: 0 };
        assert!(bea.may_stop_turn(ws, chat, &req), "the Owner");
        let starter = TurnStopRequest { requester: "bea".into(), ..req.clone() };
        assert!(bea.may_stop_turn(ws, chat, &starter), "who started it");
        let other = TurnStopRequest { requester: "zed".into(), ..req };
        assert!(!bea.may_stop_turn(ws, chat, &other));
    }
}
