//! This computer's name in Ligus ("lt on Mac"): chosen once, the first
//! time lt opens a data dir, and kept there. It is what the machine is, never
//! its Sharing name or host name: those are often a person's real name
//! ("Michael's MacBook Air"), and other members of a workspace could read
//! it. `lt device-rename` is the only thing that changes it afterwards.

use std::path::Path;

/// The file under the data dir that holds the chosen name.
pub const LABEL_FILE: &str = "device-label";
/// What every name lt picks for itself starts with.
pub const AUTO_PREFIX: &str = "lt on ";
/// The longest device name Ligus takes (`ligus_core::profile::MAX_LABEL_CHARS`).
const MAX_CHARS: usize = 48;

/// The name to give this computer: "lt on Mac", "lt on Windows PC", "lt
/// on Linux box".
pub fn choose() -> String {
    fit(&format!("{AUTO_PREFIX}{}", generic_machine()))
}

/// What this machine is, by platform.
pub(crate) fn generic_machine() -> &'static str {
    if cfg!(target_os = "macos") {
        "Mac"
    } else if cfg!(target_os = "windows") {
        "Windows PC"
    } else if cfg!(target_os = "linux") {
        "Linux box"
    } else {
        "Computer"
    }
}

/// Whether `label` looks like one lt picked itself (not a person's rename).
pub fn is_auto(label: &str) -> bool {
    label.starts_with(AUTO_PREFIX)
}

/// The stored name, if this data dir has one.
pub fn load(data_dir: &Path) -> Option<String> {
    let s = std::fs::read_to_string(data_dir.join(LABEL_FILE)).ok()?;
    let s = fit(&s);
    (!s.is_empty()).then_some(s)
}

/// When the kept name was last written (the file's time), if there is one:
/// a synced rename made later on the person's desktop replaces it.
pub fn stored_at(data_dir: &Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(data_dir.join(LABEL_FILE)).ok()?.modified().ok()
}

/// Keep `label` as this data dir's name (written whole, then moved in).
pub fn store(data_dir: &Path, label: &str) -> std::io::Result<()> {
    let tmp = data_dir.join(format!("{LABEL_FILE}.tmp"));
    std::fs::write(&tmp, format!("{}\n", fit(label)))?;
    std::fs::rename(&tmp, data_dir.join(LABEL_FILE))
}

/// One line, single spaces, no control characters, at most 48 characters.
pub(crate) fn fit(label: &str) -> String {
    let clean: String = label.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    clean.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_CHARS).collect::<String>().trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fits_ligus_limits() {
        assert_eq!(fit(&"A".repeat(80)).chars().count(), 48);
        assert_eq!(fit("a\tb\n  c "), "a b c");
    }

    #[test]
    fn stored_name_survives_and_wins() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(load(tmp.path()), None);
        store(tmp.path(), "lt on Michael’s MacBook Air").unwrap();
        assert_eq!(load(tmp.path()).as_deref(), Some("lt on Michael’s MacBook Air"));
        store(tmp.path(), "Work laptop").unwrap();
        assert_eq!(load(tmp.path()).as_deref(), Some("Work laptop"));
        assert!(!tmp.path().join(format!("{LABEL_FILE}.tmp")).exists());
    }

    #[test]
    fn auto_names_are_told_apart_from_renames() {
        assert!(is_auto("lt on Michaels-Air-3"));
        assert!(!is_auto("Work laptop"));
    }

    #[test]
    fn chooses_a_generic_name() {
        let l = choose();
        assert!(["lt on Mac", "lt on Windows PC", "lt on Linux box", "lt on Computer"].contains(&l.as_str()), "{l}");
        assert!(is_auto(&l));
    }
}
