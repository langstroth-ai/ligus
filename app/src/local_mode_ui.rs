//! Local mode on the desktop: a workspace that one person uses on this one
//! computer with security off (no passkey yet).
//!
//! * **Approval by click.** A change a passkey would approve elsewhere asks
//!   for a click on the confirmation sheet instead ([`run_confirm`], behind
//!   [`crate::passkey_ui::DesktopLocalConsent`]). The click is the
//!   `presence_confirm_local` command, which only the app's own window can
//!   call and which answers only the change whose short digest the sheet
//!   shows.
//! * **Turn on security first.** Steps that let someone or something else
//!   in (an invite, another computer, a phone, a box) are refused with the
//!   runtime's [`SECURITY_OFF`] sentence before any passkey sheet or relay
//!   call ([`require_security_on`]). The web matches that sentence to open
//!   its "Turn on security first" sheet, so the commands pass it through
//!   unchanged ([`keep_security_off`]).
//! * **No dead end.** A step local mode doesn't stand in for, and that
//!   isn't one of those gated steps (removing a member, revoking a device,
//!   rotating an account key, a key-delivery setting), still asks for a
//!   passkey that can't exist yet. The sheet says it needs security on and
//!   offers Turn on security instead of a passkey prompt
//!   ([`run_security_off`]); the step itself is refused, never confirmed.

use std::time::{Duration, Instant};

use ligus_runtime::chat_service::{LocalConsentRequest, SECURITY_OFF};
use uuid::Uuid;

use crate::passkey_native::Signals;
use crate::AppState;

/// How long the confirmation sheet waits for the click.
pub const CONFIRM_WAIT: Duration = Duration::from_secs(600);

/// How often the wait looks at the sheet's answer.
const POLL: Duration = Duration::from_millis(50);

/// What the wait tells the confirmation sheet.
pub trait ConfirmEvents {
    /// Show the sheet (`presence://requested`, `op: "confirm"`).
    fn requested(&self);
    /// Close it (`presence://done`).
    fn done(&self, ok: bool);
}

/// Wait for the person to confirm `req` by click: `Ok` only once the sheet
/// answered with `req.digest_short` itself. Cancel (`presence_cancel`) and
/// the timeout refuse. Holds the ceremony turn, so a passkey sheet and a
/// confirmation sheet never overlap.
pub fn run_confirm(sig: &Signals, req: &LocalConsentRequest, wait: Duration, events: &dyn ConfirmEvents) -> Result<(), String> {
    if req.digest_short.trim().is_empty() {
        return Err("nothing to confirm".to_string());
    }
    let _turn = sig.turn();
    sig.reset();
    events.requested();
    let deadline = Instant::now() + wait;
    let out = loop {
        if sig.take_confirmed(&req.digest_short) {
            break Ok(());
        }
        if sig.cancelled() {
            break Err("cancelled".to_string());
        }
        if Instant::now() >= deadline {
            break Err("timed out waiting for your confirmation".to_string());
        }
        std::thread::sleep(POLL.min(wait));
    };
    events.done(out.is_ok());
    out
}

/// A passkey request made while security is off (local mode), for a step
/// local mode doesn't stand in for: no credential exists, so nothing can
/// confirm it. Show the sheet that says so (it offers Turn on security) and
/// wait only for it to close (Cancel, or Turn on security, which cancels
/// first) or the timeout. Always refused, with [`SECURITY_OFF`]: the person
/// turns security on and then does the step again.
pub fn run_security_off(sig: &Signals, wait: Duration, events: &dyn ConfirmEvents) -> String {
    let _turn = sig.turn();
    sig.reset();
    events.requested();
    let deadline = Instant::now() + wait;
    while !sig.cancelled() && Instant::now() < deadline {
        std::thread::sleep(POLL.min(wait));
    }
    events.done(false);
    SECURITY_OFF.to_string()
}

/// Whether `err` is the runtime's "security is off" refusal, however a
/// command wrapped it (`unauthorized: …`, a capital first letter, a stop).
pub fn is_security_off(err: &str) -> bool {
    let key = SECURITY_OFF.split(':').next().unwrap_or(SECURITY_OFF);
    err.to_lowercase().contains(&key.to_lowercase())
}

/// `err`, or exactly [`SECURITY_OFF`] when it is that refusal, so the web
/// can match it by prefix.
pub fn keep_security_off(err: String) -> String {
    if is_security_off(&err) {
        SECURITY_OFF.to_string()
    } else {
        err
    }
}

