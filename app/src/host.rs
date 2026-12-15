//! The desktop's background host on the shared host runtime
//! ([`ligus_runtime::host_runtime::HostRuntime`]).
//!
//! The desktop syncs from its own task (`run_sync_loop`: the relay push
//! stream, batched pushes of local writes, the safety-net pull). That task
//! keeps the work that must stay in step with its pulls: settled box
//! admissions are closed only once it has caught up, replies whose
//! completion failed earlier are finished after a caught-up sync, a stop
//! request or a superseding claim stops the turn it names, and what a pull
//! brought in is dispatched. After each successful sync it tells the host
//! ([`HostSignals::synced`]), and the host's round runs the rest: apply
//! requests and attachment offers and renewals (after a caught-up sync) and
//! the workflow wakers (after a sync that pulled something).
//!
//! The desktop still finds, claims and runs its turns on its own path
//! (`send_message`, `maybe_respond`, the dispatch of what a sync brought
//! in, hand-offs), so its profile skips the runtime's dispatch pass.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{bail, Result};
use ligus_core::{ChatSession, WorkspaceAgent};
use ligus_runtime::host_runtime::{GatedRepo, HostProfile, HostRuntime, HostTiming, NoSink, Placement, PreparedTurn, TurnSink};
use ligus_runtime::ligus_mcp::LigusMcp;
use ligus_runtime::turn_engine::TurnStops;
use ligus_runtime::{ChatService, McpServerSpec, PendingMention, ResolvedRuntime};
use tauri::{AppHandle, Manager};
use tokio::sync::Notify;
use uuid::Uuid;

use crate::AppState;

/// The pause between rounds when the sync loop doesn't wake the host
/// sooner. A round with nothing to do takes no lock while a relay is set.
pub(crate) const DESKTOP_IDLE: Duration = Duration::from_secs(3);

/// What the sync loop tells the desktop's host: how many successful syncs
/// were caught up and how many pulled something, and a kick to start a
/// round now. Each hook keeps the count it last acted on, so a round acts
/// once on any number of syncs since the last, and a sync told while a round
/// runs starts the next one.
#[derive(Default)]
pub(crate) struct HostSignals {
    kick: Notify,
    caught_up: AtomicU64,
    pulled: AtomicU64,
    apply_seen: AtomicU64,
    blobs_seen: AtomicU64,
    workflows_seen: AtomicU64,
}

impl HostSignals {
    /// A sync round succeeded: `caught_up` when the relay has nothing more
    /// for this device, `pulled` when it stored something.
    pub(crate) fn synced(&self, caught_up: bool, pulled: bool) {
        if !caught_up && !pulled {
            return;
        }
        if caught_up {
            self.caught_up.fetch_add(1, Ordering::SeqCst);
        }
        if pulled {
            self.pulled.fetch_add(1, Ordering::SeqCst);
        }
        // A stored permit: a kick while a round runs starts the next one.
        self.kick.notify_one();
    }

    /// Whether `of` moved since `seen` last took it.
    fn take(seen: &AtomicU64, of: &AtomicU64) -> bool {
        let now = of.load(Ordering::SeqCst);
        seen.swap(now, Ordering::SeqCst) != now
    }

    fn take_apply(&self) -> bool {
        Self::take(&self.apply_seen, &self.caught_up)
    }

    fn take_blobs(&self) -> bool {
        Self::take(&self.blobs_seen, &self.caught_up)
    }

    fn take_workflows(&self) -> bool {
        Self::take(&self.workflows_seen, &self.pulled)
    }
}

/// The desktop as a host runtime profile.
pub(crate) struct DesktopProfile<'a> {
    pub app: &'a AppHandle,
}

impl DesktopProfile<'_> {
    fn state(&self) -> &AppState {
        self.app.state::<AppState>().inner()
    }
}

