//! Confirming a change by hand in a workspace with security off (local
//! mode, `ligus_core::authz::local_mode`).
//!
//! While a workspace is one person on one computer with no passkey, the fold
//! accepts this computer's signature as the founder in place of the
//! founder's passkey on the local-mode allowlist. The fold can't tell a click
//! from automation, so the human gesture is an authoring rule here: an event
//! the fold accepts only through local mode is appended after a
//! [`LocalConsentProvider`] confirmed that exact draft (its digest), and is
//! refused with [`LOCAL_CONSENT_REQUIRED`] when none is installed. Agents
//! never get there: their writes are agent-stamped or runtime effects, which
//! local mode never accepts.

use std::sync::Arc;

use ligus_core::authz::local_mode::{self, LocalMode};
use ligus_core::{workspace_config_session_id, SessionEvent, SessionEventEnvelope};
use uuid::Uuid;

use super::{ChatError, ChatService, Result};

/// What the person at this device confirms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalConsentRequest {
    pub workspace_id: Uuid,
    /// The event kind, camelCase, as `PresenceRequest.kind`.
    pub kind: String,
    /// What is being confirmed, in words (`summarize(&env.payload)`).
    pub summary: String,
    /// The first 16 hex characters of the envelope digest.
    pub digest_short: String,
}

/// Asks the person at this device to confirm a local-mode change by hand
/// (the desktop's sheet, a terminal prompt). Blocking.
pub trait LocalConsentProvider: Send + Sync {
    /// Ok only after the person at this device confirmed `req` by hand.
    fn confirm(&self, req: &LocalConsentRequest) -> std::result::Result<(), String>;
}

/// The refusal of a local-mode change no one confirmed by hand.
pub const LOCAL_CONSENT_REQUIRED: &str =
    "security is off in this workspace, so this needs your confirmation in the Ligus app or in your own terminal";
/// The refusal of a step that lets someone or something else in while
/// security is off.
pub const SECURITY_OFF: &str = "security is off in this workspace (local only): turn it on first (a passkey and a recovery key)";

impl ChatService {
    /// Install (or remove) what confirms local-mode changes by hand.
    pub fn set_local_consent_provider(&mut self, provider: Option<Arc<dyn LocalConsentProvider>>) {
        self.local_consent = provider;
    }

    /// Whether `workspace_id` is in local mode for this device: its config
    /// head is `Solo` on this very device, this author is its founder, and
    /// this device doesn't act for someone else.
    pub fn local_mode(&self, workspace_id: Uuid) -> Result<bool> {
        if self.delegated || self.local_workspace_id == Some(workspace_id) {
            return Ok(false);
        }
        let (_, timeline) = self.store.load_config(workspace_id, self.trusted_founder.as_deref(), self.local_workspace_id)?;
        let head = timeline.current();
        Ok(matches!(head.local, LocalMode::Solo { device } if device == self.device_id) && head.founder == self.author.id)
    }

    /// Whether `workspace_id` left local mode explicitly while on rules
    /// below 6, or on rules 6 only local mode raised it to: nobody else may
    /// join until a passkey moves it to (or names) rules 6.
    pub fn rules_upgrade_needed(&self, workspace_id: Uuid) -> Result<bool> {
        if self.local_workspace_id == Some(workspace_id) {
            return Ok(false);
        }
        let (_, timeline) = self.store.load_config(workspace_id, self.trusted_founder.as_deref(), self.local_workspace_id)?;
        let head = timeline.current();
        Ok(head.local_ended_explicitly && (head.rules < ligus_core::authz::RULES_V6 || head.rules_local))
    }

    /// Whether this device's "run my agents without the sandbox" switch is
    /// confirmed by hand from `workspace_id` in place of a passkey (where
    /// Touch ID doesn't confirm it): the workspace is in local mode here,
    /// so there is no passkey to ask for, and no workspace on this device
    /// has anyone else in it. The switch is device-local and never synced.
    pub fn sandbox_off_by_hand(&self, workspace_id: Uuid) -> Result<bool> {
        Ok(self.local_mode(workspace_id)? && !self.device_has_shared_workspace())
    }

    /// Refuse a step that lets someone or something else in while
    /// `workspace_id` is in local mode ([`SECURITY_OFF`]).
    pub fn require_security_on(&self, workspace_id: Uuid) -> Result<()> {
        if self.local_mode(workspace_id)? {
            return Err(ChatError::Unauthorized(SECURITY_OFF.into()));
        }
        Ok(())
    }

