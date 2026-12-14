//! Local mode (`authz::local_mode`): one person on one computer with no
//! passkey yet can use the workspace; nobody else ever uses that path, a
//! passkey (or anyone else joining) ends it for good, and an end can't be
//! dodged by backdating.

use std::collections::{BTreeMap, BTreeSet};

use ligus_core::authz::local_mode::{self, LocalMode, LOCAL_END_REFUSAL, LOCAL_END_SIGNER, RAISE_RULES_FIRST};
use ligus_core::authz::{self, Ctx, Decision, DenyReason, PRESENCE_REQUIRED};
use ligus_core::crypto::{sign_envelope, DeviceCertificate, SigAlg, SigningKeypair};
use ligus_core::testkit::{Person, SignedWorld};
use ligus_core::watermark::{heads_of, Watermark};
use ligus_core::workspace_repo::{repo_id, WorkspaceRepo};
use ligus_core::{
    project_config, workspace_config_session_id, ActionProposal, CfgFrontier, ProposalApproval, ProposalStatus, SessionEvent,
    SessionEventEnvelope, Timestamp, Verdict, WorkspaceRole,
};
use uuid::Uuid;

// ---- a workspace in local mode ----

/// A workspace founded by `names[0]` that never registered a credential:
/// the seed, the founder's identity and the genesis rules set (what the
/// desktop's first run writes when the passkey is skipped). The others
/// exist but aren't members.
fn local_world(names: &[&str]) -> SignedWorld {
    local_world_of(names.iter().map(|n| Person::new(n)).collect())
}

fn local_world_of(people: Vec<Person>) -> SignedWorld {
    let founder = people[0].name.clone();
    let people: BTreeMap<String, Person> = people.into_iter().map(|p| (p.name.clone(), p)).collect();
    let mut w = SignedWorld { wid: Uuid::new_v4(), clock: 0, cfg: Vec::new(), chats: BTreeMap::new(), people: std::sync::Arc::new(people), kinds: BTreeMap::new() };
    let mut seed = ligus_core::ChatSession::new("", w.wid, "");
    seed.id = workspace_config_session_id(w.wid);
    seed.creator_actor_id = founder.clone();
    seed.members = vec![w.people[&founder].member(WorkspaceRole::Owner)];
    w.push_bare(&founder, SessionEvent::SessionSnapshot { session: Box::new(seed) });
    w.publish_identity(&founder);
    w.push_bare(&founder, SessionEvent::WorkspaceRulesSet { version: 2, presence: None });
    w
}

fn device_of(w: &SignedWorld, name: &str) -> Uuid {
    w.people[name].device_id
}

fn repo(name: &str) -> WorkspaceRepo {
    let canonical = format!("github.com/example/{name}");
    WorkspaceRepo {
        id: repo_id(&canonical),
        canonical,
        display_name: name.into(),
        forge_kind: "github".into(),
        default_branch: "main".into(),
        root_commit: None,
        scratch: false,
    }
}

/// Config payloads of the allowlist that need presence here (each with a
/// fresh id, so they can be written more than once).
fn eligible_config_payloads() -> Vec<(&'static str, SessionEvent)> {
    let mut agent = ligus_core::WorkspaceAgent::new("coder", "claude-code");
    agent.host_id = Uuid::new_v4().to_string();
    vec![
        ("agentUpserted", SessionEvent::AgentUpserted { agent }),
        ("agentRemoved", SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() }),
        ("workspaceRuntimeRemoved", SessionEvent::WorkspaceRuntimeRemoved { runtime_id: "rt".into() }),
        ("workspaceRepoAdded", SessionEvent::WorkspaceRepoAdded { repo: repo(&Uuid::new_v4().simple().to_string()) }),
        ("workspaceSandboxSet", SessionEvent::WorkspaceSandboxSet { grants: Default::default(), unsandboxed_turns: None }),
        ("workflowDefinitionsUpdated", SessionEvent::WorkflowDefinitionsUpdated { definitions: vec![] }),
        ("attachmentPolicySet", SessionEvent::AttachmentPolicySet { policy: ligus_core::attachment::AttachmentPolicy::recommended() }),
        ("attachmentHashUnblocked", SessionEvent::AttachmentHashUnblocked { sha256: "ab".repeat(32) }),
    ]
}

/// The verdicts of every log of `w`, and the config timeline's fingerprint.
fn verdicts_of(cfg: &[SessionEventEnvelope], chats: &BTreeMap<Uuid, Vec<SessionEventEnvelope>>) -> (BTreeMap<Uuid, Verdict>, u64) {
    let (_, t) = project_config(cfg, None, None);
    let mut v = ligus_core::fold_decisions(cfg, None, None, ligus_core::WorkspaceAuthz::Unchecked);
    for log in chats.values() {
        v.extend(ligus_core::fold_decisions(log, None, None, ligus_core::WorkspaceAuthz::Timeline(&t)));
    }
    (v, t.fingerprint())
}

/// How the config fold judges `env` as the next event of `w`'s config log.
fn judge(w: &SignedWorld, env: &SessionEventEnvelope) -> authz::Judged {
    let (config, t) = project_config(&w.cfg, None, None);
    let config = config.unwrap();
    let ctx = Ctx { fold: &config, running: t.current(), workspace: None, trusted: false, checked: false, local_allowed: true };
    authz::authorize_judged(env, &ctx)
}

fn denied_for(j: &authz::Judged, why: &str) -> bool {
    j.decision == Decision::Deny(DenyReason(why.into())) && !j.via_local_mode
}

/// Re-sign `env` as device `id` with `key` (stamped as that device too).
fn resign(env: &mut SessionEventEnvelope, id: Uuid, key: &SigningKeypair) {
    if let Some(s) = env.actor_stamp.as_mut() {
        s.actor.device_id = Some(id);
    }
    env.clear_raw();
    sign_envelope(env, id, key);
}

fn new_device() -> (Uuid, SigningKeypair) {
    let k = SigningKeypair::generate().unwrap();
    (ligus_core::crypto::device_id_for(SigAlg::Ed25519, &k.public_key_bytes()), k)
}

