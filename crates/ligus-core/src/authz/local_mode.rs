//! Local mode: one person on one computer, with no passkey yet.
//!
//! A workspace whose founder skipped the passkey still works. While its
//! config log is still the founder alone, on the computer that made it, with
//! no credential ever registered, a signature by that computer as the founder
//! stands in for the founder's passkey presence on the events of the
//! [`eligible_kind`] allowlist (agents, runtimes, hosts, repos, workflows,
//! sandbox grants, guards, votes and applies). Nothing that changes who is
//! in, which keys count or the relying party is ever on it.
//!
//! There is no switch: local mode is a fact about a config-log position,
//! computed by the roster tracker like every other roster fact
//! ([`super::RosterTracker`]). It holds from a solo seed (one member, the
//! founder: a Human Owner with an account, and a seed signed by that
//! account's device) until the first allowed **closing event**
//! ([`closes`]): `LocalModeEnded`, any `PasskeyRegistered`, a `MemberAdded`
//! of anyone else, a `DeviceCertificateAdded` for another device, any
//! `JoinApproved`, a revocation of the seed device, or the founder leaving
//! or retiring. Once ended it never comes back.
//!
//! **Replay after the end.** A fold orders events by `(lamport, event_id)`,
//! and an event may name an old log head. So whoever holds the seed device's
//! key after security is on could sign an event that sorts before the end,
//! or a chat event that claims an old config frontier. The end therefore
//! works like a cut ([`super::Cut`]) on local-path acceptance only: an event
//! accepted only through local mode counts if the end's watermark covers it
//! ([`LocalEnd::covered`]), and is denied otherwise. It never denies an event
//! that stands on its own.
//!
//! An implicit end (a closing event other than `LocalModeEnded`, which is
//! what every log written before local mode has) vouches for nothing: what
//! stood only through local mode before it is denied, as the builds that
//! wrote those logs fold them. This build always writes an explicit end.
//!
//! **Rules versions.** Local mode isn't gated on a rules version. While it
//! holds the founder may raise the version (never the relying party) the
//! same way ([`rules_raise`]): a workspace founded by this build moves from
//! its presence-free genesis (rules 2) to the newest rules right away, so
//! it folds and authors on them without a passkey. While local mode holds
//! there is no other peer, by construction. Once an explicit end is on the
//! log, nobody else is let in until the workspace is on rules 6 by a rules
//! set a passkey confirmed ([`sharing_refusal`]): builds that don't know
//! local mode deny a raise made through it, and only read a workspace on
//! rules 6.

use std::collections::BTreeSet;

use uuid::Uuid;

use super::RosterState;
use crate::events::{SessionEvent, SessionEventEnvelope};
use crate::identity::{ActorKind, WorkspaceRole};

/// Whether a workspace is still one person on one computer with no credential.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub enum LocalMode {
    /// Only the founder, only on `device` (the seed's signer), no credential, ever.
    Solo { device: Uuid },
    /// Ended (explicitly or by a closing event) or never held. Sticky.
    #[default]
    Off,
}

/// Where local mode ended on the config log, and which of the local device's
/// events it vouches for.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct LocalEnd {
    /// The canonical key of the ending event.
    pub key: (u64, Uuid),
    /// Which copy of its id the ending event is ([`crate::copies::CopyRef`]).
    pub copy: u32,
    /// The local device (the seed's signer).
    pub device: Uuid,
    /// The local device's chain heads the end vouches for.
    pub watermark: Vec<crate::watermark::Watermark>,
    /// `LocalModeEnded` (true), or another closing event (false).
    pub explicit: bool,
}

impl LocalEnd {
    /// The local device's events on `log` the end's watermark covers, as
    /// `(signer, event id)` (the same reachability as [`super::Cut::covered`]).
    pub fn covered(&self, log: Uuid, chains: &crate::watermark::Chains) -> BTreeSet<(Option<Uuid>, Uuid)> {
        let mut out = BTreeSet::new();
        for w in self.watermark.iter().filter(|w| w.log == log && w.signer == self.device) {
            out.extend(chains.ancestors(w.signer, &w.heads, &w.gaps).into_iter().map(|id| (Some(w.signer), id)));
        }
        out
    }

