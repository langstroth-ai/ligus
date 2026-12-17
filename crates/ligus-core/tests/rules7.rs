//! Rules version 7 (0.11): a person's paired phone may share a file in a
//! chat, signed by the phone's own key. Below rules 7 every fold refuses it
//! (as builds before 0.11 do); from rules 7 it is judged by the same
//! attachment rules as a share from the person's desktop: sharing on, the
//! person's role, the file's type and size, the blocklist, the id bound to
//! the signing device.

use ligus_core::attachment::{share_id, AttachmentPolicy, AttachmentRef};
use ligus_core::authz::phone::{phone_tier_allows, phone_tier_allows_at};
use ligus_core::testkit::{Phone, SignedWorld};
use ligus_core::{SessionEvent, Verdict, WorkspaceRole};
use uuid::Uuid;

const H1: &str = "1111111111111111111111111111111111111111111111111111111111111111";

/// Ana (Owner), Ada (Admin), Mara (Contributor) with a phone, Vic (Viewer)
/// with a phone, on `rules`, with sharing `on` (the recommended policy).
fn world(rules: u32, on: bool) -> (SignedWorld, Phone, Phone, Uuid) {
    let mut w = SignedWorld::genesis(&["ana", "ada", "mara", "vic"], None);
    w.admit("ana", "ada", WorkspaceRole::Admin);
    w.admit("ana", "mara", WorkspaceRole::Contributor);
    w.admit("ana", "vic", WorkspaceRole::Viewer);
    for v in 3..=rules {
        let id = w.push("ana", SessionEvent::WorkspaceRulesSet { version: v, presence: None });
        assert_eq!(w.verdict(id), Verdict::Allowed, "rules {v}");
    }
    let mara_phone = Phone::new();
    let cert = w.phone_certificate("mara", &mara_phone);
    let id = w.push("mara", SessionEvent::DeviceCertificateAdded { certificate: cert });
    assert_eq!(w.verdict(id), Verdict::Allowed);
    let vic_phone = Phone::new();
    let cert = w.phone_certificate("vic", &vic_phone);
    let id = w.push("vic", SessionEvent::DeviceCertificateAdded { certificate: cert });
    assert_eq!(w.verdict(id), Verdict::Allowed);
    if on {
        let id = w.push("ada", SessionEvent::AttachmentPolicySet { policy: AttachmentPolicy::recommended() });
        assert_eq!(w.verdict(id), Verdict::Allowed);
    }
    let chat = w.chat("ana", "c");
    (w, mara_phone, vic_phone, chat)
}

fn file(name: &str, signer: Uuid) -> AttachmentRef {
    let blob_id = format!("{:b>43}", Uuid::new_v4().simple());
    AttachmentRef {
        id: share_id(signer, &blob_id),
        blob_id,
        sha256: H1.into(),
        size: 10,
        content_type: "image/jpeg".into(),
        name: name.into(),
        message_id: None,
        proposal_id: None,
    }
}

fn share(a: &AttachmentRef) -> SessionEvent {
    SessionEvent::AttachmentShared { attachment: a.clone() }
}

#[test]
fn new_workspaces_start_on_rules_7() {
    assert_eq!(ligus_core::authz::RULES_NEW_WORKSPACE, ligus_core::authz::RULES_V7);
    assert_eq!(ligus_core::authz::RULES_SUPPORTED, ligus_core::authz::RULES_V7);
}

#[test]
fn a_phone_shares_only_from_rules_7() {
    for (rules, expect) in [(ligus_core::authz::RULES_V6, Verdict::Denied), (ligus_core::authz::RULES_V7, Verdict::Allowed)] {
        let (mut w, phone, _, chat) = world(rules, true);
        let a = file("photo.jpg", phone.device_id);
        let id = w.phone_write("mara", &phone, Some(chat), share(&a));
        assert_eq!(w.verdict(id), expect, "rules {rules}");
        if expect == Verdict::Allowed {
            let s = w.state(chat);
            let got = &s.attachments[&a.id];
            assert_eq!((got.author.as_str(), got.signer_device), (w.people["mara"].actor().id.as_str(), Some(phone.device_id)));
        }
    }
}

