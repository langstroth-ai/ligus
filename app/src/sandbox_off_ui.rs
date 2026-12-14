//! Settings → Sandbox → "Run my agents without the sandbox on this device"
//! (`ligus_runtime::sandbox_off`): the device's own person turns the sandbox
//! off for their own agents, in turns only they start, after confirming it's
//! them on this device (Touch ID or the login password on a Mac; a passkey
//! elsewhere, or, while the workspace has security off and nobody else is
//! on this device, a click on the confirmation sheet as for every other
//! change). A click sets the switch only until Ligus quits and never for
//! shared workspaces, and what it set covers nothing once security is on or
//! anyone else is in a workspace on this device. No workspace role is
//! involved. The workspace Owner's rule for
//! it is set here too (with a passkey).
//!
//! The switch is device-local and never synced. Every turn is decided where
//! it runs (`ChatService::unsandboxed_turn`); this module only sets and shows
//! the switch.

use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::{map_err, AppState};

/// Set at start when the setting didn't verify (shown once in Settings).
static RESET_NOTE: Mutex<String> = Mutex::new(String::new());

/// Configure this process's switch at start: a setting that doesn't verify,
/// or one set "until I quit Ligus" by an earlier run, is gone.
pub(crate) fn configure(data_dir: &std::path::Path, device_id: uuid::Uuid) {
    let store = ligus_runtime::secret_store::for_data_dir(data_dir);
    if let ligus_runtime::sandbox_off::Startup::Reset(why) = ligus_runtime::sandbox_off::configure(data_dir, device_id, store) {
        *RESET_NOTE.lock().unwrap_or_else(|e| e.into_inner()) =
            format!("The sandbox is back on: the setting that turned it off was changed outside Ligus ({why}).");
    }
}

use ligus_runtime::sandbox_off::{now_ms, rfc3339};

fn guard_wire(g: ligus_runtime::executor::OffGuard) -> String {
    g.wire().to_string()
}

/// How this device confirms its person: Touch ID on a Mac; elsewhere a
/// passkey, or a click while security is off (`by_hand`:
/// `ChatService::sandbox_off_by_hand`).
fn presence_kind(by_hand: bool) -> &'static str {
    if cfg!(target_os = "macos") {
        "touch-id"
    } else if by_hand {
        "click"
    } else {
        "passkey"
    }
}

/// Whether `sw` still covers turns here: a switch set by a click only while
/// a click would still confirm it (`by_hand`:
/// `ChatService::sandbox_off_by_hand`).
fn clicked_switch_holds(sw: &ligus_runtime::sandbox_off::OffSwitch, by_hand: bool) -> bool {
    sw.via != ligus_runtime::sandbox_off::VIA_CLICK || by_hand
}

/// Why a click can't confirm `opts`: kept past the process or set for
/// shared workspaces, it would outlast what the click vouched for.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn click_refusal(opts: ligus_runtime::sandbox_off::OffOptions) -> Option<&'static str> {
    (opts.keep || opts.shared_workspaces).then_some(ligus_runtime::sandbox_off::CLICK_REFUSAL)
}

/// Why the switch isn't available on this device now (Settings shows it in
/// place of the button): the host requires the sandbox, or nothing guards
/// Ligus's data here and a shared workspace is on it. Empty: available.
fn limit(required: bool, guard: ligus_runtime::executor::OffGuard, device_has_shared_workspace: bool) -> String {
    if required {
        return ligus_runtime::sandbox_off::REQUIRED_REASON.to_string();
    }
    ligus_runtime::sandbox_off::unguarded_limit(guard, device_has_shared_workspace).unwrap_or_default().to_string()
}

