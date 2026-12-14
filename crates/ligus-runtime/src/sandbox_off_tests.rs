//! The off-switch: which turns it covers (every combination of the facts),
//! and the setting's tamper checks.

use super::*;
use crate::secret_store::File0600;

fn switch(shared: bool) -> OffSwitch {
    OffSwitch { v: 1, device_id: Uuid::from_u128(7), keep: false, shared_workspaces: shared, set_at_ms: 1_000, via: "touch-id".into(), reminded_at_ms: 1_000, person: None }
}

fn facts() -> TurnFacts {
    TurnFacts { agent_is_mine: true, people_all_me: true, solo: true, rule_allows: true, tightened: None, device_has_shared_workspace: false, sandbox_required: false, by_hand: false }
}

/// Every combination of the facts, the shared tick and the host's guard:
/// the turn runs unsandboxed exactly when it is this person's own agent,
/// only they are behind it, the rule allows it, nothing tightened it, a
/// shared workspace has the tick, and an unguarded host holds no one
/// else's workspace. A lockdown or Guarded mode says so; nothing else does.
#[test]
fn the_switch_covers_only_this_persons_own_turns() {
    let tight = [None, Some(TightenedBy::Lockdown), Some(TightenedBy::Dearth)];
    let mut unsandboxed = 0;
    for bits in 0u32..(1 << 7) {
        let b = |i: u32| bits & (1 << i) != 0;
        for t in tight {
            for guard in [OffGuard::DataDirGuard, OffGuard::Unguarded] {
                let f = TurnFacts {
                    agent_is_mine: b(0),
                    people_all_me: b(1),
                    solo: b(2),
                    rule_allows: b(3),
                    tightened: t,
                    device_has_shared_workspace: b(4) || !b(2),
                    sandbox_required: false,
                    by_hand: false,
                };
                let sw = switch(b(5));
                let on = b(6);
                let got = decide(on.then_some(&sw), &f, guard);
                let mine = f.agent_is_mine && f.people_all_me;
                let want = if !on || !mine {
                    Decision::Sandboxed
                } else if let Some(by) = t {
                    Decision::SandboxBack(sandbox_back_note(by))
                } else if f.rule_allows
                    && (f.solo || sw.shared_workspaces)
                    && (guard == OffGuard::DataDirGuard || !f.device_has_shared_workspace)
                {
                    Decision::Unsandboxed(guard)
                } else {
                    Decision::Sandboxed
                };
                assert_eq!(got, want, "{f:?} shared tick {} switch {on} {guard:?}", sw.shared_workspaces);
                if let Decision::Unsandboxed(g) = got {
                    unsandboxed += 1;
                    assert_eq!(g, guard, "the guard is always the host's");
                    assert!(mine && f.rule_allows && t.is_none());
                }
            }
        }
    }
    assert!(unsandboxed > 0);
}

#[test]
fn a_teammates_turn_of_my_agent_stays_sandboxed() {
    let f = TurnFacts { people_all_me: false, ..facts() };
    assert_eq!(decide(Some(&switch(true)), &f, OffGuard::DataDirGuard), Decision::Sandboxed);
    let f = TurnFacts { agent_is_mine: false, ..facts() };
    assert_eq!(decide(Some(&switch(true)), &f, OffGuard::DataDirGuard), Decision::Sandboxed);
}

#[test]
fn lockdown_and_guarded_mode_win_with_a_note() {
    let f = TurnFacts { tightened: Some(TightenedBy::Lockdown), ..facts() };
    assert_eq!(decide(Some(&switch(false)), &f, OffGuard::DataDirGuard), Decision::SandboxBack("Sandbox back on: this chat is locked down".into()));
    let f = TurnFacts { tightened: Some(TightenedBy::Dearth), ..facts() };
    assert_eq!(decide(Some(&switch(false)), &f, OffGuard::DataDirGuard), Decision::SandboxBack("Sandbox back on: this workspace is in Guarded mode".into()));
}