#[test]
fn a_phones_share_is_judged_like_a_desktops() {
    let (mut w, phone, vic_phone, chat) = world(ligus_core::authz::RULES_V7, true);
    let mara_desk = w.people["mara"].device_id;
    let cases: Vec<(&str, SessionEvent, &str)> = vec![
        // Blocked by the recommended policy's types.
        ("a program", share(&file("tool.exe", phone.device_id)), "mara"),
        ("a script", share(&file("run.sh", phone.device_id)), "mara"),
        // Over the size cap.
        ("too big", share(&AttachmentRef { size: AttachmentPolicy::recommended().max_bytes + 1, ..file("big.jpg", phone.device_id) }), "mara"),
        // A name that isn't clean.
        ("a dirty name", share(&file("../x.jpg", phone.device_id)), "mara"),
        // An id bound to the person's desktop, not the phone that signs.
        ("another device's id", share(&file("photo.jpg", mara_desk)), "mara"),
        // Naming a message that isn't the person's.
        ("someone else's message", share(&AttachmentRef { message_id: Some(Uuid::new_v4()), ..file("photo.jpg", phone.device_id) }), "mara"),
        // Carrying out an agent's offer: the host that produced it shares it.
        ("an agent's offer", share(&AttachmentRef { proposal_id: Some(Uuid::new_v4()), ..file("photo.jpg", phone.device_id) }), "mara"),
    ];
    for (what, ev, who) in cases {
        let id = w.phone_write(who, &phone, Some(chat), ev);
        assert_eq!(w.verdict(id), Verdict::Denied, "{what}");
    }
    // A Viewer's phone: below the policy's lowest role.
    let id = w.phone_write("vic", &vic_phone, Some(chat), share(&file("photo.jpg", vic_phone.device_id)));
    assert_eq!(w.verdict(id), Verdict::Denied, "a viewer");
    // Mara's phone signing as Vic: not a device that acts for him.
    let id = w.phone_write("vic", &phone, Some(chat), share(&file("photo.jpg", phone.device_id)));
    assert_eq!(w.verdict(id), Verdict::Denied, "another person");
    // A blocked file.
    let blocked = w.push("ada", SessionEvent::AttachmentHashBlocked { sha256: H1.into() });
    assert_eq!(w.verdict(blocked), Verdict::Allowed);
    let id = w.phone_write("mara", &phone, Some(chat), share(&file("photo.jpg", phone.device_id)));
    assert_eq!(w.verdict(id), Verdict::Denied, "a blocked file");
}

#[test]
fn sharing_stays_off_by_default_for_phones_too() {
    let (mut w, phone, _, chat) = world(ligus_core::authz::RULES_V7, false);
    let id = w.phone_write("mara", &phone, Some(chat), share(&file("photo.jpg", phone.device_id)));
    assert_eq!(w.verdict(id), Verdict::Denied);
}

#[test]
fn the_phone_tier_adds_only_a_share_and_only_from_rules_7() {
    let me = Uuid::new_v4();
    let a = file("photo.jpg", me);
    let offer = AttachmentRef { proposal_id: Some(Uuid::new_v4()), ..a.clone() };
    assert!(phone_tier_allows(&share(&a), me).is_err(), "the rules-free tier is unchanged");
    assert!(phone_tier_allows_at(&share(&a), me, ligus_core::authz::RULES_V6).is_err());
    assert!(phone_tier_allows_at(&share(&a), me, ligus_core::authz::RULES_V7).is_ok());
    assert!(phone_tier_allows_at(&share(&offer), me, ligus_core::authz::RULES_V7).is_err());
    // Deleting stays the desktop's.
    let del = SessionEvent::AttachmentDeleted { attachment_id: a.id };
    assert!(phone_tier_allows_at(&del, me, ligus_core::authz::RULES_V7).is_err());
}
