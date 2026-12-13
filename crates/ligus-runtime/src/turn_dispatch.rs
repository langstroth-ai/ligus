//! Which device answers a turn: the dispatch gates every client shares.
//!
//! A message is answered by at most one runtime, on one device. Two gates
//! decide whether that device is this one: the **local-send** gate (a person
//! posts here and this device may answer at once) and the **relay-sync** gate
//! (a message arrives through sync and this device may pick it up). Both
//! must call [`turn_runs_here`] (through [`runs_here_linked`]) with the same
//! inputs, or a turn is answered twice or never. A workspace with no relay,
//! or with at most one person in it, always answers here: there is no other
//! device to defer to.
//!
//! Also here: what a message triggers ([`dispatch_target`]), whether a
//! synced user turn is still unanswered ([`user_turn_answered`],
//! [`synced_user_triggers`]), and when a deferred turn falls back to this
//! device ([`deferred_turn_unanswered`], [`DEFERRED_CLAIM_TIMEOUT`]).

use ligus_core::{ChatSession, DeviceLinks, MessageRole};
use uuid::Uuid;

use crate::mentions::parse_mentions;

/// Whether *this* device runs a stage or turn owned by `owner_actor_id`: an
/// unowned responder (legacy / local-only) or one owned by us.
pub fn owner_runs_here(local_actor_id: &str, owner_actor_id: &str) -> bool {
    owner_actor_id.is_empty() || owner_actor_id == local_actor_id
}

/// Where a responder's host binding puts its turns, seen from this device.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostBinding {
    /// No host: the owner's device answers.
    Unbound,
    /// Sent to this device.
    ThisDevice,
    /// Sent to another host (a worker, the home host).
    Elsewhere,
}

/// The binding of a responder whose host is `host_id` (empty: none), seen
/// from the host `this_device`.
pub fn host_binding(host_id: &str, this_device: &str) -> HostBinding {
    if host_id.is_empty() {
        HostBinding::Unbound
    } else if host_id == this_device {
        HostBinding::ThisDevice
    } else {
        HostBinding::Elsewhere
    }
}

/// Whether *this* device runs a turn for a responder owned by `owner`.
///
/// The cross-device ownership split only means anything when the workspace
/// actually syncs to other devices, i.e. a relay is configured. Two cases make
/// this device the sole possible responder, so it must always answer:
///   - `local_only`: no relay configured. Nothing ever syncs off this device, so
///     deferring to an "owner" would be permanent silence. This is also the only
///     robust guard against identity churn: a churned self is hoisted into the
///     workspace roster as a *second* human member under a new account id, so
///     `solo` (≤1 human) no longer holds and the primary would defer to a stale
///     self-identity that no live device owns.
///   - `solo`: a relay *is* configured but there's ≤1 human: a room you made
///     that no one else has joined. Still no other device to defer to.
///
/// Only a real, synced, multi-human room falls back to the ownership check.
///
/// An agent sent to a host (`binding`) runs on that host only: the worker
/// there answers every mention for it (`ligus worker` / `ligus serve`).
pub fn turn_runs_here(local_only: bool, solo: bool, local: &str, owner: &str, binding: HostBinding) -> bool {
    match binding {
        _ if local_only => true,
        HostBinding::ThisDevice => true,
        HostBinding::Elsewhere => false,
        HostBinding::Unbound => solo || owner_runs_here(local, owner),
    }
}

/// Distinct *people* among the chat's human members. A member's own devices
/// (a `ligus serve` box linked to its owner, see [`DeviceLinks`]) count once
/// with them, so you plus your phone's home box is still a solo room.
pub fn human_member_count(session: &ChatSession, links: &DeviceLinks) -> usize {
    links.human_count(session)
}

/// [`turn_runs_here`] with device links applied: solo counts people, not
/// member records, and a responder owned by a linked device (the chat a phone
/// created through its owner's `ligus serve` box) is owned by that device's
/// account, so the owner's desktop answers it. The single-answer claim still
/// arbitrates between the owner's devices. This is the one gate both the
/// local-send and the relay-sync paths call.
pub fn runs_here_linked(
    local_only: bool,
    links: &DeviceLinks,
    session: &ChatSession,
    local: &str,
    owner: &str,
    binding: HostBinding,
) -> bool {
    let solo = human_member_count(session, links) <= 1;
    turn_runs_here(local_only, solo, local, links.person(owner), binding)
}

