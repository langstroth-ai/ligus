//! Files from the phone: `POST /v1/phone-attachments` stages a file the
//! phone sends, `DELETE /v1/phone-attachments/{uploadId}` drops one.
//!
//! The phone never holds the workspace key, so it can't seal a file itself.
//! It sends the plain bytes to its box over the paired (authenticated)
//! path; the box runs the same checks a desktop runs before it shares a file
//! (sharing on for the phone's person, the size cap, the type detected from
//! the content, blocked types and files, the cleaned name), seals the file
//! with the workspace key, uploads it to the relay and keeps the reference
//! as a staged upload. Nothing is signed yet: the phone then shares it with
//! the `shareAttachment` phone action (`POST /v1/phone-actions/prepare`),
//! checks the preimage names exactly the SHA-256 and size it computed over
//! the bytes it sent, signs it with its own key, and posts a message with
//! the file's `[Attachment: <id>]` marker (a `post` phone action), the same
//! order as a desktop: share, then the message that shows it.
//!
//! A staged upload is the caller's own (per credential, like drafts), lasts
//! [`TTL`], and is spent when its share is committed. One that is never
//! shared is deleted from the relay when it expires or is dropped: nothing
//! references it, so no device ever shows it. A body larger than the
//! workspace's cap is refused as soon as it says so (`Content-Length`) or
//! goes past it, without reading the rest.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::{Extension, Json};
use futures_util::StreamExt;
use ligus_core::attachment::AttachmentRef;
use ligus_runtime::attachment_blob as blob;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use super::api::{ApiError, ApiResult};
use super::tunnel::TunnelPeer;
use super::Shared;

/// How long a staged upload waits for its share.
pub const TTL: Duration = Duration::from_secs(600);
/// Staged uploads one credential keeps (one more evicts its oldest).
const PER_CALLER: usize = 4;
/// Staged uploads the box keeps in all.
const MAX_STAGED: usize = 16;
/// Uploads the box reads at once (each is held in memory up to the cap).
const CONCURRENT: usize = 2;

/// A file the phone sent, sealed and on the relay, waiting for its share.
#[derive(Debug, Clone)]
pub struct Staged {
    owner: String,
    at: Instant,
    /// The phone that sent it (the attachment id is bound to it).
    pub device_id: Uuid,
    pub chat_id: Uuid,
    pub attachment: AttachmentRef,
}

/// Staged uploads by id, each with the credential that made it.
pub struct Uploads {
    m: Mutex<HashMap<String, Staged>>,
    ttl: Duration,
    reading: Arc<tokio::sync::Semaphore>,
}

impl Default for Uploads {
    fn default() -> Self {
        Self::with_ttl(TTL)
    }
}

