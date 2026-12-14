//! Local mode on the CLI: a workspace used by one person on one computer,
//! with no passkey yet ("security is off"). A change a passkey would
//! approve is confirmed here instead, by the person typing a short code at
//! their own terminal (`ligus help local-mode`).
//!
//! [`TtyLocalConsent`] confirms only when all of these hold:
//!
//! * a person is at this terminal ([`crate::link_io::interactive`]: stderr
//!   is a terminal, and stdin or the controlling terminal is);
//! * `LIGUS_AGENT_TURN` is unset (an agent's turn sets it, so a `ligus` an
//!   agent starts never confirms);
//! * the person types the 4-character code shown, read from the terminal.
//!
//! `--yes`, `--json` and environment variables never confirm. Otherwise the
//! change is refused with [`LOCAL_CONSENT_REQUIRED`] (exit 4) and nothing is
//! written. serve and worker never install it: they are boxes, never the
//! computer a local-mode workspace lives on.

use std::sync::Arc;

use ligus_runtime::chat_service::{LocalConsentProvider, LocalConsentRequest, LOCAL_CONSENT_REQUIRED};
use ligus_runtime::executor::AGENT_TURN_ENV;
use ligus_runtime::ChatService;

/// The `fix` for a change refused because no one confirmed it here.
pub const CONSENT_FIX: &str = "run it in your own terminal, or confirm it in the Ligus app";

/// The `fix` for a step that needs security on first (inviting someone,
/// adding a computer, a phone or a box).
pub const SECURITY_OFF_FIX: &str =
    "ligus recovery-key create --out PATH in your own terminal, or Settings → Passkeys & keys → Turn on in the app";

/// What the person types: the first 4 characters of the digest, uppercased.
pub fn code_of(digest_short: &str) -> String {
    digest_short.chars().take(4).collect::<String>().to_uppercase()
}

/// `s` without control characters (a summary can quote names someone else
/// chose; it never moves the cursor or recolours the terminal).
fn printable(s: &str) -> String {
    s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect()
}

/// The prompt, exactly as stderr shows it.
pub fn prompt(req: &LocalConsentRequest) -> String {
    format!(
        "Security is off in this workspace (local only).\nConfirm: {}\nType {} to confirm, or press Enter to cancel: ",
        printable(&req.summary),
        code_of(&req.digest_short)
    )
}

/// Where the decision's inputs come from (the terminal in use, the tests'
/// fakes otherwise).
pub trait Terminal {
    /// A person is at this terminal.
    fn interactive(&self) -> bool;
    /// This process runs inside an agent's turn.
    fn agent_turn(&self) -> bool;
    /// Show `prompt`, then read one line the person typed.
    fn ask(&self, prompt: &str) -> std::io::Result<String>;
}

/// The real terminal.
pub struct Tty;

impl Terminal for Tty {
    fn interactive(&self) -> bool {
        crate::link_io::interactive()
    }
    fn agent_turn(&self) -> bool {
        std::env::var_os(AGENT_TURN_ENV).is_some()
    }
    fn ask(&self, prompt: &str) -> std::io::Result<String> {
        use std::io::Write as _;
        let mut err = std::io::stderr();
        err.write_all(prompt.as_bytes())?;
        err.flush()?;
        crate::link_io::read_answer_line().map_err(std::io::Error::other)
    }
}

/// Decide `req` at `term`: `Ok` only when the person typed its code.
pub fn decide(req: &LocalConsentRequest, term: &dyn Terminal) -> std::result::Result<(), String> {
    if term.agent_turn() || !term.interactive() {
        return Err(LOCAL_CONSENT_REQUIRED.into());
    }
    let answer = term.ask(&prompt(req)).map_err(|e| format!("couldn't read your answer ({e}): nothing was written"))?;
    let answer = answer.trim();
    if answer.is_empty() {
        return Err("cancelled here: nothing was written".into());
    }
    if answer.to_uppercase() != code_of(&req.digest_short) {
        return Err("that isn't the code shown: nothing was written".into());
    }
    Ok(())
}

/// The CLI's local-mode confirmation (see the module docs).
pub struct TtyLocalConsent;

impl LocalConsentProvider for TtyLocalConsent {
    fn confirm(&self, req: &LocalConsentRequest) -> std::result::Result<(), String> {
        decide(req, &Tty)
    }
}

