//! Daily backup of the database, kept next to it.
//!
//! The newest copy says when the next one is due and, through the digest in its name, whether
//! anything a person made has changed since, so no state is stored anywhere else.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Serialize;

use crate::{AppState, catalog::private_no_store, study::user_or_response};

/// Copies kept; older ones are deleted.
const KEEP: usize = 7;
const DAY_SECS: u64 = 24 * 60 * 60;
/// Lets the first index of a cold start finish before reading the database.
const FIRST_CHECK: Duration = Duration::from_secs(5 * 60);
const CHECK_INTERVAL: Duration = Duration::from_secs(60 * 60);
const PREFIX: &str = "learnvault-auto-";
const SUFFIX: &str = ".sqlite";

/// Stable code of the last failure, for the administrator; it never carries a path.
#[derive(Clone, Debug, Default)]
pub(crate) struct AutoBackup {
    last_error: Arc<Mutex<Option<&'static str>>>,
}

/// One automatic copy, read from its file name: `learnvault-auto-<unix seconds>-<digest>.sqlite`.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Copy {
    created_at: u64,
    digest: String,
    path: PathBuf,
}

/// Automatic copies in `directory`, oldest first. Any other file is not ours and is ignored.
fn copies(directory: &Path) -> Vec<Copy> {
    let mut found: Vec<Copy> = fs::read_dir(directory)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let (created_at, digest) = name
                .strip_prefix(PREFIX)?
                .strip_suffix(SUFFIX)?
                .split_once('-')?;
            Some(Copy {
                created_at: created_at.parse().ok()?,
                digest: digest.to_owned(),
                path: entry.path(),
            })
        })
        .collect();
    found.sort();
    found
}

/// Makes the copy when one is due. `course_roots` are read-only: a folder inside one is refused.
fn run(
    database: &Path,
    directory: &Path,
    course_roots: &[PathBuf],
    now: u64,
) -> Result<(), &'static str> {
    const FAILED: &str = "backup_failed";
    let newest = copies(directory)
        .into_iter()
        .rev()
        .find(|copy| copy.created_at <= now);
    // A copy dated in the future (the clock went back) does not hold the next one.
    if newest
        .as_ref()
        .is_some_and(|copy| now - copy.created_at < DAY_SECS)
    {
        return Ok(());
    }
    // Checked before the folder is created, on its closest existing parent.
    let existing = directory
        .ancestors()
        .find_map(|path| {
            let path = if path.as_os_str().is_empty() {
                Path::new(".")
            } else {
                path
            };
            path.canonicalize().ok()
        })
        .ok_or(FAILED)?;
    if course_roots.iter().any(|root| existing.starts_with(root)) {
        return Err("backup_inside_courses");
    }
    let source = learnvault_core::Database::open(database).map_err(|_| FAILED)?;
    let digest = source.study_digest().map_err(|_| FAILED)?;
    if newest.is_some_and(|copy| copy.digest == digest) {
        return Ok(());
    }
    let target = directory.join(format!("{PREFIX}{now}-{digest}{SUFFIX}"));
    source.backup_to(&target).map_err(|_| FAILED)?;
    // Future-dated copies are pruned first; the newest valid copies are kept.
    let mut kept = copies(directory);
    kept.sort_by_key(|copy| (copy.created_at <= now, copy.created_at, copy.path.clone()));
    for old in &kept[..kept.len().saturating_sub(KEEP)] {
        let _ = fs::remove_file(&old.path);
    }
    Ok(())
}