/// Who, if anyone, a message should be answered by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DispatchTarget {
    /// The chat's primary runtime.
    Primary,
    /// A workspace agent.
    Agent(Uuid),
}

/// Decide whether a message triggers a runtime, and which one. An `@agent` or
/// `@primary` mention is always answered. An *un-addressed* message defaults
/// to the primary **only in an effectively-solo workspace**: multi-human rooms
/// stay human-to-human until someone explicitly addresses an assistant.
///
/// `local_only` (no relay) means nothing ever syncs in from another device, so
/// every roster member was necessarily created here and *is this user*: the
/// workspace is solo by definition however many members a churned roster
/// shows. A relay-backed room uses the real human count.
///
/// With several agents mentioned this is the first ([`dispatch_targets`]
/// has them all).
pub fn dispatch_target(body: &str, session: &ChatSession, local_only: bool, links: &DeviceLinks) -> Option<DispatchTarget> {
    dispatch_targets(body, session, local_only, links).into_iter().next()
}

/// Every runtime a message triggers: each `@agent` it mentions (each its own
/// turn, keyed by (trigger, agent) as `Turn::of` reads it), else the primary
/// on the rules of [`dispatch_target`]. `@all` addresses people only, never
/// an agent.
pub fn dispatch_targets(body: &str, session: &ChatSession, local_only: bool, links: &DeviceLinks) -> Vec<DispatchTarget> {
    let mentions = parse_mentions(body, session);
    if !mentions.agents.is_empty() {
        return mentions.agents.into_iter().map(DispatchTarget::Agent).collect();
    }
    if mentions.primary || local_only || human_member_count(session, links) <= 1 {
        return vec![DispatchTarget::Primary];
    }
    Vec::new()
}

/// The receiver the turn of `agent` answering `trigger` is claimed under
/// ([`ligus_core::turn_claim_key`]), the same on every host: `None` for the
/// primary, a routed agent, or a person's message's first mentioned agent
/// (what older devices claim), and the agent itself for every later agent
/// the message mentions and for any turn an agent's message starts (a
/// hand-off or cascade).
pub fn claim_receiver_of(session: &ChatSession, trigger: &ligus_core::ChatMessage, agent: Option<Uuid>) -> Option<Uuid> {
    let a = agent?;
    if trigger.role != MessageRole::User {
        return Some(a);
    }
    let first = parse_mentions(&trigger.body, session).agents.first().copied();
    (first.is_some() && first != Some(a)).then_some(a)
}

/// How long a deferred turn waits for its owner's device to pick it up before
/// this device answers it anyway. Long enough that a healthy peer's
/// `TurnClaimed` syncs first and this never fires; short enough that the user
/// isn't left staring at a dead chat.
///
/// It is the dispatcher's claim timeout (`ligus_core::dispatch::CLAIM_TIMEOUT`,
/// design repos-and-checkouts 11.5): the same wait also hands a claimed turn
/// over when its holder goes silent.
pub const DEFERRED_CLAIM_TIMEOUT: std::time::Duration = ligus_core::dispatch::CLAIM_TIMEOUT;

/// Whether a turn we deferred is *still* unanswered once
/// [`DEFERRED_CLAIM_TIMEOUT`] has elapsed, and this device should take it over.
///
/// Three independent guards, each conservative in the same direction: a false
/// "already handled" costs one unanswered turn, a false "unanswered" costs a
/// duplicate answer in a live room.
///
/// Since the dispatcher (design repos-and-checkouts 11.5) a claim no longer
/// ends the fallback: a claimed turn whose holder went silent is handed over
/// (the desktop's dispatch watch uses [`turn_still_open`]).
pub fn deferred_turn_unanswered(session: &ChatSession, trigger_id: Uuid) -> bool {
    // 1. Someone claimed it, including us on an earlier pass.
    if session.turn_claims.contains_key(&trigger_id) {
        return false;
    }
    let Some(at) = session.messages.iter().position(|m| m.id == trigger_id) else {
        // Trigger vanished (message deleted mid-wait): nothing to answer.
        return false;
    };
    // 2. Someone is answering (or has answered) it, claim synced or not: an
    //    assistant row after the trigger that replies to anything at or after
    //    the trigger's own position. Positional, because a System row trailing
    //    the user turn can make the two ends of the handshake stamp different
    //    ids.
    let answered = session.messages[at + 1..].iter().any(|m| {
        m.role == MessageRole::Assistant
            && !m.superseded
            && m.reply_to_message_id.is_some_and(|id| session.messages[at..].iter().any(|target| target.id == id))
    });
    if answered {
        return false;
    }
    // 3. The user moved on: a later user turn supersedes this one, and its own
    //    send arms a fresh fallback against the fuller history.
    !session.messages[at + 1..].iter().any(|m| m.role == MessageRole::User)
}