/// The switch as Settings shows it, for the active workspace.
pub(crate) fn switch_dto(state: &AppState) -> ligus_proto::SandboxSwitchDto {
    let guard = ligus_runtime::executor::off_guard();
    // LIGUS_REQUIRE_SANDBOX: no switch applies here (whatever the data dir
    // holds), and Settings says why.
    let required = ligus_runtime::sandbox_off::required();
    let sw = ligus_runtime::sandbox_off::current().filter(|_| !required);
    let ws = state.active_workspace_id();
    let svc = state.service.lock().unwrap();
    let shared = svc.device_has_shared_workspace();
    let rule = svc.unsandboxed_turns_rule(ws);
    let ws_solo = svc.workspace_is_solo(ws);
    let config = svc.load_in(ws, ligus_core::workspace_config_session_id(ws)).ok().flatten();
    let me = svc.author().id.clone();
    let local = svc.is_local_workspace(ws);
    let by_hand = svc.sandbox_off_by_hand(ws).unwrap_or(false);
    // A switch a click set covers nothing once a click no longer confirms
    // it here (`sandbox_off::decide`): shown as off.
    let sw = sw.filter(|s| clicked_switch_holds(s, by_hand));
    let can_set_rule = !local && config.as_ref().is_some_and(|c| c.role_of(&me) == ligus_core::WorkspaceRole::Owner);
    let solo = local
        || config.as_ref().is_none_or(|c| {
            let links = svc.device_links(ws).unwrap_or_default();
            ligus_runtime::turn_dispatch::human_member_count(c, &links) <= 1
        });
    drop(svc);
    ligus_proto::SandboxSwitchDto {
        unsandboxed: sw.is_some(),
        keep: sw.as_ref().is_some_and(|s| s.keep),
        shared_workspaces: sw.as_ref().is_some_and(|s| s.shared_workspaces),
        set_at: sw.as_ref().map(|s| rfc3339(s.set_at_ms)).unwrap_or_default(),
        via: sw.as_ref().map(|s| s.via.clone()).unwrap_or_default(),
        guard: guard_wire(guard),
        tier: ligus_runtime::executor::sandbox_status().tier().to_string(),
        warning: ligus_runtime::sandbox_off::warning(guard, ligus_runtime::sandbox_off::device_word()),
        device_has_shared_workspace: shared,
        limit: limit(required, guard, shared),
        presence: presence_kind(by_hand).into(),
        workspace_rule: if ligus_core::sandbox::UnsandboxedTurns::allows(rule, ws_solo) { "allowed".into() } else { "forbidden".into() },
        can_set_rule,
        solo,
        reminder_due: sw.as_ref().is_some_and(|s| ligus_runtime::sandbox_off::reminder_due(s, now_ms())),
        reset_note: RESET_NOTE.lock().unwrap_or_else(|e| e.into_inner()).clone(),
    }
}

#[tauri::command]
pub(crate) async fn get_sandbox_switch(app: AppHandle) -> Result<ligus_proto::SandboxSwitchDto, String> {
    crate::off_main(app, move |app| Ok(switch_dto(&app.state::<AppState>()))).await
}

/// Turn the sandbox off (after confirming it's this device's person) or
/// back on (no confirmation: it only tightens). `keep` needs `confirm_keep`
/// (the sheet's second confirmation).
#[tauri::command]
pub(crate) async fn set_sandbox_switch(
    app: AppHandle,
    unsandboxed: bool,
    keep: bool,
    confirm_keep: bool,
    shared_workspaces: bool,
) -> Result<ligus_proto::SandboxSwitchDto, String> {
    crate::off_main(app, move |app| {
        let state = app.state::<AppState>();
        if !unsandboxed {
            ligus_runtime::sandbox_off::turn_on().map_err(map_err)?;
            RESET_NOTE.lock().unwrap_or_else(|e| e.into_inner()).clear();
            let _ = tauri::Emitter::emit(app, "sandbox://changed", ());
            return Ok(switch_dto(&state));
        }
        if ligus_runtime::sandbox_off::required() {
            return Err(format!("The sandbox can't be turned off on this device: {}.", ligus_runtime::sandbox_off::REQUIRED_REASON));
        }
        if keep && !confirm_keep {
            return Err("\"Keep it off\" needs its second confirmation".into());
        }
        let guard = ligus_runtime::executor::off_guard();
        if keep {
            if let Some(why) = ligus_runtime::sandbox_off::keep_refusal(guard) {
                return Err(why.to_string());
            }
        }
        if guard == ligus_runtime::executor::OffGuard::Unguarded && state.service.lock().unwrap().device_has_shared_workspace() {
            return Err(ligus_runtime::sandbox_off::unguarded_limit(guard, true).unwrap_or_default().to_string());
        }
        let opts = ligus_runtime::sandbox_off::OffOptions { keep, shared_workspaces };
        let via = confirm_its_you(app, &state, opts)?;
        ligus_runtime::sandbox_off::turn_off(opts, via)?;
        RESET_NOTE.lock().unwrap_or_else(|e| e.into_inner()).clear();
        let _ = tauri::Emitter::emit(app, "sandbox://changed", ());
        Ok(switch_dto(&state))
    })
    .await
}

/// The kept switch's reminder was seen (Inbox → Keep it off).
#[tauri::command]
pub(crate) async fn ack_sandbox_reminder(app: AppHandle) -> Result<(), String> {
    crate::off_main(app, move |_| ligus_runtime::sandbox_off::mark_reminded(now_ms())).await
}

/// The Owner's rule for the active workspace (with a passkey).
#[tauri::command]
pub(crate) async fn set_unsandboxed_turns_rule(app: AppHandle, forbidden: bool) -> Result<ligus_proto::SandboxSwitchDto, String> {
    crate::off_main(app, move |app| {
        let state = app.state::<AppState>();
        let ws = state.active_workspace_id();
        let rule = if forbidden { ligus_core::sandbox::UnsandboxedTurns::Forbidden } else { ligus_core::sandbox::UnsandboxedTurns::Allowed };
        state.service.lock().unwrap().set_unsandboxed_turns_rule(ws, rule).map_err(map_err)?;
        let _ = tauri::Emitter::emit(app, "workspace://synced", 1);
        Ok(switch_dto(&state))
    })
    .await
}