/// Native Windows and the Landlock tier: only on a device where every
/// workspace has this person as its only member, whatever the tick says.
#[test]
fn an_unguarded_host_refuses_shared_workspaces_whatever_the_tick() {
    let shared_here = TurnFacts { solo: false, device_has_shared_workspace: true, ..facts() };
    assert_eq!(decide(Some(&switch(true)), &shared_here, OffGuard::Unguarded), Decision::Sandboxed);
    assert_eq!(decide(Some(&switch(true)), &shared_here, OffGuard::DataDirGuard), Decision::Unsandboxed(OffGuard::DataDirGuard));
    // A solo workspace's turn on a device that also holds a shared one.
    let solo_but_shared_elsewhere = TurnFacts { device_has_shared_workspace: true, ..facts() };
    assert_eq!(decide(Some(&switch(true)), &solo_but_shared_elsewhere, OffGuard::Unguarded), Decision::Sandboxed);
    assert_eq!(decide(Some(&switch(false)), &facts(), OffGuard::Unguarded), Decision::Unsandboxed(OffGuard::Unguarded));
    assert!(unguarded_limit(OffGuard::Unguarded, true).is_some() && unguarded_limit(OffGuard::DataDirGuard, true).is_none());
}

#[test]
fn the_warning_names_what_this_host_protects() {
    let guarded = warning(OffGuard::DataDirGuard, "Mac");
    assert!(guarded.contains("keeps its own keys and database out of their reach on this Mac"), "{guarded}");
    let bare = warning(OffGuard::Unguarded, "PC");
    assert!(bare.contains("can't protect its own keys and database here"), "{bare}");
    assert!(!bare.contains("keeps its own keys"));
    for w in [guarded, bare] {
        assert!(w.contains("Other people's agents, and turns other people start, always stay sandboxed"));
    }
}

// ---------------------------------------------------------------------------
/// A switch set by a click covers a turn only while a click would still
/// confirm it: once security is on, or anyone else is in a workspace on
/// this device, its turns are sandboxed again, whatever the file says.
#[test]
fn a_switch_set_by_a_click_ends_when_a_click_no_longer_confirms_it() {
    let mut sw = switch(false);
    sw.via = VIA_CLICK.into();
    for guard in [OffGuard::DataDirGuard, OffGuard::Unguarded] {
        let here = TurnFacts { by_hand: true, ..facts() };
        assert_eq!(decide(Some(&sw), &here, guard), Decision::Unsandboxed(guard));
        // Security turned on here, or a teammate joined a workspace on this
        // device.
        let ended = TurnFacts { by_hand: false, ..facts() };
        assert_eq!(decide(Some(&sw), &ended, guard), Decision::Sandboxed);
        // Even a kept switch for shared workspaces (written by hand or by an
        // earlier build).
        let mut lasting = sw.clone();
        lasting.keep = true;
        lasting.shared_workspaces = true;
        assert_eq!(decide(Some(&lasting), &TurnFacts { solo: false, ..ended }, guard), Decision::Sandboxed);
    }
    // A passkey-confirmed switch doesn't depend on it.
    assert_eq!(decide(Some(&switch(false)), &facts(), OffGuard::DataDirGuard), Decision::Unsandboxed(OffGuard::DataDirGuard));
}

/// A click never keeps the switch past the process or sets it for shared
/// workspaces: those last beyond what the click vouched for.
#[test]
fn a_click_never_keeps_the_switch_or_covers_shared_workspaces() {
    let (d, s) = store();
    let dev = Uuid::from_u128(7);
    for opts in [OffOptions { keep: true, shared_workspaces: false }, OffOptions { keep: false, shared_workspaces: true }, OffOptions { keep: true, shared_workspaces: true }] {
        let err = turn_off_in(d.path(), &s, dev, opts, VIA_CLICK, None, 5_000).unwrap_err();
        assert_eq!(err, CLICK_REFUSAL, "{opts:?}");
    }
    assert!(!d.path().join(FILE).exists(), "nothing written");
    turn_off_in(d.path(), &s, dev, OffOptions::default(), VIA_CLICK, None, 5_000).unwrap();
}