/// Whether the turn `trigger_id` started is still waiting for its answer, for
/// the dispatcher's watcher (a claimed turn whose holder went silent is
/// exactly what it hands over). Only the trigger's own answer ends it: a reply
/// stamped with the trigger (or a System row right after it, see
/// [`user_turn_answered`]). A later post by anyone, or a reply to some other
/// message, leaves it open. [`turn_still_open_for`] narrows it to one agent.
pub fn turn_still_open(session: &ChatSession, trigger_id: Uuid) -> bool {
    turn_still_open_for(session, trigger_id, None)
}

/// [`turn_still_open`] for the turn of `agent` (`None`: any responder's
/// answer counts). With several agents mentioned in one message each is its
/// own turn (`Turn::of`), so one agent's reply doesn't close another's.
pub fn turn_still_open_for(session: &ChatSession, trigger_id: Uuid, agent: Option<Uuid>) -> bool {
    if !session.messages.iter().any(|m| m.id == trigger_id) {
        // Trigger vanished (message deleted mid-wait): nothing to answer.
        return false;
    }
    !answered_by(session, trigger_id, agent)
}

/// Whether `trigger` has a reply stamped with it (or with a System row
/// directly after it), by `agent` when given (its responder id, or its name
/// on a legacy row).
fn answered_by(session: &ChatSession, trigger: Uuid, agent: Option<Uuid>) -> bool {
    let Some(at) = session.messages.iter().position(|m| m.id == trigger) else {
        return true; // Gone (deleted): nothing to answer.
    };
    let keys: Vec<Uuid> = std::iter::once(trigger)
        .chain(session.messages[at + 1..].iter().take_while(|m| m.role == MessageRole::System).map(|m| m.id))
        .collect();
    let name = agent.and_then(|a| session.workspace_agents.iter().find(|x| x.id == a)).map(|a| a.name.as_str());
    session.messages[at + 1..].iter().any(|m| {
        matches!(m.role, MessageRole::Assistant | MessageRole::Agent)
            && !m.superseded
            && m.reply_to_message_id.is_some_and(|id| keys.contains(&id))
            && agent.is_none_or(|a| m.responder_id == Some(a) || (m.responder_id.is_none() && name == Some(m.author.as_str())))
    })
}

/// Whether `trigger` (a user message) already has an answer: a later reply
/// stamped with its id. A peer that predates exact trigger stamping stamped
/// the last non-streaming row, which is a System row when one trails the
/// user turn, so a reply to a System row directly after `trigger` counts too.
/// Deliberately exact otherwise: a reply to a *later* user message does not
/// answer this one. A message that mentions several agents is answered once
/// each of them has answered it (each is its own turn).
pub fn user_turn_answered(session: &ChatSession, trigger: Uuid) -> bool {
    let Some(m) = session.messages.iter().find(|m| m.id == trigger) else { return true };
    let agents = parse_mentions(&m.body, session).agents;
    if agents.is_empty() {
        return answered_by(session, trigger, None);
    }
    agents.into_iter().all(|a| answered_by(session, trigger, Some(a)))
}

