//! The real backend founding a workspace with security off (local only):
//! refused in an agent's turn and with a pipe on stdin (nothing is made),
//! and with a terminal on stdin a workspace with no passkey, no recovery
//! key and sharing refused until security is on.
//!
//! One test in its own binary: it points this process's stdin at a pipe,
//! then a pseudo-terminal, and sets `LIGUS_AGENT_TURN`, which no other test
//! may see.

#![cfg(unix)]

mod support;

use ligus_term::backend::model::*;
use ligus_term::backend::{Backend, Event};
use support::*;

/// Point fd 0 at `fd` (closing `fd`).
fn stdin_from(fd: libc::c_int) {
    assert!(unsafe { libc::dup2(fd, 0) } == 0);
    unsafe { libc::close(fd) };
}

/// A pseudo-terminal's secondary side, opened (its primary is leaked for
/// the test's life, so the terminal stays open).
fn pty() -> libc::c_int {
    unsafe {
        let m = libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY);
        assert!(m >= 0 && libc::grantpt(m) == 0 && libc::unlockpt(m) == 0);
        let name = libc::ptsname(m);
        assert!(!name.is_null());
        let s = libc::open(name, libc::O_RDWR | libc::O_NOCTTY);
        assert!(s >= 0);
        s
    }
}

fn pipe_read_end() -> libc::c_int {
    let mut fds = [0; 2];
    assert_eq!(unsafe { libc::pipe(fds.as_mut_ptr()) }, 0);
    fds[0]
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn skipping_the_passkey_needs_a_person_at_this_terminal() {
    let tmp = tempfile::tempdir().unwrap();
    let relay = serve(ligus_runtime::test_relay::router()).await;
    let saved = unsafe { libc::dup(0) };
    let a = device(&tmp.path().join("solo"), "lt Solo", &relay);

    // An agent's turn, even at a terminal: refused, nothing made.
    stdin_from(pty());
    unsafe { std::env::set_var(ligus_runtime::executor::AGENT_TURN_ENV, "1") };
    let e = a.b.create_local_workspace("Solo", "Notes").await.unwrap_err();
    unsafe { std::env::remove_var(ligus_runtime::executor::AGENT_TURN_ENV) };
    assert_eq!(e.0, SKIP_NEEDS_A_PERSON);

    // A pipe on stdin: refused, nothing made.
    stdin_from(pipe_read_end());
    let e = a.b.create_local_workspace("Solo", "Notes").await.unwrap_err();
    assert_eq!(e.0, SKIP_NEEDS_A_PERSON);
    assert!(a.b.startup().await.unwrap().workspaces.is_empty());

    // A person at this terminal: founded with security off.
    stdin_from(pty());
    let created = a.b.create_local_workspace("Solo", "Notes").await.unwrap();
    stdin_from(saved);
    assert!(created.recovery_words.is_empty());
    assert_eq!(created.workspace.your_role, Role::Owner);
    assert!(created.workspace.security_off);
    assert_eq!(created.workspace.can_invite, Allowed::No("turn on security first".into()));
    assert!(!a.saw(|e| matches!(e, Event::PresencePrompt(_))), "a passkey prompt for a skipped passkey");
    let listed = a.b.startup().await.unwrap().workspaces;
    assert_eq!(listed.len(), 1);
    assert!(listed[0].security_off);
    // The runtime refuses sharing itself, whatever the screen offers.
    let e = a.b.create_invite(&created.workspace.id, Role::Contributor).await.unwrap_err();
    assert!(e.0.contains("security is off in this workspace (local only)"), "{}", e.0);

    // The passkey path is unchanged: security on from the start.
    let secured = a.b.create_workspace("Solo", "Team").await.unwrap();
    assert_eq!(secured.recovery_words.len(), 24);
    assert!(!secured.workspace.security_off);
    assert_eq!(secured.workspace.can_invite, Allowed::Yes);
}