// The setting
// ---------------------------------------------------------------------------

fn store() -> (tempfile::TempDir, File0600) {
    let d = tempfile::tempdir().unwrap();
    let s = File0600::new(d.path());
    (d, s)
}

#[test]
fn until_quit_ends_with_the_process_and_keep_survives() {
    let (d, s) = store();
    let dev = Uuid::from_u128(7);
    let sw = turn_off_in(d.path(), &s, dev, OffOptions { keep: false, shared_workspaces: false }, "touch-id", None, 5_000).unwrap();
    let key = mac_key(&s, false).unwrap().unwrap();
    // The process that set it (started before) sees it on ...
    assert_eq!(read(d.path(), Some(&key), dev, 4_000), Loaded::On(sw));
    // ... the next start doesn't.
    assert_eq!(read(d.path(), Some(&key), dev, 6_000), Loaded::Ended);
    let kept = turn_off_in(d.path(), &s, dev, OffOptions { keep: true, shared_workspaces: true }, "passkey", None, 5_000).unwrap();
    assert_eq!(read(d.path(), Some(&key), dev, 9_000_000), Loaded::On(kept));
    remove(d.path()).unwrap();
    assert_eq!(read(d.path(), Some(&key), dev, 0), Loaded::Absent);
}

/// An edit to the file (an agent that reached it, or anyone else) reads as
/// tampered, and so does a file from another device or one with no key.
#[test]
fn an_edited_setting_is_tampered() {
    let (d, s) = store();
    let dev = Uuid::from_u128(7);
    turn_off_in(d.path(), &s, dev, OffOptions::default(), "touch-id", None, 5_000).unwrap();
    let key = mac_key(&s, false).unwrap().unwrap();
    let path = d.path().join(FILE);
    let text = std::fs::read_to_string(&path).unwrap();
    // "keep" and "also in shared workspaces" turned on by hand.
    let edited = text.replace("\"keep\": false", "\"keep\": true").replace("\"sharedWorkspaces\": false", "\"sharedWorkspaces\": true");
    assert_ne!(edited, text);
    std::fs::write(&path, &edited).unwrap();
    assert!(matches!(read(d.path(), Some(&key), dev, 0), Loaded::Tampered(_)));
    // A fresh MAC under another key doesn't pass either.
    let other = [9u8; 32];
    let forged: OffSwitch = serde_json::from_value(serde_json::from_str::<serde_json::Value>(&edited).unwrap()["switch"].clone()).unwrap();
    write(d.path(), &other, &forged).unwrap();
    assert!(matches!(read(d.path(), Some(&key), dev, 0), Loaded::Tampered(_)));
    // Set on another device.
    turn_off_in(d.path(), &s, Uuid::from_u128(8), OffOptions::default(), "touch-id", None, 5_000).unwrap();
    assert!(matches!(read(d.path(), Some(&key), dev, 0), Loaded::Tampered(_)));
    // No key.
    assert!(matches!(read(d.path(), None, Uuid::from_u128(8), 0), Loaded::Tampered(_)));
    std::fs::write(&path, "{not json").unwrap();
    assert!(matches!(read(d.path(), Some(&key), dev, 0), Loaded::Tampered(_)));
}

/// A host that finds a tampered setting at start removes it: sandboxed.
#[test]
fn a_tampered_setting_resets_at_start() {
    let d = tempfile::tempdir().unwrap();
    let s: Arc<dyn SecretStore> = Arc::new(File0600::new(d.path()));
    let dev = Uuid::from_u128(7);
    turn_off_in(d.path(), s.as_ref(), dev, OffOptions { keep: true, shared_workspaces: false }, "touch-id", None, 5_000).unwrap();
    let path = d.path().join(FILE);
    let text = std::fs::read_to_string(&path).unwrap().replace("\"sharedWorkspaces\": false", "\"sharedWorkspaces\": true");
    std::fs::write(&path, text).unwrap();
    // Not `configure` (process-wide): the same steps on this data dir.
    assert!(matches!(load_with(d.path(), s.as_ref(), dev, now_ms()), Loaded::Tampered(_)));
    let _ = remove(d.path());
    assert!(!path.exists());
    assert_eq!(load_with(d.path(), s.as_ref(), dev, now_ms()), Loaded::Absent);
}