/// Confirm it's this device's own person: Touch ID or the login password on
/// a Mac; elsewhere a passkey of theirs over a challenge bound to this
/// device and these options, verified here, or, with security off in the
/// active workspace and nobody else on this device, a click on the
/// confirmation sheet naming that challenge (the same click every other
/// change takes then).
fn confirm_its_you(app: &AppHandle, state: &AppState, opts: ligus_runtime::sandbox_off::OffOptions) -> Result<&'static str, String> {
    let label = ligus_runtime::machine_hostname().unwrap_or_else(|| "this device".into());
    let summary = ligus_runtime::sandbox_off::presence_summary(&label, opts);
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        let _ = state;
        crate::local_auth::confirm(&format!("turn off the agent sandbox: {summary}"))?;
        Ok("touch-id")
    }
    #[cfg(not(target_os = "macos"))]
    {
        let device = state.service.lock().unwrap().device_id();
        // A v4 UUID: 122 random bits from the OS generator.
        let nonce = *uuid::Uuid::new_v4().as_bytes();
        let challenge = ligus_runtime::sandbox_off::presence_challenge(device, opts, &nonce);
        let ws = state.active_workspace_id();
        let (req, by_hand) = {
            let svc = state.service.lock().unwrap();
            let req = svc.local_presence_request(ws, challenge, "sandboxOff", &summary).map_err(map_err)?;
            let by_hand = req.is_none() && svc.sandbox_off_by_hand(ws).map_err(map_err)?;
            (req, by_hand)
        };
        if by_hand {
            if let Some(why) = click_refusal(opts) {
                return Err(why.to_string());
            }
            let consent = ligus_runtime::chat_service::LocalConsentRequest {
                workspace_id: ws,
                kind: "sandboxOff".into(),
                summary: format!("Turn off the agent sandbox: {summary}"),
                digest_short: ligus_core::keys::hex(&challenge[..8]),
            };
            use ligus_runtime::chat_service::LocalConsentProvider;
            crate::passkey_ui::DesktopLocalConsent(app.clone()).confirm(&consent)?;
            // The sheet may have waited minutes: a click confirms it only if
            // security is still off and nobody else joined meanwhile.
            if !state.service.lock().unwrap().sandbox_off_by_hand(ws).map_err(map_err)? {
                return Err("security was turned on, or someone else joined, while you confirmed: confirm again with your passkey".into());
            }
            return Ok(ligus_runtime::sandbox_off::VIA_CLICK);
        }
        let req = req.ok_or("add a passkey first (Settings > Passkeys & keys): turning the sandbox off needs it")?;
        let assertion = crate::passkey_ui::presence_get(app, &req)?;
        state.service.lock().unwrap().verify_local_presence(&challenge, &assertion).map(|p| p.via).map_err(map_err)
    }
}

#[cfg(test)]
mod tests {
    /// LIGUS_REQUIRE_SANDBOX: Settings shows the switch as unavailable, and
    /// why, on every tier.
    #[test]
    fn settings_shows_the_switch_unavailable_when_the_sandbox_is_required() {
        use ligus_runtime::executor::OffGuard;
        for guard in [OffGuard::DataDirGuard, OffGuard::Unguarded] {
            for shared in [false, true] {
                let l = super::limit(true, guard, shared);
                assert!(l.contains("LIGUS_REQUIRE_SANDBOX"), "{l}");
            }
        }
        assert_eq!(super::limit(false, OffGuard::DataDirGuard, true), "");
        assert!(!super::limit(false, OffGuard::Unguarded, true).is_empty());
    }

    /// A click confirms only "until I quit Ligus", in workspaces where only
    /// you are; a switch it set shows as off once a click no longer would.
    #[test]
    fn a_click_confirms_only_a_switch_that_ends_with_the_process() {
        use ligus_runtime::sandbox_off::{OffOptions, OffSwitch, CLICK_REFUSAL, VIA_CLICK};
        assert_eq!(super::click_refusal(OffOptions::default()), None);
        for opts in [OffOptions { keep: true, shared_workspaces: false }, OffOptions { keep: false, shared_workspaces: true }] {
            assert_eq!(super::click_refusal(opts), Some(CLICK_REFUSAL));
        }
        let mut sw = OffSwitch { v: 1, device_id: uuid::Uuid::nil(), keep: false, shared_workspaces: false, set_at_ms: 1, via: VIA_CLICK.into(), reminded_at_ms: 1, person: None };
        assert!(super::clicked_switch_holds(&sw, true));
        assert!(!super::clicked_switch_holds(&sw, false));
        sw.via = "passkey".into();
        assert!(super::clicked_switch_holds(&sw, false));
    }

    #[test]
    fn the_settings_presence_matches_the_platform() {
        let p = super::presence_kind(false);
        assert_eq!(p == "touch-id", cfg!(target_os = "macos"));
        // Security off, nobody else here: a click where no Touch ID asks.
        let p = super::presence_kind(true);
        assert_eq!(p, if cfg!(target_os = "macos") { "touch-id" } else { "click" });
    }
}