impl HostProfile for DesktopProfile<'_> {
    fn name(&self) -> &str {
        "desktop"
    }
    fn workspace(&self) -> Uuid {
        self.state().active_workspace_id()
    }
    fn service(&self) -> &Mutex<ChatService> {
        &self.state().service
    }
    fn stops(&self) -> Option<&Arc<TurnStops>> {
        Some(&self.state().turn_stops)
    }
    fn ligus(&self) -> Option<Arc<LigusMcp>> {
        None
    }
    /// The desktop's turns tell the window from its own turn host.
    fn sink(&self) -> &dyn TurnSink {
        &NoSink
    }

    /// A relay is set (the sync loop runs against it).
    fn syncs(&self) -> bool {
        self.state().settings.lock().unwrap_or_else(|e| e.into_inner()).relay_url.as_deref().is_some_and(|u| !u.is_empty())
    }
    /// The desktop's sync loop syncs, never the runtime.
    fn drives_sync(&self) -> bool {
        false
    }
    /// With a relay, the sync loop finishes them after each caught-up sync.
    /// Without one each round does, as on `ligus serve` with no relay.
    fn deferred_completions(&self) -> usize {
        if self.syncs() {
            0
        } else {
            self.state().service.lock().unwrap_or_else(|e| e.into_inner()).finish_deferred_completions()
        }
    }
    // Box admissions stay with the sync loop: it closes the settled ones only
    // once caught up, between its own pulls, so no later page can hold a
    // redemption the closure would deny.
    /// Attachment offers approved here, and blobs due a renewal, after a
    /// caught-up sync.
    fn blob_renewals(&self) {
        if self.state().host.take_blobs() {
            crate::attachments::share_approved_offers(self.app);
            crate::attachments::renew_attachment_blobs(self.app);
        }
    }
    /// Apply requests naming this computer, after a caught-up sync.
    fn apply_requests(&self) {
        if self.state().host.take_apply() {
            crate::fulfil_apply_requests(self.app);
        }
    }
    /// After a sync that pulled something: every live workflow driver, so a
    /// stage suspended on a remote reply (or a remote gate vote) reacts
    /// within sync latency instead of on its safety-net poll.
    fn wake_workflows(&self) {
        let state = self.state();
        if state.host.take_workflows() {
            for w in state.run_wakers.lock().unwrap_or_else(|e| e.into_inner()).values() {
                w.notify_waiters();
            }
        }
    }
    /// A sync the loop just told.
    async fn wake(&self) {
        self.state().host.kick.notified().await
    }
    /// The desktop's host runs until the app quits.
    fn enforces_stop_grace(&self) -> bool {
        false
    }
    /// The desktop dispatches on its own path for now.
    fn dispatches(&self) -> bool {
        false
    }

    fn placement(&self, _svc: &mut ChatService) -> Result<Placement> {
        Ok(Placement::default())
    }
    fn resolve_runtime(&self, _s: &ChatSession, _a: &WorkspaceAgent, _p: &Placement) -> Result<(ResolvedRuntime, String)> {
        bail!("the desktop runs its turns on its own path")
    }
    async fn repo_gate(&self, _s: &ChatSession) -> std::result::Result<GatedRepo, String> {
        Err("the desktop runs its turns on its own path".into())
    }
    async fn prepare_turn(
        &self,
        _s: &ChatSession,
        _a: &WorkspaceAgent,
        _pm: &PendingMention,
        _rt: (ResolvedRuntime, String),
        _r: &GatedRepo,
    ) -> Result<PreparedTurn> {
        bail!("the desktop runs its turns on its own path")
    }
    fn mcp_catalogue(&self) -> Result<Vec<McpServerSpec>> {
        Ok(Vec::new())
    }
}

/// The desktop's timing. Only `idle` applies: no runtime sync, no beat of
/// its own (`run_device_host_loop` beats), no shutdown.
pub(crate) fn desktop_timing() -> HostTiming {
    HostTiming { idle: DESKTOP_IDLE, ..HostTiming::default() }
}

/// Run the desktop's host until the app quits.
pub(crate) async fn run(app: AppHandle) {
    let mut runtime = HostRuntime::new(DesktopProfile { app: &app }).with_timing(desktop_timing());
    if let Err(e) = runtime.run(std::future::pending::<()>).await {
        tracing::error!(target: "sync", "desktop host stopped: {e:#}");
    }
}

#[cfg(test)]
mod tests {
    use super::HostSignals;

    #[test]
    fn each_hook_acts_once_per_batch_of_syncs() {
        let s = HostSignals::default();
        assert!(!s.take_apply() && !s.take_blobs() && !s.take_workflows(), "nothing synced yet");
        s.synced(true, false);
        s.synced(true, false);
        assert!(s.take_apply(), "a caught-up sync applies");
        assert!(!s.take_apply(), "once for both syncs");
        assert!(s.take_blobs(), "each hook keeps its own count");
        assert!(!s.take_workflows(), "nothing was pulled");
        s.synced(false, true);
        assert!(s.take_workflows(), "a pull wakes the workflows");
        assert!(!s.take_apply() && !s.take_blobs(), "a sync still behind applies nothing");
    }

    #[test]
    fn a_sync_with_nothing_to_tell_does_not_wake_the_host() {
        let s = HostSignals::default();
        s.synced(false, false);
        assert!(!kicked(&s), "no kick");
        s.synced(true, false);
        assert!(kicked(&s), "a caught-up sync kicks");
    }

    /// Whether a kick is waiting (consumes it).
    fn kicked(s: &HostSignals) -> bool {
        let rt = tokio::runtime::Builder::new_current_thread().enable_time().build().unwrap();
        rt.block_on(async { tokio::time::timeout(std::time::Duration::from_millis(20), s.kick.notified()).await.is_ok() })
    }
}