#[test]
fn a_kept_switch_reminds_every_seven_days() {
    let mut sw = switch(false);
    assert!(!reminder_due(&sw, sw.set_at_ms + REMIND_EVERY_MS), "until quit: no reminder");
    sw.keep = true;
    assert!(!reminder_due(&sw, sw.set_at_ms + REMIND_EVERY_MS - 1));
    assert!(reminder_due(&sw, sw.set_at_ms + REMIND_EVERY_MS));
    sw.reminded_at_ms = sw.set_at_ms + REMIND_EVERY_MS;
    assert!(!reminder_due(&sw, sw.set_at_ms + REMIND_EVERY_MS + 1));
}

#[test]
fn the_presence_challenge_binds_the_device_and_the_options() {
    let n = [1u8; 16];
    let a = presence_challenge(Uuid::from_u128(1), OffOptions::default(), &n);
    assert_ne!(a, presence_challenge(Uuid::from_u128(2), OffOptions::default(), &n));
    assert_ne!(a, presence_challenge(Uuid::from_u128(1), OffOptions { keep: true, shared_workspaces: false }, &n));
    assert_ne!(a, presence_challenge(Uuid::from_u128(1), OffOptions { keep: false, shared_workspaces: true }, &n));
    assert_ne!(a, presence_challenge(Uuid::from_u128(1), OffOptions::default(), &[2u8; 16]));
}

/// `ligus doctor --sandbox` lists a login item written while the switch was
/// on, and not one from before it.
#[test]
fn doctor_flags_persistence_written_while_unsandboxed() {
    let home = tempfile::tempdir().unwrap();
    let agents = home.path().join("Library/LaunchAgents");
    std::fs::create_dir_all(&agents).unwrap();
    let old = agents.join("com.example.before.plist");
    std::fs::write(&old, "<plist/>").unwrap();
    let ms = |p: &Path| std::fs::metadata(p).unwrap().modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    std::thread::sleep(std::time::Duration::from_millis(20));
    let since = now_ms();
    std::thread::sleep(std::time::Duration::from_millis(20));
    let planted = agents.join("com.example.during.plist");
    std::fs::write(&planted, "<plist/>").unwrap();
    let bin = tempfile::tempdir().unwrap();
    std::fs::write(bin.path().join("git"), "#!/bin/sh\n").unwrap();
    std::fs::write(home.path().join(".zshrc"), "export X=1\n").unwrap();
    let found = persistence_changes(home.path(), &[bin.path().to_path_buf()], since, now_ms() + 1);
    assert!(found.contains(&planted), "{found:?}");
    assert!(found.contains(&bin.path().join("git")) && found.contains(&home.path().join(".zshrc")), "{found:?}");
    assert!(!found.contains(&old), "{found:?} (old at {}, since {since})", ms(&old));
}

#[test]
fn turning_it_back_on_remembers_when_it_was_off() {
    let (d, s) = store();
    turn_off_in(d.path(), &s, Uuid::from_u128(7), OffOptions::default(), "touch-id", None, 5_000).unwrap();
    turn_on_in(d.path(), 9_000).unwrap();
    assert!(!d.path().join(FILE).exists());
    assert_eq!(last_off(d.path()), Some(LastOff { set_at_ms: 5_000, ended_at_ms: 9_000 }));
}

// ---------------------------------------------------------------------------
// LIGUS_REQUIRE_SANDBOX
// ---------------------------------------------------------------------------