/// The founder's watermark at the head: their device's heads on every log.
fn founder_watermark(w: &SignedWorld, name: &str) -> Vec<Watermark> {
    let me: BTreeSet<Uuid> = [device_of(w, name)].into_iter().collect();
    let mut out = heads_of(&w.cfg, workspace_config_session_id(w.wid), &me);
    for (id, log) in &w.chats {
        out.extend(heads_of(log, *id, &me));
    }
    out
}

fn workflow_proposal(id: Uuid) -> ActionProposal {
    let mut p = ActionProposal::file_diff("p", "planner", "diff --git a/f b/f\n+1\n".into(), vec!["f".into()]);
    p.id = id;
    p.created_at = Timestamp::epoch();
    p.status = ProposalStatus::Open;
    p.workflow = Some(Box::new(ligus_core::workflow::WorkflowDefinition {
        id: Uuid::new_v4(),
        name: "wf".into(),
        description: String::new(),
        input_label: None,
        nodes: vec![],
        created_at: Timestamp::epoch(),
        disabled: false,
    }));
    p
}

fn vote(by: &str, p: &ActionProposal) -> SessionEvent {
    SessionEvent::ProposalVoteCast {
        proposal_id: p.id,
        approval: ProposalApproval {
            actor_id: by.into(),
            role: WorkspaceRole::Owner,
            approved: true,
            created_at: Timestamp::epoch(),
            diff_digest: Some(ligus_core::authz::votes::diff_digest(p)),
        },
    }
}

fn approvals(w: &SignedWorld, chat: Uuid, id: Uuid) -> usize {
    w.state(chat).proposals.iter().find(|p| p.id == id).map(|p| p.approvals.len()).unwrap_or(0)
}

// ---- 1, 2: what local mode lets the founder do ----

#[test]
fn a_solo_founder_without_a_passkey_is_in_local_mode() {
    let w = local_world(&["owner"]);
    assert_eq!(w.roster().local, LocalMode::Solo { device: device_of(&w, "owner") });
    assert!(!w.roster().local_ended_explicitly);
    assert!(w.timeline().local_end().is_none());
    // A workspace whose founder registered a credential at genesis never
    // used local mode: its end is that registration (an implicit one).
    let secured = SignedWorld::genesis(&["owner"], None);
    assert_eq!(secured.roster().local, LocalMode::Off);
    let end = secured.timeline().local_end().cloned().expect("the registration ends it");
    assert!(!end.explicit);
    assert!(secured.timeline().local_path().is_empty());
}

#[test]
fn every_allowlisted_config_kind_stands_without_presence_in_local_mode() {
    for (kind, payload) in eligible_config_payloads() {
        // Secured: the same bare event is refused for want of presence (so
        // it really is one local mode stands in for).
        let mut secured = SignedWorld::genesis(&["owner"], None);
        let env = secured.draft("owner", None, payload.clone(), None);
        assert!(denied_for(&judge(&secured, &env), PRESENCE_REQUIRED), "{kind}: needs presence once secured");
        let id = secured.push_env(None, env);
        assert_eq!(secured.verdict(id), Verdict::Denied, "{kind}");

        let mut w = local_world(&["owner"]);
        let env = w.draft("owner", None, payload, None);
        let j = judge(&w, &env);
        assert_eq!(j.decision, Decision::Allow, "{kind}");
        assert!(j.via_local_mode, "{kind}: stood through local mode");
        let id = w.push_env(None, env);
        assert_eq!(w.verdict(id), Verdict::Allowed, "{kind}");
        assert!(w.timeline().local_path().contains(&(id, 0)), "{kind}");
        // Still in local mode afterwards.
        assert!(matches!(w.roster().local, LocalMode::Solo { .. }), "{kind}");
    }
}

#[test]
fn a_vote_on_a_gated_proposal_stands_in_local_mode_on_a_chat() {
    let mut w = local_world(&["owner"]);
    let chat = w.chat("owner", "c");
    let p = workflow_proposal(Uuid::new_v4());
    w.say(chat, "owner", SessionEvent::ProposalUpserted { proposal: p.clone() });
    let v = w.say(chat, "owner", vote("owner", &p));
    assert_eq!(w.verdict(v), Verdict::Allowed);
    assert_eq!(approvals(&w, chat, p.id), 1);
    // Secured, the same bare vote doesn't count.
    let mut s = SignedWorld::genesis(&["owner"], None);
    let chat = s.chat("owner", "c");
    s.say(chat, "owner", SessionEvent::ProposalUpserted { proposal: p.clone() });
    let v = s.say(chat, "owner", vote("owner", &p));
    assert_eq!(s.verdict(v), Verdict::Denied);
    assert_eq!(approvals(&s, chat, p.id), 0);
}

#[test]
fn a_reporter_shaped_workspace_needs_no_migration() {
    // Founded without a passkey by an older build, folded by this one: the
    // founder's computer adds a repo and removes an agent right away.
    let mut w = local_world(&["owner"]);
    for _ in 0..3 {
        w.say_config_bare("owner");
    }
    let repo = w.push_bare("owner", SessionEvent::WorkspaceRepoAdded { repo: repo("app") });
    let gone = w.push_bare("owner", SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() });
    assert_eq!(w.verdict(repo), Verdict::Allowed);
    assert_eq!(w.verdict(gone), Verdict::Allowed);
}

trait SayConfig {
    fn say_config_bare(&mut self, by: &str) -> Uuid;
}
impl SayConfig for SignedWorld {
    /// A config event that needs nothing (the workspace's name).
    fn say_config_bare(&mut self, by: &str) -> Uuid {
        self.push_bare(by, SessionEvent::SessionTitleChanged { title: "Acme".into() })
    }
}

// ---- 3 to 7: nobody else uses the path ----

