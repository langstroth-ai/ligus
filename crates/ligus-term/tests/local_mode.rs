//! Creating a workspace with security off (local only), as on the desktop:
//! the create form's Security row offers "Skip — use Ligus locally without
//! a passkey", the form asks once more and only `y` goes on, and a session
//! with no person at the terminal can't take the skip. Sharing steps then
//! say "Turn on security first". The real reducer over the fake backend.

mod common;

use common::Harness;
use crossterm::event::KeyCode;
use ligus_term::app::State;
use ligus_term::app::state::FormField;
use ligus_term::app::state::Phase;
use ligus_term::backend::fake::{FakeBackend, FakeConfig};
use ligus_term::backend::model::*;

/// The first device's form, filled in up to its Security row, with Skip
/// chosen.
async fn skip_chosen(h: &mut Harness) {
    h.chars("Mike").await;
    h.key(KeyCode::Tab).await; // the mode row: Create
    h.key(KeyCode::Tab).await;
    h.chars("Notes").await;
    h.key(KeyCode::Tab).await;
    h.until("the Security row", |s| matches!(&s.phase, Phase::Onboarding(f) if f.field == FormField::Security)).await;
    assert!(h.screen(110, 32).contains("Security       Passkey and recovery key"), "{}", h.screen(110, 32));
    h.key(KeyCode::Right).await;
    h.until("Skip chosen", |s| matches!(&s.phase, Phase::Onboarding(f) if f.skip_passkey)).await;
    assert!(h.screen(110, 32).contains(SKIP_PASSKEY), "{}", h.screen(110, 32));
}

fn asking(s: &State) -> bool {
    matches!(&s.phase, Phase::Onboarding(f) if f.confirm_skip)
}

#[tokio::test]
async fn skipping_the_passkey_asks_once_more_then_founds_a_local_workspace() {
    let mut h = Harness::first_device().await;
    skip_chosen(&mut h).await;
    h.key(KeyCode::Enter).await;
    h.until("the skip's question", asking).await;
    let screen = h.screen(110, 32);
    assert!(screen.contains("Skip the passkey? Security will be off (local only)."), "{screen}");
    assert!(screen.contains("You'll need it before you invite people"), "{screen}");
    assert!(screen.contains("y skip it and create · n back"), "{screen}");
    // Enter, a paste-like burst of other keys: never the skip.
    for code in [KeyCode::Enter, KeyCode::Char('s'), KeyCode::Tab, KeyCode::Char(' ')] {
        h.key(code).await;
        assert!(asking(&h.state), "{code:?} answered the question");
    }
    assert!(h.backend.startup().await.unwrap().workspaces.is_empty(), "made before `y`");
    h.key(KeyCode::Char('y')).await;
    h.until("the new workspace", |s| s.phase == Phase::Main && s.active_workspace().is_some()).await;
    let ws = h.state.active_workspace().unwrap().clone();
    assert_eq!(ws.name, "Notes");
    assert!(ws.security_off);
    assert_eq!(ws.can_invite, Allowed::No("turn on security first".into()));
    // No passkey prompt, and no recovery key to write down.
    assert!(h.state.presence.is_empty());
    assert!(h.state.toasts.iter().any(|t| t.text == "“Notes” is ready. Security: off (local only)"), "{:?}", h.state.toasts);
}

#[tokio::test]
async fn n_or_esc_goes_back_and_nothing_is_made() {
    let mut h = Harness::first_device().await;
    skip_chosen(&mut h).await;
    for back in [KeyCode::Char('n'), KeyCode::Esc] {
        h.key(KeyCode::Enter).await;
        h.until("the skip's question", asking).await;
        h.key(back).await;
        h.until("back on the form", |s| matches!(&s.phase, Phase::Onboarding(f) if !f.confirm_skip && !f.busy)).await;
    }
    assert!(h.backend.startup().await.unwrap().workspaces.is_empty());
    // Back to the passkey: Enter creates with one, as before.
    h.key(KeyCode::Left).await;
    h.key(KeyCode::Enter).await;
    h.until("the passkey prompt", |s| s.presence.front().is_some_and(|p| p.prompt.op == PresenceOp::Create)).await;
    h.key(KeyCode::Enter).await; // open the (simulated) browser
    h.until("the new workspace's recovery key", |s| matches!(&s.phase, Phase::Recovery(c) if !c.workspace.security_off)).await;
}

/// No person at this terminal (a pipe, a script, an agent's turn): the
/// skip is refused and nothing is made.
#[tokio::test]
async fn a_session_with_no_person_at_the_terminal_cannot_skip() {
    let fake = FakeBackend::new(FakeConfig { person_at_terminal: false, ..Harness::cfg() });
    let mut h = Harness::with(fake).await;
    h.key(KeyCode::Enter).await; // "Yes, start here"
    skip_chosen(&mut h).await;
    h.key(KeyCode::Enter).await;
    h.until("the skip's question", asking).await;
    h.key(KeyCode::Char('y')).await;
    h.until("the refusal", |s| matches!(&s.phase, Phase::Onboarding(f) if f.error.is_some() && !f.busy)).await;
    let Phase::Onboarding(f) = &h.state.phase else { unreachable!() };
    assert_eq!(f.error.as_deref(), Some(SKIP_NEEDS_A_PERSON));
    assert!(h.backend.startup().await.unwrap().workspaces.is_empty());
}

/// Inviting someone, adding a computer or admitting a box: "Turn on
/// security first", and nothing is asked of the backend.
#[tokio::test]
async fn sharing_steps_say_turn_on_security_first() {
    let mut h = Harness::first_device().await;
    skip_chosen(&mut h).await;
    h.key(KeyCode::Enter).await;
    h.key(KeyCode::Char('y')).await;
    h.until("the new workspace", |s| s.phase == Phase::Main && s.active_workspace().is_some()).await;
    h.key(KeyCode::Esc).await; // out of the composer
    h.key(KeyCode::Char('m')).await; // People
    for (key, action) in [('I', "Inviting someone"), ('B', "Admitting a box")] {
        h.state.toasts.clear();
        h.key(KeyCode::Char(key)).await;
        h.until("the gate", |s| !s.toasts.is_empty()).await;
        let t = &h.state.toasts[0].text;
        assert_eq!(*t, turn_on_security_first(action));
        assert!(t.starts_with("Turn on security first: "), "{t}");
        assert!(h.state.overlay.is_none(), "{:?}", h.state.overlay);
    }
}
