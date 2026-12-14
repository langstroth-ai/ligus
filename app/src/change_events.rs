//! Scoped change events for the window: `workspace://changed`
//! ([`WorkspaceChangedEvent`]) names which kinds of state changed (messages,
//! turn state, asks, proposals, chats, roster, settings, memory, runs) and in
//! which chats, so a view refetches only what it shows.
//!
//! Additive: `workspace://synced` still fires exactly where it did, with the
//! same payload. This event fires next to it for what a sync pull stored,
//! and on its own for what this device appended (through the service's
//! change feed, a burst at a time).

use std::time::Duration;

use ligus_proto::WorkspaceChangedEvent;
use ligus_runtime::chat_service::{coalesce_changes, ChangeOrigin, ScopedChange};
use ligus_runtime::EventStore;
use tauri::{AppHandle, Emitter};

/// How long a burst of local appends is gathered before it goes out: a
/// reply's begin, the user message before it and the claim land together.
const LOCAL_WINDOW: Duration = Duration::from_millis(50);

fn emit(app: &AppHandle, change: &ScopedChange, origin: ChangeOrigin) {
    if !change.is_empty() {
        let _ = app.emit(WorkspaceChangedEvent::EVENT, change.to_event(origin));
    }
}

/// What `store` holds past row `before` (a pull just stored it), told to the
/// window as a synced change.
pub(crate) fn emit_stored_after(app: &AppHandle, store: &EventStore, before: i64) {
    match store.changes_after_row(before) {
        Ok(change) => emit(app, &change, ChangeOrigin::Synced),
        Err(e) => tracing::warn!(target: "sync", "reading what the pull changed: {e}"),
    }
}

/// Tell the window about every event this device's service appends, a
/// burst at a time, until the service goes away.
pub(crate) fn spawn_local(app: AppHandle, rx: tokio::sync::broadcast::Receiver<ligus_runtime::chat_service::ChatChange>) {
    tauri::async_runtime::spawn(coalesce_changes(rx, LOCAL_WINDOW, move |change| emit(&app, &change, ChangeOrigin::Local)));
}