/// Install [`TtyLocalConsent`] on a person's service (never serve's or a
/// worker's).
pub fn install(svc: &mut ChatService) {
    svc.set_local_consent_provider(Some(Arc::new(TtyLocalConsent)));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Fake {
        interactive: bool,
        agent: bool,
        answer: &'static str,
        asked: RefCell<Vec<String>>,
    }

    impl Fake {
        fn new(interactive: bool, agent: bool, answer: &'static str) -> Self {
            Fake { interactive, agent, answer, asked: RefCell::new(vec![]) }
        }
    }

    impl Terminal for Fake {
        fn interactive(&self) -> bool {
            self.interactive
        }
        fn agent_turn(&self) -> bool {
            self.agent
        }
        fn ask(&self, prompt: &str) -> std::io::Result<String> {
            self.asked.borrow_mut().push(prompt.to_string());
            Ok(format!("{}\n", self.answer))
        }
    }

    fn req() -> LocalConsentRequest {
        LocalConsentRequest {
            workspace_id: uuid::Uuid::nil(),
            kind: "workspaceRepoAdded".into(),
            summary: "Add repository “app”".into(),
            digest_short: "a1b2c3d4e5f60718".into(),
        }
    }

    #[test]
    fn the_prompt_says_what_and_asks_for_the_code() {
        assert_eq!(
            prompt(&req()),
            "Security is off in this workspace (local only).\nConfirm: Add repository “app”\nType A1B2 to confirm, or press Enter to cancel: "
        );
    }

    #[test]
    fn typing_the_code_confirms() {
        let t = Fake::new(true, false, "A1B2");
        assert_eq!(decide(&req(), &t), Ok(()));
        assert_eq!(t.asked.borrow().len(), 1);
        // Lower case is the same code.
        assert_eq!(decide(&req(), &Fake::new(true, false, " a1b2 ")), Ok(()));
    }

    #[test]
    fn enter_or_a_wrong_code_writes_nothing() {
        assert!(decide(&req(), &Fake::new(true, false, "")).unwrap_err().contains("cancelled"));
        assert!(decide(&req(), &Fake::new(true, false, "y")).unwrap_err().contains("isn't the code"));
        assert!(decide(&req(), &Fake::new(true, false, "yes")).is_err());
        assert!(decide(&req(), &Fake::new(true, false, "A1B")).is_err());
    }

    #[test]
    fn no_terminal_refuses_without_asking() {
        let t = Fake::new(false, false, "A1B2");
        assert_eq!(decide(&req(), &t), Err(LOCAL_CONSENT_REQUIRED.to_string()));
        assert!(t.asked.borrow().is_empty(), "asked with no one at the terminal");
    }

    #[test]
    fn an_agent_turn_never_confirms() {
        let t = Fake::new(true, true, "A1B2");
        assert_eq!(decide(&req(), &t), Err(LOCAL_CONSENT_REQUIRED.to_string()));
        assert!(t.asked.borrow().is_empty(), "asked inside an agent's turn");
    }

    #[test]
    fn a_summary_cannot_drive_the_terminal() {
        let mut r = req();
        r.summary = "Add \u{1b}[2Krepository\r\n“x”".into();
        let p = prompt(&r);
        assert!(!p.contains('\u{1b}') && !p.contains('\r'));
        assert_eq!(p.lines().count(), 3);
    }

    /// serve and worker are boxes: their services never get a local-mode
    /// confirmation, so nothing on a box can stand in for a passkey.
    #[test]
    fn boxes_never_install_a_local_confirmation() {
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for e in std::fs::read_dir(dir).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().is_some_and(|x| x == "rs") {
                    out.push(p);
                }
            }
        }
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = vec![src.join("worker.rs")];
        walk(&src.join("serve"), &mut files);
        assert!(files.len() > 5, "serve's sources weren't found");
        for f in files {
            let text = std::fs::read_to_string(&f).unwrap();
            for bad in ["set_local_consent_provider", "local_consent::install", "open_person_service", "TtyLocalConsent"] {
                assert!(!text.contains(bad), "{} installs a local-mode confirmation ({bad})", f.display());
            }
        }
        // And the services serve opens start without one: the provider is
        // installed only by a person's commands.
        let main = std::fs::read_to_string(src.join("main.rs")).unwrap();
        let open = main.split("fn open_service_as(").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(!open.contains("local_consent"), "open_service installs a local-mode confirmation for every caller");
    }

    #[test]
    fn the_agent_turn_variable_is_the_executors() {
        assert_eq!(AGENT_TURN_ENV, "LIGUS_AGENT_TURN");
    }
}