#[test]
fn a_second_member_ends_it_for_good_even_after_they_leave() {
    let mut w = local_world(&["owner", "bea"]);
    // Nobody joins in local mode: an admission needs presence.
    let bea = w.member_of("bea", WorkspaceRole::Contributor);
    let bare = w.push_bare("owner", SessionEvent::MemberAdded { member: bea.clone(), invite: None, proof: None });
    assert_eq!(w.verdict(bare), Verdict::Denied);
    assert!(matches!(w.roster().local, LocalMode::Solo { .. }));
    // With the founder's passkey (which ends it) Bea joins.
    w.register_recovery("owner");
    w.admit("owner", "bea", WorkspaceRole::Admin);
    assert_eq!(w.roster().local, LocalMode::Off);
    let bea_bare = w.push_bare("bea", SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() });
    assert_eq!(w.verdict(bea_bare), Verdict::Denied, "the second member's device needs real presence");
    // Bea is removed: still off.
    w.push("owner", SessionEvent::MemberRemoved { member_id: "bea".into(), watermark: vec![] });
    assert_eq!(w.roster().local, LocalMode::Off);
    let owner_bare = w.push_bare("owner", SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() });
    assert_eq!(w.verdict(owner_bare), Verdict::Denied);
}

#[test]
fn a_second_computer_of_the_founder_ends_it_for_both() {
    let mut w = local_world(&["owner"]);
    let (laptop, key) = new_device();
    // Before: the laptop's own bare event never qualifies (not the seed
    // device), even while local mode holds.
    let mut early = w.draft("owner", None, SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() }, None);
    resign(&mut early, laptop, &key);
    assert!(!judge(&w, &early).via_local_mode);
    assert_ne!(judge(&w, &early).decision, Decision::Allow);
    // The founder's desktop certifies the laptop (no passkey needed yet).
    let cert = DeviceCertificate::issue(&w.people["owner"].account, w.people["owner"].account_id, &key.public_key_bytes(), Timestamp::epoch());
    let c = w.push_bare("owner", SessionEvent::DeviceCertificateAdded { certificate: cert });
    assert_eq!(w.verdict(c), Verdict::Allowed);
    assert_eq!(w.roster().local, LocalMode::Off, "another computer ends local mode");
    let end = w.timeline().local_end().cloned().unwrap();
    assert!(!end.explicit);
    let desk = w.push_bare("owner", SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() });
    assert_eq!(w.verdict(desk), Verdict::Denied, "the seed computer lost the path");
    let mut late = w.draft("owner", None, SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() }, None);
    resign(&mut late, laptop, &key);
    let late = w.push_env(None, late);
    assert_eq!(w.verdict(late), Verdict::Denied, "so did the laptop");
}

#[test]
fn a_phone_is_never_added_in_local_mode() {
    let mut w = local_world(&["owner"]);
    let phone = ligus_core::testkit::Phone::new();
    let cert = w.phone_certificate("owner", &phone);
    let env = w.draft("owner", None, SessionEvent::DeviceCertificateAdded { certificate: cert.clone() }, None);
    assert!(denied_for(&judge(&w, &env), PRESENCE_REQUIRED), "a phone needs its person's passkey");
    let id = w.push_env(None, env);
    assert_eq!(w.verdict(id), Verdict::Denied);
    assert!(matches!(w.roster().local, LocalMode::Solo { .. }));
    // Were it ever allowed, it would end local mode.
    let any = w.cfg.last().unwrap().clone();
    assert!(local_mode::closes(&SessionEvent::DeviceCertificateAdded { certificate: cert }, &any, "owner", device_of(&w, "owner")));
}

#[test]
fn agents_runtimes_and_other_names_never_qualify() {
    let w0 = local_world(&["owner", "bea"]);
    let payload = SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() };
    // A runtime effect of the founder's own device.
    let mut w = w0.clone();
    let mut env = w.draft("owner", None, payload.clone(), None);
    env.actor_stamp.as_mut().unwrap().runtime_effect = true;
    w.finish(&mut env, "owner", None);
    assert!(!judge(&w, &env).via_local_mode);
    assert_ne!(judge(&w, &env).decision, Decision::Allow);
    // Stamped as an agent.
    let mut env = w.draft("owner", None, payload.clone(), None);
    env.actor_stamp.as_mut().unwrap().actor.kind = ligus_core::ActorKind::Agent;
    w.finish(&mut env, "owner", None);
    assert_ne!(judge(&w, &env).decision, Decision::Allow);
    assert!(!judge(&w, &env).via_local_mode);
    // Another actor id on the founder's device.
    let mut env = w.draft("owner", None, payload.clone(), None);
    env.actor_stamp.as_mut().unwrap().actor.id = "bea".into();
    w.finish(&mut env, "owner", None);
    assert_ne!(judge(&w, &env).decision, Decision::Allow);
    // The founder's id under a foreign account.
    let mut env = w.draft("owner", None, payload.clone(), None);
    env.actor_stamp.as_mut().unwrap().actor.account_id = Some(Uuid::new_v4());
    w.finish(&mut env, "owner", None);
    assert_ne!(judge(&w, &env).decision, Decision::Allow);
    // The predicate itself, directly.
    let at = w.roster();
    let honest = w.draft("owner", None, payload, None);
    assert!(local_mode::substitutes_presence(&honest, &at, true));
    assert!(!local_mode::substitutes_presence(&honest, &at, false), "an uncovered event never uses the path");
}

