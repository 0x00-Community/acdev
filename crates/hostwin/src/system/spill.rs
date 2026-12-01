use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use acde::runtime::Outgoing;

static NEXT: AtomicU64 = AtomicU64::new(1);

pub(crate) struct Spill {
    base: PathBuf,
    last: Mutex<Option<PathBuf>>,
}

pub(crate) fn locations(files: &[Outgoing]) -> Vec<PathBuf> {
    static CLIPBOARD: OnceLock<Spill> = OnceLock::new();
    CLIPBOARD.get_or_init(|| Spill::new(std::env::temp_dir().join("acde-clipboard"))).locations(files)
}

impl Spill {
    pub fn new(base: PathBuf) -> Self {
        Self { base, last: Mutex::new(None) }
    }

    pub fn locations(&self, files: &[Outgoing]) -> Vec<PathBuf> {
        let mut spilled: Option<PathBuf> = None;
        let mut found = Vec::with_capacity(files.len());
        for file in files {
            if let Some(location) = file.location() {
                found.push(location);
                continue;
            }
            let dir = spilled.get_or_insert_with(|| self.base.join(format!("{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))));
            let target = dir.join(file.name());
            match std::fs::create_dir_all(&*dir).and_then(|()| file.write_to(&target)) {
                Ok(()) => {
                    #[cfg(target_os = "macos")]
                    if file.made_by_page() {
                        crate::system::quarantine::mark(&target);
                    }
                    found.push(target)
                }
                Err(e) => log::warn!("clipboard: {} is not on the clipboard: {e}", file.name()),
            }
        }
        let previous = std::mem::replace(&mut *self.last.lock().unwrap_or_else(|e| e.into_inner()), spilled);
        if let Some(previous) = previous {
            _ = std::fs::remove_dir_all(previous);
        }
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn made_files_are_written_once_into_a_fresh_folder_and_the_last_one_is_cleared() {
        let base = std::env::temp_dir().join(format!("acde-spill-test-{}", std::process::id()));
        _ = std::fs::remove_dir_all(&base);
        let spill = Spill::new(base.clone());
        let first = spill.locations(&[Outgoing::bytes("a.txt", b"one".to_vec()), Outgoing::bytes("a.txt", b"two".to_vec())]);
        assert_eq!(first.len(), 1, "a second file of the same name is not written over the first");
        assert_eq!(std::fs::read(&first[0]).unwrap(), b"one");
        #[cfg(target_os = "macos")]
        assert!(crate::system::quarantine::quarantined(&first[0]).is_some());
        let second = spill.locations(&[Outgoing::bytes("b.txt", b"three".to_vec())]);
        assert_eq!(std::fs::read(&second[0]).unwrap(), b"three");
        assert!(!first[0].exists());
        assert!(spill.locations(&[]).is_empty());
        assert!(!second[0].exists());
        _ = std::fs::remove_dir_all(&base);
    }
}
