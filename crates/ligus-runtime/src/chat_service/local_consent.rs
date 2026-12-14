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
    /// below 6: nobody else may join until it moves to rules 6.
    pub fn rules_upgrade_needed(&self, workspace_id: Uuid) -> Result<bool> {
        if self.local_workspace_id == Some(workspace_id) {
            return Ok(false);
        }
        let (_, timeline) = self.store.load_config(workspace_id, self.trusted_founder.as_deref(), self.local_workspace_id)?;
        let head = timeline.current();
        Ok(head.local_ended_explicitly && head.rules < ligus_core::authz::RULES_V6)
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

    /// The safety net of `append_signed`: while `workspace_id` is in local
    /// mode, a draft that would end it (anyone or anything else let in) is
    /// refused with [`SECURITY_OFF`], except the turn-on itself.
    pub(super) fn refuse_closing_in_local_mode(&self, env: &SessionEventEnvelope) -> Result<()> {
        if matches!(env.payload, SessionEvent::LocalModeEnded { .. } | SessionEvent::PasskeyRegistered { .. }) {
            return Ok(());
        }
        if !self.local_mode(env.workspace_id)? {
            return Ok(());
        }
        let founder = self.author.id.as_str();
        if local_mode::closes(&env.payload, env, founder, self.device_id) {
            return Err(ChatError::Unauthorized(SECURITY_OFF.into()));
        }
        Ok(())
    }

    /// The `LocalModeEnded` this device writes when it turns security on:
    /// its watermark names this device's heads on every log where it signed
    /// an event of a kind local mode stands in for.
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
                .any(|e| e.signer_device_id == Some(self.device_id) && local_mode::eligible_kind(&e.payload));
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