    /// Whether `env` (the copy `copy` of its id) sorts before the end.
    pub fn is_before(&self, env: &SessionEventEnvelope, copy: u32) -> bool {
        (env.canonical_key(), copy) < (self.key, self.copy)
    }
}

/// Local mode ends here: a `LocalModeEnded` after the first.
pub const LOCAL_END_REFUSAL: &str = "local mode has already ended in this workspace";
/// Local mode ends here: a `LocalModeEnded` by anyone else, from anywhere else.
pub const LOCAL_END_SIGNER: &str = "local mode is ended by the founder on the computer that made the workspace";
/// The sharing gate ([`sharing_refusal`]).
pub const RAISE_RULES_FIRST: &str =
    "this workspace was used without security: move it to the current workspace rules before anyone else joins";

/// The kinds whose presence requirement local mode stands in for (an
/// explicit allowlist). Everything that changes who is in, which keys count,
/// the rules or the relying party is left out, so a closing event's verdict
/// never depends on an event accepted through local mode.
pub fn eligible_kind(e: &SessionEvent) -> bool {
    matches!(
        e,
        SessionEvent::AgentUpserted { .. }
            | SessionEvent::AgentRosterUpdated { .. }
            | SessionEvent::AgentRemoved { .. }
            | SessionEvent::WorkspaceRuntimesUpdated { .. }
            | SessionEvent::WorkspaceRuntimeUpserted { .. }
            | SessionEvent::WorkspaceRuntimeRemoved { .. }
            | SessionEvent::WorkspaceHostsUpdated { .. }
            | SessionEvent::WorkspaceHostUpserted { .. }
            | SessionEvent::WorkspaceHostRemoved { .. }
            | SessionEvent::WorkflowDefinitionsUpdated { .. }
            | SessionEvent::WorkspaceRepoAdded { .. }
            | SessionEvent::WorkspaceRepoRemoved { .. }
            | SessionEvent::WorkspaceRepoAliasesSet { .. }
            | SessionEvent::WorkspaceHostAliasSet { .. }
            | SessionEvent::ChatBaseRepinned { .. }
            | SessionEvent::WorkspaceSandboxSet { .. }
            | SessionEvent::DearthModeChanged { .. }
            | SessionEvent::ChatLockdownCleared { .. }
            // Governance records (zones, the beacon) and a person's answer
            // to an agent's question (`flow::asks`).
            | SessionEvent::FlowRecorded { .. }
            | SessionEvent::ProposalSetTuned { .. }
            | SessionEvent::ProposalUpserted { .. }
            | SessionEvent::ProposalVoteCast { .. }
            | SessionEvent::ProposalSetDecided { .. }
            | SessionEvent::ProposalApplied { .. }
            | SessionEvent::ProposalApplyRequested { .. }
            | SessionEvent::AttachmentPolicySet { .. }
            | SessionEvent::AttachmentHashUnblocked { .. }
    )
}

/// Whether `e` (in `env`) is a closing event for a roster in
/// `Solo { device }` with founder `founder`.
pub fn closes(e: &SessionEvent, env: &SessionEventEnvelope, founder: &str, device: Uuid) -> bool {
    let _ = env;
    match e {
        SessionEvent::LocalModeEnded { .. } | SessionEvent::PasskeyRegistered { .. } | SessionEvent::JoinApproved { .. } => true,
        SessionEvent::MemberAdded { member, .. } => member.id != founder,
        SessionEvent::DeviceCertificateAdded { certificate } => certificate.device_id != device,
        SessionEvent::DeviceRevoked { device_id, .. } => *device_id == device,
        SessionEvent::MemberLeft { member_id, .. } => member_id == founder,
        SessionEvent::MemberRetired { retirement } => retirement.member_id == founder,
        _ => false,
    }
}

