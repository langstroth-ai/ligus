//! What a relay can push, and the presence view its push stream keeps fresh.
//!
//! **Capabilities.** `GET /v1/capabilities` (langstroth-relay 0.7) says which
//! optional features a relay serves: the event types its push stream
//! delivers (`sseTypes`), whether `POST /envelopes:batch` is served
//! (`batchPush`), and its limits. A relay older than the route answers `404`,
//! read as "no optional features": the client then behaves exactly as it did
//! before. The answer is cached per relay base URL and fetched again each time
//! a push stream (re)connects ([`crate::RelayClient::open_event_stream`]).
//!
//! **Presence.** When the relay serves `presence` events, the push stream is
//! opened with `?types=env,presence` and every `event: presence` frame updates
//! a process-wide copy of the room's presence slots ([`PresenceFeed`]). While
//! such a stream is open, [`crate::RelayClient::list_presence`] answers from
//! that copy instead of asking the relay, so the lease, host and typing loops
//! stop polling `GET /presence`. The copy starts from one `GET /presence`
//! after the stream says `: connected` (the relay's rule: a change after the
//! stream opened is in that answer or arrives as a frame, never neither), is
//! read again on a `resync` frame or a frame too large to carry its slot, and
//! in any case once every [`PRESENCE_SAFETY_READ`], so a missed frame can't
//! leave it wrong for long. Frames that arrive while a read is in flight are
//! applied on top of its answer, so a slow read never rolls a slot back.
//!
//! Relay-observed `connected`/`disconnected` frames name devices that hold a
//! stream with `?device=`; this client doesn't name itself and doesn't act on
//! them: liveness stays the sealed beats' own timestamps.

use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;

/// The longest the presence copy is trusted without a full read, while the
/// stream is open. Before push it was read every 5 s (leases), 15 s (hosts)
/// and 2 s (a listening phone's typing). Frames normally keep it current; this
/// bounds how stale it can get if they don't (a relay that says `inprocess`
/// but runs several replicas, a frame lost to a bug): 30 s plus a 15 s lease
/// beat stays inside a 60 s lease, and plus a 30 s host beat inside the 90 s
/// a host counts as online.
pub const PRESENCE_SAFETY_READ: Duration = Duration::from_secs(30);

/// How many recent frames are kept to replay over a read that was in flight
/// when they arrived. A read that missed more than this re-reads.
const RECENT_FRAMES: usize = 256;

/// The relay's batch size when it doesn't say.
pub const DEFAULT_BATCH_MAX: usize = 100;

/// The relay's request body cap when it doesn't say (4 MiB).
pub const DEFAULT_MAX_BODY_BYTES: usize = 4 * 1024 * 1024;

/// What `GET /v1/capabilities` says (unknown fields ignored). The default is
/// a relay older than the route: no typed events, no batch push.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    #[serde(default)]
    pub api_version: String,
    #[serde(default)]
    pub sse_types: Vec<String>,
    #[serde(default)]
    pub batch_push: bool,
    #[serde(default)]
    pub notify: String,
    #[serde(default)]
    pub limits: CapabilityLimits,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityLimits {
    #[serde(default)]
    pub max_body_bytes: u64,
    #[serde(default)]
    pub envelope_page_max_count: u64,
    #[serde(default)]
    pub envelope_page_max_bytes: u64,
    #[serde(default)]
    pub batch_max_envelopes: u64,
}

impl Capabilities {
    /// Whether the push stream carries `event: presence` frames on request.
    /// A relay whose streams carry only keep-alives (`notify: none`) can't
    /// deliver them, whatever it lists.
    pub fn presence_events(&self) -> bool {
        self.sse_types.iter().any(|t| t == "presence") && self.sse_types.iter().any(|t| t == "env") && self.notify != "none"
    }

    /// The most envelopes one batch push may carry, when batch push is served.
    pub fn batch_max(&self) -> Option<usize> {
        if !self.batch_push {
            return None;
        }
        let n = match self.limits.batch_max_envelopes {
            0 => DEFAULT_BATCH_MAX,
            n => usize::try_from(n).unwrap_or(DEFAULT_BATCH_MAX),
        };
        Some(n.clamp(1, DEFAULT_BATCH_MAX))
    }

