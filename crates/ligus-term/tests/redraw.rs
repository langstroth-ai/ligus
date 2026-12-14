//! When the full-screen loop draws: on a message, and otherwise only when
//! the clock changes something on screen (a spinner, an age, a countdown,
//! a toast running out). A still screen asks for no ticks at all.

mod common;

use common::Harness;
use crossterm::event::{KeyCode, MouseButton, MouseEvent, MouseEventKind};
use ligus_term::app::state::ToastKind;
use ligus_term::app::state::WHICH_KEY_DELAY;
use ligus_term::app::update::{apply_batch, inert, next_wake};
use ligus_term::app::wake::{FRAME, next_frame, take};
use ligus_term::app::{Msg, State};
use ligus_term::backend::Event;
use ligus_term::backend::fake::DEMO_NOW;
use ligus_term::backend::model::*;

/// Draw `state` and return the earliest moment drawing noted.
fn drawn_wake(state: &State) -> Option<Millis> {
    take();
    common::render(state, 110, 32, &ligus_term::theme::Theme::DARK);
    take()
}

async fn still_demo() -> Harness {
    let mut h = Harness::new(true).await;
    h.key(KeyCode::Esc).await;
    h.state.toasts.clear();
    // The first tick takes the waiting turn's first look.
    let now = h.state.now;
    h.send(Msg::Tick(now)).await;
    h
}

/// The demo's chat at rest: nothing ticks at the frame rate; the next
/// wake is when one of its ages turns over, and the reducer waits only
/// for the waiting turn's next look, 15 s on.
#[tokio::test]
async fn a_still_screen_wakes_only_when_an_age_turns_over() {
    let h = still_demo().await;
    assert_eq!(next_wake(&h.state), Some(h.state.now + 15_000));
    let wake = drawn_wake(&h.state).expect("the chat list shows ages");
    assert!(wake > h.state.now + FRAME, "a still screen doesn't tick: {} ms", wake - h.state.now);
    // Drawn at that moment, some age reads differently.
    let mut h = h;
    h.state.now = wake - 1;
    let before = h.screen(110, 32);
    h.state.now = wake;
    assert_ne!(h.screen(110, 32), before);
}

/// A reply streaming in: its spinner turns every frame, and its timer
/// counts seconds.
#[tokio::test]
async fn a_streaming_reply_ticks_every_frame() {
    let mut h = still_demo().await;
    let message = Message {
        id: MessageId::new("s1"),
        chat: ChatId::new("c-checkout"),
        author: Author::Agent { id: AgentId::new("a-coder"), handle: "coder".into(), runtime: "claude-code".into() },
        text: "Thirty ".into(),
        at: DEMO_NOW,
        streaming: true,
        tools: vec![],
        note: None,
        thread_of: None,
        workers: vec![],
    };
    h.send(Msg::Event(Event::MessageAdded { workspace: WorkspaceId::new("ws-northwind"), message })).await;
    assert_eq!(drawn_wake(&h.state), Some(next_frame(h.state.now)));
    // With reduced motion the spinner holds still, and the timer's next
    // second is what wakes it.
    h.state.reduce_motion = true;
    let wake = drawn_wake(&h.state).unwrap();
    assert_eq!((wake - DEMO_NOW) % 1000, 0, "the timer's next second: {wake}");
}

/// A toast ticks the reducer each frame until it runs out, then nothing
/// does.
#[tokio::test]
async fn a_toast_ticks_until_it_runs_out() {
    let mut h = still_demo().await;
    let quiet = next_wake(&h.state);
    h.state.toast(ToastKind::Ok, "Saved");
    let mut now = h.state.now;
    let mut ticks = 0;
    while !h.state.toasts.is_empty() {
        let at = next_wake(&h.state).unwrap();
        assert_eq!(at, next_frame(now));
        now = at;
        h.send(Msg::Tick(now)).await;
        ticks += 1;
        assert!(ticks < 100, "the toast never ran out");
    }
    assert_eq!(ticks, 16, "4 s at 250 ms, as before");
    assert_eq!(next_wake(&h.state), quiet, "then back to what it waited for before");
}

/// A reply streaming in faster than the loop's shortest sleep: the tick
/// never wins the race against the next token, so the batch runs it once
/// it is due, and the toast still runs out on time.
#[tokio::test]
async fn a_toast_runs_out_while_messages_stream_in() {
    let mut h = still_demo().await;
    h.state.toast(ToastKind::Ok, "Saved");
    let start = h.state.now;
    let mut now = start;
    let mut ticks = 0;
    while !h.state.toasts.is_empty() {
        // A message every 2 ms, and never a tick from the sleep.
        now += 2;
        let due = next_wake(&h.state);
        let before = h.state.toasts.first().map(|t| t.ttl);
        assert!(apply_batch(&mut h.state, [Msg::Resize(110, 32)], due, || now, |_| {}));
        if h.state.toasts.first().map(|t| t.ttl) != before {
            ticks += 1;
        }
        assert!(now - start < 6_000, "the toast held for as long as messages kept coming");
    }
    assert!(ticks >= 15, "a tick each frame: {ticks}");
    assert!((now - start - 4_000).abs() <= FRAME, "about 4 s, as with no stream: {} ms", now - start);
}

/// The which-key sheet: the loop wakes when it is due.
#[tokio::test]
async fn the_key_sheet_wakes_the_loop_when_due() {
    let mut h = still_demo().await;
    h.key(KeyCode::Char(' ')).await;
    let at = h.state.which_key.expect("space opens the key sheet after a pause");
    assert_eq!(drawn_wake(&h.state), Some(at + WHICH_KEY_DELAY));
    h.state.now = at + WHICH_KEY_DELAY;
    assert!(drawn_wake(&h.state).is_none_or(|w| w > h.state.now + FRAME), "shown: no more waiting on it");
}

/// Mouse moves, drags and releases change nothing, so they draw nothing;
/// the wheel and a click do.
#[test]
fn mouse_moves_are_inert() {
    let m = |kind| Msg::Mouse(MouseEvent { kind, column: 3, row: 4, modifiers: crossterm::event::KeyModifiers::NONE });
    assert!(inert(&m(MouseEventKind::Moved)));
    assert!(inert(&m(MouseEventKind::Drag(MouseButton::Left))));
    assert!(inert(&m(MouseEventKind::Up(MouseButton::Left))));
    assert!(!inert(&m(MouseEventKind::ScrollUp)));
    assert!(!inert(&m(MouseEventKind::Down(MouseButton::Left))));
    assert!(!inert(&Msg::Tick(0)));
}