#[test]
fn what_changes_who_is_in_or_which_keys_count_still_needs_a_passkey() {
    let w = local_world(&["owner", "bea"]);
    let owner = &w.people["owner"];
    let bea = w.member_of("bea", WorkspaceRole::Contributor);
    let (other, _) = new_device();
    let never = vec![
        ("memberAdded", SessionEvent::MemberAdded { member: bea, invite: None, proof: None }),
        ("memberRoleChanged", SessionEvent::MemberRoleChanged {
            change: ligus_core::MemberRoleChange { member_id: "owner".into(), old_role: WorkspaceRole::Owner, new_role: WorkspaceRole::Owner },
            watermark: vec![],
        }),
        ("joinApproved", SessionEvent::JoinApproved { subject: ligus_core::authorization::invite_subject(Uuid::new_v4()), admission: None, redeem_key: None }),
        ("deviceRevoked", SessionEvent::DeviceRevoked { device_id: other, watermark: vec![] }),
        // The relying party (a raise of the version alone is `rules_raise`).
        ("workspaceRulesSet", SessionEvent::WorkspaceRulesSet { version: 2, presence: Some(ligus_core::presence::PresencePolicy::for_rp("example.org")) }),
        ("postQuantumSealsRequired", SessionEvent::PostQuantumSealsRequired { on: false }),
        ("passkeyRemoved", SessionEvent::PasskeyRemoved { account_id: owner.account_id, credential_id: "x".into() }),
    ];
    for (kind, payload) in never {
        assert!(!local_mode::eligible_kind(&payload), "{kind}");
        let mut w = w.clone();
        let env = w.draft("owner", None, payload, None);
        let j = judge(&w, &env);
        assert!(denied_for(&j, PRESENCE_REQUIRED), "{kind}: {j:?}");
        let id = w.push_env(None, env);
        assert_eq!(w.verdict(id), Verdict::Denied, "{kind}");
    }
}

// ---- 8: a passkey closes it forever ----

#[test]
fn a_passkey_ends_it_and_removing_every_credential_doesnt_reopen_it() {
    use ligus_core::presence::soft::SoftAuthenticator;
    let mut w = local_world(&["owner"]);
    // A passkey (it proves itself with the founder's grant).
    let key = SoftAuthenticator::es256();
    let cred = key.credential(w.people["owner"].account_id, "");
    let mut env = w.draft("owner", None, SessionEvent::PasskeyRegistered { credential: cred.clone() }, None);
    let a = key.get(&ligus_core::presence::challenge(&env));
    w.finish(&mut env, "owner", Some(a));
    let reg = w.push_env(None, env);
    assert_eq!(w.verdict(reg), Verdict::Allowed);
    assert_eq!(w.roster().local, LocalMode::Off);
    // Removing it (with its own presence) leaves no credential at all...
    let mut env = w.draft("owner", None, SessionEvent::PasskeyRemoved { account_id: w.people["owner"].account_id, credential_id: cred.credential_id.clone() }, None);
    let a = key.get(&ligus_core::presence::challenge(&env));
    w.finish(&mut env, "owner", Some(a));
    let rm = w.push_env(None, env);
    assert_eq!(w.verdict(rm), Verdict::Allowed);
    assert!(w.roster().passkeys.values().all(|m| m.is_empty()));
    // ...and local mode stays off.
    assert_eq!(w.roster().local, LocalMode::Off);
    let bare = w.push_bare("owner", SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() });
    assert_eq!(w.verdict(bare), Verdict::Denied);
    // A recovery key ends it the same way.
    let mut r = local_world(&["owner"]);
    r.register_recovery("owner");
    assert_eq!(r.roster().local, LocalMode::Off);
}

// ---- 9: LocalModeEnded ----

#[test]
fn local_mode_is_ended_once_by_the_founder_from_the_seed_computer_on_the_config_log() {
    let w0 = local_world(&["owner", "bea"]);
    let owner_dev = device_of(&w0, "owner");
    let cfg = workspace_config_session_id(w0.wid);
    let ok_wm = vec![Watermark { signer: owner_dev, log: cfg, heads: vec![w0.cfg.last().unwrap().event_id], gaps: vec![] }];

    // From another computer: refused.
    let mut w = w0.clone();
    let (other, key) = new_device();
    let mut env = w.draft("owner", None, SessionEvent::LocalModeEnded { watermark: vec![] }, None);
    resign(&mut env, other, &key);
    assert_eq!(judge(&w, &env).decision, Decision::Deny(DenyReason(LOCAL_END_SIGNER.into())));
    // By someone else (not even a member).
    let env = w.draft("bea", None, SessionEvent::LocalModeEnded { watermark: vec![] }, None);
    assert_ne!(judge(&w, &env).decision, Decision::Allow);
    // A watermark naming another signer, or too many heads.
    let env = w.draft("owner", None, SessionEvent::LocalModeEnded { watermark: vec![Watermark { signer: other, log: cfg, heads: vec![Uuid::new_v4()], gaps: vec![] }] }, None);
    assert_ne!(judge(&w, &env).decision, Decision::Allow);
    let heads: Vec<Uuid> = (0..ligus_core::watermark::MAX_HEADS + 1).map(|_| Uuid::new_v4()).collect();
    let env = w.draft("owner", None, SessionEvent::LocalModeEnded { watermark: vec![Watermark { signer: owner_dev, log: cfg, heads, gaps: vec![] }] }, None);
    assert_ne!(judge(&w, &env).decision, Decision::Allow);
    // On a chat log: refused.
    let chat = w.chat("owner", "c");
    let id = w.say(chat, "owner", SessionEvent::LocalModeEnded { watermark: vec![] });
    assert_eq!(w.verdict(id), Verdict::Denied);
    assert!(matches!(w.roster().local, LocalMode::Solo { .. }));

    // The founder, from the seed computer: allowed, once.
    let first = w.push_bare("owner", SessionEvent::LocalModeEnded { watermark: ok_wm.clone() });
    assert_eq!(w.verdict(first), Verdict::Allowed);
    assert_eq!(w.roster().local, LocalMode::Off);
    assert!(w.roster().local_ended_explicitly);
    let end = w.timeline().local_end().cloned().unwrap();
    assert!(end.explicit);
    assert_eq!(end.watermark, ok_wm);
    let env = w.draft("owner", None, SessionEvent::LocalModeEnded { watermark: vec![] }, None);
    assert_eq!(judge(&w, &env).decision, Decision::Deny(DenyReason(LOCAL_END_REFUSAL.into())));
    let second = w.push_env(None, env);
    assert_eq!(w.verdict(second), Verdict::Denied);
    // A workspace that never was in local mode can't end it either.
    let mut s = SignedWorld::genesis(&["owner"], None);
    let env = s.draft("owner", None, SessionEvent::LocalModeEnded { watermark: vec![] }, None);
    assert_eq!(judge(&s, &env).decision, Decision::Deny(DenyReason(LOCAL_END_REFUSAL.into())));
    let id = s.push_env(None, env);
    assert_eq!(s.verdict(id), Verdict::Denied);
}