    /// The request the person confirms for `env`.
    pub(super) fn local_consent_request(&self, env: &SessionEventEnvelope) -> LocalConsentRequest {
        let digest = ligus_core::presence::challenge(env);
        LocalConsentRequest {
            workspace_id: env.workspace_id,
            kind: env.payload.kind_str().to_string(),
            summary: super::summarize(&env.payload),
            digest_short: ligus_core::keys::hex(&digest[..8]),
        }
    }

    /// Ask the person at this device to confirm `env` by hand. Without a
    /// provider: [`LOCAL_CONSENT_REQUIRED`]. Nothing about `env` changes, so
    /// it isn't signed again.
    pub(super) fn with_local_consent(&mut self, env: &SessionEventEnvelope) -> Result<()> {
        let req = self.local_consent_request(env);
        let Some(provider) = self.local_consent.clone() else {
            return Err(ChatError::Unauthorized(LOCAL_CONSENT_REQUIRED.into()));
        };
        provider.confirm(&req).map_err(|e| ChatError::Unauthorized(format!("confirmation: {e}")))
    }

    /// Whether `env` would end local mode while `workspace_id` is in it,
    /// other than by the turn-on itself (`LocalModeEnded` and the passkey
    /// written with it).
    fn closes_local_mode(&self, env: &SessionEventEnvelope) -> Result<bool> {
        if matches!(env.payload, SessionEvent::LocalModeEnded { .. } | SessionEvent::PasskeyRegistered { .. }) {
            return Ok(false);
        }
        if !self.local_mode(env.workspace_id)? {
            return Ok(false);
        }
        Ok(local_mode::closes(&env.payload, env, &self.author.id, self.device_id))
    }

    /// The safety net of `append_signed`: while `workspace_id` is in local
    /// mode, a draft that would end it (anyone or anything else let in) is
    /// refused with [`SECURITY_OFF`], except the turn-on itself. Nothing is
    /// written. (A test service with its test recovery key turns security
    /// on instead, as its test presence would.)
    pub(super) fn refuse_closing_in_local_mode(&mut self, env: &mut SessionEventEnvelope) -> Result<()> {
        if !self.closes_local_mode(env)? {
            return Ok(());
        }
        if self.local_consent_by_test_presence() {
            #[cfg(any(test, feature = "test-presence"))]
            {
                self.test_security_on(env.workspace_id)?;
                *env = self.draft_signed(env.session_id, env.workspace_id, env.payload.clone())?;
                return Ok(());
            }
        }
        Err(ChatError::Unauthorized(SECURITY_OFF.into()))
    }

    /// [`Self::require_security_on`] for the steps that let someone or
    /// something else in (invites, computers, phones, boxes). (A test service
    /// with its test recovery key turns security on instead.)
    pub(super) fn gate_security_on(&mut self, workspace_id: Uuid) -> Result<()> {
        #[cfg(any(test, feature = "test-presence"))]
        if self.local_consent_by_test_presence() && self.local_mode(workspace_id)? {
            return self.test_security_on(workspace_id);
        }
        self.require_security_on(workspace_id)
    }

    /// Tests only: turn security on with this account's test recovery key
    /// (`LocalModeEnded` and the key's registration).
    #[cfg(any(test, feature = "test-presence"))]
    pub(super) fn test_security_on(&mut self, workspace_id: Uuid) -> Result<()> {
        let account = self.author.account_id.ok_or_else(|| ChatError::Unauthorized("a passkey needs an account".into()))?;
        let key = super::presence::test_recovery_key(account);
        let config_id = workspace_config_session_id(workspace_id);
        let was = self.test_presence;
        self.test_presence = false;
        self.implicit_turn_on = true;
        let r = self
            .publish_identity(config_id, workspace_id)
            .and_then(|_| self.register_passkey(workspace_id, key.credential(account, "Test recovery key"), &|req| Ok(key.assert(&req.challenge))));
        self.implicit_turn_on = false;
        self.test_presence = was;
        r.map(|_| ())
    }

