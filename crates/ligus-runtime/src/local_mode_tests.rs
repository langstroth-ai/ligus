//! Security off (local mode) through ChatService: a change the fold accepts
//! only through local mode is stored after the person confirmed it by hand,
//! never without; agents never get there; nothing lets anyone else in; and
//! the first passkey turns security on in one step.

use std::sync::{Arc, Mutex};

use ligus_core::authz::local_mode::LocalMode;
use ligus_core::presence::soft::SoftAuthenticator;
use ligus_core::{fold_decisions, workspace_config_session_id, ActorIdentity, ActorKind, SessionEvent, SessionEventEnvelope, SigningKeypair, Verdict, WorkspaceAuthz};
use uuid::Uuid;

use crate::chat_service::{ChatService, LocalConsentProvider, LocalConsentRequest, LOCAL_CONSENT_REQUIRED, SECURITY_OFF};
use crate::EventStore;

/// Confirms (or refuses) every request, and remembers them.
struct Hand {
    ok: bool,
    asked: Mutex<Vec<LocalConsentRequest>>,
}
impl Hand {
    fn new(ok: bool) -> Arc<Self> {
        Arc::new(Self { ok, asked: Mutex::new(Vec::new()) })
    }
    fn count(&self) -> usize {
        self.asked.lock().unwrap().len()
    }
}
impl LocalConsentProvider for Hand {
    fn confirm(&self, req: &LocalConsentRequest) -> Result<(), String> {
        self.asked.lock().unwrap().push(req.clone());
        if self.ok {
            Ok(())
        } else {
            Err("cancelled".into())
        }
    }
}

/// A founder who skipped the passkey, on a workspace this build founds.
fn founder() -> (ChatService, Uuid) {
    let store = EventStore::open_in_memory().unwrap();
    let account = Uuid::new_v4();
    let mut author = ActorIdentity::new(account.to_string(), "Ana", ActorKind::Human);
    author.account_id = Some(account);
    let mut svc = ChatService::new(store, SigningKeypair::generate().unwrap(), SigningKeypair::generate().unwrap(), author);
    svc.disable_test_presence();
    let wid = Uuid::new_v4();
    svc.ensure_workspace_config(wid).unwrap();
    (svc, wid)
}

fn config_log(svc: &ChatService, wid: Uuid) -> Vec<SessionEventEnvelope> {
    svc.store().list(workspace_config_session_id(wid)).unwrap()
}

fn verdict(svc: &ChatService, wid: Uuid, id: Uuid) -> Verdict {
    fold_decisions(&config_log(svc, wid), None, None, WorkspaceAuthz::Unchecked)[&id]
}

fn remove_agent(svc: &mut ChatService, wid: Uuid) -> crate::chat_service::Result<()> {
    let cfg = workspace_config_session_id(wid);
    svc.remove_agent(cfg, wid, Uuid::new_v4())
}

#[test]
fn a_new_workspace_without_a_passkey_is_in_local_mode() {
    let (svc, wid) = founder();
    assert!(svc.local_mode(wid).unwrap());
    assert!(!svc.rules_upgrade_needed(wid).unwrap());
}

#[test]
fn without_a_way_to_confirm_nothing_is_stored() {
    let (mut svc, wid) = founder();
    let before = config_log(&svc, wid).len();
    let err = remove_agent(&mut svc, wid).unwrap_err().to_string();
    assert!(err.contains(LOCAL_CONSENT_REQUIRED), "{err}");
    assert_eq!(config_log(&svc, wid).len(), before);
}

#[test]
fn a_refused_confirmation_stores_nothing() {
    let (mut svc, wid) = founder();
    let hand = Hand::new(false);
    svc.set_local_consent_provider(Some(hand.clone()));
    let before = config_log(&svc, wid).len();
    assert!(remove_agent(&mut svc, wid).is_err());
    assert_eq!(hand.count(), 1);
    assert_eq!(config_log(&svc, wid).len(), before);
}