impl AppState {
    /// Starts the daily backup, unless the configuration turned it off.
    pub(crate) fn start_auto_backup(&self) {
        if self.config.auto_backup.is_none() {
            return;
        }
        let state = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(FIRST_CHECK).await;
            loop {
                state.auto_backup_check(unix_now()).await;
                tokio::time::sleep(CHECK_INTERVAL).await;
            }
        });
    }

    /// One check. A busy server or a restore in progress leaves it for the next hour.
    async fn auto_backup_check(&self, now: u64) {
        let Some(directory) = self.config.auto_backup.clone() else {
            return;
        };
        let Ok(restore_guard) = self.restore_lock.clone().try_read_owned() else {
            return;
        };
        let Some(blocking_task) = self.try_acquire_blocking_task() else {
            return;
        };
        let database = self.config.database_path.clone();
        let roots: Vec<PathBuf> = self
            .courses_snapshot()
            .iter()
            .map(|course| course.root.as_path().to_path_buf())
            .chain(self.config.library_root.clone())
            .collect();
        let result = tokio::task::spawn_blocking(move || {
            let _guards = (restore_guard, blocking_task);
            run(&database, &directory, &roots, now)
        })
        .await
        .unwrap_or(Err("backup_failed"));
        if let Err(code) = result {
            eprintln!("learnvault: automatic backup failed: {code}");
        }
        if let Ok(mut last_error) = self.auto_backup.last_error.lock() {
            *last_error = result.err();
        }
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

#[derive(Serialize)]
struct StatusResponse {
    enabled: bool,
    keep: usize,
    copies: usize,
    last_backup_at: Option<u64>,
    last_backup_name: Option<String>,
    last_error: Option<&'static str>,
}

/// `GET /api/admin/backup/automatic`: the state of the daily backup (administrator only).
pub(crate) async fn status(State(state): State<AppState>, headers: HeaderMap) -> Response {
    match user_or_response(&state, &headers).await {
        Ok(user) if user.is_admin => {}
        Ok(_) => return (StatusCode::FORBIDDEN, "admin required").into_response(),
        Err(failure) => return failure.into_response(),
    }
    let directory = state.config.auto_backup.clone();
    let enabled = directory.is_some();
    let found = tokio::task::spawn_blocking(move || directory.map(|path| copies(&path)))
        .await
        .ok()
        .flatten()
        .unwrap_or_default();
    let newest = found.last();
    private_no_store(
        Json(StatusResponse {
            enabled,
            keep: KEEP,
            copies: found.len(),
            last_backup_at: newest.map(|copy| copy.created_at),
            last_backup_name: newest
                .and_then(|copy| copy.path.file_name())
                .map(|name| name.to_string_lossy().into_owned()),
            last_error: state
                .auto_backup
                .last_error
                .lock()
                .ok()
                .and_then(|error| *error),
        })
        .into_response(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use learnvault_core::Database;

    const START: u64 = 1_800_000_000;

    fn write_note(database: &Path, id: u64) {
        let database = Database::open(database).unwrap();
        database
            .connection()
            .execute(
                "INSERT INTO course_metadata (course_id, description, updated_at) VALUES (?1, 'texto', 1)",
                [format!("curso-{id}")],
            )
            .unwrap();
    }

    #[test]
    fn copies_once_a_day_only_after_a_change_and_keeps_seven() {
        let dir = tempfile::tempdir().unwrap();
        let database = dir.path().join("learnvault.sqlite");
        let backups = dir.path().join("backups");
        write_note(&database, 0);
        let check = |now| run(&database, &backups, &[], now).unwrap();

        check(START);
        assert_eq!(copies(&backups).len(), 1);
        write_note(&database, 1);
        check(START + DAY_SECS - 1);
        assert_eq!(copies(&backups).len(), 1, "not due yet");
        check(START + DAY_SECS);
        assert_eq!(copies(&backups).len(), 2);
        check(START + 5 * DAY_SECS);
        assert_eq!(copies(&backups).len(), 2, "nothing changed");

        let manual = backups.join("backup-20261230_120000.sqlite");
        fs::write(&manual, b"manual").unwrap();
        for day in 6..16 {
            write_note(&database, day);
            check(START + day * DAY_SECS);
        }
        let kept = copies(&backups);
        assert_eq!(kept.len(), KEEP);
        assert_eq!(kept.last().unwrap().created_at, START + 15 * DAY_SECS);
        assert!(manual.is_file(), "files of other tools are not ours");
    }

    #[test]
    fn a_clock_rollback_does_not_trigger_hourly_copies_or_evict_the_valid_one() {
        let dir = tempfile::tempdir().unwrap();
        let database = dir.path().join("learnvault.sqlite");
        let backups = dir.path().join("backups");
        write_note(&database, 0);
        run(&database, &backups, &[], START).unwrap();
        assert_eq!(copies(&backups).len(), 1);

        // The clock goes back one day: the existing copy is now dated in the future.
        let rolled_back = START - DAY_SECS;
        write_note(&database, 1);
        run(&database, &backups, &[], rolled_back).unwrap();
        assert_eq!(copies(&backups).len(), 2, "a valid copy is still written");
        write_note(&database, 2);
        run(&database, &backups, &[], rolled_back + 60).unwrap();
        assert_eq!(
            copies(&backups).len(),
            2,
            "the future-dated copy must not make the check run hourly"
        );

        // More copies than the limit: future-dated ones are pruned before the valid new copy.
        let valid_at = START + DAY_SECS;
        for step in 1..=8 {
            let name = format!(
                "{PREFIX}{}-{:016x}{SUFFIX}",
                valid_at + step * DAY_SECS,
                step as u128
            );
            fs::write(backups.join(name), b"future").unwrap();
        }
        write_note(&database, 3);
        run(&database, &backups, &[], valid_at).unwrap();
        let kept = copies(&backups);
        assert_eq!(kept.len(), KEEP);
        assert!(
            kept.iter().any(|copy| copy.created_at == valid_at),
            "the newest valid copy must survive pruning: {kept:?}"
        );
    }

    #[test]
    fn a_copy_restores_the_data_it_was_made_from() {
        let dir = tempfile::tempdir().unwrap();
        let database = dir.path().join("learnvault.sqlite");
        let backups = dir.path().join("backups");
        write_note(&database, 1);
        run(&database, &backups, &[], START).unwrap();
        let digest = Database::open(&database).unwrap().study_digest().unwrap();
        write_note(&database, 2);

        Database::restore_from(&copies(&backups)[0].path, &database).unwrap();
        assert_eq!(
            Database::open(&database).unwrap().study_digest().unwrap(),
            digest
        );
    }

    #[test]
    fn a_folder_inside_a_course_is_refused_and_not_created() {
        let dir = tempfile::tempdir().unwrap();
        let database = dir.path().join("learnvault.sqlite");
        write_note(&database, 1);
        let course = dir.path().join("Curso");
        fs::create_dir(&course).unwrap();
        let inside = course.join("copias/diarias");

        let result = run(&database, &inside, &[course.canonicalize().unwrap()], START);
        assert_eq!(result, Err("backup_inside_courses"));
        assert!(fs::read_dir(&course).unwrap().next().is_none());
    }
}