impl Uploads {
    pub fn with_ttl(ttl: Duration) -> Self {
        Self { m: Mutex::new(HashMap::new()), ttl, reading: Arc::new(tokio::sync::Semaphore::new(CONCURRENT)) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Staged>> {
        self.m.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether `owner` may stage one more (at its cap, its oldest goes).
    fn has_room(&self, owner: &str) -> bool {
        let m = self.lock();
        m.len() < MAX_STAGED || m.values().any(|e| e.owner == owner)
    }

    /// Keep `staged` for `owner`. Returns its id and the uploads it pushed
    /// out (expired ones, or `owner`'s oldest at its cap): their blobs are
    /// no longer referenced. `None` when the box is full of other callers'.
    fn put(&self, owner: &str, device_id: Uuid, chat_id: Uuid, attachment: AttachmentRef) -> Option<(String, Vec<AttachmentRef>)> {
        let id = super::drafts::draft_id(getrandom::fill).ok()?;
        let mut m = self.lock();
        let ttl = self.ttl;
        let mut gone: Vec<AttachmentRef> = Vec::new();
        m.retain(|_, e| {
            let keep = e.at.elapsed() < ttl;
            if !keep {
                gone.push(e.attachment.clone());
            }
            keep
        });
        // At its own cap, or with the box full and one of its own to give up
        // (what `has_room` promised before the body was read), the caller's
        // oldest goes; a box full of other callers' refuses.
        let mine = m.values().filter(|e| e.owner == owner).count();
        if mine >= PER_CALLER || (m.len() >= MAX_STAGED && mine > 0) {
            if let Some(oldest) = m.iter().filter(|(_, e)| e.owner == owner).min_by_key(|(_, e)| e.at).map(|(k, _)| k.clone()) {
                gone.extend(m.remove(&oldest).map(|e| e.attachment));
            }
        } else if m.len() >= MAX_STAGED {
            return None;
        }
        m.insert(id.clone(), Staged { owner: owner.to_string(), at: Instant::now(), device_id, chat_id, attachment });
        Some((id, gone))
    }

    /// `owner`'s live staged upload `id` (left in place).
    pub fn get(&self, owner: &str, id: &str) -> Option<Staged> {
        let m = self.lock();
        m.get(id).filter(|e| e.owner == owner && e.at.elapsed() < self.ttl).cloned()
    }

    /// Take `owner`'s live staged upload `id` (its share is being
    /// committed, or the phone dropped it).
    pub fn take(&self, owner: &str, id: &str) -> Option<Staged> {
        let mut m = self.lock();
        if m.get(id).is_none_or(|e| e.owner != owner || e.at.elapsed() >= self.ttl) {
            return None;
        }
        m.remove(id)
    }

    /// Put a taken upload back (its share wasn't stored).
    pub fn put_back(&self, id: String, staged: Staged) {
        self.lock().insert(id, staged);
    }

    /// Remove every expired upload, returning their references.
    pub fn expired(&self) -> Vec<AttachmentRef> {
        let mut m = self.lock();
        let ttl = self.ttl;
        let ids: Vec<String> = m.iter().filter(|(_, e)| e.at.elapsed() >= ttl).map(|(k, _)| k.clone()).collect();
        ids.into_iter().filter_map(|k| m.remove(&k)).map(|e| e.attachment).collect()
    }

    /// Age every upload past its life (tests of the expiry path).
    #[cfg(test)]
    pub fn expire_all(&self) {
        let past = Instant::now().checked_sub(self.ttl + Duration::from_secs(1)).unwrap_or_else(Instant::now);
        for e in self.lock().values_mut() {
            e.at = past;
        }
    }
}

/// Delete `refs`' blobs from the relay (they were never shared).
pub(super) async fn delete_blobs(s: &Shared, refs: Vec<AttachmentRef>) {
    if refs.is_empty() {
        return;
    }
    let Ok(client) = crate::relay_client(&s.cfg) else { return };
    for a in refs {
        if let Err(e) = client.delete_blob(&s.cfg.room, &a.blob_id).await {
            eprintln!("attachments: couldn't delete an unshared upload from the relay: {e}");
        }
    }
}

/// Delete the blobs of uploads that expired unshared.
pub async fn sweep(s: &Shared) {
    let gone = s.phone_uploads.expired();
    delete_blobs(s, gone).await;
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StageQuery {
    /// The phone's workspace device id (its P-256 certificate's).
    device_id: Uuid,
    /// The chat the file is for.
    chat_id: Uuid,
    /// The file's name as the phone has it (the box cleans it).
    name: String,
}

fn status(code: StatusCode, msg: impl Into<String>) -> ApiError {
    ApiError::new(code, msg.into())
}

/// `POST /v1/phone-attachments?deviceId=…&chatId=…&name=…` with the file's
/// bytes as the body → `{uploadId, attachmentId, sha256, size, name,
/// contentType, expiresInSecs}`.
pub async fn stage(
    State(s): State<Arc<Shared>>,
    peer: Option<Extension<TunnelPeer>>,
    Query(q): Query<StageQuery>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Json<Value>> {
    super::phone_actions_api::bound_device(&s, peer.as_deref(), q.device_id)?;
    if let Some(reason) = s.lock().write_block() {
        return Err(status(StatusCode::FORBIDDEN, reason.to_string()));
    }
    if q.name.len() > 4096 {
        return Err(ApiError::bad_request("the file name is too long"));
    }
    // Who shares, and whether they may, before a byte of the body is read.
    let (kind, role, rules) = {
        let svc = s.lock();
        svc.load_in(s.ws, q.chat_id)?.filter(|c| c.workspace_id == s.ws).ok_or_else(|| ApiError::not_found("chat"))?;
        let (kind, role) = svc.phone_person_standing(s.ws, q.device_id).map_err(|e| status(StatusCode::FORBIDDEN, e.to_string()))?;
        if !svc.phone_can_share_files(s.ws)? {
            return Err(status(StatusCode::FORBIDDEN, PHONE_SHARING_NEEDS_RULES7));
        }
        (kind, role, svc.attachment_rules(s.ws)?)
    };
    if let Some(why) = rules.policy.sharer_refusal(kind, role) {
        return Err(status(StatusCode::FORBIDDEN, why));
    }
    let cap = rules.policy.max_bytes;
    let too_big = || status(StatusCode::PAYLOAD_TOO_LARGE, format!("the file is larger than this workspace allows ({} MB)", cap / (1024 * 1024)));
    let declared = headers.get(axum::http::header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok());
    if declared.is_some_and(|n| n > cap) {
        return Err(too_big());
    }
    if !s.phone_uploads.has_room(&caller()) {
        return Err(status(StatusCode::TOO_MANY_REQUESTS, "this box holds as many unshared uploads as it keeps: try again in a few minutes"));
    }
    let client = crate::relay_client(&s.cfg).map_err(|_| status(StatusCode::SERVICE_UNAVAILABLE, "this box has no relay, so files can't be shared"))?;
    let permit = s
        .phone_uploads
        .reading
        .clone()
        .try_acquire_owned()
        .map_err(|_| status(StatusCode::TOO_MANY_REQUESTS, "this box is taking other uploads: try again in a moment"))?;
    // Read at most the cap: a body that goes past it is refused there.
    let mut bytes: Vec<u8> = Vec::with_capacity(declared.unwrap_or(0).min(cap) as usize);
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| ApiError::bad_request("the upload was cut off"))?;
        if bytes.len() as u64 + chunk.len() as u64 > cap {
            return Err(too_big());
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err(ApiError::bad_request("the file is empty"));
    }
    let name = q.name.clone();
    let checks = rules.clone();
    let prepared = tokio::task::spawn_blocking(move || blob::prepare(&name, bytes, &checks, kind, role))
        .await
        .map_err(|e| status(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|why| status(StatusCode::FORBIDDEN, why))?;
    let ring = match crate::key_source(&s.cfg) {
        Ok(src) => ligus_runtime::keyring::KeyringEngine::from_store(s.lock().store(), s.ws, &src),
        Err(_) => return Err(status(StatusCode::SERVICE_UNAVAILABLE, "this box can't reach the workspace key")),
    };
    let att = blob::upload(&client, &s.cfg.room, &ring, &prepared, q.device_id)
        .await
        .map_err(|e| status(StatusCode::BAD_GATEWAY, format!("couldn't upload the file to the relay: {e}")))?;
    drop(permit);
    let Some((id, gone)) = s.phone_uploads.put(&caller(), q.device_id, q.chat_id, att.clone()) else {
        delete_blobs(&s, vec![att]).await;
        return Err(status(StatusCode::TOO_MANY_REQUESTS, "this box holds as many unshared uploads as it keeps: try again in a few minutes"));
    };
    delete_blobs(&s, gone).await;
    // Once its life is over, an upload never shared leaves the relay.
    let sh = s.clone();
    let ttl = s.phone_uploads.ttl;
    tokio::spawn(async move {
        tokio::time::sleep(ttl + Duration::from_secs(1)).await;
        sweep(&sh).await;
    });
    Ok(Json(json!({
        "uploadId": id,
        "attachmentId": att.id,
        "sha256": att.sha256,
        "size": att.size,
        "name": att.name,
        "contentType": att.content_type,
        "expiresInSecs": ttl.as_secs(),
    })))
}

/// `DELETE /v1/phone-attachments/{uploadId}` → `{deleted: true}`: the phone
/// changed its mind before sharing; the blob leaves the relay.
pub async fn drop_upload(State(s): State<Arc<Shared>>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let staged = s.phone_uploads.take(&caller(), &id).ok_or_else(|| status(StatusCode::NOT_FOUND, UNKNOWN_UPLOAD))?;
    delete_blobs(&s, vec![staged.attachment]).await;
    Ok(Json(json!({ "deleted": true })))
}

/// The 404 of an upload id that isn't (or no longer is) this caller's.
pub const UNKNOWN_UPLOAD: &str = "unknown or expired uploadId: send the file again";

/// The 403 of a workspace whose rules predate phone sharing.
pub const PHONE_SHARING_NEEDS_RULES7: &str =
    "this workspace's rules don't let a phone share files yet: its Owner can upgrade the workspace rules in Settings on a desktop";

fn caller() -> String {
    super::api::caller().key()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn att(n: u8) -> AttachmentRef {
        AttachmentRef {
            id: Uuid::from_u128(n as u128),
            blob_id: format!("blob-{n:02}-0123456789abcdef"),
            sha256: "ab".repeat(32),
            size: 1,
            content_type: "image/png".into(),
            name: "a.png".into(),
            message_id: None,
            proposal_id: None,
        }
    }

    /// A caller `has_room` lets in (the box full, one of its own staged)
    /// gives up its own oldest instead of being refused after its file was
    /// read and uploaded to the relay.
    #[test]
    fn a_full_box_takes_the_callers_oldest_as_has_room_promised() {
        let u = Uploads::default();
        let (d, c) = (Uuid::new_v4(), Uuid::new_v4());
        let mut n = 0u8;
        for owner in ["a", "b", "c"] {
            for _ in 0..PER_CALLER {
                n += 1;
                u.put(owner, d, c, att(n)).unwrap();
            }
        }
        n += 1;
        let (mine, _) = u.put("me", d, c, att(n)).unwrap();
        for _ in 0..(MAX_STAGED - 3 * PER_CALLER - 1) {
            n += 1;
            u.put("x", d, c, att(n)).unwrap();
        }
        assert_eq!(u.lock().len(), MAX_STAGED);
        assert!(u.has_room("me") && !u.has_room("stranger"));
        n += 1;
        let (_, gone) = u.put("me", d, c, att(n)).expect("has_room said yes");
        assert_eq!(gone.iter().map(|a| a.id).collect::<Vec<_>>(), vec![att(13).id], "its own oldest, its blob to delete");
        assert!(u.get("me", &mine).is_none());
        assert_eq!(u.lock().len(), MAX_STAGED);
        assert!(u.put("stranger", d, c, att(99)).is_none(), "a box full of others' still refuses");
    }
}