#[test]
fn a_confirmed_change_is_stored_and_stands_without_a_passkey() {
    let (mut svc, wid) = founder();
    let hand = Hand::new(true);
    svc.set_local_consent_provider(Some(hand.clone()));
    remove_agent(&mut svc, wid).unwrap();
    let req = hand.asked.lock().unwrap()[0].clone();
    assert_eq!((req.workspace_id, req.kind.as_str(), req.digest_short.len()), (wid, "agentRemoved", 16));
    let env = config_log(&svc, wid).into_iter().rev().find(|e| matches!(e.payload, SessionEvent::AgentRemoved { .. })).unwrap();
    assert!(env.actor_stamp.as_ref().unwrap().presence.is_none());
    assert_eq!(verdict(&svc, wid, env.event_id), Verdict::Allowed);
    // Still in local mode.
    assert!(svc.local_mode(wid).unwrap());
    // A change that needs no passkey anyway isn't asked about.
    svc.set_profile(wid, Some("Ana"), None, false).unwrap();
    assert_eq!(hand.count(), 1);
}

#[test]
fn an_agent_never_gets_a_local_mode_change_through() {
    let (mut svc, wid) = founder();
    let hand = Hand::new(true);
    svc.set_local_consent_provider(Some(hand.clone()));
    let before = config_log(&svc, wid).len();
    // The chat's runtime, writing as the host: a runtime effect.
    assert!(svc.as_agent(None, |s| remove_agent(s, wid)).is_err());
    assert_eq!(hand.count(), 0, "never asked: local mode doesn't stand in for an agent");
    assert_eq!(config_log(&svc, wid).len(), before);
}

#[test]
fn a_grant_that_needs_presence_is_confirmed_by_hand() {
    let (mut svc, wid) = founder();
    let hand = Hand::new(true);
    svc.set_local_consent_provider(Some(hand.clone()));
    // A write the fold accepts on its own, forced through presence (as an
    // access grant is): in local mode the person confirms it instead.
    svc.force_presence = true;
    let r = svc.set_profile(wid, Some("Ana"), None, false);
    svc.force_presence = false;
    r.unwrap();
    assert_eq!(hand.count(), 1);
}

#[test]
fn nothing_lets_anyone_else_in_while_security_is_off() {
    let (mut svc, wid) = founder();
    svc.set_local_consent_provider(Some(Hand::new(true)));
    let before = config_log(&svc, wid).len();
    let err = svc.issue_invite(wid).unwrap_err().to_string();
    assert!(err.contains(SECURITY_OFF), "{err}");
    let err = svc.issue_box_admission(wid, 60_000, None).unwrap_err().to_string();
    assert!(err.contains(SECURITY_OFF), "{err}");
    assert_eq!(config_log(&svc, wid).len(), before);
    assert!(svc.local_mode(wid).unwrap());
}

#[test]
fn the_first_passkey_turns_security_on_in_one_step() {
    let (mut svc, wid) = founder();
    svc.set_local_consent_provider(Some(Hand::new(true)));
    remove_agent(&mut svc, wid).unwrap();
    let key = SoftAuthenticator::es256();
    let account = svc.author().account_id.unwrap();

    // A cancelled ceremony writes nothing and leaves it off.
    let before = config_log(&svc, wid).len();
    assert!(svc.register_passkey(wid, key.credential(account, "k"), &|_| Err("cancelled".into())).is_err());
    assert_eq!(config_log(&svc, wid).len(), before);
    assert!(svc.local_mode(wid).unwrap());

    // Proven: the end and the registration, together.
    svc.register_passkey(wid, key.credential(account, "k"), &|req| Ok(key.get(&req.challenge))).unwrap();
    let log = config_log(&svc, wid);
    // The end, the registration, and the move to the newest rules.
    assert_eq!(log.len(), before + 3);
    assert_eq!(svc.load(workspace_config_session_id(wid)).unwrap().unwrap().authz.rules, ligus_core::authz::RULES_NEW_WORKSPACE);
    let end = log.iter().find(|e| matches!(e.payload, SessionEvent::LocalModeEnded { .. })).unwrap();
    let reg = log.iter().find(|e| matches!(e.payload, SessionEvent::PasskeyRegistered { .. })).unwrap();
    assert_eq!(verdict(&svc, wid, end.event_id), Verdict::Allowed);
    assert_eq!(verdict(&svc, wid, reg.event_id), Verdict::Allowed);
    // Its watermark names this device's heads on the config log, so the
    // confirmed change stands.
    let SessionEvent::LocalModeEnded { watermark } = &end.payload else { unreachable!() };
    let cfg = workspace_config_session_id(wid);
    assert!(watermark.iter().any(|w| w.log == cfg && w.signer == svc.device_id()), "{watermark:?}");
    let removed = log.iter().find(|e| matches!(e.payload, SessionEvent::AgentRemoved { .. })).unwrap();
    assert_eq!(verdict(&svc, wid, removed.event_id), Verdict::Allowed);

    assert!(!svc.local_mode(wid).unwrap());
    let (_, t) = svc.store().load_config(wid, None, None).unwrap();
    assert_eq!(t.current().local, LocalMode::Off);
    assert!(t.current().local_ended_explicitly);
    // A workspace this build founds is on rules 6 by then: nothing to raise.
    assert!(!svc.rules_upgrade_needed(wid).unwrap());
}