/// The user messages among `arrived` (what one sync pull brought into this
/// chat) that may still need an answer, in transcript order: unanswered.
/// Ownership, addressing and the claim are checked per trigger when it runs
/// (through the dispatcher: a turn another device holds is watched, not
/// dropped).
pub fn synced_user_triggers(session: &ChatSession, arrived: &[Uuid]) -> Vec<Uuid> {
    session
        .messages
        .iter()
        .filter(|m| m.role == MessageRole::User && arrived.contains(&m.id))
        // A foreign claim is the dispatcher's to judge: this device watches
        // its holder and hands a silent one over.
        .filter(|m| !user_turn_answered(session, m.id))
        .map(|m| m.id)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ligus_core::{ActorIdentity, ActorKind, ChatMessage, Timestamp, WorkspaceAgent, WorkspaceMember, WorkspaceRole};

    fn member(id: &str) -> WorkspaceMember {
        WorkspaceMember {
            id: id.into(),
            actor: ActorIdentity::new(id.to_string(), id.to_string(), ActorKind::Human),
            role: WorkspaceRole::Contributor,
            title: String::new(),
            index: 1,
            joined_at: Timestamp::now(),
        }
    }

    fn session(humans: &[&str]) -> ChatSession {
        let mut s = ChatSession::new("t", Uuid::new_v4(), "");
        s.members = humans.iter().map(|h| member(h)).collect();
        s
    }

    fn msg(role: MessageRole, reply_to: Option<Uuid>) -> ChatMessage {
        let mut m = ChatMessage::new(role, "x", "author");
        m.reply_to_message_id = reply_to;
        m
    }

    #[test]
    fn a_host_binding_wins_over_ownership_unless_nothing_syncs() {
        let elsewhere = host_binding("sff", "desk");
        assert_eq!(elsewhere, HostBinding::Elsewhere);
        assert!(!turn_runs_here(false, true, "me", "me", elsewhere));
        assert!(turn_runs_here(true, false, "me", "me", elsewhere));
        assert!(turn_runs_here(false, false, "me", "you", host_binding("desk", "desk")));
        assert_eq!(host_binding("", "desk"), HostBinding::Unbound);
    }

    #[test]
    fn solo_or_local_always_answers_and_a_room_defers_to_the_owner() {
        let u = HostBinding::Unbound;
        assert!(turn_runs_here(false, true, "me", "stale-self", u));
        assert!(turn_runs_here(true, false, "me", "stale-self", u));
        assert!(!turn_runs_here(false, false, "me", "teammate", u));
        assert!(turn_runs_here(false, false, "me", "me", u));
        assert!(turn_runs_here(false, false, "me", "", u), "unowned runs anywhere");
    }

    #[test]
    fn the_linked_gate_counts_people_not_member_records() {
        let links = DeviceLinks::default();
        assert!(runs_here_linked(false, &links, &session(&["me"]), "me", "other", HostBinding::Unbound));
        assert!(!runs_here_linked(false, &links, &session(&["me", "you"]), "me", "you", HostBinding::Unbound));
    }

    #[test]
    fn unaddressed_messages_go_to_the_primary_only_when_solo() {
        let links = DeviceLinks::default();
        let mut room = session(&["me", "you"]);
        assert_eq!(dispatch_target("hi", &room, false, &links), None);
        assert_eq!(dispatch_target("hi", &room, true, &links), Some(DispatchTarget::Primary));
        assert_eq!(dispatch_target("hi", &session(&["me"]), false, &links), Some(DispatchTarget::Primary));
        let agent = WorkspaceAgent::new("coder", "rt");
        room.workspace_agents.push(agent.clone());
        assert_eq!(dispatch_target("@coder fix it", &room, false, &links), Some(DispatchTarget::Agent(agent.id)));
    }

    /// "@coder @reviewer …" starts both agents, each claimed under its own
    /// key, and the message stays open until both have answered.
    #[test]
    fn every_mentioned_agent_is_a_turn() {
        let links = DeviceLinks::default();
        let mut s = session(&["me", "you"]);
        let (coder, reviewer) = (WorkspaceAgent::new("coder", "rt"), WorkspaceAgent::new("reviewer", "rt"));
        s.workspace_agents = vec![coder.clone(), reviewer.clone()];
        let mut user = msg(MessageRole::User, None);
        user.body = "@coder @reviewer have a look, @all".into();
        let trigger = user.id;
        s.messages.push(user.clone());
        let targets = dispatch_targets(&user.body, &s, false, &links);
        assert_eq!(targets.len(), 2, "{targets:?}");
        assert!(targets.contains(&DispatchTarget::Agent(coder.id)) && targets.contains(&DispatchTarget::Agent(reviewer.id)));
        // The first is claimed under the plain key (as older devices do),
        // the other under its own.
        let DispatchTarget::Agent(first) = targets[0] else { panic!() };
        let DispatchTarget::Agent(other) = targets[1] else { panic!() };
        assert_eq!(claim_receiver_of(&s, &user, Some(first)), None);
        assert_eq!(claim_receiver_of(&s, &user, Some(other)), Some(other));
        // `@all` alone addresses people, never an agent.
        assert!(dispatch_targets("@all heads up", &s, false, &links).is_empty());
        let mut answer = msg(MessageRole::Agent, Some(trigger));
        answer.responder_id = Some(first);
        s.messages.push(answer);
        assert!(!user_turn_answered(&s, trigger), "one agent's reply doesn't answer the other's turn");
        assert_eq!(synced_user_triggers(&s, &[trigger]), vec![trigger]);
        let mut answer = msg(MessageRole::Agent, Some(trigger));
        answer.responder_id = Some(other);
        s.messages.push(answer);
        assert!(user_turn_answered(&s, trigger));
    }

    #[test]
    fn answered_and_deferred_turns() {
        let mut s = session(&["me"]);
        let user = msg(MessageRole::User, None);
        let trigger = user.id;
        s.messages.push(user);
        assert!(!user_turn_answered(&s, trigger));
        assert!(deferred_turn_unanswered(&s, trigger));
        assert_eq!(synced_user_triggers(&s, &[trigger]), vec![trigger]);
        // Claimed by another device: not a fallback, but still a synced
        // trigger (the dispatcher watches its holder) and still open.
        s.turn_claims.insert(trigger, Uuid::new_v4());
        assert_eq!(synced_user_triggers(&s, &[trigger]), vec![trigger]);
        assert!(!deferred_turn_unanswered(&s, trigger));
        assert!(turn_still_open(&s, trigger));
        s.turn_claims.clear();
        // A reply to a System row right after the trigger answers it.
        let sys = msg(MessageRole::System, None);
        let sys_id = sys.id;
        s.messages.push(sys);
        s.messages.push(msg(MessageRole::Assistant, Some(sys_id)));
        assert!(user_turn_answered(&s, trigger));
        assert!(!deferred_turn_unanswered(&s, trigger));
        // A superseded duplicate answer doesn't count.
        s.messages.last_mut().unwrap().superseded = true;
        assert!(!user_turn_answered(&s, trigger));
        s.messages.last_mut().unwrap().superseded = false;
        // A deleted trigger counts as answered.
        assert!(user_turn_answered(&s, Uuid::new_v4()));
    }

    /// The watcher hands a silent turn over until the trigger's own answer
    /// lands: a later post by anyone, or a reply to another message, leaves
    /// it open; with two agents mentioned, one's reply doesn't close the
    /// other's turn.
    #[test]
    fn only_the_triggers_own_answer_closes_a_watched_turn() {
        let mut s = session(&["me", "you"]);
        let (coder, reviewer) = (WorkspaceAgent::new("coder", "rt"), WorkspaceAgent::new("reviewer", "rt"));
        s.workspace_agents = vec![coder.clone(), reviewer.clone()];
        let user = msg(MessageRole::User, None);
        let trigger = user.id;
        s.messages.push(user);
        s.messages.push(msg(MessageRole::User, None));
        let other = s.messages[1].id;
        s.messages.push(msg(MessageRole::Assistant, Some(other)));
        assert!(turn_still_open(&s, trigger), "a later post and a reply to it leave the turn open");
        assert!(!deferred_turn_unanswered(&s, trigger), "the legacy fallback still stands down");
        let mut answer = msg(MessageRole::Agent, Some(trigger));
        answer.responder_id = Some(coder.id);
        s.messages.push(answer);
        assert!(!turn_still_open(&s, trigger));
        assert!(!turn_still_open_for(&s, trigger, Some(coder.id)));
        assert!(turn_still_open_for(&s, trigger, Some(reviewer.id)), "@reviewer's turn is its own");
        // A legacy row with no responder id matches by name.
        let mut legacy = msg(MessageRole::Assistant, Some(trigger));
        legacy.author = "reviewer".into();
        s.messages.push(legacy);
        assert!(!turn_still_open_for(&s, trigger, Some(reviewer.id)));
        assert!(!turn_still_open(&s, Uuid::new_v4()), "a deleted trigger is closed");
    }

    #[test]
    fn a_later_user_turn_supersedes_a_deferred_one() {
        let mut s = session(&["me"]);
        let user = msg(MessageRole::User, None);
        let trigger = user.id;
        s.messages.push(user);
        s.messages.push(msg(MessageRole::User, None));
        assert!(!deferred_turn_unanswered(&s, trigger));
    }
}