// ---- 10 to 13: replay and backdating after the end ----

/// A local world where the founder wrote two local-path config events and
/// a local-path vote on a chat, then turned security on the way the
/// runtime does: `LocalModeEnded` naming its heads, then a recovery key.
struct Ended {
    w: SignedWorld,
    chat: Uuid,
    honest_cfg: Vec<Uuid>,
    honest_vote: Uuid,
    proposal: ActionProposal,
    before_end: CfgFrontier,
}

fn ended() -> Ended {
    let mut w = local_world(&["owner"]);
    let honest_cfg = vec![
        w.push_bare("owner", SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() }),
        w.push_bare("owner", SessionEvent::WorkspaceSandboxSet { grants: Default::default(), unsandboxed_turns: None }),
    ];
    let chat = w.chat("owner", "c");
    let proposal = workflow_proposal(Uuid::new_v4());
    w.say(chat, "owner", SessionEvent::ProposalUpserted { proposal: proposal.clone() });
    let honest_vote = w.say(chat, "owner", vote("owner", &proposal));
    let before_end = w.head().unwrap();
    let wm = founder_watermark(&w, "owner");
    w.push_bare("owner", SessionEvent::LocalModeEnded { watermark: wm });
    w.register_recovery("owner");
    Ended { w, chat, honest_cfg, honest_vote, proposal, before_end }
}

#[test]
fn honest_history_stands_after_an_explicit_end() {
    let e = ended();
    for id in &e.honest_cfg {
        assert_eq!(e.w.verdict(*id), Verdict::Allowed);
    }
    assert_eq!(e.w.verdict(e.honest_vote), Verdict::Allowed);
    assert_eq!(approvals(&e.w, e.chat, e.proposal.id), 1);
    assert_eq!(e.w.roster().local, LocalMode::Off);
}

#[test]
fn a_backdated_config_event_of_the_seed_computer_is_denied_after_an_explicit_end() {
    let mut e = ended();
    // Whoever holds the seed computer's key after the end signs a sandbox
    // change named before the end (an old log head) and without presence.
    let mut late = e.w.draft("owner", None, SessionEvent::WorkspaceSandboxSet { grants: Default::default(), unsandboxed_turns: None }, None);
    ligus_core::lamport::stamp_back(&mut late, &e.w.cfg, 3);
    late.event_id = Uuid::from_u128(7);
    e.w.finish(&mut late, "owner", None);
    let late = e.w.push_env(None, late);
    assert_eq!(e.w.verdict(late), Verdict::Denied, "uncovered: withdrawn in the second pass");
    for id in &e.honest_cfg {
        assert_eq!(e.w.verdict(*id), Verdict::Allowed, "honest history stands");
    }
}

#[test]
fn a_backdated_chat_vote_of_the_seed_computer_is_denied_after_an_explicit_end() {
    let mut e = ended();
    // A second proposal filed before the end, voted on after it, claiming a
    // frontier before the end.
    let p2 = workflow_proposal(Uuid::new_v4());
    let mut filed = e.w.draft("owner", Some(e.chat), SessionEvent::ProposalUpserted { proposal: p2.clone() }, Some(e.before_end));
    e.w.finish(&mut filed, "owner", None);
    e.w.push_env(Some(e.chat), filed);
    let mut forged = e.w.draft("owner", Some(e.chat), vote("owner", &p2), Some(e.before_end));
    e.w.finish(&mut forged, "owner", None);
    let forged = e.w.push_env(Some(e.chat), forged);
    assert_eq!(e.w.verdict(forged), Verdict::Denied, "not reachable from the end's chat heads");
    assert_eq!(approvals(&e.w, e.chat, p2.id), 0);
    // The honest pre-end vote still counts.
    assert_eq!(e.w.verdict(e.honest_vote), Verdict::Allowed);
    assert_eq!(approvals(&e.w, e.chat, e.proposal.id), 1);
}

#[test]
fn an_implicit_end_vouches_for_nothing() {
    // A legacy-shaped log: local-path events, then a recovery key with no
    // `LocalModeEnded` (what a build before local mode wrote). Those builds
    // deny the bare events, and so does this one: a peer of either build
    // folds the log the same way.
    let mut w = local_world(&["owner"]);
    let honest = w.push_bare("owner", SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() });
    let chat = w.chat("owner", "c");
    let p = workflow_proposal(Uuid::new_v4());
    w.say(chat, "owner", SessionEvent::ProposalUpserted { proposal: p.clone() });
    let chat_vote = w.say(chat, "owner", vote("owner", &p));
    w.register_recovery("owner");
    let end = w.timeline().local_end().cloned().unwrap();
    assert!(!end.explicit);
    assert!(end.watermark.is_empty(), "an implicit end names no heads");
    assert_eq!(w.verdict(honest), Verdict::Denied, "as builds before local mode fold it");
    assert_eq!(w.verdict(chat_vote), Verdict::Denied, "an implicit end names no chat heads");
    // A backdated config event off that chain is denied.
    let mut late = w.draft("owner", None, SessionEvent::WorkspaceSandboxSet { grants: Default::default(), unsandboxed_turns: None }, None);
    ligus_core::lamport::stamp_back(&mut late, &w.cfg, 2);
    late.event_id = Uuid::from_u128(7);
    if let Some(s) = late.actor_stamp.as_mut() {
        s.prev = None;
    }
    w.finish(&mut late, "owner", None);
    let late = w.push_env(None, late);
    assert_eq!(w.verdict(late), Verdict::Denied);
    assert_eq!(w.verdict(honest), Verdict::Denied);
}