#[test]
fn a_new_local_workspace_is_on_the_newest_rules_and_an_agent_carries_its_model() {
    use ligus_core::agent_run::{legacy_id, AgentRun};
    let (mut svc, wid) = founder();
    let cfg = workspace_config_session_id(wid);
    assert_eq!(svc.load(cfg).unwrap().unwrap().authz.rules, ligus_core::authz::RULES_NEW_WORKSPACE, "founded on the newest rules, no passkey");
    let hand = Hand::new(true);
    svc.set_local_consent_provider(Some(hand.clone()));
    let chat = svc.create_chat("t", wid, "rt").unwrap();
    let run = |model: &str| AgentRun { harness: String::new(), source: "claude-code".into(), model: model.into(), resolved: None };
    let mut a = ligus_core::WorkspaceAgent::new("scout", legacy_id(&run("opus")));
    a.owner_actor_id = svc.author().id.clone();
    a.run = Some(run("opus"));
    let id = a.id;
    svc.add_agent(chat.id, wid, a).unwrap();
    // Choosing the agent's model (rules 4) works without a passkey.
    svc.edit_agent(wid, id, None, Some(run("sonnet")), None).unwrap();
    let model = |svc: &ChatService| svc.workspace_config(wid).unwrap().unwrap().agent(id).and_then(|a| a.run.clone()).map(|r| r.model);
    assert_eq!(model(&svc).as_deref(), Some("sonnet"));

    // Turned on: the passkey names the version again (builds before local
    // mode denied the raise), and the workspace can be shared.
    let key = SoftAuthenticator::es256();
    let account = svc.author().account_id.unwrap();
    svc.register_passkey(wid, key.credential(account, "k"), &|req| Ok(key.get(&req.challenge))).unwrap();
    let (_, t) = svc.store().load_config(wid, None, None).unwrap();
    assert!(!t.current().rules_local);
    assert_eq!(t.current().rules, ligus_core::authz::RULES_NEW_WORKSPACE);
    assert!(!svc.rules_upgrade_needed(wid).unwrap());
    let stamped = config_log(&svc, wid)
        .into_iter()
        .filter(|e| matches!(e.payload, SessionEvent::WorkspaceRulesSet { version, .. } if version == ligus_core::authz::RULES_NEW_WORKSPACE))
        .filter(|e| e.actor_stamp.as_ref().is_some_and(|s| s.presence.is_some()))
        .count();
    assert_eq!(stamped, 1);
    assert_eq!(model(&svc).as_deref(), Some("sonnet"), "what was confirmed by hand stands");
}

#[test]
fn the_sandbox_switch_is_confirmed_by_hand_only_while_security_is_off() {
    let (mut svc, wid) = founder();
    assert!(svc.sandbox_off_by_hand(wid).unwrap(), "no passkey to ask for");
    // Not from a workspace this device doesn't have in local mode.
    assert!(!svc.sandbox_off_by_hand(Uuid::new_v4()).unwrap());
    let key = SoftAuthenticator::es256();
    let account = svc.author().account_id.unwrap();
    svc.register_passkey(wid, key.credential(account, "k"), &|req| Ok(key.get(&req.challenge))).unwrap();
    assert!(!svc.sandbox_off_by_hand(wid).unwrap(), "a passkey confirms it once security is on");
}