/// [`keep_security_off`] over a command's result.
pub fn gated<T>(r: Result<T, String>) -> Result<T, String> {
    r.map_err(keep_security_off)
}

/// Refuse with [`SECURITY_OFF`] while `ws` is in local mode on this device:
/// for the steps that let someone or something else in, before any passkey
/// sheet or relay call. Any other error (a workspace this device doesn't
/// have) is left to the command's own checks.
pub fn require_security_on(state: &AppState, ws: Uuid) -> Result<(), String> {
    let svc = state.service.lock().unwrap();
    security_on_or_refuse(svc.require_security_on(ws).map_err(|e| e.to_string()))
}

/// [`require_security_on`]'s verdict over the runtime's answer.
fn security_on_or_refuse(r: Result<(), String>) -> Result<(), String> {
    match r {
        Err(e) if is_security_off(&e) => Err(SECURITY_OFF.to_string()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    #[derive(Default)]
    struct Sheet {
        shown: AtomicUsize,
        done_ok: AtomicUsize,
        done_err: AtomicUsize,
    }

    impl ConfirmEvents for Arc<Sheet> {
        fn requested(&self) {
            self.shown.fetch_add(1, Ordering::SeqCst);
        }
        fn done(&self, ok: bool) {
            (if ok { &self.done_ok } else { &self.done_err }).fetch_add(1, Ordering::SeqCst);
        }
    }

    fn req(digest: &str) -> LocalConsentRequest {
        LocalConsentRequest { workspace_id: Uuid::new_v4(), kind: "agentRemoved".into(), summary: "Remove @helper".into(), digest_short: digest.into() }
    }

    /// Run the wait on its own thread; `answer` plays the sheet once it is up.
    fn confirm_with(wait: Duration, answer: impl FnOnce(&'static Signals) + Send + 'static) -> (Result<(), String>, Arc<Sheet>) {
        let sig: &'static Signals = Box::leak(Box::new(Signals::new()));
        let sheet = Arc::new(Sheet::default());
        let s2 = sheet.clone();
        let waiter = std::thread::spawn(move || run_confirm(sig, &req("0123456789abcdef"), wait, &s2));
        let t0 = Instant::now();
        while sheet.shown.load(Ordering::SeqCst) == 0 {
            assert!(t0.elapsed() < Duration::from_secs(5), "the sheet never came up");
            std::thread::sleep(Duration::from_millis(5));
        }
        answer(sig);
        (waiter.join().unwrap(), sheet)
    }

    #[test]
    fn the_matching_digest_confirms() {
        let (out, sheet) = confirm_with(Duration::from_secs(5), |sig| sig.confirm_local("0123456789abcdef"));
        assert_eq!(out, Ok(()));
        assert_eq!(sheet.done_ok.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn another_digest_never_confirms() {
        let (out, sheet) = confirm_with(Duration::from_millis(400), |sig| sig.confirm_local("fedcba9876543210"));
        assert!(out.unwrap_err().contains("timed out"));
        assert_eq!(sheet.done_err.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_wrong_digest_then_the_right_one_confirms() {
        let (out, _) = confirm_with(Duration::from_secs(5), |sig| {
            sig.confirm_local("fedcba9876543210");
            std::thread::sleep(Duration::from_millis(120));
            sig.confirm_local("0123456789abcdef");
        });
        assert_eq!(out, Ok(()));
    }

    #[test]
    fn cancel_refuses() {
        let (out, sheet) = confirm_with(Duration::from_secs(5), |sig| sig.cancel());
        assert_eq!(out, Err("cancelled".to_string()));
        assert_eq!(sheet.done_err.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn nothing_times_out() {
        let (out, _) = confirm_with(Duration::from_millis(150), |_| {});
        assert!(out.unwrap_err().contains("timed out"));
    }

    /// A click left over from before the sheet came up (a scripted call, an
    /// earlier sheet) doesn't count: each wait starts clean.
    #[test]
    fn an_early_click_does_not_count() {
        let sig = Signals::new();
        sig.confirm_local("0123456789abcdef");
        let sheet = Arc::new(Sheet::default());
        let out = run_confirm(&sig, &req("0123456789abcdef"), Duration::from_millis(150), &sheet);
        assert!(out.is_err(), "{out:?}");
    }

    /// A step local mode doesn't stand in for: the sheet shows, nothing it
    /// does confirms it (not even a click meant for a local confirmation),
    /// and closing it refuses with the security-off sentence.
    #[test]
    fn a_step_that_needs_security_on_is_refused_whatever_the_sheet_does() {
        let sig: &'static Signals = Box::leak(Box::new(Signals::new()));
        let sheet = Arc::new(Sheet::default());
        let s2 = sheet.clone();
        let t = std::thread::spawn(move || run_security_off(sig, Duration::from_secs(5), &s2));
        while sheet.shown.load(Ordering::SeqCst) == 0 {
            std::thread::sleep(Duration::from_millis(5));
        }
        sig.confirm_local("0123456789abcdef");
        sig.cancel();
        assert_eq!(t.join().unwrap(), SECURITY_OFF);
        assert_eq!((sheet.done_ok.load(Ordering::SeqCst), sheet.done_err.load(Ordering::SeqCst)), (0, 1));
        // Left open, it times out the same way.
        let sheet = Arc::new(Sheet::default());
        assert_eq!(run_security_off(&Signals::new(), Duration::from_millis(100), &sheet), SECURITY_OFF);
        assert_eq!(sheet.done_err.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn an_empty_digest_is_refused_without_a_sheet() {
        let sig = Signals::new();
        sig.confirm_local("");
        let sheet = Arc::new(Sheet::default());
        assert!(run_confirm(&sig, &req(""), Duration::from_secs(5), &sheet).is_err());
        assert_eq!(sheet.shown.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn only_the_security_off_refusal_stops_a_gated_step() {
        assert_eq!(security_on_or_refuse(Ok(())), Ok(()));
        assert_eq!(security_on_or_refuse(Err(format!("unauthorized: {SECURITY_OFF}"))), Err(SECURITY_OFF.to_string()));
        assert_eq!(security_on_or_refuse(Err("not found: workspace".into())), Ok(()));
    }

    #[test]
    fn security_off_passes_through_unchanged() {
        let wrapped = [
            format!("unauthorized: {SECURITY_OFF}"),
            format!("Unauthorized: {SECURITY_OFF}."),
            format!("{}{}.", SECURITY_OFF[..1].to_uppercase(), &SECURITY_OFF[1..]),
            SECURITY_OFF.to_string(),
        ];
        for w in wrapped {
            assert_eq!(keep_security_off(w.clone()), SECURITY_OFF, "{w}");
        }
        assert!(SECURITY_OFF.starts_with("security is off in this workspace (local only)"));
        assert_eq!(keep_security_off("relay unreachable".into()), "relay unreachable");
        assert_eq!(gated::<()>(Err("unauthorized: this needs a passkey confirmation from its author".into())).unwrap_err(), "unauthorized: this needs a passkey confirmation from its author");
    }

    /// The click is a Tauri command the app's own window calls: nothing in
    /// the app calls it from Rust (no hook socket, MCP, mailbox or serve
    /// path can confirm a local-mode change).
    #[test]
    fn the_confirm_click_has_no_rust_caller() {
        let name = concat!("presence_", "confirm_local");
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut hits = Vec::new();
        let mut dirs = vec![root];
        while let Some(d) = dirs.pop() {
            for e in std::fs::read_dir(&d).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    dirs.push(p);
                    continue;
                }
                if p.extension().and_then(|x| x.to_str()) != Some("rs") {
                    continue;
                }
                let text = std::fs::read_to_string(&p).unwrap();
                for (i, line) in text.lines().enumerate() {
                    let code = line.split("//").next().unwrap_or("");
                    if code.contains(name) {
                        hits.push(format!("{}:{}: {}", p.file_name().unwrap().to_string_lossy(), i + 1, line.trim()));
                    }
                }
            }
        }
        let allowed = |h: &str| {
            (h.starts_with("passkey_ui.rs:") && h.contains(&format!("pub fn {name}(")))
                || (h.starts_with("lib.rs:") && h.ends_with(&format!("passkey_ui::{name},")))
        };
        let extra: Vec<_> = hits.iter().filter(|h| !allowed(h)).collect();
        assert!(extra.is_empty(), "{name} is called from Rust: {extra:#?}");
        assert_eq!(hits.len(), 2, "the definition and the handler registration: {hits:#?}");
    }
}