/// A raise that a denied local-path raise blocked in the positional pass
/// stands through local mode once that raise is withdrawn; an implicit end
/// withdraws it too, so the log folds the rules as builds before local mode
/// fold them (both bare raises denied, rules 2).
#[test]
fn an_implicit_end_withdraws_a_raise_that_only_stood_once_an_earlier_one_was_withdrawn() {
    let mut w = local_world(&["owner"]);
    let six = w.push_bare("owner", SessionEvent::WorkspaceRulesSet { version: authz::RULES_V6, presence: None });
    let five = w.push_bare("owner", SessionEvent::WorkspaceRulesSet { version: authz::RULES_V5, presence: None });
    w.register_recovery("owner");
    assert!(!w.timeline().local_end().unwrap().explicit);
    assert_eq!(w.verdict(six), Verdict::Denied);
    assert_eq!(w.verdict(five), Verdict::Denied, "an implicit end vouches for nothing");
    assert_eq!(w.roster().rules, authz::RULES_GENESIS);
    assert!(!w.roster().rules_local);
    assert_order_free(&w, "raises withdrawn in turn");
}

#[test]
fn replaying_a_covered_event_is_a_duplicate_and_a_new_id_is_denied() {
    let mut e = ended();
    let original = e.w.cfg.iter().find(|x| x.event_id == e.honest_cfg[1]).cloned().unwrap();
    let before = verdicts_of(&e.w.cfg, &e.w.chats);
    e.w.push_env(None, original.clone());
    let after = verdicts_of(&e.w.cfg, &e.w.chats);
    assert_eq!(before.0, after.0, "the exact bytes again change nothing");
    // The same payload under a new id at the same old position.
    let mut copy = original;
    copy.event_id = Uuid::from_u128(9);
    copy.id = Uuid::new_v4();
    let p = &e.w.people["owner"];
    copy.clear_raw();
    sign_envelope(&mut copy, p.device_id, &p.device);
    let copy = e.w.push_env(None, copy);
    assert_eq!(e.w.verdict(copy), Verdict::Denied);
    assert_eq!(e.w.verdict(e.honest_cfg[1]), Verdict::Allowed);
}

// ---- 14, 15: determinism ----

fn shuffled(v: &[SessionEventEnvelope], seed: u64) -> Vec<SessionEventEnvelope> {
    let mut out = v.to_vec();
    let mut s = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    for i in (1..out.len()).rev() {
        s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        out.swap(i, (s >> 33) as usize % (i + 1));
    }
    out
}

fn assert_order_free(w: &SignedWorld, what: &str) {
    let base = verdicts_of(&w.cfg, &w.chats);
    let (_, t) = project_config(&w.cfg, None, None);
    for seed in 0..50 {
        let cfg = shuffled(&w.cfg, seed);
        let chats = w.chats.iter().map(|(k, v)| (*k, shuffled(v, seed + 1000))).collect();
        assert_eq!(verdicts_of(&cfg, &chats), base, "{what}: delivery order {seed}");
        let (_, t2) = project_config(&cfg, None, None);
        assert_eq!(t2.local_end(), t.local_end(), "{what}: {seed}");
    }
}

/// The fingerprint keys cached projections: it doesn't depend on delivery order.
#[test]
fn the_timeline_fingerprint_is_order_free() {
    let mut w = SignedWorld::genesis(&["owner", "ada"], None);
    w.admit("owner", "ada", WorkspaceRole::Admin);
    w.push("owner", SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() });
    let base = verdicts_of(&w.cfg, &w.chats).1;
    for seed in 0..20 {
        assert_eq!(verdicts_of(&shuffled(&w.cfg, seed), &w.chats).1, base, "{seed}");
    }
}

#[test]
fn every_scenario_folds_the_same_in_any_delivery_order() {
    let mut e = ended();
    assert_order_free(&e.w, "explicit end");
    let mut late = e.w.draft("owner", None, SessionEvent::WorkspaceSandboxSet { grants: Default::default(), unsandboxed_turns: None }, None);
    ligus_core::lamport::stamp_back(&mut late, &e.w.cfg, 3);
    e.w.finish(&mut late, "owner", None);
    e.w.push_env(None, late);
    assert_order_free(&e.w, "explicit end and a backdated event");

    let mut w = local_world(&["owner"]);
    for (_, p) in eligible_config_payloads() {
        w.push_bare("owner", p);
    }
    assert_order_free(&w, "local mode");
    w.register_recovery("owner");
    w.push_bare("owner", SessionEvent::AgentRemoved { agent_id: Uuid::new_v4() });
    assert_order_free(&w, "implicit end");

    let mut w = local_world(&["owner"]);
    let (_, key) = new_device();
    let cert = DeviceCertificate::issue(&w.people["owner"].account, w.people["owner"].account_id, &key.public_key_bytes(), Timestamp::epoch());
    w.push_bare("owner", SessionEvent::WorkspaceRepoAdded { repo: repo("a") });
    w.push_bare("owner", SessionEvent::DeviceCertificateAdded { certificate: cert });
    w.push_bare("owner", SessionEvent::WorkspaceRepoAdded { repo: repo("b") });
    assert_order_free(&w, "a second computer");
}