/// Turned on, but the second passkey dialog (the one that names the rules
/// again) was cancelled: the workspace is on rules 6 that only local mode
/// raised, so nobody else may join yet. The rules upgrade, the readiness
/// report and the checklist all offer the step that fixes it, and it does.
#[test]
fn a_cancelled_rules_confirmation_after_turning_on_is_offered_again_and_fixes_sharing() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    struct Soft(Arc<SoftAuthenticator>);
    impl crate::chat_service::PresenceProvider for Soft {
        fn assert(&self, req: &crate::chat_service::PresenceRequest) -> Result<ligus_core::presence::PresenceAssertion, String> {
            Ok(self.0.get(&req.challenge))
        }
    }
    let (mut svc, wid) = founder();
    let key = Arc::new(SoftAuthenticator::es256());
    let account = svc.author().account_id.unwrap();
    let asked = AtomicUsize::new(0);
    // Each registration's own assertion succeeds; the one after it that
    // names the rules again is cancelled every time.
    let prove = |req: &crate::chat_service::PresenceRequest| {
        if asked.fetch_add(1, Ordering::SeqCst).is_multiple_of(2) {
            Ok(key.get(&req.challenge))
        } else {
            Err("cancelled".to_string())
        }
    };
    svc.register_passkey(wid, key.credential(account, "k"), &prove).unwrap();
    let rec = ligus_core::presence::RecoveryKey::generate().unwrap();
    svc.register_passkey(wid, rec.credential(account, "Recovery key"), &prove).unwrap();
    assert_eq!(asked.load(Ordering::SeqCst), 4);
    let (_, t) = svc.store().load_config(wid, None, None).unwrap();
    assert!(t.current().rules_local && t.current().rules == ligus_core::authz::RULES_SUPPORTED);
    assert!(svc.rules_upgrade_needed(wid).unwrap());

    // The readiness report says there is something to do.
    let report = svc.rules4_report(wid).unwrap();
    assert!(report.needs_upgrade(), "{report:?}");

    // The upgrade names the version again, with the passkey.
    svc.set_presence_provider(Some(Arc::new(Soft(key.clone()))));
    assert!(svc.upgrade_workspace_rules(wid).unwrap().is_some());
    let (_, t) = svc.store().load_config(wid, None, None).unwrap();
    assert!(!t.current().rules_local);
    assert!(!svc.rules_upgrade_needed(wid).unwrap());
    assert!(!svc.rules4_report(wid).unwrap().needs_upgrade());
    // Nothing more to do.
    assert!(svc.upgrade_workspace_rules(wid).unwrap().is_none());
}

/// What a click-confirmed sandbox switch rests on is judged at every turn:
/// it holds in the workspace with security off, and not once security is on.
#[test]
fn a_turn_judges_whether_a_click_still_confirms_the_sandbox_switch() {
    let (mut svc, wid) = founder();
    svc.set_local_consent_provider(Some(Hand::new(true)));
    let chat = svc.create_chat("t", wid, "rt").unwrap();
    let trigger = Uuid::new_v4();
    assert!(svc.unsandboxed_turn_facts(wid, chat.id, trigger, None).unwrap().by_hand);
    let key = SoftAuthenticator::es256();
    let account = svc.author().account_id.unwrap();
    svc.register_passkey(wid, key.credential(account, "k"), &|req| Ok(key.get(&req.challenge))).unwrap();
    assert!(!svc.unsandboxed_turn_facts(wid, chat.id, trigger, None).unwrap().by_hand);
}

/// Records every passkey request, and refuses it (the person cancelled).
struct Asked(Mutex<Vec<crate::chat_service::PresenceRequest>>);
impl crate::chat_service::PresenceProvider for Asked {
    fn assert(&self, req: &crate::chat_service::PresenceRequest) -> Result<ligus_core::presence::PresenceAssertion, String> {
        self.0.lock().unwrap().push(req.clone());
        Err("cancelled".into())
    }
}

