//! A long chat opens on its latest page; scrolling to the top of what is
//! loaded fetches the page above, which goes on top without moving the view,
//! dropping or repeating a message, or holding up live ones.

mod common;

use std::collections::HashSet;
use std::sync::Arc;

use common::Harness;
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ligus_term::app::runtime::run_effect;
use ligus_term::app::state::Focus;
use ligus_term::app::{Effect, Msg, update};
use ligus_term::backend::Backend;
use ligus_term::backend::fake::FakeBackend;
use ligus_term::backend::model::*;

const HISTORY: usize = 2000;

fn ws() -> WorkspaceId {
    WorkspaceId::new("ws-northwind")
}

fn chat() -> ChatId {
    ChatId::new("c-checkout")
}

/// The demo with 2000 older messages in its open chat, that chat's latest
/// page loaded and the transcript focused.
async fn long_chat() -> (Harness, FakeBackend) {
    let fake = FakeBackend::demo(Harness::cfg()).with_history(&ws(), &chat(), HISTORY);
    let mut h = Harness::with(fake.clone()).await;
    h.until("the chat's latest page", |s| s.open_chat == Some(chat()) && !s.transcript.is_empty()).await;
    h.state.focus = Focus::Detail;
    (h, fake)
}

fn ids(messages: &[Message]) -> Vec<String> {
    messages.iter().map(|m| m.id.0.clone()).collect()
}

fn is_unique(messages: &[Message]) -> bool {
    messages.iter().map(|m| &m.id).collect::<HashSet<_>>().len() == messages.len()
}

async fn whole(h: &Harness) -> Vec<Message> {
    h.backend.transcript(&ws(), &chat()).await.unwrap()
}

#[tokio::test]
async fn a_long_chat_opens_on_its_latest_page() {
    let (h, _) = long_chat().await;
    let all = whole(&h).await;
    assert!(all.len() > HISTORY);
    assert_eq!(h.state.transcript.len(), TranscriptPage::SIZE);
    assert_eq!(ids(&h.state.transcript), ids(&all[all.len() - TranscriptPage::SIZE..]));
    assert_eq!(h.state.transcript_older.as_ref(), Some(&h.state.transcript[0].id));
    // At the bottom the quiet line is out of sight; at the top it is the
    // one line above the first message.
    assert!(!h.screen(110, 32).contains("Older messages"));
    let mut h = h;
    h.state.transcript_scroll = usize::MAX / 2;
    let screen = h.screen(110, 32);
    assert_eq!(screen.matches("Older messages").count(), 1, "{screen}");
}

/// Scrolling up reaches the top of the loaded page and asks for the one
/// above, once; the page goes on top and the rows on screen stay where they
/// were.
#[tokio::test]
async fn scrolling_to_the_top_loads_the_page_above_and_holds_the_view() {
    let (mut h, _) = long_chat().await;
    h.screen(110, 32);
    // Short of the top: nothing is asked for.
    h.key(KeyCode::PageUp).await;
    assert!(!h.state.loading_older && h.state.transcript.len() == TranscriptPage::SIZE);
    let top = h.state.transcript_top.get();
    assert!(top > 10, "a page is taller than the screen: {top}");
    h.state.transcript_scroll = top - 1;
    h.screen(110, 32);
    let first = h.state.transcript[0].id.clone();
    // One more row up reaches the top: the quiet line, saying it is loading.
    let fx = update(&mut h.state, Msg::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::NONE)));
    let [Effect::LoadOlder(_, _, from)] = fx.as_slice() else { panic!("{fx:?}") };
    assert_eq!(from, &first);
    let before: Vec<String> = h.screen(110, 32).lines().map(str::to_string).collect();
    let marker = before.iter().position(|l| l.contains("Loading older messages…")).expect("the top is in sight");

    let backend: Arc<dyn Backend> = h.backend.clone();
    let page = run_effect(backend, fx.into_iter().next().unwrap()).await;
    h.send(page).await;
    assert_eq!(h.state.transcript.len(), 2 * TranscriptPage::SIZE);
    assert!(!h.state.loading_older);
    assert_eq!(h.state.transcript[TranscriptPage::SIZE].id, first, "it went on top");
    assert_eq!(h.state.transcript_scroll, top, "held at the top it had reached");
    let after: Vec<String> = h.screen(110, 32).lines().map(str::to_string).collect();
    assert_eq!(after[marker + 1..], before[marker + 1..], "the rows below the quiet line didn't move");
    assert!(!after[marker].contains("Older messages"), "the line above is the older page's now");
}

/// Paging to the very first message by the top key: every message once, in
/// the chat's order, and then no quiet line and no more asking.
#[tokio::test]
async fn paging_back_to_the_first_message_neither_drops_nor_repeats_any() {
    let (mut h, _) = long_chat().await;
    let all = whole(&h).await;
    let mut pages = 1;
    while h.state.transcript_older.is_some() {
        let n = h.state.transcript.len();
        h.screen(110, 32);
        h.key(KeyCode::Char('g')).await;
        h.until("the page above", |s| s.transcript.len() > n).await;
        pages += 1;
        assert!(pages < 100, "paging ends");
    }
    assert_eq!(pages, all.len().div_ceil(TranscriptPage::SIZE));
    assert_eq!(ids(&h.state.transcript), ids(&all));
    h.state.transcript_scroll = usize::MAX / 2;
    assert!(!h.screen(110, 32).contains("Older messages"));
    let fx = update(&mut h.state, Msg::Key(KeyEvent::new(KeyCode::Char('g'), KeyModifiers::NONE)));
    assert!(!fx.iter().any(|f| matches!(f, Effect::LoadOlder(..))), "{fx:?}");
}

