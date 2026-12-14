//! Frame-batched `chat://stream` events. A provider streams a reply token by
//! token; emitting one window event per token floods the webview's IPC
//! bridge and re-renders the streaming bubble per token. The coalescer joins
//! a turn's deltas into at most one emit per frame (`STREAM_FRAME`), in
//! order, and flushes what it holds before any other event of the turn
//! (activity, completion, error), so no text is dropped or reordered.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use uuid::Uuid;

/// The longest a streamed delta waits before it reaches the window.
pub(crate) const STREAM_FRAME: Duration = Duration::from_millis(24);

/// Where coalesced events go: `(message_id, phase, text)`.
pub(crate) type StreamSink = Box<dyn Fn(Uuid, &str, String) + Send + Sync>;

#[derive(Default)]
struct Pending {
    /// The reply the held text belongs to.
    message_id: Option<Uuid>,
    text: String,
    /// When the last delta went out; the next one waits out the frame.
    last_emit: Option<Instant>,
    /// A frame-end flush is scheduled.
    timer_armed: bool,
}

pub(crate) struct StreamCoalescer {
    frame: Duration,
    inner: Mutex<Pending>,
    sink: StreamSink,
}

impl StreamCoalescer {
    pub(crate) fn new(frame: Duration, sink: StreamSink) -> Arc<Self> {
        Arc::new(Self { frame, inner: Mutex::new(Pending::default()), sink })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Pending> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Emits the held text, if any. Called with the lock held, so emits keep
    /// the order their events arrived in.
    fn flush_locked(&self, p: &mut Pending) {
        if let Some(mid) = p.message_id.take() {
            if !p.text.is_empty() {
                (self.sink)(mid, "delta", std::mem::take(&mut p.text));
                p.last_emit = Some(Instant::now());
            }
        }
        p.text.clear();
    }

    /// One streamed delta: out now if a frame has passed since the last one,
    /// else held and joined with the deltas that follow until the frame ends.
    pub(crate) fn delta(self: &Arc<Self>, message_id: Uuid, text: &str) {
        if text.is_empty() {
            return;
        }
        let mut p = self.lock();
        if p.message_id.is_some_and(|m| m != message_id) {
            self.flush_locked(&mut p);
        }
        p.message_id = Some(message_id);
        p.text.push_str(text);
        let waited = p.last_emit.map(|t| t.elapsed());
        match waited {
            Some(w) if w < self.frame => {
                if !p.timer_armed {
                    p.timer_armed = true;
                    let wait = self.frame - w;
                    let this = Arc::clone(self);
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(wait).await;
                        let mut p = this.lock();
                        p.timer_armed = false;
                        this.flush_locked(&mut p);
                    });
                }
            }
            _ => self.flush_locked(&mut p),
        }
    }

    /// Emits any held text now (before an activity event, or when the turn's
    /// host goes away).
    pub(crate) fn flush(&self) {
        let mut p = self.lock();
        self.flush_locked(&mut p);
    }

    /// A non-delta event (completed, error): the held text goes first.
    pub(crate) fn event(&self, message_id: Uuid, phase: &str, text: String) {
        let mut p = self.lock();
        self.flush_locked(&mut p);
        (self.sink)(message_id, phase, text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    type Log = Arc<Mutex<Vec<(Uuid, String, String)>>>;

    fn coalescer(frame: Duration) -> (Arc<StreamCoalescer>, Log) {
        let log: Log = Arc::default();
        let sink_log = Arc::clone(&log);
        let c = StreamCoalescer::new(
            frame,
            Box::new(move |mid, phase, text| sink_log.lock().unwrap_or_else(|e| e.into_inner()).push((mid, phase.to_string(), text))),
        );
        (c, log)
    }

    fn events(log: &Log) -> Vec<(Uuid, String, String)> {
        log.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn text_of(log: &Log, mid: Uuid) -> String {
        events(log).into_iter().filter(|(m, p, _)| *m == mid && p == "delta").map(|(_, _, t)| t).collect()
    }

    #[test]
    fn joins_deltas_within_a_frame_in_order() {
        // A frame long enough that no timer fires during the test.
        let (c, log) = coalescer(Duration::from_secs(60));
        let mid = Uuid::new_v4();
        for t in ["a", "b", "c", "d", "e"] {
            c.delta(mid, t);
        }
        // The first delta goes out at once; the rest wait for the frame.
        assert_eq!(events(&log), vec![(mid, "delta".into(), "a".into())]);
        c.event(mid, "completed", String::new());
        assert_eq!(
            events(&log),
            vec![(mid, "delta".into(), "a".into()), (mid, "delta".into(), "bcde".into()), (mid, "completed".into(), String::new())]
        );
    }

    #[test]
    fn completion_flushes_held_text_first() {
        let (c, log) = coalescer(Duration::from_secs(60));
        let mid = Uuid::new_v4();
        c.delta(mid, "Hello");
        c.delta(mid, ", world");
        c.event(mid, "completed", "Hello, world".into());
        let ev = events(&log);
        assert_eq!(ev.last().map(|e| e.1.as_str()), Some("completed"));
        assert_eq!(text_of(&log, mid), "Hello, world");
        assert_eq!(ev.iter().filter(|e| e.1 == "completed").count(), 1);
    }

    #[test]
    fn stop_or_error_flushes_held_text_first() {
        let (c, log) = coalescer(Duration::from_secs(60));
        let mid = Uuid::new_v4();
        c.delta(mid, "partial ");
        c.delta(mid, "reply");
        c.event(mid, "error", "Stopped".into());
        assert_eq!(
            events(&log),
            vec![(mid, "delta".into(), "partial ".into()), (mid, "delta".into(), "reply".into()), (mid, "error".into(), "Stopped".into())]
        );
    }

    #[test]
    fn explicit_flush_emits_held_text_once() {
        let (c, log) = coalescer(Duration::from_secs(60));
        let mid = Uuid::new_v4();
        c.delta(mid, "x");
        c.delta(mid, "y");
        c.flush();
        c.flush();
        assert_eq!(events(&log), vec![(mid, "delta".into(), "x".into()), (mid, "delta".into(), "y".into())]);
    }

    #[test]
    fn a_new_reply_flushes_the_previous_ones_text() {
        let (c, log) = coalescer(Duration::from_secs(60));
        let (m1, m2) = (Uuid::new_v4(), Uuid::new_v4());
        c.delta(m1, "one");
        c.delta(m1, "-more");
        c.delta(m2, "two");
        c.flush();
        assert_eq!(
            events(&log),
            vec![(m1, "delta".into(), "one".into()), (m1, "delta".into(), "-more".into()), (m2, "delta".into(), "two".into())]
        );
    }

    #[test]
    fn held_text_goes_out_when_the_frame_ends() {
        let (c, log) = coalescer(Duration::from_millis(20));
        let mid = Uuid::new_v4();
        c.delta(mid, "a");
        c.delta(mid, "b");
        c.delta(mid, "c");
        // No further event: the frame-end timer delivers the held text.
        let deadline = Instant::now() + Duration::from_secs(5);
        while text_of(&log, mid) != "abc" && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(text_of(&log, mid), "abc");
        assert_eq!(events(&log).len(), 2, "one immediate emit, then one per frame");
    }

    #[test]
    fn many_deltas_never_lose_or_reorder_text() {
        let (c, log) = coalescer(Duration::from_millis(2));
        let mid = Uuid::new_v4();
        let mut want = String::new();
        for i in 0..2000 {
            let t = format!("{i},");
            want.push_str(&t);
            c.delta(mid, &t);
            if i % 300 == 0 {
                std::thread::sleep(Duration::from_millis(3));
            }
        }
        c.event(mid, "completed", String::new());
        assert_eq!(text_of(&log, mid), want);
        let ev = events(&log);
        assert_eq!(ev.last().map(|e| e.1.as_str()), Some("completed"));
        assert!(ev.len() < 2000, "deltas were joined ({} emits)", ev.len());
    }
}
