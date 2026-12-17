//! Rules version 6 (0.10): what the fold adds to rules 5 once a workspace
//! sets it. Each case folds the same event on rules 5 (as before) and on
//! rules 6 (refused).

use ligus_core::attachment::{AttachmentPolicy, AttachmentRef};
use ligus_core::flow::{FlowRecord, HumanAsk, MAX_ASKS_PER_CHAT};
use ligus_core::guard::{DearthMode, DEFAULT_BROOD_PATHS};
use ligus_core::presence::soft::SoftAuthenticator;
use ligus_core::testkit::SignedWorld;
use ligus_core::{SessionEvent, Timestamp, Verdict, WorkspaceRole};
use uuid::Uuid;

/// Ana (Owner), Ada and Bob (Admins), Mara (Contributor), on `rules`.
fn world(rules: u32) -> SignedWorld {
    let mut w = SignedWorld::genesis(&["ana", "ada", "bob", "mara"], None);
    w.admit("ana", "ada", WorkspaceRole::Admin);
    w.admit("ana", "bob", WorkspaceRole::Admin);
    w.admit("ana", "mara", WorkspaceRole::Contributor);
    for v in 3..=rules {
        let id = w.push("ana", SessionEvent::WorkspaceRulesSet { version: v, presence: None });
        assert_eq!(w.verdict(id), Verdict::Allowed, "rules {v}");
    }
    assert_eq!(w.roster().rules, rules);
    w
}

const BOTH: [(u32, Verdict); 2] = [(ligus_core::authz::RULES_V5, Verdict::Allowed), (ligus_core::authz::RULES_V6, Verdict::Denied)];

#[test]
fn new_workspaces_start_on_rules_6_or_later() {
    assert!(ligus_core::authz::RULES_NEW_WORKSPACE >= ligus_core::authz::RULES_V6);
    assert!(ligus_core::authz::RULES_SUPPORTED >= ligus_core::authz::RULES_V6);
    assert!(!world(6).config().authz.read_only());
}

#[test]
fn an_admin_removes_a_peer_admins_passkey_only_before_rules_6() {
    for (rules, expect) in BOTH {
        let mut w = world(rules);
        let mut key = SoftAuthenticator::es256();
        key.rp_id = "ligus.ai".into();
        key.origin = "https://ligus.ai".into();
        let cred = key.credential(w.people["bob"].account_id, "key");
        let credential_id = cred.credential_id.clone();
        let reg = w.push("bob", SessionEvent::PasskeyRegistered { credential: cred });
        assert_eq!(w.verdict(reg), Verdict::Allowed);
        let strip = w.push("ada", SessionEvent::PasskeyRemoved { account_id: w.people["bob"].account_id, credential_id });
        assert_eq!(w.verdict(strip), expect, "rules {rules}");
        // Down the ranks stays an Admin's on every rules version.
        let mara = w.people["mara"].account_id;
        let mut key = SoftAuthenticator::es256();
        key.rp_id = "ligus.ai".into();
        key.origin = "https://ligus.ai".into();
        let cred = key.credential(mara, "key");
        let credential_id = cred.credential_id.clone();
        w.push("mara", SessionEvent::PasskeyRegistered { credential: cred });
        let down = w.push("ada", SessionEvent::PasskeyRemoved { account_id: mara, credential_id });
        assert_eq!(w.verdict(down), Verdict::Allowed, "rules {rules}");
    }
}

#[test]
fn a_chat_holds_a_bounded_number_of_open_asks_from_rules_6() {
    for (rules, expect) in BOTH {
        let mut w = world(rules);
        let chat = w.chat("ana", "questions");
        let ask = |i: u128| {
            SessionEvent::FlowRecorded {
                record: FlowRecord::HumanAsk(HumanAsk {
                    ask_id: Uuid::from_u128(i),
                    turn_id: Uuid::from_u128(1_000_000 + i),
                    agent_key: Uuid::from_u128(2_000_000 + i).to_string(),
                    question: format!("open {i}?"),
                    at_ms: i as i64,
                    ..Default::default()
                }),
            }
        };
        for i in 1..=MAX_ASKS_PER_CHAT as u128 {
            w.say(chat, "ana", ask(i));
        }
        let over = w.say(chat, "ana", ask(MAX_ASKS_PER_CHAT as u128 + 1));
        assert_eq!(w.verdict(over), expect, "rules {rules}");
        let open = w.state(chat).flow.asks.len();
        assert_eq!(open, if rules >= 6 { MAX_ASKS_PER_CHAT } else { MAX_ASKS_PER_CHAT + 1 }, "rules {rules}: the fold itself is unchanged");
    }
}

#[test]
fn a_dearth_modes_brood_paths_are_bounded_from_rules_6() {
    for (rules, expect) in BOTH {
        let mut w = world(rules);
        let dearth = DearthMode {
            enabled: true,
            reason: "leaked invite".into(),
            brood_paths: (0..300).map(|i| format!("dir{i}/**")).collect(),
            allowed_mcp_servers: vec![],
            admitted_devices: vec![],
            set_by: "ana".into(),
            set_at: Timestamp::epoch(),
        };
        let id = w.push("ana", SessionEvent::DearthModeChanged { dearth: dearth.clone() });
        assert_eq!(w.verdict(id), expect, "rules {rules}");
        let fine = DearthMode { brood_paths: DEFAULT_BROOD_PATHS.iter().map(|s| s.to_string()).collect(), ..dearth };
        let id = w.push("ana", SessionEvent::DearthModeChanged { dearth: fine });
        assert_eq!(w.verdict(id), Verdict::Allowed, "rules {rules}");
    }
}

#[test]
fn an_attachment_name_with_an_invisible_character_outside_the_old_table_is_refused_from_rules_6() {
    for (rules, expect) in BOTH {
        let mut w = world(rules);
        w.push("ada", SessionEvent::AttachmentPolicySet { policy: AttachmentPolicy::recommended() });
        let chat = w.chat("ana", "files");
        let blob_id = format!("{:b>43}", Uuid::new_v4().simple());
        let a = AttachmentRef {
            id: ligus_core::attachment::share_id(w.people["mara"].device_id, &blob_id),
            blob_id,
            sha256: "1".repeat(64),
            size: 10,
            content_type: "application/octet-stream".into(),
            // U+1D173, a musical format character: invisible.
            name: "report\u{1D173}.pdf".into(),
            message_id: None,
            proposal_id: None,
        };
        let id = w.say(chat, "mara", SessionEvent::AttachmentShared { attachment: a });
        assert_eq!(w.verdict(id), expect, "rules {rules}");
    }
}