/// A host that requires the sandbox never runs a turn without it, whatever
/// the switch and the facts say: every combination decides Sandboxed.
#[test]
fn a_host_that_requires_the_sandbox_ignores_the_switch() {
    for tight in [None, Some(TightenedBy::Lockdown)] {
        for guard in [OffGuard::DataDirGuard, OffGuard::Unguarded] {
            for shared in [false, true] {
                let f = TurnFacts { sandbox_required: true, tightened: tight, ..facts() };
                assert_eq!(decide(Some(&switch(shared)), &f, guard), Decision::Sandboxed, "{f:?} {guard:?}");
            }
        }
    }
    // The same facts without it: unsandboxed (the switch file is honoured).
    assert_eq!(decide(Some(&switch(false)), &facts(), OffGuard::DataDirGuard), Decision::Unsandboxed(OffGuard::DataDirGuard));
}

/// LIGUS_REQUIRE_SANDBOX reads fail closed: anything but empty or an
/// explicit off requires the sandbox.
#[test]
fn the_require_sandbox_value_fails_closed() {
    for on in ["1", "true", "TRUE", "yes", "on", "typo", " 1 "] {
        assert!(require_value(Some(on)), "{on}");
    }
    for off in ["0", "false", "No", "OFF", "", "  "] {
        assert!(!require_value(Some(off)), "{off:?}");
    }
    assert!(!require_value(None));
}

/// With LIGUS_REQUIRE_SANDBOX a host refuses to turn the switch off, even
/// with a configured switch and its person's confirmation, and the
/// executor's pre-check judges a cleared turn as a sandboxed one.
#[test]
fn turning_it_off_is_refused_when_the_sandbox_is_required() {
    set_required_for_tests(true);
    let err = turn_off(OffOptions::default(), "touch-id").unwrap_err();
    assert!(err.contains("LIGUS_REQUIRE_SANDBOX"), "{err}");
    let cli = crate::executor::turn_allowed_for(ligus_core::ModelProviderKind::ClaudeCode, Some(OffGuard::DataDirGuard));
    assert_eq!(cli, crate::executor::turn_allowed(ligus_core::ModelProviderKind::ClaudeCode), "judged as sandboxed");
    set_required_for_tests(false);
}

// ---------------------------------------------------------------------------
// Where nothing guards the data dir: one-off only
// ---------------------------------------------------------------------------

/// An unguarded host (Landlock tier, native Windows) never honours a kept
/// switch past a restart: one an agent re-signed with `keep: true` ends at
/// the next start, just like "until I quit Ligus". A guarded host keeps it.
#[test]
fn an_unguarded_host_honours_a_kept_switch_only_until_restart() {
    let (d, s) = store();
    let dev = Uuid::from_u128(7);
    let kept = turn_off_in(d.path(), &s, dev, OffOptions { keep: true, shared_workspaces: false }, "touch-id", None, 5_000).unwrap();
    let key = mac_key(&s, false).unwrap().unwrap();
    let after_restart = || read(d.path(), Some(&key), dev, 6_000);
    assert_eq!(as_honoured(after_restart(), OffGuard::DataDirGuard, 6_000), Loaded::On(kept.clone()));
    assert_eq!(as_honoured(after_restart(), OffGuard::Unguarded, 6_000), Loaded::Ended);
    // The process that set it still sees it on (until it quits).
    assert_eq!(as_honoured(read(d.path(), Some(&key), dev, 4_000), OffGuard::Unguarded, 4_000), Loaded::On(kept));
    assert!(keep_refusal(OffGuard::Unguarded).is_some() && keep_refusal(OffGuard::DataDirGuard).is_none());
}

/// A setting dated in the future would outlive every restart: tampered.
#[test]
fn a_setting_dated_in_the_future_is_tampered() {
    let (d, s) = store();
    let dev = Uuid::from_u128(7);
    turn_off_in(d.path(), &s, dev, OffOptions::default(), "touch-id", None, now_ms() + 86_400_000).unwrap();
    let key = mac_key(&s, false).unwrap().unwrap();
    assert!(matches!(read(d.path(), Some(&key), dev, now_ms()), Loaded::Tampered(_)));
}
