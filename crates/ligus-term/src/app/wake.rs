//! When the screen next changes on its own.
//!
//! The loop draws when a message arrives, and otherwise sleeps until the
//! clock would change something on screen: a spinner's next frame, an age
//! going from "now" to "1m", a countdown's next second, a toast running
//! out. Whatever reads the clock while drawing notes that moment here with
//! [`at`]; the loop clears the notes before a draw, takes the earliest
//! after it, and adds what the reducer itself waits for
//! ([`State::next_wake`](crate::app::State::next_wake)). With nothing
//! noted, nothing is drawn until something happens.
//!
//! The notes live on the drawing thread, so drawing stays a function of
//! `&State`.

use std::cell::Cell;

use crate::backend::model::Millis;

/// One spinner frame, and the toasts' tick.
pub const FRAME: Millis = 250;

thread_local! {
    static NEXT: Cell<Option<Millis>> = const { Cell::new(None) };
}

/// Something on screen looks different from `when` on.
pub fn at(when: Millis) {
    NEXT.with(|n| n.set(Some(n.get().map_or(when, |c| c.min(when)))));
}

/// The earliest moment noted since the last call, and clear the notes.
pub fn take() -> Option<Millis> {
    NEXT.with(Cell::take)
}

/// The next spinner frame after `now`, on the same 250 ms grid the frames
/// are numbered by.
pub fn next_frame(now: Millis) -> Millis {
    (now.div_euclid(FRAME) + 1) * FRAME
}

/// When [`ago`](crate::app::state::ago) of `at` next reads differently:
/// the next whole minute, hour or day of its age.
pub fn ago_changes(now: Millis, at: Millis) -> Millis {
    let age = now - at;
    let unit: Millis = match age {
        ..60_000 => return at + 60_000,
        60_000..3_600_000 => 60_000,
        3_600_000..86_400_000 => 3_600_000,
        _ => 86_400_000,
    };
    at + (age / unit + 1) * unit
}

/// When a count of whole `unit`s left until `until` next drops; `None`
/// once it has run out.
pub fn countdown_changes(now: Millis, until: Millis, unit: Millis) -> Option<Millis> {
    let left = until - now;
    (left > 0).then(|| now + left % unit + 1)
}

/// When a count of whole `unit`s since `since` next grows.
pub fn elapsed_changes(now: Millis, since: Millis, unit: Millis) -> Millis {
    let age = now - since;
    if age < 0 { since + unit } else { since + (age / unit + 1) * unit }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::state::ago;

    /// Each moment named is the first at which the text differs, and
    /// nothing changes before it.
    #[test]
    fn ages_change_exactly_when_noted() {
        for at in [0, 7, 59_999, 1_000_000] {
            let mut now = at - 5_000;
            while now < at + 3 * 86_400_000 {
                let next = ago_changes(now, at);
                assert!(next > now);
                assert_eq!(ago(next - 1, at), ago(now, at), "at {at} now {now}");
                assert_ne!(ago(next, at), ago(now, at), "at {at} now {now}");
                now = next;
            }
        }
    }

    #[test]
    fn countdowns_and_timers_change_when_noted() {
        let secs = |now: Millis, until: Millis| (until - now).max(0) / 1000;
        for now in [0, 1, 499, 999, 1_000, 1_500] {
            let next = countdown_changes(now, 4_000, 1_000).unwrap();
            assert_eq!(secs(next - 1, 4_000), secs(now, 4_000));
            assert_ne!(secs(next, 4_000), secs(now, 4_000));
        }
        assert_eq!(countdown_changes(4_000, 4_000, 1_000), None);
        let up = |now: Millis| ((now - 10_000) / 1000).max(0);
        for now in [9_000, 10_000, 10_001, 10_999, 12_345] {
            let next = elapsed_changes(now, 10_000, 1_000);
            assert_eq!(up(next - 1), up(now));
            assert_ne!(up(next), up(now));
        }
        assert_eq!(next_frame(0), 250);
        assert_eq!(next_frame(249), 250);
        assert_eq!(next_frame(250), 500);
    }

    #[test]
    fn the_earliest_note_wins_and_take_clears() {
        take();
        at(500);
        at(300);
        at(900);
        assert_eq!(take(), Some(300));
        assert_eq!(take(), None);
    }
}
