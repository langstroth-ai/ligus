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
//! - A failed round is tried again after a pause that grows with each
//!   failure in a row ([`PushDebounce`]), whether or not writes wait.
//! - A Settings change is judged against the values the loop entered with
//!   ([`ConfigWatch`]), so one made while the loop was connecting is seen.
//! - Publishing this device's key-agreement key is retried on its own timer
//!   ([`KEY_AGREEMENT_RETRY`]) until it lands; busy rounds don't delay it.

use std::time::{Duration, Instant};

/// How often the live loop looks for local writes. A `max(row_id)` read; no
/// network unless something is due.
pub(crate) const LOCAL_WRITES_TICK: Duration = Duration::from_millis(250);
/// Writes this close together share one push round.
pub(crate) const PUSH_QUIET: Duration = Duration::from_millis(300);
/// A write never waits longer than this for its push, however busy the
/// stream of writes is.
pub(crate) const PUSH_MAX_DELAY: Duration = Duration::from_secs(1);
/// After a failed round, the local-writes tick waits this long before it
/// tries again (a nudge or the safety net may still run one sooner). Each
/// further failure in a row doubles the wait, up to [`MAX_RETRY_AFTER_FAILURE`].
pub(crate) const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(3);
/// The longest wait between retries of a failing round.
pub(crate) const MAX_RETRY_AFTER_FAILURE: Duration = Duration::from_secs(30);
/// How often publishing this device's key-agreement key is tried again while
/// it hasn't landed (the device isn't confirmed yet, say).
pub(crate) const KEY_AGREEMENT_RETRY: Duration = Duration::from_secs(20);

/// Whether this device's key-agreement key still has to be published for
/// `room` (`published`: the room it was last published for).
pub(crate) fn key_agreement_pending(published: Option<&str>, room: &str) -> bool {
    published != Some(room)
}

/// The local sync settings the loop entered with, read before it connects:
/// a change made while it connects or runs its first pull is still a change.
#[derive(Debug, Clone)]
pub(crate) struct ConfigWatch<S, K> {
    sig: S,
    keys: K,
}

impl<S: PartialEq, K: PartialEq> ConfigWatch<S, K> {
    /// `sig`: the relay URL, room, workspace key and access token; `keys`:
    /// the epoch keys an invite delivered.
    pub(crate) fn entered_with(sig: S, keys: K) -> Self {
        Self { sig, keys }
    }

    /// Whether the settings read now differ from those the loop entered with.
    pub(crate) fn changed(&self, sig_now: &S, keys_now: &K) -> bool {
        &self.sig != sig_now || &self.keys != keys_now
    }
}

/// The wait after `failures` rounds in a row failed (at least one).
fn retry_pause(failures: u32) -> Duration {
    RETRY_AFTER_FAILURE.saturating_mul(1u32 << failures.saturating_sub(1).min(4)).min(MAX_RETRY_AFTER_FAILURE)
}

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
    /// Rounds failed in a row.
    failures: u32,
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
        if let Some(t) = self.failed_at {
            // A failed round is tried again once the pause is over, even with
            // nothing to push: what the failed pull would have fetched is
            // still waiting on the relay.
            return now.duration_since(t) >= retry_pause(self.failures);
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
        if ok {
            self.failed_at = None;
            self.failures = 0;
        } else {
            self.failed_at = Some(now);
            self.failures = self.failures.saturating_add(1);
        }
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
    fn a_failed_round_is_retried_with_nothing_to_push() {
        // A nudge's pull fails and nothing waits to be pushed: the content
        // it announced is still fetched after the pause.
        let mut d = PushDebounce::default();
        let t = Instant::now();
        d.round_started();
        d.round_finished(false, t);
        assert!(!d.round_due(t + ms(2900), false));
        assert!(d.round_due(t + RETRY_AFTER_FAILURE, false));
    }

    #[test]
    fn failures_in_a_row_wait_longer_up_to_a_cap() {
        let mut d = PushDebounce::default();
        let mut t = Instant::now();
        let mut waits = Vec::new();
        for _ in 0..7 {
            d.round_started();
            d.round_finished(false, t);
            let wait = (1..=120).map(|s| Duration::from_secs(s)).find(|w| d.round_due(t + *w, false)).expect("retried");
            waits.push(wait.as_secs());
            t += wait;
        }
        assert_eq!(waits, vec![3, 6, 12, 24, 30, 30, 30]);
        d.round_started();
        d.round_finished(true, t);
        assert!(!d.round_due(t + Duration::from_secs(60), false), "a success with nothing to push stops the retries");
        d.round_finished(false, t);
        assert!(d.round_due(t + RETRY_AFTER_FAILURE, false), "a new failure starts from the shortest wait");
    }

    #[test]
    fn a_settings_change_while_connecting_is_seen() {
        type Sig = (Option<String>, String, Option<[u8; 32]>, Option<String>);
        let entered: Sig = (Some("https://relay.example".into()), "room".into(), Some([1; 32]), Some("token".into()));
        let watch = ConfigWatch::entered_with(entered.clone(), vec![1u8]);
        assert!(!watch.changed(&entered, &vec![1u8]));
        // The relay URL was cleared ("work local-only") while the stream
        // opened and the first pull ran: the next check sees it.
        let local_only: Sig = (None, "room".into(), Some([1; 32]), Some("token".into()));
        assert!(watch.changed(&local_only, &vec![1u8]));
        let new_key: Sig = (Some("https://relay.example".into()), "room".into(), Some([2; 32]), Some("token".into()));
        assert!(watch.changed(&new_key, &vec![1u8]));
        assert!(watch.changed(&entered, &vec![1u8, 2]), "a delivered epoch key is a change too");
    }

    #[test]
    fn the_key_agreement_key_is_retried_until_published_for_this_room() {
        assert!(key_agreement_pending(None, "room"));
        assert!(key_agreement_pending(Some("old-room"), "room"));
        assert!(!key_agreement_pending(Some("room"), "room"));
        assert!(KEY_AGREEMENT_RETRY < safety_pull_every(true), "busy rooms don't hold it back to the safety net");
    }

    #[test]
    fn the_local_writes_tick_stays_cheap() {
        assert!(LOCAL_WRITES_TICK >= Duration::from_millis(250));
        assert!(LOCAL_WRITES_TICK < PUSH_QUIET * 2);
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