/// Whether `e` raises the rules version, and only that, at `at`: a
/// `WorkspaceRulesSet` after the genesis one, to a newer version this build
/// knows, under the relying party in force. Local mode stands in for
/// presence on it like on the allowlist ([`substitutes_presence`]).
pub fn rules_raise(e: &SessionEvent, at: &RosterState) -> bool {
    matches!(e, SessionEvent::WorkspaceRulesSet { version, presence }
        if at.rules_written
            && *version > at.rules
            && *version <= super::RULES_NEW_WORKSPACE
            && presence.as_ref().is_none_or(|p| *p == at.presence_policy))
}

/// The founder's account at `at`, when the founder is a Human member with one.
fn founder_account(at: &RosterState) -> Option<Uuid> {
    at.members.get(&at.founder).filter(|m| m.kind == ActorKind::Human && m.role == WorkspaceRole::Owner).and_then(|m| m.account_id)
}

/// Whether local mode stands in for presence on `env` at roster `at`:
/// local mode holds there, `env` is signed by its device as the founder (a
/// person, not an agent or a runtime effect), its kind is on the allowlist,
/// and the fold lets it use the path (`local_allowed`: false for an event a
/// later end doesn't cover).
pub fn substitutes_presence(env: &SessionEventEnvelope, at: &RosterState, local_allowed: bool) -> bool {
    if !local_allowed {
        return false;
    }
    let LocalMode::Solo { device } = at.local else { return false };
    if env.signer_device_id != Some(device) {
        return false;
    }
    let Some(stamp) = env.actor_stamp.as_ref() else { return false };
    if stamp.runtime_effect || stamp.actor.kind != ActorKind::Human || stamp.actor.id != at.founder {
        return false;
    }
    let Some(account) = founder_account(at) else { return false };
    if stamp.actor.account_id != Some(account) {
        return false;
    }
    // A delegated host signs as its owner without the owner there: never.
    if at.devices.get(&device).is_some_and(|d| d.delegated_for(account) || d.phone) {
        return false;
    }
    eligible_kind(&env.payload) || rules_raise(&env.payload, at)
}

/// Whether a closing event that lets someone else in is refused because
/// local mode ended explicitly below rules 6, or on rules 6 that only local
/// mode raised it to (the sharing gate): a `MemberAdded` of anyone but the
/// founder, a certificate for a device other than the local one, or a
/// `JoinApproved`.
pub fn sharing_refusal(e: &SessionEvent, at: &RosterState) -> Option<&'static str> {
    if !at.local_ended_explicitly || (at.rules >= super::RULES_V6 && !at.rules_local) {
        return None;
    }
    let lets_in = match e {
        SessionEvent::MemberAdded { member, .. } => member.id != at.founder,
        SessionEvent::DeviceCertificateAdded { certificate } => Some(certificate.device_id) != at.local_device,
        SessionEvent::JoinApproved { .. } => true,
        _ => false,
    };
    lets_in.then_some(RAISE_RULES_FIRST)
}

/// Whether a `LocalModeEnded` carrying `watermark` stands at `at` (the
/// config roster before it).
pub fn end_ok(env: &SessionEventEnvelope, watermark: &[crate::watermark::Watermark], on_config: bool, at: &RosterState) -> Result<(), &'static str> {
    if !on_config {
        return Err("local mode is ended on the workspace config log");
    }
    let LocalMode::Solo { device } = at.local else { return Err(LOCAL_END_REFUSAL) };
    let stamp = env.actor_stamp.as_ref();
    let by_founder = stamp.is_some_and(|s| {
        s.actor.id == at.founder && s.actor.kind == ActorKind::Human && !s.runtime_effect && s.actor.account_id.is_some() && s.actor.account_id == founder_account(at)
    });
    if !by_founder || env.signer_device_id != Some(device) {
        return Err(LOCAL_END_SIGNER);
    }
    if watermark.len() > crate::watermark::MAX_WATERMARK_ENTRIES {
        return Err("too many watermark entries");
    }
    if watermark
        .iter()
        .any(|w| w.signer != device || w.heads.len() > crate::watermark::MAX_HEADS || w.gaps.len() > crate::watermark::MAX_HEADS)
    {
        return Err("a local-mode end vouches only for its own computer's events, with a few heads per log");
    }
    Ok(())
}
