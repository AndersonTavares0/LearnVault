//! Files whose content a probe already rejected, so the next check does not probe them again.
//!
//! Kept in memory only: a restart or an explicit manual rescan tries every file once more.

use std::{
    collections::HashMap,
    io,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use learnvault_core::UnprobedMedia;

/// shortcut: past this many entries new failures are simply probed again; raise it if a
/// library really holds that many broken files.
const CAPACITY: usize = 10_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Probe {
    Duration,
    PageCount,
}

/// Library, media and probe; the value is the size and modification time that failed.
type Failures = HashMap<(String, String, Probe), (i64, i64)>;

#[derive(Clone, Debug, Default)]
pub(crate) struct FailedProbes(Arc<Mutex<Failures>>);

impl FailedProbes {
    /// Runs `probe` unless it already rejected this very file.
    ///
    /// `Ok(None)` says the content was examined and rejected, which is remembered. `Err` says
    /// nothing about the content (missing tool, timeout, I/O error), so it is tried again.
    pub(crate) fn run<T>(
        &self,
        library_id: &str,
        item: &UnprobedMedia,
        probe: Probe,
        run: impl FnOnce() -> io::Result<Option<T>>,
    ) -> Option<T> {
        let key = (library_id.to_owned(), item.media_id.clone(), probe);
        let file = (item.size, item.mtime);
        if self.lock().get(&key) == Some(&file) {
            return None;
        }
        let result = run();
        match &result {
            Ok(None) => {
                let mut failures = self.lock();
                if failures.len() < CAPACITY || failures.contains_key(&key) {
                    failures.insert(key, file);
                }
            }
            _ => {
                self.lock().remove(&key);
            }
        }
        result.ok().flatten()
    }

    /// Drops the entries whose library and media `keep` rejects.
    pub(crate) fn retain(&self, keep: impl Fn(&str, &str) -> bool) {
        self.lock()
            .retain(|(library_id, media_id, _), _| keep(library_id, media_id));
    }

    pub(crate) fn clear(&self) {
        self.lock().clear();
    }

    fn lock(&self) -> MutexGuard<'_, Failures> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use std::io;

    use learnvault_core::{MediaKind, UnprobedMedia};

    use super::{FailedProbes, Probe};

    fn item(size: i64, mtime: i64) -> UnprobedMedia {
        UnprobedMedia {
            media_id: "media".to_owned(),
            relative_path: "lesson.mp4".to_owned(),
            kind: MediaKind::Media,
            size,
            mtime,
            needs_duration: true,
            needs_page_count: false,
            needs_hash: false,
        }
    }

    /// Whether the probe ran, when it would answer `result`.
    fn ran(failures: &FailedProbes, item: &UnprobedMedia, result: io::Result<Option<u8>>) -> bool {
        let mut ran = false;
        failures.run("library", item, Probe::Duration, || {
            ran = true;
            result
        });
        ran
    }

    #[test]
    fn only_an_unchanged_rejected_file_is_skipped() {
        let failures = FailedProbes::default();
        assert!(ran(&failures, &item(1, 1), Ok(None)));
        assert!(!ran(&failures, &item(1, 1), Ok(None)));
        assert!(ran(&failures, &item(2, 1), Ok(None)), "size changed");
        assert!(ran(&failures, &item(2, 2), Ok(None)), "mtime changed");
    }

    #[test]
    fn a_transient_error_is_tried_again() {
        let failures = FailedProbes::default();
        let timed_out = || Err(io::Error::from(io::ErrorKind::TimedOut));
        assert!(ran(&failures, &item(1, 1), timed_out()));
        assert!(ran(&failures, &item(1, 1), timed_out()));
    }

    #[test]
    fn a_successful_probe_forgets_the_old_failure() {
        let failures = FailedProbes::default();
        assert!(ran(&failures, &item(1, 1), Ok(None)));
        assert!(!ran(&failures, &item(1, 1), Ok(None)));
        assert!(ran(&failures, &item(2, 1), Ok(Some(5))));
        assert!(
            ran(&failures, &item(1, 1), Ok(None)),
            "old metadata is tried again"
        );
    }

    #[test]
    fn clearing_or_dropping_media_tries_the_file_again() {
        let failures = FailedProbes::default();
        ran(&failures, &item(1, 1), Ok(None));
        failures.retain(|library, media| library == "library" && media == "media");
        assert!(!ran(&failures, &item(1, 1), Ok(None)));
        failures.retain(|_, _| false);
        assert!(ran(&failures, &item(1, 1), Ok(None)));
        failures.clear();
        assert!(ran(&failures, &item(1, 1), Ok(None)));
    }
}