    /// The relay's request body cap.
    pub fn max_body_bytes(&self) -> usize {
        match self.limits.max_body_bytes {
            0 => DEFAULT_MAX_BODY_BYTES,
            n => usize::try_from(n).unwrap_or(DEFAULT_MAX_BODY_BYTES),
        }
    }
}

/// Capabilities by relay base URL. A failed fetch (offline, a 5xx) is kept
/// as "none" too, until the next stream connect asks again: an offline relay
/// isn't asked on every push.
static CAPABILITIES: LazyLock<Mutex<HashMap<String, Capabilities>>> = LazyLock::new(Default::default);

pub(crate) fn cached_capabilities(base: &str) -> Option<Capabilities> {
    CAPABILITIES.lock().unwrap_or_else(|e| e.into_inner()).get(base).cloned()
}

pub(crate) fn store_capabilities(base: &str, caps: Capabilities) {
    CAPABILITIES.lock().unwrap_or_else(|e| e.into_inner()).insert(base.to_string(), caps);
}

/// Forget `base`'s capabilities (its batch route answered `404`: the relay
/// was replaced by an older one). The next use asks again.
pub(crate) fn forget_capabilities(base: &str) {
    CAPABILITIES.lock().unwrap_or_else(|e| e.into_inner()).remove(base);
}

/// One `event: presence` frame.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceFrame {
    #[serde(default)]
    pub device_id: String,
    pub state: String,
    #[serde(default)]
    pub data: Option<Value>,
}

impl PresenceFrame {
    pub fn parse(data: &str) -> Option<Self> {
        serde_json::from_str(data.trim()).ok()
    }
}

/// One room's presence, as its push streams report it.
#[derive(Default)]
struct RoomPresence {
    /// Open presence streams for the room (all `RelayClient`s in the process).
    streams: usize,
    /// The slots, as of the last full read plus every frame since.
    blobs: HashMap<String, Value>,
    /// A full read has landed since the newest stream connected.
    seeded: bool,
    /// A frame said the copy may be wrong (`resync`, or a slot too large to
    /// carry): the next read asks the relay.
    dirty: bool,
    /// When the last full read was sent.
    read_at: Option<Instant>,
    /// Frames counted since the process started, and the last few of them.
    frames: u64,
    recent: VecDeque<(u64, PresenceFrame)>,
    /// Slots this process is publishing, with what it sent: the relay's frame
    /// for a slot too large to carry is then filled in from here instead of
    /// costing a read. Only this device writes its own slots.
    own: HashMap<String, Value>,
}

impl RoomPresence {
    fn fresh(&self, now: Instant) -> bool {
        self.streams > 0 && self.seeded && !self.dirty && self.read_at.is_some_and(|t| now.duration_since(t) < PRESENCE_SAFETY_READ)
    }

    /// Apply one frame to the copy.
    fn apply(&mut self, f: &PresenceFrame) {
        match f.state.as_str() {
            "updated" if !f.device_id.is_empty() => match &f.data {
                Some(d) => {
                    self.blobs.insert(f.device_id.clone(), d.clone());
                }
                // Too large to carry: only a read has it.
                None => self.dirty = true,
            },
            "resync" => self.dirty = true,
            // connected / disconnected / anything newer: the slots are unchanged.
            _ => {}
        }
    }
}

/// Process-wide presence copies, by (relay base URL, room).
pub struct PresenceFeed;

static ROOMS: LazyLock<Mutex<HashMap<(String, String), RoomPresence>>> = LazyLock::new(Default::default);

fn rooms() -> std::sync::MutexGuard<'static, HashMap<(String, String), RoomPresence>> {
    ROOMS.lock().unwrap_or_else(|e| e.into_inner())
}