/// I1: an end's verdict never depends on what stood through local mode.
/// The same history is written twice, once without the local-path events:
/// every closing event folds the same in both.
#[test]
fn closing_verdicts_never_depend_on_local_path_events() {
    #[derive(Clone, Copy, Debug)]
    enum Op {
        Eligible(u8),
        // A bare rules raise: on the local path, and judged against the
        // version an earlier raise left.
        Raise(u8),
        SecondComputer,
        Recovery,
        End,
        Title,
    }
    let start = local_world(&["owner"]);
    for seed in 0..400u64 {
        let mut s = seed.wrapping_mul(2862933555777941757).wrapping_add(3037000493);
        let mut next = || {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (s >> 33) as u8
        };
        let ops: Vec<Op> = (0..10)
            .map(|_| match next() % 10 {
                0..=3 => Op::Eligible(next()),
                9 => Op::Raise(next()),
                4 => Op::SecondComputer,
                5 => Op::Recovery,
                6 => Op::End,
                _ => Op::Title,
            })
            .collect();
        let (mut with, mut without) = (start.clone(), start.clone());
        let mut closing: Vec<(Uuid, Uuid)> = Vec::new();
        let (_, laptop) = new_device();
        for op in &ops {
            match op {
                Op::Eligible(k) => {
                    let ps = eligible_config_payloads();
                    with.push_bare("owner", ps[*k as usize % ps.len()].1.clone());
                }
                Op::Raise(k) => {
                    with.push_bare("owner", SessionEvent::WorkspaceRulesSet { version: 3 + u32::from(*k % 4), presence: None });
                }
                Op::Title => {
                    with.say_config_bare("owner");
                    without.say_config_bare("owner");
                }
                Op::SecondComputer => {
                    let o = &start.people["owner"];
                    let cert = DeviceCertificate::issue(&o.account, o.account_id, &laptop.public_key_bytes(), Timestamp::epoch());
                    let a = with.push_bare("owner", SessionEvent::DeviceCertificateAdded { certificate: cert.clone() });
                    let b = without.push_bare("owner", SessionEvent::DeviceCertificateAdded { certificate: cert });
                    closing.push((a, b));
                }
                Op::Recovery => closing.push((with.register_recovery("owner"), without.register_recovery("owner"))),
                Op::End => {
                    let a = with.push_bare("owner", SessionEvent::LocalModeEnded { watermark: founder_watermark(&with, "owner") });
                    let b = without.push_bare("owner", SessionEvent::LocalModeEnded { watermark: founder_watermark(&without, "owner") });
                    closing.push((a, b));
                }
            }
        }
        let (va, _) = verdicts_of(&with.cfg, &with.chats);
        let (vb, _) = verdicts_of(&without.cfg, &without.chats);
        for (a, b) in &closing {
            assert_eq!(va[a], vb[b], "seed {seed}: {ops:?}");
        }
        assert_eq!(project_config(&with.cfg, None, None).1.local_end().map(|e| e.explicit), project_config(&without.cfg, None, None).1.local_end().map(|e| e.explicit), "seed {seed}");
    }
}

// ---- 16: legacy logs ----

/// Logs written and folded by a build before local mode
/// (`golden/local_mode_legacy.jsonl`): this build folds them to the same
/// verdicts, except the founder's own bare events in a workspace that still
/// has no passkey (which local mode now accepts, by design). Once a passkey
/// is on such a log with no `LocalModeEnded`, nothing changes at all.
#[test]
fn legacy_logs_fold_as_before() {
    const LEGACY: &str = include_str!("golden/local_mode_legacy.jsonl");
    let mut seen = 0;
    for line in LEGACY.lines().filter(|l| !l.trim().is_empty()) {
        let v: serde_json::Value = serde_json::from_str(line).unwrap();
        let name = v["name"].as_str().unwrap().to_string();
        // Each envelope is its own JSON text (its signature covers its bytes).
        let dec = |x: &serde_json::Value| -> Vec<SessionEventEnvelope> {
            x.as_array().unwrap().iter().map(|s| serde_json::from_str(s.as_str().unwrap()).unwrap()).collect()
        };
        let cfg = dec(&v["cfg"]);
        let chats: BTreeMap<Uuid, Vec<SessionEventEnvelope>> = v["chats"].as_object().unwrap().iter().map(|(k, x)| (k.parse().unwrap(), dec(x))).collect();
        let old: BTreeMap<Uuid, String> = serde_json::from_value(v["verdicts"].clone()).unwrap();
        let expect_local: BTreeSet<Uuid> = serde_json::from_value(v["expectLocal"].clone()).unwrap();
        let (now, _) = verdicts_of(&cfg, &chats);
        let now: BTreeMap<Uuid, String> = now.into_iter().map(|(k, v)| (k, format!("{v:?}"))).collect();
        assert_eq!(now.keys().collect::<Vec<_>>(), old.keys().collect::<Vec<_>>(), "{name}");
        let changed: BTreeSet<Uuid> = now.iter().filter(|(k, v)| old[*k] != **v).map(|(k, _)| *k).collect();
        assert_eq!(changed, expect_local, "{name}: only the local-mode events changed");
        for id in &expect_local {
            assert_eq!((old[id].as_str(), now[id].as_str()), ("Denied", "Allowed"), "{name}");
        }
        let (config, t) = project_config(&cfg, None, None);
        assert_eq!(config.unwrap().members.len() as u64, v["members"].as_u64().unwrap(), "{name}");
        // A raise the founder made with no passkey stands now too.
        let rules = v.get("rulesNow").unwrap_or(&v["rules"]).as_u64().unwrap();
        assert_eq!(t.current().rules as u64, rules, "{name}");
        seen += 1;
    }
    assert_eq!(seen, 3);
}

// ---- 17, 18: the sharing gate and old peers ----

#[test]
fn after_an_explicit_end_below_rules_6_nobody_else_joins_until_rules_6() {
    let mut e = ended();
    assert!(e.w.roster().rules < authz::RULES_V6);
    let bea = Person::new("bea");
    let member = bea.member(WorkspaceRole::Contributor);
    let (_, laptop) = new_device();
    let o = &e.w.people["owner"];
    let cert = DeviceCertificate::issue(&o.account, o.account_id, &laptop.public_key_bytes(), Timestamp::epoch());
    let refused = [
        SessionEvent::MemberAdded { member: member.clone(), invite: None, proof: None },
        SessionEvent::JoinApproved { subject: ligus_core::authorization::invite_subject(Uuid::new_v4()), admission: None, redeem_key: None },
        SessionEvent::DeviceCertificateAdded { certificate: cert.clone() },
    ];
    for p in &refused {
        let mut env = e.w.draft("owner", None, p.clone(), None);
        let a = e.w.recovery_presence("owner", &env);
        e.w.finish(&mut env, "owner", Some(a));
        assert_eq!(judge(&e.w, &env).decision, Decision::Deny(DenyReason(RAISE_RULES_FIRST.into())), "{}", p.kind_str());
        assert_eq!(local_mode::sharing_refusal(p, &e.w.roster()), Some(RAISE_RULES_FIRST));
    }
    // The seed computer's own certificate is never refused.
    let own = e.w.people["owner"].certificate();
    assert_eq!(local_mode::sharing_refusal(&SessionEvent::DeviceCertificateAdded { certificate: own }, &e.w.roster()), None);
    // On rules 6 they go through.
    let up = e.w.push("owner", SessionEvent::WorkspaceRulesSet { version: authz::RULES_V6, presence: None });
    assert_eq!(e.w.verdict(up), Verdict::Allowed);
    for p in &refused {
        let mut env = e.w.draft("owner", None, p.clone(), None);
        let a = e.w.recovery_presence("owner", &env);
        e.w.finish(&mut env, "owner", Some(a));
        assert_eq!(local_mode::sharing_refusal(p, &e.w.roster()), None, "{}", p.kind_str());
        assert_ne!(judge(&e.w, &env).decision, Decision::Deny(DenyReason(RAISE_RULES_FIRST.into())), "{}", p.kind_str());
        if !matches!(p, SessionEvent::MemberAdded { .. }) {
            assert_eq!(judge(&e.w, &env).decision, Decision::Allow, "{}", p.kind_str());
        }
    }
    // An implicit end (every legacy log) changes nothing.
    let mut legacy = local_world(&["owner", "bea"]);
    legacy.register_recovery("owner");
    assert!(!legacy.roster().local_ended_explicitly);
    legacy.admit("owner", "bea", WorkspaceRole::Contributor);
    assert!(legacy.config().members.iter().any(|m| m.id == "bea"));
}