    /// Turn security on in `workspace_id` (local mode): draft a
    /// `LocalModeEnded` naming this device's heads, and the first passkey's
    /// registration on top of it, prove the registration with `prove`, and
    /// store both in one transaction, or neither. Returns the registration.
    pub(super) fn end_local_mode_with(
        &mut self,
        workspace_id: Uuid,
        credential: ligus_core::presence::PasskeyCredential,
        prove: &dyn Fn(&super::PresenceRequest) -> std::result::Result<ligus_core::presence::PresenceAssertion, String>,
    ) -> Result<SessionEventEnvelope> {
        let config_id = workspace_config_session_id(workspace_id);
        let mut asked = 0;
        loop {
            asked += 1;
            let watermark = self.local_end_watermark(workspace_id)?;
            let end = self.draft_signed(config_id, workspace_id, SessionEvent::LocalModeEnded { watermark })?;
            // The registration, as this device would draft it right after
            // the end: the next sequence and lamport, linked to it.
            let mut reg = self.draft_signed(config_id, workspace_id, SessionEvent::PasskeyRegistered { credential: credential.clone() })?;
            let after_end = ligus_core::CfgFrontier { lamport: end.lamport, event_id: end.event_id };
            reg.sequence = end.sequence + 1;
            ligus_core::lamport::stamp_next(&mut reg, Some(after_end));
            if let Some(stamp) = reg.actor_stamp.as_mut() {
                stamp.prev = Some(end.event_id);
                stamp.cfg_frontier = Some(after_end);
            }
            reg.clear_raw();
            ligus_core::crypto::sign_envelope(&mut reg, self.device_id, &self.keypair);
            let request = self.presence_request(&reg)?;
            let proof = prove(&request).map_err(|e| ChatError::Unauthorized(format!("passkey: {e}")))?;
            if let Some(stamp) = reg.actor_stamp.as_mut() {
                stamp.presence = Some(proof);
            }
            reg.clear_raw();
            ligus_core::crypto::sign_envelope(&mut reg, self.device_id, &self.keypair);
            // Both judged as every fold will: the end against the stored log,
            // the registration against the log with the end on it.
            let (config, timeline) = self.store.load_config(workspace_id, self.trusted_founder.as_deref(), self.local_workspace_id)?;
            self.authorize_as_fold(&end, config.as_ref(), &timeline)?;
            let mut log = self.store.log_with_witnesses(workspace_id, config_id)?;
            log.push(end.clone());
            let (config, timeline) = ligus_core::project_config(&log, self.trusted_founder.as_deref(), self.local_workspace_id);
            self.authorize_as_fold(&reg, config.as_ref(), &timeline)?;
            for e in [&end, &reg] {
                super::refuse_workspace_keys(&e.payload)?;
                super::refuse_old_record_shapes(e)?;
                crate::event_store::syncable(e)?;
            }
            match self.store.append_envelopes(&[end.clone(), reg.clone()]) {
                Err(crate::event_store::EventStoreError::StaleDraft) if asked < 2 => continue,
                r => r?,
            }
            self.changes.local(&end);
            self.changes.local(&reg);
            return Ok(reg);
        }
    }

    /// The `LocalModeEnded` this device writes when it turns security on:
    /// its watermark names this device's heads on every log where it signed
    /// an event of a kind local mode stands in for (a rules raise too).
    pub(super) fn local_end_watermark(&self, workspace_id: Uuid) -> Result<Vec<ligus_core::watermark::Watermark>> {
        let mut out = Vec::new();
        let signers: std::collections::BTreeSet<Uuid> = [self.device_id].into_iter().collect();
        let mut sessions = self.store.sessions_of_workspace(workspace_id)?;
        let config_id = workspace_config_session_id(workspace_id);
        if !sessions.contains(&config_id) {
            sessions.push(config_id);
        }
        for sid in sessions {
            let envs = self.store.list_copies_in(workspace_id, sid)?;
            let eligible = envs
                .iter()
                .any(|e| {
                    e.signer_device_id == Some(self.device_id)
                        && (local_mode::eligible_kind(&e.payload) || matches!(e.payload, SessionEvent::WorkspaceRulesSet { .. }))
                });
            if eligible {
                out.extend(ligus_core::watermark::heads_of(&envs, sid, &signers));
            }
        }
        if out.len() > ligus_core::watermark::MAX_WATERMARK_ENTRIES {
            return Err(ChatError::Unauthorized("too many chats to end local mode in one step".into()));
        }
        Ok(out)
    }
}
