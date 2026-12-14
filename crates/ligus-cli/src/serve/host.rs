//! `ligus serve`'s agent host on the shared host runtime
//! ([`ligus_runtime::host_runtime::HostRuntime`]).
//!
//! Turns are found, gated, claimed and run exactly as on `ligus worker`
//! ([`worker::BoxProfile`]); what differs is serve's own: its relay sync and
//! presence run in their own tasks when it has a relay (the push-stream sync
//! loop honours stop requests and finishes deferred completions after each
//! sync, the presence loop beats; without a relay neither task runs, and each
//! round finishes deferred completions instead), a local write or a hand-off wakes a round at once
//! ([`Shared::worker_kick`]), an applied request tells the phones, and the
//! shutdown grace is enforced by [`super::ServeHandle::stop`].

use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Result;
use ligus_core::{ChatSession, WorkspaceAgent};
use ligus_runtime::host_runtime::{
    GatedRepo, HostProfile, HostTiming, Placement, PreparedTurn, TurnSink,
};
use ligus_runtime::ligus_mcp::LigusMcp;
use ligus_runtime::{ChatService, McpServerSpec, PendingMention, ResolvedRuntime};
use uuid::Uuid;

use super::Shared;
use crate::worker::{self, BoxProfile};

/// The pause between rounds when nothing wakes the host sooner.
pub const SERVE_IDLE: Duration = Duration::from_secs(3);

/// Serve's timing. Only `idle` applies: serve's sync loop and presence loop
/// keep their own cadences, and its handle enforces the shutdown grace.
pub fn serve_timing() -> HostTiming {
    HostTiming {
        idle: SERVE_IDLE,
        ..HostTiming::default()
    }
}

/// `ligus serve` as a host runtime profile: the box's own profile for
/// everything about a turn, with serve's hooks around it.
pub struct ServeProfile<'a> {
    pub inner: BoxProfile<'a>,
    pub shared: &'a Arc<Shared>,
}

impl HostProfile for ServeProfile<'_> {
    fn name(&self) -> &str {
        self.inner.name()
    }
    fn workspace(&self) -> Uuid {
        self.inner.workspace()
    }
    fn service(&self) -> &Mutex<ChatService> {
        self.inner.service()
    }
    fn stops(&self) -> Option<&Arc<ligus_runtime::turn_engine::TurnStops>> {
        self.inner.stops()
    }
    fn ligus(&self) -> Option<Arc<LigusMcp>> {
        self.inner.ligus()
    }
    fn sink(&self) -> &dyn TurnSink {
        self.inner.sink()
    }

    /// With a relay, a pool agent's turn is contested as on any box.
    fn syncs(&self) -> bool {
        self.inner.syncs()
    }
    /// Serve's sync loop (push stream, catch-up pages, kicks) syncs, never
    /// the runtime.
    fn drives_sync(&self) -> bool {
        false
    }
    /// With a relay, serve's sync loop finishes them after each sync. Without
    /// one there is no sync loop (it starts only with a relay URL), so each
    /// round finishes them, as the runtime's default does.
    fn deferred_completions(&self) -> usize {
        if self.syncs() {
            0
        } else {
            ligus_runtime::host_runtime::finish_deferred(self.service())
        }
    }
    /// Apply requests naming this box; one applied tells the phones and
    /// pushes at once.
    fn apply_requests(&self) {
        if !worker::apply_tick(self.inner.ctx, self.inner.svc).is_empty() {
            self.shared.after_write();
        }
    }
    /// A local write, a hand-off or a sync that pulled something.
    async fn wake(&self) {
        self.shared.worker_kick.notified().await
    }
    /// [`super::ServeHandle::stop`] closes the stops once its grace runs out.
    fn enforces_stop_grace(&self) -> bool {
        false
    }

    fn placement(&self, svc: &mut ChatService) -> Result<Placement> {
        self.inner.placement(svc)
    }
    fn live_hosts(&self, svc: &ChatService) -> Option<std::collections::HashSet<Uuid>> {
        self.inner.live_hosts(svc)
    }
    fn resolve_runtime(
        &self,
        s: &ChatSession,
        agent: &WorkspaceAgent,
        placement: &Placement,
    ) -> Result<(ResolvedRuntime, String)> {
        self.inner.resolve_runtime(s, agent, placement)
    }
    async fn repo_gate(&self, s: &ChatSession) -> std::result::Result<GatedRepo, String> {
        self.inner.repo_gate(s).await
    }
    async fn prepare_turn(
        &self,
        s: &ChatSession,
        agent: &WorkspaceAgent,
        pm: &PendingMention,
        runtime: (ResolvedRuntime, String),
        repo: &GatedRepo,
    ) -> Result<PreparedTurn> {
        self.inner.prepare_turn(s, agent, pm, runtime, repo).await
    }
    fn mcp_catalogue(&self) -> Result<Vec<McpServerSpec>> {
        self.inner.mcp_catalogue()
    }
}
