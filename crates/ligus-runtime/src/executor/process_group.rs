//! Ending what a spawned child started: its whole process group.
//!
//! The executor starts every confined child in a session of its own
//! ([`super::new_session`]), so the child leads a process group whose id is
//! its pid, and the MCP servers and tool commands it starts join that group.
//! `kill_on_drop` ends only the child's own pid; a [`ProcessGroup`] ends the
//! rest: SIGTERM to the group, then SIGKILL after [`GROUP_KILL_GRACE`].
//!
//! Every agent child (Claude Code, Codex, the ACP and plain CLI agents, a
//! generic subprocess agent), every stdio MCP server and the built-in
//! `run_command` tool hold one. bubblewrap's outer process leads the group
//! (the inner command gets `--new-session`, `--die-with-parent` and a pid
//! namespace, so it dies with it); Seatbelt's `sandbox-exec` and the Landlock
//! helper exec or run the command inside the group they lead.
//!
//! Unix only; on Windows it is a no-op, and `kill_on_drop` still ends the
//! child.

/// How long a process group has between SIGTERM and SIGKILL.
pub const GROUP_KILL_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

/// A spawned child's process group, ended when this drops (a Stop dropping
/// the turn, a timeout, or the turn's end): SIGTERM to the group, then
/// SIGKILL after [`GROUP_KILL_GRACE`] if it is still the same group.
#[derive(Debug)]
pub struct ProcessGroup {
    #[cfg(unix)]
    pgid: Option<libc::pid_t>,
}

impl ProcessGroup {
    /// `child`'s group, when it leads one of its own (never this process's).
    pub fn of(child: &tokio::process::Child) -> Self {
        #[cfg(unix)]
        {
            // SAFETY: getpgid/getpgrp only read process state.
            let pgid = child
                .id()
                .and_then(|p| libc::pid_t::try_from(p).ok())
                .filter(|&p| p > 0 && unsafe { libc::getpgid(p) } == p && unsafe { libc::getpgrp() } != p);
            Self { pgid }
        }
        #[cfg(not(unix))]
        {
            let _ = child;
            Self {}
        }
    }

    /// Forget the group without signalling it: what the child left running
    /// on purpose (a command's background job) keeps running.
    pub fn release(mut self) {
        #[cfg(unix)]
        {
            self.pgid = None;
        }
        #[cfg(not(unix))]
        let _ = &mut self;
    }

    /// End the group now: SIGTERM, and SIGKILL after the grace. Idempotent.
    ///
    /// The delayed SIGKILL must not reach some other program's group that
    /// took the id meanwhile. A process group id stays reserved while any
    /// process is in the group (POSIX doesn't reuse a pid that is still a
    /// group's id), so the group is still ours exactly when one of the
    /// processes in it now was in it when we sent SIGTERM. That is what
    /// [`still_ours`] checks, by pid and start time (a reused pid has a later
    /// start time). The members are read before the SIGTERM too: a group
    /// with no members left is gone, and its id may already be someone
    /// else's.
    pub fn end(&mut self) {
        #[cfg(unix)]
        if let Some(pgid) = self.pgid.take() {
            let before = members(pgid);
            if before.is_empty() {
                return; // Already gone.
            }
            // SAFETY: signals a process group by id; no memory is touched.
            if unsafe { libc::kill(-pgid, libc::SIGTERM) } != 0 {
                return;
            }
            let _ = std::thread::Builder::new().name("ligus-group-kill".into()).spawn(move || {
                std::thread::sleep(GROUP_KILL_GRACE);
                if still_ours(pgid, &before) {
                    // SAFETY: as above.
                    unsafe { libc::kill(-pgid, libc::SIGKILL) };
                }
            });
        }
    }
}

impl Drop for ProcessGroup {
    fn drop(&mut self) {
        self.end();
    }
}

/// A process in a group: its pid and its start time (in the platform's own
/// unit; only compared for equality).
#[cfg(unix)]
pub(crate) type Member = (libc::pid_t, u64);

/// Whether `pgid` is still the group whose members were `before`: one of
/// the processes in it now was in it then, with the same start time.
#[cfg(unix)]
pub(crate) fn still_ours(pgid: libc::pid_t, before: &[Member]) -> bool {
    members(pgid).iter().any(|m| before.contains(m))
}

/// The processes in group `pgid` now (zombies included: their pid is still
/// taken).
#[cfg(target_os = "linux")]
pub(crate) fn members(pgid: libc::pid_t) -> Vec<Member> {
    let Ok(dir) = std::fs::read_dir("/proc") else { return Vec::new() };
    dir.filter_map(|e| {
        let pid: libc::pid_t = e.ok()?.file_name().to_str()?.parse().ok()?;
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        // After the command name (which may hold spaces and parentheses):
        // state ppid pgrp ... with starttime the 20th field from there.
        let rest = &stat[stat.rfind(')')? + 1..];
        let fields: Vec<&str> = rest.split_whitespace().collect();
        let group: libc::pid_t = fields.get(2)?.parse().ok()?;
        let start: u64 = fields.get(19)?.parse().ok()?;
        (group == pgid).then_some((pid, start))
    })
    .collect()
}

