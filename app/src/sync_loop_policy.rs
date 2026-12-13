//! When the desktop sync loop talks to the relay while its live push stream
//! is open: the pure decisions, kept apart from the loop so they can be
//! tested without a relay or a clock.
//!
//! - Local writes (a reply's streaming checkpoints, a turn claim) are pushed
//!   in batches: a round starts once writes have been quiet for
//!   [`PUSH_QUIET`], and never later than [`PUSH_MAX_DELAY`] after the first
//!   unpushed write.
//! - A nudge for a relay sequence this device already fetched needs no pull.
//! - With nothing else happening, one safety-net pull runs per
//!   [`safety_pull_every`]; the stream itself stays open.

use std::time::{Duration, Instant};

/// How often the live loop looks for local writes. A `max(row_id)` read; no
/// network unless something is due.
pub(crate) const LOCAL_WRITES_TICK: Duration = Duration::from_millis(100);
/// Writes this close together share one push round.
pub(crate) const PUSH_QUIET: Duration = Duration::from_millis(300);
/// A write never waits longer than this for its push, however busy the
/// stream of writes is.
pub(crate) const PUSH_MAX_DELAY: Duration = Duration::from_secs(1);
/// After a failed round, the local-writes tick waits this long before it
/// tries again (a nudge or the safety net may still run one sooner).
pub(crate) const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(3);

/// The idle safety-net pull while the stream is open. A stream that has
/// delivered a nudge is known to carry them, so the net only catches a lost
/// one; a stream that has only sent keep-alives may come from a relay that
/// can't notify, so it is pulled as often as the old reconnect cycle did.
pub(crate) fn safety_pull_every(stream_carries_nudges: bool) -> Duration {
    if stream_carries_nudges {
        Duration::from_secs(60)
    } else {
        Duration::from_secs(20)
    }
}

/// Whether a nudge for relay sequence `seq` can bring anything new to a
/// device whose durable cursor is at `cursor`. `0` is a nudge without a
/// readable sequence: always pulled.
pub(crate) fn nudge_is_news(seq: u64, cursor: u64) -> bool {
    seq == 0 || seq > cursor
}

/// Debounce for pushing local writes (see the module docs).
#[derive(Debug, Default)]
pub(crate) struct PushDebounce {
    /// The first write not yet taken by a round.
    first_unpushed: Option<Instant>,
    /// The latest write seen.
    last_write: Option<Instant>,
    /// When the last round failed, while no round has succeeded since.
    failed_at: Option<Instant>,
}

impl PushDebounce {
    /// A write this device has to push was seen at `now`.
    pub(crate) fn note_write(&mut self, now: Instant) {
        self.first_unpushed.get_or_insert(now);
        self.last_write = Some(now);
    }

    /// Whether the local-writes tick at `now` should run a round. `behind`:
    /// the relay holds more pages, so a catch-up continues round by round.
    pub(crate) fn round_due(&self, now: Instant, behind: bool) -> bool {
        if self.failed_at.is_some_and(|t| now.duration_since(t) < RETRY_AFTER_FAILURE) {
            return false;
        }
        if behind {
            return true;
        }
        match (self.first_unpushed, self.last_write) {
            (Some(first), Some(last)) => {
                now.duration_since(last) >= PUSH_QUIET || now.duration_since(first) >= PUSH_MAX_DELAY
            }
            _ => false,
        }
    }

    /// A round (from any trigger) is starting: it pushes every write seen so
    /// far.
    pub(crate) fn round_started(&mut self) {
        self.first_unpushed = None;
        self.last_write = None;
    }

    /// The round finished; `ok` = it succeeded.
    pub(crate) fn round_finished(&mut self, ok: bool, now: Instant) {
        self.failed_at = if ok { None } else { Some(now) };
    }
}