/// A message that arrives while the page above is on its way is shown at
/// once and stays last; the page goes on top of it all; a reload after a
/// reply keeps the pages scrolled back through.
#[tokio::test]
async fn live_messages_keep_arriving_while_an_older_page_loads() {
    let (mut h, fake) = long_chat().await;
    h.screen(110, 32);
    let fx = update(&mut h.state, Msg::Key(KeyEvent::new(KeyCode::Char('g'), KeyModifiers::NONE)));
    let [Effect::LoadOlder(..)] = fx.as_slice() else { panic!("{fx:?}") };
    assert!(h.state.transcript_older.is_some() && h.state.loading_older);
    assert!(h.screen(110, 32).contains("Loading older messages…"));
    // Asking again while it is on its way doesn't ask twice.
    assert!(update(&mut h.state, Msg::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::NONE))).is_empty());

    let live = fake.arrive(&ws(), &chat(), "is the fix on main yet?");
    h.until("the live message", |s| s.transcript.last().map(|m| &m.id) == Some(&live.id)).await;
    assert_eq!(h.state.transcript.len(), TranscriptPage::SIZE + 1);

    let backend: Arc<dyn Backend> = h.backend.clone();
    let page = run_effect(backend, fx.into_iter().next().unwrap()).await;
    h.send(page).await;
    assert_eq!(h.state.transcript.len(), 2 * TranscriptPage::SIZE + 1);
    assert_eq!(h.state.transcript.last().unwrap().id, live.id);
    assert!(is_unique(&h.state.transcript));
    let all = whole(&h).await;
    assert_eq!(ids(&h.state.transcript), ids(&all[all.len() - h.state.transcript.len()..]));

    // A finished reply reloads the latest page: the older one stays.
    let older = h.state.transcript_older.clone();
    h.send(Msg::Event(ligus_term::backend::Event::MessageDone { workspace: ws(), chat: chat(), message: live.id.clone(), error: None }))
        .await;
    assert_eq!(h.state.transcript.len(), 2 * TranscriptPage::SIZE + 1);
    assert_eq!(h.state.transcript_older, older);
    assert_eq!(ids(&h.state.transcript), ids(&all[all.len() - h.state.transcript.len()..]));
}

/// A page asked for before the chat was reloaded from further back isn't
/// stacked on the wrong message; the next scroll asks again.
#[tokio::test]
async fn a_page_for_a_stale_cursor_is_dropped() {
    let (mut h, _) = long_chat().await;
    let stale = MessageId::new("h3");
    let page = TranscriptPage::of(whole(&h).await, Some(&stale), TranscriptPage::SIZE).unwrap();
    let before = ids(&h.state.transcript);
    h.state.loading_older = true;
    h.send(Msg::Older(ws(), chat(), stale, Ok(page))).await;
    assert_eq!(ids(&h.state.transcript), before);
    assert!(!h.state.loading_older);
}

/// D pages the whole chat, not just what is loaded.
#[tokio::test]
async fn the_pager_gets_the_whole_chat() {
    let (mut h, _) = long_chat().await;
    let fx = update(&mut h.state, Msg::Key(KeyEvent::new(KeyCode::Char('D'), KeyModifiers::NONE)));
    let [Effect::DumpTranscript(..)] = fx.as_slice() else { panic!("{fx:?}") };
    let backend: Arc<dyn Backend> = h.backend.clone();
    let msg = run_effect(backend, fx.into_iter().next().unwrap()).await;
    let fx = update(&mut h.state, msg);
    let [Effect::ShowText(text)] = fx.as_slice() else { panic!("{fx:?}") };
    assert!(text.contains("Question 0:") && text.contains(&format!("Answer {}.", HISTORY - 1)), "the first and last of the history");
}

/// Draw time of the open 2000-message chat: every message loaded (as lt
/// did before paging) against the latest page. Run with
/// `cargo test --release -p ligus-term --test paging draw_time -- --ignored --nocapture`.
#[tokio::test]
#[ignore]
async fn draw_time_2000_messages() {
    use ligus_term::theme::Theme;
    use std::time::{Duration, Instant};
    let (mut h, _) = long_chat().await;
    let page = h.state.transcript.clone();
    let all = whole(&h).await;
    let time = |h: &Harness, cold: bool| -> Duration {
        let runs = 21;
        let mut t: Vec<Duration> = (0..runs)
            .map(|i| {
                // A theme change empties the wrapped-body cache: a first draw.
                let theme = if cold && i % 2 == 1 { Theme::LIGHT } else { Theme::DARK };
                let start = Instant::now();
                common::render(&h.state, 120, 40, &theme);
                start.elapsed()
            })
            .collect();
        if cold {
            t = t.into_iter().skip(1).collect();
        }
        t.sort();
        t[t.len() / 2]
    };
    for (name, messages, older) in [("all 2000+ loaded", all.clone(), None), ("latest page", page, h.state.transcript_older.clone())] {
        h.state.transcript = messages;
        h.state.transcript_older = older;
        common::render(&h.state, 120, 40, &Theme::DARK);
        let warm = time(&h, false);
        let cold = time(&h, true);
        eprintln!("{name} ({} messages): redraw median {warm:?}; first draw (bodies wrapped) median {cold:?}", h.state.transcript.len());
    }
}