/// The steps local mode doesn't stand in for, and that aren't refused up
/// front as letting someone else in, still ask for a passkey there. No
/// credential exists, so the request says security is off: the desktop
/// shows Turn on security instead of a passkey prompt that can't succeed,
/// and a terminal (or a service with no one to ask) is refused with the
/// security-off sentence. Nothing is written either way. A step local mode
/// stands in for never gets this far.
#[test]
fn a_step_local_mode_cannot_confirm_says_security_is_off() {
    type Step = fn(&mut ChatService, Uuid) -> crate::chat_service::Result<()>;
    let steps: [(&str, Step); 4] = [
        ("memberRemoved", |s, w| s.remove_member(Uuid::nil(), w, "someone")),
        ("deviceRevoked", |s, w| s.revoke_device(Uuid::nil(), w, Uuid::new_v4())),
        ("accountKeyRotated", |s, w| s.rotate_account_key(SigningKeypair::generate().unwrap(), workspace_config_session_id(w), w).map(|_| ())),
        ("postQuantumSealsRequired", |s, w| s.set_pq_required(w, false).1),
    ];
    for (kind, step) in steps {
        let (mut svc, wid) = founder();
        let hand = Hand::new(true);
        let asked = Arc::new(Asked(Mutex::new(Vec::new())));
        svc.set_local_consent_provider(Some(hand.clone()));
        svc.set_presence_provider(Some(asked.clone()));
        let before = config_log(&svc, wid).len();
        assert!(step(&mut svc, wid).is_err(), "{kind}");
        let reqs = asked.0.lock().unwrap().clone();
        assert_eq!(reqs.len(), 1, "{kind}");
        assert_eq!(reqs[0].kind, kind);
        assert!(reqs[0].security_off && reqs[0].credential_ids.is_empty(), "{kind}");
        assert_eq!(hand.count(), 0, "{kind}: a click never stands in for it");
        assert_eq!(config_log(&svc, wid).len(), before, "{kind}");
        assert!(svc.local_mode(wid).unwrap());

        // With no one to ask: the security-off sentence, not "needs a passkey".
        let (mut svc, wid) = founder();
        svc.set_local_consent_provider(Some(Hand::new(true)));
        let err = step(&mut svc, wid).unwrap_err().to_string();
        assert!(err.contains(SECURITY_OFF), "{kind}: {err}");
    }

    // What local mode stands in for asks for a click, never a passkey.
    let (mut svc, wid) = founder();
    let hand = Hand::new(true);
    let asked = Arc::new(Asked(Mutex::new(Vec::new())));
    svc.set_local_consent_provider(Some(hand.clone()));
    svc.set_presence_provider(Some(asked.clone()));
    remove_agent(&mut svc, wid).unwrap();
    assert_eq!((hand.count(), asked.0.lock().unwrap().len()), (1, 0));
    // And a gated step is refused before any request.
    let d = svc.device_id();
    let err = svc.revoke_device(Uuid::nil(), wid, d).unwrap_err().to_string();
    assert!(err.contains(SECURITY_OFF), "{err}");
    assert_eq!(asked.0.lock().unwrap().len(), 0);
}

/// Once security is on, the same step is an ordinary passkey request.
#[test]
fn with_security_on_the_request_is_an_ordinary_passkey_request() {
    let (mut svc, wid) = founder();
    let key = SoftAuthenticator::es256();
    let account = svc.author().account_id.unwrap();
    svc.register_passkey(wid, key.credential(account, "k"), &|req| Ok(key.get(&req.challenge))).unwrap();
    let asked = Arc::new(Asked(Mutex::new(Vec::new())));
    svc.set_presence_provider(Some(asked.clone()));
    assert!(svc.remove_member(Uuid::nil(), wid, "someone").is_err());
    let reqs = asked.0.lock().unwrap().clone();
    assert_eq!(reqs.len(), 1);
    assert!(!reqs[0].security_off);
    assert_eq!(reqs[0].credential_ids.len(), 1);
}