/// Counters for the live loop, logged at debug level so idle load can be
/// measured (`RUST_LOG=sync=debug`).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct SyncLoopStats {
    /// Push stream opens that succeeded.
    pub(crate) sse_connects: u64,
    /// Push stream drops (an error or the end of the stream).
    pub(crate) sse_drops: u64,
    /// Nudges received.
    pub(crate) nudges: u64,
    /// Nudges that needed no pull (already fetched).
    pub(crate) nudges_skipped: u64,
    /// Rounds run, by trigger.
    pub(crate) rounds_nudge: u64,
    pub(crate) rounds_local: u64,
    pub(crate) rounds_safety: u64,
    pub(crate) rounds_other: u64,
}

impl SyncLoopStats {
    pub(crate) fn rounds(&self) -> u64 {
        self.rounds_nudge + self.rounds_local + self.rounds_safety + self.rounds_other
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn nothing_written_nothing_due() {
        let d = PushDebounce::default();
        let t = Instant::now();
        assert!(!d.round_due(t, false));
        assert!(!d.round_due(t + Duration::from_secs(60), false));
    }

    #[test]
    fn a_single_write_is_pushed_once_quiet() {
        let mut d = PushDebounce::default();
        let t = Instant::now();
        d.note_write(t);
        assert!(!d.round_due(t + ms(100), false));
        assert!(!d.round_due(t + ms(299), false));
        assert!(d.round_due(t + PUSH_QUIET, false));
    }

    #[test]
    fn a_burst_shares_one_round() {
        let mut d = PushDebounce::default();
        let t = Instant::now();
        for i in 0..3 {
            d.note_write(t + ms(i * 100));
        }
        assert!(!d.round_due(t + ms(300), false), "the last write is only 100 ms old");
        assert!(d.round_due(t + ms(200) + PUSH_QUIET, false));
        d.round_started();
        assert!(!d.round_due(t + ms(600), false), "the burst went out in that round");
    }

    #[test]
    fn steady_writes_never_wait_past_the_cap() {
        let mut d = PushDebounce::default();
        let t = Instant::now();
        // A reply streaming a checkpoint every 100 ms never goes quiet.
        let mut due_at = None;
        for i in 0..30 {
            let now = t + ms(i * 100);
            d.note_write(now);
            if d.round_due(now, false) {
                due_at = Some(now);
                break;
            }
        }
        assert_eq!(due_at, Some(t + PUSH_MAX_DELAY));
        // The next batch starts its own clock.
        d.round_started();
        d.note_write(t + ms(1100));
        assert!(!d.round_due(t + ms(1200), false));
        assert!(d.round_due(t + ms(1100) + PUSH_MAX_DELAY, false));
    }

    #[test]
    fn a_catch_up_continues_every_tick() {
        let d = PushDebounce::default();
        assert!(d.round_due(Instant::now(), true));
    }

    #[test]
    fn a_failed_round_is_not_retried_on_every_tick() {
        let mut d = PushDebounce::default();
        let t = Instant::now();
        d.note_write(t);
        d.round_started();
        d.round_finished(false, t + ms(400));
        d.note_write(t + ms(500));
        assert!(!d.round_due(t + ms(1000), true), "a failing catch-up waits too");
        assert!(!d.round_due(t + ms(2000), false));
        assert!(d.round_due(t + ms(400) + RETRY_AFTER_FAILURE, false));
        d.round_started();
        d.round_finished(true, t + ms(3500));
        d.note_write(t + ms(3600));
        assert!(d.round_due(t + ms(3600) + PUSH_QUIET, false), "a success clears the wait");
    }

    #[test]
    fn nudges_for_fetched_sequences_need_no_pull() {
        assert!(!nudge_is_news(41, 41));
        assert!(!nudge_is_news(7, 41));
        assert!(nudge_is_news(42, 41));
        assert!(nudge_is_news(0, 41), "an unreadable sequence is always pulled");
    }

    #[test]
    fn the_safety_net_is_slower_once_the_stream_carries_nudges() {
        assert!(safety_pull_every(true) > safety_pull_every(false));
        assert_eq!(safety_pull_every(false), Duration::from_secs(20));
    }

    #[test]
    fn stats_sum_rounds_by_trigger() {
        let s = SyncLoopStats { rounds_nudge: 2, rounds_local: 3, rounds_safety: 1, rounds_other: 4, ..Default::default() };
        assert_eq!(s.rounds(), 10);
    }
}