/// A copy held by [`PresenceFeed::hold_copy_for_test`], live until dropped.
#[cfg(any(test, feature = "test-relay"))]
pub struct HeldCopy(#[allow(dead_code)] StreamGuard);

/// What a caller of [`PresenceFeed::begin_read`] does.
pub(crate) enum Read {
    /// The copy is fresh: no request needed.
    Cached(HashMap<String, Value>),
    /// Ask the relay; hand the answer to [`PresenceFeed::finish_read`] with
    /// this mark (`None`: no stream is open, keep nothing).
    Fetch(Option<u64>),
}

/// Holds a room's stream count up while a presence stream is open.
pub(crate) struct StreamGuard {
    key: (String, String),
    counted: bool,
}

impl StreamGuard {
    /// The stream said `: connected`: from now on its frames are complete, so
    /// the copy is seeded by the next read.
    pub(crate) fn connected(&mut self) {
        if self.counted {
            return;
        }
        self.counted = true;
        let mut rooms = rooms();
        let r = rooms.entry(self.key.clone()).or_default();
        r.streams += 1;
        // Whatever this stream may have missed before it opened is read again.
        r.dirty = true;
    }

    pub(crate) fn frame(&self, f: PresenceFrame) {
        PresenceFeed::frame(&self.key.0, &self.key.1, f);
    }
}

impl Drop for StreamGuard {
    fn drop(&mut self) {
        if !self.counted {
            return;
        }
        let mut rooms = rooms();
        if let Some(r) = rooms.get_mut(&self.key) {
            r.streams = r.streams.saturating_sub(1);
            if r.streams == 0 {
                // No stream: every read asks the relay again, as before push.
                rooms.remove(&self.key);
            }
        }
    }
}

impl PresenceFeed {
    /// A guard for a presence stream about to open on `base`/`room`.
    pub(crate) fn stream(base: &str, room: &str) -> StreamGuard {
        StreamGuard { key: (base.to_string(), room.to_string()), counted: false }
    }

    /// Whether a presence stream is open for `base`/`room`.
    pub fn live(base: &str, room: &str) -> bool {
        rooms().get(&(base.to_string(), room.to_string())).is_some_and(|r| r.streams > 0)
    }

    fn frame(base: &str, room: &str, mut f: PresenceFrame) {
        let mut rooms = rooms();
        let Some(r) = rooms.get_mut(&(base.to_string(), room.to_string())) else { return };
        if f.state == "updated" {
            if let Some(sent) = r.own.remove(&f.device_id) {
                f.data.get_or_insert(sent);
            }
        }
        r.apply(&f);
        r.frames += 1;
        let n = r.frames;
        r.recent.push_back((n, f));
        while r.recent.len() > RECENT_FRAMES {
            r.recent.pop_front();
        }
    }

    pub(crate) fn begin_read(base: &str, room: &str) -> Read {
        Self::begin_read_at(base, room, Instant::now())
    }

    fn begin_read_at(base: &str, room: &str, now: Instant) -> Read {
        let mut rooms = rooms();
        match rooms.get_mut(&(base.to_string(), room.to_string())) {
            Some(r) if r.fresh(now) => Read::Cached(r.blobs.clone()),
            Some(r) if r.streams > 0 => {
                r.read_at = Some(now);
                Read::Fetch(Some(r.frames))
            }
            _ => Read::Fetch(None),
        }
    }

    /// A read that must ask the relay whatever the copy holds
    /// ([`crate::RelayClient::list_presence_fresh`]): the mark to hand its
    /// answer to [`finish_read`](Self::finish_read), so the copy gains it too.
    pub(crate) fn begin_fresh_read(base: &str, room: &str) -> Option<u64> {
        let mut rooms = rooms();
        let r = rooms.get_mut(&(base.to_string(), room.to_string())).filter(|r| r.streams > 0)?;
        r.read_at = Some(Instant::now());
        Some(r.frames)
    }

    /// A read sent at `mark` answered `blobs`: it becomes the copy, with every
    /// frame that arrived since replayed over it. Returns what the caller
    /// sees: the copy when a stream holds one, else the answer as is.
    pub(crate) fn finish_read(base: &str, room: &str, mark: Option<u64>, blobs: HashMap<String, Value>) -> HashMap<String, Value> {
        let Some(mark) = mark else { return blobs };
        let mut rooms = rooms();
        let Some(r) = rooms.get_mut(&(base.to_string(), room.to_string())) else { return blobs };
        // A read older than the last few frames can't be brought up to date.
        let missed = r.frames > mark && r.recent.front().is_none_or(|(n, _)| *n > mark + 1);
        r.blobs = blobs;
        r.dirty = false;
        let replay: Vec<PresenceFrame> = r.recent.iter().filter(|(n, _)| *n > mark).map(|(_, f)| f.clone()).collect();
        for f in &replay {
            r.apply(f);
        }
        if missed {
            r.dirty = true;
        }
        r.seeded = true;
        r.blobs.clone()
    }

    /// Test hook: hold a live, freshly read copy of `room`'s presence on
    /// `base` holding `blobs`, as an open presence stream would, until the
    /// guard drops. Lets other crates' tests see which reads the copy answers.
    #[cfg(any(test, feature = "test-relay"))]
    pub fn hold_copy_for_test(base: &str, room: &str, blobs: HashMap<String, Value>) -> HeldCopy {
        let mut g = Self::stream(base, room);
        g.connected();
        let Read::Fetch(mark) = Self::begin_read(base, room) else { unreachable!("a new stream reads first") };
        Self::finish_read(base, room, mark, blobs);
        HeldCopy(g)
    }

    /// A read failed: the next one asks again.
    pub(crate) fn read_failed(base: &str, room: &str) {
        if let Some(r) = rooms().get_mut(&(base.to_string(), room.to_string())) {
            r.read_at = None;
        }
    }

    /// This client is about to publish `data` to `slot`: the copy has it at
    /// once, and the relay's frame for it needn't carry it.
    pub(crate) fn publishing(base: &str, room: &str, slot: &str, data: &Value) {
        if let Some(r) = rooms().get_mut(&(base.to_string(), room.to_string())) {
            r.blobs.insert(slot.to_string(), data.clone());
            r.own.insert(slot.to_string(), data.clone());
        }
    }

    /// The publish failed: the relay may not have it, so the next read asks.
    pub(crate) fn publish_failed(base: &str, room: &str, slot: &str) {
        if let Some(r) = rooms().get_mut(&(base.to_string(), room.to_string())) {
            r.own.remove(slot);
            r.dirty = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn frame(dev: &str, state: &str, data: Option<Value>) -> PresenceFrame {
        PresenceFrame { device_id: dev.into(), state: state.into(), data }
    }

    fn unique() -> String {
        format!("http://relay-{}", uuid::Uuid::new_v4())
    }

    #[test]
    fn capabilities_parse_and_default_to_none() {
        let c: Capabilities = serde_json::from_str(
            r#"{"apiVersion":"v1","sseTypes":["env","presence"],"batchPush":true,"notify":"inprocess",
                "limits":{"maxBodyBytes":4194304,"envelopePageMaxCount":1000,"envelopePageMaxBytes":4194304,"batchMaxEnvelopes":40},
                "later":"ignored"}"#,
        )
        .unwrap();
        assert!(c.presence_events());
        assert_eq!(c.batch_max(), Some(40));
        assert_eq!(c.max_body_bytes(), 4_194_304);
        let old = Capabilities::default();
        assert!(!old.presence_events());
        assert_eq!(old.batch_max(), None);
        // A relay whose streams carry no wake-ups can't push presence.
        let quiet: Capabilities = serde_json::from_str(r#"{"sseTypes":["env","presence"],"notify":"none"}"#).unwrap();
        assert!(!quiet.presence_events());
        // A batch push without a stated size takes the relay default.
        let b: Capabilities = serde_json::from_str(r#"{"batchPush":true}"#).unwrap();
        assert_eq!(b.batch_max(), Some(DEFAULT_BATCH_MAX));
    }

    #[test]
    fn parses_presence_frames() {
        let f = PresenceFrame::parse(r#"{"deviceId":"d1","state":"updated","data":{"v":1}}"#).unwrap();
        assert_eq!(f, frame("d1", "updated", Some(json!({"v":1}))));
        let r = PresenceFrame::parse(r#"{"state":"resync"}"#).unwrap();
        assert_eq!(r.state, "resync");
        assert!(PresenceFrame::parse("not json").is_none());
    }

    /// Without an open presence stream every read asks the relay and nothing
    /// is kept: an old relay behaves as before.
    #[test]
    fn without_a_stream_every_read_asks_the_relay() {
        let base = unique();
        assert!(matches!(PresenceFeed::begin_read(&base, "room"), Read::Fetch(None)));
        let got = PresenceFeed::finish_read(&base, "room", None, HashMap::from([("a".into(), json!(1))]));
        assert_eq!(got["a"], json!(1));
        assert!(matches!(PresenceFeed::begin_read(&base, "room"), Read::Fetch(None)));
    }

    #[test]
    fn a_stream_seeds_once_then_frames_keep_the_copy() {
        let base = unique();
        let mut g = PresenceFeed::stream(&base, "room");
        g.connected();
        assert!(PresenceFeed::live(&base, "room"));
        let t0 = Instant::now();
        let Read::Fetch(Some(mark)) = PresenceFeed::begin_read_at(&base, "room", t0) else { panic!("seed read") };
        PresenceFeed::finish_read(&base, "room", Some(mark), HashMap::from([("a".into(), json!(1))]));
        g.frame(frame("b", "updated", Some(json!(2))));
        g.frame(frame("a", "updated", Some(json!(3))));
        g.frame(frame("phone", "connected", None));
        let Read::Cached(m) = PresenceFeed::begin_read_at(&base, "room", t0 + Duration::from_secs(5)) else { panic!("cached") };
        assert_eq!(m, HashMap::from([("a".into(), json!(3)), ("b".into(), json!(2))]));
        // The safety read comes due.
        assert!(matches!(PresenceFeed::begin_read_at(&base, "room", t0 + PRESENCE_SAFETY_READ), Read::Fetch(Some(_))));
        drop(g);
        assert!(!PresenceFeed::live(&base, "room"));
        assert!(matches!(PresenceFeed::begin_read(&base, "room"), Read::Fetch(None)));
    }

    #[test]
    fn resync_and_oversized_slots_read_again() {
        for f in [frame("", "resync", None), frame("big", "updated", None)] {
            let base = unique();
            let mut g = PresenceFeed::stream(&base, "room");
            g.connected();
            let Read::Fetch(mark) = PresenceFeed::begin_read(&base, "room") else { panic!() };
            PresenceFeed::finish_read(&base, "room", mark, HashMap::new());
            assert!(matches!(PresenceFeed::begin_read(&base, "room"), Read::Cached(_)));
            g.frame(f);
            assert!(matches!(PresenceFeed::begin_read(&base, "room"), Read::Fetch(Some(_))), "a read is due");
        }
    }

    /// A frame that lands while a read is in flight wins over the read's
    /// (possibly older) answer.
    #[test]
    fn frames_during_a_read_are_replayed_over_its_answer() {
        let base = unique();
        let mut g = PresenceFeed::stream(&base, "room");
        g.connected();
        let Read::Fetch(mark) = PresenceFeed::begin_read(&base, "room") else { panic!() };
        g.frame(frame("a", "updated", Some(json!("new"))));
        let got = PresenceFeed::finish_read(&base, "room", mark, HashMap::from([("a".into(), json!("old"))]));
        assert_eq!(got["a"], json!("new"));
    }

    #[test]
    fn own_publishes_show_at_once() {
        let base = unique();
        let mut g = PresenceFeed::stream(&base, "room");
        g.connected();
        let Read::Fetch(mark) = PresenceFeed::begin_read(&base, "room") else { panic!() };
        PresenceFeed::finish_read(&base, "room", mark, HashMap::new());
        PresenceFeed::publishing(&base, "room", "mine", &json!({"at": 1}));
        let Read::Cached(m) = PresenceFeed::begin_read(&base, "room") else { panic!() };
        assert_eq!(m["mine"], json!({"at": 1}));
        // The relay's frame for it, too large to carry the slot, costs no read.
        g.frame(frame("mine", "updated", None));
        let Read::Cached(m) = PresenceFeed::begin_read(&base, "room") else { panic!("still cached") };
        assert_eq!(m["mine"], json!({"at": 1}));
        // Someone else's large slot does.
        g.frame(frame("theirs", "updated", None));
        assert!(matches!(PresenceFeed::begin_read(&base, "room"), Read::Fetch(Some(_))));
        // A failed publish reads again too.
        let Read::Fetch(mark) = PresenceFeed::begin_read(&base, "room") else { panic!() };
        PresenceFeed::finish_read(&base, "room", mark, HashMap::new());
        PresenceFeed::publishing(&base, "room", "mine", &json!({"at": 2}));
        PresenceFeed::publish_failed(&base, "room", "mine");
        assert!(matches!(PresenceFeed::begin_read(&base, "room"), Read::Fetch(Some(_))));
    }
}