#[test]
fn an_older_build_reads_local_mode_ended_as_unknown() {
    // An older build's event enum, without the variant (its `Unknown`).
    #[derive(serde::Deserialize, Debug, PartialEq)]
    #[serde(tag = "kind", rename_all = "camelCase")]
    #[allow(dead_code)]
    enum Old {
        PasskeyRemoved { account_id: Uuid, credential_id: String },
        #[serde(other)]
        Unknown,
    }
    let json = serde_json::to_string(&SessionEvent::LocalModeEnded { watermark: vec![] }).unwrap();
    assert!(json.contains("\"kind\":\"localModeEnded\""), "{json}");
    assert_eq!(serde_json::from_str::<Old>(&json).unwrap(), Old::Unknown);
    // This build decodes it.
    assert_eq!(serde_json::from_str::<SessionEvent>(&json).unwrap(), SessionEvent::LocalModeEnded { watermark: vec![] });
}


// ---- 19: the founder moves to the newest rules without a passkey ----

#[test]
fn the_founder_raises_the_rules_in_local_mode_but_only_a_passkey_opens_sharing() {
    let mut w = local_world(&["owner", "bea"]);
    assert_eq!(w.roster().rules, authz::RULES_GENESIS);
    // Never the relying party, never down, never past what this build knows.
    let rp = w.draft("owner", None, SessionEvent::WorkspaceRulesSet { version: authz::RULES_NEW_WORKSPACE, presence: Some(ligus_core::presence::PresencePolicy::for_rp("example.org")) }, None);
    assert_ne!(judge(&w, &rp).decision, Decision::Allow);
    let past = w.draft("owner", None, SessionEvent::WorkspaceRulesSet { version: authz::RULES_NEW_WORKSPACE + 1, presence: None }, None);
    assert_ne!(judge(&w, &past).decision, Decision::Allow);
    // Someone else can't.
    let by_bea = w.draft("bea", None, SessionEvent::WorkspaceRulesSet { version: authz::RULES_NEW_WORKSPACE, presence: None }, None);
    assert_ne!(judge(&w, &by_bea).decision, Decision::Allow);

    // The founder's own computer raises it: the newest rules hold from here.
    let env = w.draft("owner", None, SessionEvent::WorkspaceRulesSet { version: authz::RULES_NEW_WORKSPACE, presence: None }, None);
    let j = judge(&w, &env);
    assert_eq!(j.decision, Decision::Allow);
    assert!(j.via_local_mode);
    let up = w.push_env(None, env);
    assert_eq!(w.verdict(up), Verdict::Allowed);
    assert_eq!(w.roster().rules, authz::RULES_NEW_WORKSPACE);
    assert!(w.roster().rules_local);
    assert!(matches!(w.roster().local, LocalMode::Solo { .. }), "a raise doesn't end local mode");
    // Never back down.
    let down = w.push_bare("owner", SessionEvent::WorkspaceRulesSet { version: authz::RULES_V5, presence: None });
    assert_eq!(w.verdict(down), Verdict::Denied);

    // Turned on: the raise is covered and stands, but nobody else joins
    // until a rules set with presence names the version (an older build
    // denied the raise and still reads rules 2).
    let wm = founder_watermark(&w, "owner");
    w.push_bare("owner", SessionEvent::LocalModeEnded { watermark: wm });
    w.register_recovery("owner");
    assert_eq!(w.verdict(up), Verdict::Allowed);
    assert_eq!(w.roster().rules, authz::RULES_NEW_WORKSPACE);
    let added = SessionEvent::MemberAdded { member: w.people["bea"].member(WorkspaceRole::Contributor), invite: None, proof: None };
    assert_eq!(local_mode::sharing_refusal(&added, &w.roster()), Some(RAISE_RULES_FIRST));
    let again = w.push("owner", SessionEvent::WorkspaceRulesSet { version: authz::RULES_NEW_WORKSPACE, presence: None });
    assert_eq!(w.verdict(again), Verdict::Allowed);
    assert!(!w.roster().rules_local);
    assert_eq!(local_mode::sharing_refusal(&added, &w.roster()), None);
    assert_order_free(&w, "raise");
}

#[test]
fn a_raise_the_end_doesnt_cover_is_denied() {
    let mut e = ended();
    let mut late = e.w.draft("owner", None, SessionEvent::WorkspaceRulesSet { version: authz::RULES_NEW_WORKSPACE, presence: None }, None);
    ligus_core::lamport::stamp_back(&mut late, &e.w.cfg, 3);
    late.event_id = Uuid::from_u128(9);
    e.w.finish(&mut late, "owner", None);
    let late = e.w.push_env(None, late);
    assert_eq!(e.w.verdict(late), Verdict::Denied);
    assert_eq!(e.w.roster().rules, authz::RULES_GENESIS);
}