/// The processes in group `pgid` now.
#[cfg(target_os = "macos")]
pub(crate) fn members(pgid: libc::pid_t) -> Vec<Member> {
    // <sys/proc_info.h>: list the pids of one process group.
    const PROC_PGRP_ONLY: u32 = 2;
    let Ok(group) = u32::try_from(pgid) else { return Vec::new() };
    let mut pids: Vec<libc::pid_t> = vec![0; 256];
    loop {
        let bytes = libc::c_int::try_from(pids.len() * std::mem::size_of::<libc::pid_t>()).unwrap_or(libc::c_int::MAX);
        // SAFETY: the buffer is `bytes` long and only written within it.
        let n = unsafe { libc::proc_listpids(PROC_PGRP_ONLY, group, pids.as_mut_ptr().cast(), bytes) };
        if n <= 0 {
            return Vec::new();
        }
        let got = usize::try_from(n).unwrap_or(0) / std::mem::size_of::<libc::pid_t>();
        if got < pids.len() || pids.len() >= 1 << 16 {
            pids.truncate(got);
            break;
        }
        pids = vec![0; pids.len() * 4];
    }
    pids.into_iter()
        .filter(|&p| p > 0)
        .filter_map(|pid| {
            // SAFETY: proc_bsdinfo is plain data; proc_pidinfo writes at most
            // its size.
            let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
            let size = libc::c_int::try_from(std::mem::size_of::<libc::proc_bsdinfo>()).ok()?;
            let n = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&mut info as *mut libc::proc_bsdinfo).cast(), size) };
            (n == size && libc::pid_t::try_from(info.pbi_pgid).ok() == Some(pgid))
                .then(|| (pid, info.pbi_start_tvsec.wrapping_mul(1_000_000).wrapping_add(info.pbi_start_tvusec)))
        })
        .collect()
}

/// Elsewhere: only the leader, by its group id (no start time to compare).
#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
pub(crate) fn members(pgid: libc::pid_t) -> Vec<Member> {
    // SAFETY: getpgid only reads process state.
    if unsafe { libc::getpgid(pgid) } == pgid {
        vec![(pgid, 0)]
    } else {
        Vec::new()
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn spawn_group(script: &str) -> tokio::process::Child {
        let mut c = std::process::Command::new("sh");
        c.args(["-c", script]).stdout(std::process::Stdio::piped());
        super::super::new_session(&mut c);
        let mut c = tokio::process::Command::from(c);
        c.kill_on_drop(true);
        c.spawn().unwrap()
    }

    async fn first_line(child: &mut tokio::process::Child) -> String {
        use tokio::io::AsyncBufReadExt;
        let out = child.stdout.take().unwrap();
        let mut lines = tokio::io::BufReader::new(out).lines();
        tokio::time::timeout(Duration::from_secs(10), lines.next_line()).await.unwrap().unwrap().unwrap()
    }

    fn alive(pid: libc::pid_t) -> bool {
        // SAFETY: probes a pid with signal 0.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    /// A member that ignores SIGTERM still ends: the SIGKILL after the
    /// grace reaches it, because the group is still the one we signalled.
    #[tokio::test]
    async fn a_group_that_ignores_sigterm_is_killed_after_the_grace() {
        let mut child = spawn_group("trap '' TERM; sleep 300 & echo $!; wait");
        let pid: libc::pid_t = first_line(&mut child).await.trim().parse().unwrap();
        let mut group = ProcessGroup::of(&child);
        let pgid = group.pgid.expect("leads its own group");
        assert!(members(pgid).iter().any(|(p, _)| *p == pid), "the grandchild is a member");
        group.end();
        let deadline = Instant::now() + GROUP_KILL_GRACE + Duration::from_secs(5);
        while alive(pid) {
            if Instant::now() > deadline {
                // SAFETY: as above; don't leave it behind on failure.
                unsafe { libc::kill(pid, libc::SIGKILL) };
                panic!("{pid} outlived the group kill");
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let _ = child.wait().await;
    }

    /// The SIGKILL goes only to the group we signalled: a group whose
    /// members aren't the ones we saw (as with a reused id, whose processes
    /// started later) isn't ours, and a group with no members left isn't
    /// either.
    #[tokio::test]
    async fn the_delayed_kill_checks_the_group_is_still_ours() {
        let mut child = spawn_group("echo ready; sleep 300");
        first_line(&mut child).await;
        let group = ProcessGroup::of(&child);
        let pgid = group.pgid.expect("leads its own group");
        let seen = members(pgid);
        assert!(!seen.is_empty());
        assert!(still_ours(pgid, &seen));
        let reused: Vec<Member> = seen.iter().map(|&(p, t)| (p, t.wrapping_add(1))).collect();
        assert!(!still_ours(pgid, &reused), "same pids, later start times: another group");
        // SAFETY: ends the test's own group.
        unsafe { libc::kill(-pgid, libc::SIGKILL) };
        let _ = child.wait().await;
        let deadline = Instant::now() + Duration::from_secs(5);
        while !members(pgid).is_empty() && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(!still_ours(pgid, &seen), "gone");
        group.release();
    }
}
