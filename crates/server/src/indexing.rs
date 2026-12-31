//! Automatic, incremental indexing of the registered libraries.
//!
//! The work runs off the request path, with a single job at a time: file-system events
//! (debounced) trigger a run, and a periodic interval reconciles the catalog even when the
//! system does not deliver events — the case of network mounts, where the watcher only
//! degrades latency and never correctness.
//!
//! Each course is scanned without holding the database and applied in a transaction of its own; between
//! courses the database is released and the heavy-work reservation is returned, so that an
//! ordinary request never waits for the whole library. The write uses the same
//! rescan policy as the domain, so a missing file is only marked as unavailable and no
//! history is erased.
//!
//! The status is kept in memory, not in the database: it is an ephemeral observation of the current run, and
//! the persistent history remains the domain's `scan` table.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};

use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use learnvault_core::{CourseRoot, KeyMode, RescanSummary, ScanOutcome};
use notify::{
    Event, EventKind, RecursiveMode, Watcher,
    event::{AccessKind, AccessMode},
};
use serde::Serialize;
use tokio::sync::{Mutex, Notify};

use crate::{
    AppState, StateError,
    auth::same_origin,
    catalog::{
        authenticated_user, credentials_required, csrf_failed, private_no_store,
        scan_registered_course, service_unavailable, status_private_no_store,
    },
    courses::RegisteredCourse,
    failed_probes::{FailedProbes, Probe},
};

/// Interval of the periodic reconciliation, including when the watcher is active.
const RECONCILE_INTERVAL: Duration = Duration::from_secs(300);

/// Quiet window that groups a burst of events into a single scan.
const DEBOUNCE: Duration = Duration::from_millis(1_500);

/// State of the indexing job.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum IndexingStatus {
    /// No job has run since the process started.
    #[default]
    Idle,
    /// The job is running.
    Running,
    /// The job finished walking the courses.
    Done,
    /// The job was interrupted by a cancellation request.
    Cancelled,
    /// The job finished with an error in at least one course.
    Error,
}

/// Count of files classified by the last run.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) struct IndexingProgress {
    /// Files seen in the completed scans.
    pub files_seen: u64,
    /// New files inserted into the catalog.
    pub added: u64,
    /// Files whose content or metadata changed.
    pub changed: u64,
    /// Files marked as missing.
    pub removed: u64,
    /// Files that changed path while keeping their identity.
    pub moved: u64,
    /// Media rows whose duration or page count was probed and persisted.
    pub probed: u64,
}

/// Immutable snapshot of the job, as the API exposes it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct IndexingSnapshot {
    pub status: IndexingStatus,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    /// End of the last run that left the catalog different. A run that finds nothing keeps it,
    /// so a reader that missed the run in between still learns about the change.
    pub changed_at: Option<i64>,
    /// Server time of this answer, to age `changed_at` without trusting the reader's clock.
    pub checked_at: i64,
    pub progress: IndexingProgress,
    pub courses_total: usize,
    pub courses_completed: usize,
    /// Stable code of the last error; it never contains a path nor a system message.
    pub last_error: Option<&'static str>,
    /// Manual rescans cannot be cancelled; automatic runs can.
    pub cancelable: bool,
}

/// Shared state of the indexing job.
#[derive(Clone, Debug, Default)]
pub(crate) struct Indexer {
    inner: Arc<IndexerState>,
}

#[derive(Debug, Default)]
struct IndexerState {
    snapshot: Mutex<IndexingSnapshot>,
    /// Course count, error and unavailable course identities of the previous run: a course that
    /// comes back or goes away changes the catalog without changing a file.
    previous: Mutex<(usize, Option<&'static str>, Vec<String>)>,
    cancel: AtomicBool,
    wake: Arc<Notify>,
    failed: FailedProbes,
}

impl Indexer {
    /// Starts the indexing loop in the background.
    pub(crate) fn start(&self, app: AppState) {
        let indexer = self.clone();
        tokio::spawn(async move { indexer.run(app).await });
    }

    /// Current snapshot of the job.
    pub(crate) async fn snapshot(&self) -> IndexingSnapshot {
        IndexingSnapshot {
            checked_at: unix_now(),
            ..self.inner.snapshot.lock().await.clone()
        }
    }

    /// Closes a run: `finished_at`, and `changed_at` when the catalog is no longer the same.
    /// `unavailable` is `None` for an aborted manual run whose fingerprint is incomplete.
    async fn finish(&self, snapshot: &mut IndexingSnapshot, unavailable: Option<Vec<String>>) {
        let now = unix_now();
        snapshot.finished_at = Some(now);
        let progress = &snapshot.progress;
        let changed_files =
            progress.added + progress.changed + progress.removed + progress.moved + progress.probed
                > 0;
        let mut previous = self.inner.previous.lock().await;
        if let Some(mut unavailable) = unavailable {
            unavailable.sort();
            let state = (snapshot.courses_total, snapshot.last_error, unavailable);
            if changed_files || *previous != state {
                snapshot.changed_at = Some(now);
            }
            *previous = state;
        } else if changed_files {
            snapshot.changed_at = Some(now);
        }
    }

    pub(crate) async fn start_manual(&self, courses_total: usize) {
        let mut snapshot = self.inner.snapshot.lock().await;
        *snapshot = IndexingSnapshot {
            status: IndexingStatus::Running,
            started_at: Some(unix_now()),
            courses_total,
            cancelable: false,
            changed_at: snapshot.changed_at,
            ..IndexingSnapshot::default()
        };
        self.inner.cancel.store(false, Ordering::SeqCst);
        // An explicit rescan tries every file again.
        self.inner.failed.clear();
    }

    pub(crate) async fn publish_manual(
        &self,
        progress: IndexingProgress,
        completed: usize,
        error: Option<&'static str>,
    ) {
        let mut snapshot = self.inner.snapshot.lock().await;
        if snapshot.status == IndexingStatus::Running && !snapshot.cancelable {
            snapshot.progress = progress;
            snapshot.courses_completed = completed;
            snapshot.last_error = error;
        }
    }

    /// Records media metadata retained by a committed probe batch without waiting for the course.
    pub(crate) async fn note_probed(&self, count: u64) {
        if count == 0 {
            return;
        }
        let mut snapshot = self.inner.snapshot.lock().await;
        if snapshot.status == IndexingStatus::Running {
            snapshot.progress.probed = snapshot.progress.probed.saturating_add(count);
        }
    }

    pub(crate) async fn finish_manual(
        &self,
        error: Option<&'static str>,
        unavailable: Option<Vec<String>>,
    ) {
        let mut snapshot = self.inner.snapshot.lock().await;
        if snapshot.status == IndexingStatus::Running && !snapshot.cancelable {
            let error = snapshot.last_error.or(error);
            snapshot.status = if error.is_some() {
                IndexingStatus::Error
            } else {
                IndexingStatus::Done
            };
            snapshot.last_error = error;
            self.finish(&mut snapshot, unavailable).await;
        }
    }

    /// Schedules another run, after the usual quiet window.
    pub(crate) fn wake(&self) {
        self.inner.wake.notify_one();
    }

    /// Requests cancellation of the running job; returns `false` when there is no active job.
    pub(crate) async fn cancel(&self) -> bool {
        // The flag is written under the same lock as the completion: either the job is still
        // running and will see the request, or it has already finished and the request is refused. A
        // flag is never left on for the next run.
        let snapshot = self.inner.snapshot.lock().await;
        if snapshot.status != IndexingStatus::Running || !snapshot.cancelable {
            return false;
        }
        self.inner.cancel.store(true, Ordering::SeqCst);
        true
    }

    /// Puts the status an automatic run has; the test holds `rescan_lock` in its place.
    #[cfg(test)]
    pub(crate) async fn fake_automatic_run(&self) {
        *self.inner.snapshot.lock().await = IndexingSnapshot {
            status: IndexingStatus::Running,
            cancelable: true,
            ..IndexingSnapshot::default()
        };
    }

    #[cfg(test)]
    pub(crate) fn cancel_requested(&self) -> bool {
        self.inner.cancel.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) async fn woken(&self) {
        self.inner.wake.notified().await;
    }

    /// Single loop: periodic reconciliation and debounced events share the same job.
    async fn run(self, app: AppState) {
        let mut watch = self.watch(&app);
        let mut timer = tokio::time::interval(RECONCILE_INTERVAL);
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = self.inner.wake.notified() => tokio::time::sleep(DEBOUNCE).await,
                _ = timer.tick() => {}
            }
            app.restore_returned_courses().await;
            if let Some(watch) = watch.as_mut() {
                watch.sync(&app.courses_snapshot());
            }
            self.execute(&app).await;
        }
    }

    /// A watcher that cannot be created (inotify limit, unsupported system)
    /// simply leaves the periodic reconciliation as the only trigger.
    fn watch(&self, app: &AppState) -> Option<CourseWatch> {
        let wake = self.inner.wake.clone();
        let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            if event.as_ref().is_ok_and(wakes_indexer) {
                wake.notify_one();
            }
        })
        .ok()?;
        let mut watch = CourseWatch {
            watcher,
            roots: Vec::new(),
        };
        watch.sync(&app.courses_snapshot());
        Some(watch)
    }

    /// Runs a full scan. A manual rescan in progress postpones this run.
    async fn execute(&self, app: &AppState) {
        // The same lock as the manual rescan guarantees a single catalog writer at a time.
        // A manual rescan in progress only postpones this run: giving up here would discard
        // the event that woke the job and delay the update until the periodic reconciliation.
        // The rescan lock is taken under the snapshot lock, so a request that finds it busy
        // never sees this run before it is announced as cancelable.
        let (_rescan_lock, courses) = loop {
            {
                let mut snapshot = self.inner.snapshot.lock().await;
                if let Ok(guard) = app.rescan_lock.clone().try_lock_owned() {
                    let courses = app.courses_snapshot();
                    *snapshot = IndexingSnapshot {
                        status: IndexingStatus::Running,
                        started_at: Some(unix_now()),
                        courses_total: courses.len(),
                        cancelable: true,
                        changed_at: snapshot.changed_at,
                        ..IndexingSnapshot::default()
                    };
                    break (guard, courses);
                }
            }
            tokio::time::sleep(DEBOUNCE).await;
        };
        self.inner
            .failed
            .retain(|library, _| courses.iter().any(|course| course.id == library));

        let mut progress = IndexingProgress::default();
        let mut completed = 0usize;
        let mut error: Option<&'static str> = None;
        let mut unavailable: Vec<String> = Vec::new();
        let mut pending = Vec::new();

        // Every course becomes playable first. Covers and durations start FFmpeg processes, so
        // they wait for a second pass instead of holding back the courses that follow.
        for course in &courses {
            if self.inner.cancel.load(Ordering::SeqCst) {
                break;
            }
            let Some((root, outcome)) = scan_course(app, course.root.as_path()).await else {
                error = Some("course_unavailable");
                unavailable.push(course.id.clone());
                continue;
            };
            progress.files_seen += outcome.files.len() as u64;
            match apply_course(app, &course.id, outcome, &course.root, root).await {
                Some((summary, root)) => {
                    progress.added += summary.inserted as u64;
                    progress.changed += summary.changed as u64;
                    progress.removed += summary.marked_missing as u64;
                    progress.moved += summary.moved as u64;
                    if !summary.complete {
                        error = Some("course_unavailable");
                        unavailable.push(course.id.clone());
                    }
                    match root {
                        Some(root) => pending.push((&course.id, root)),
                        None => completed += 1,
                    }
                }
                None => {
                    error = Some("indexing_failed");
                    unavailable.push(course.id.clone());
                }
            }
            self.publish(progress.clone(), completed).await;
        }

        for (course_id, root) in pending {
            if self.inner.cancel.load(Ordering::SeqCst) {
                break;
            }
            progress.probed += enrich_course(app, course_id, &root).await;
            // A request that arrived between batches left this course unfinished.
            if self.inner.cancel.load(Ordering::SeqCst) {
                break;
            }
            completed += 1;
            self.publish(progress.clone(), completed).await;
        }

        // The completion and the cancellation contend for the same snapshot lock: a cancellation
        // request accepted while the status is `running` is never lost, and the flag
        // is never left over for the next run.
        let mut snapshot = self.inner.snapshot.lock().await;
        let cancel_requested = self.inner.cancel.swap(false, Ordering::SeqCst);
        let cancelled = cancel_requested && completed < courses.len();
        snapshot.status = if cancelled {
            IndexingStatus::Cancelled
        } else if error.is_some() {
            IndexingStatus::Error
        } else {
            IndexingStatus::Done
        };
        snapshot.last_error = if cancelled { None } else { error };
        snapshot.cancelable = false;
        self.finish(&mut snapshot, Some(unavailable)).await;
    }

    /// Publishes progress without overwriting an already-finalized status.
    async fn publish(&self, progress: IndexingProgress, completed: usize) {
        let mut snapshot = self.inner.snapshot.lock().await;
        if snapshot.status == IndexingStatus::Running {
            snapshot.progress = progress;
            snapshot.courses_completed = completed;
        }
    }
}

fn wakes_indexer(event: &Event) -> bool {
    // The indexer opens media itself. A completed write still belongs with file changes.
    event.need_rescan()
        || !event.kind.is_access()
        || matches!(
            event.kind,
            EventKind::Access(AccessKind::Close(AccessMode::Write))
        )
}

/// Roots watched by the file system.
struct CourseWatch {
    watcher: notify::RecommendedWatcher,
    roots: Vec<PathBuf>,
}

impl CourseWatch {
    /// Resubscribes the watcher only when the course registry has changed.
    ///
    /// A root the system refuses (for example a network mount without support for
    /// events) is still covered by the periodic reconciliation.
    fn sync(&mut self, courses: &[RegisteredCourse]) {
        let roots: Vec<PathBuf> = courses
            .iter()
            .map(|course| course.root.as_path().to_path_buf())
            .collect();
        if roots == self.roots {
            return;
        }
        for root in &self.roots {
            if !roots.contains(root) {
                let _ = self.watcher.unwatch(root);
            }
        }
        for root in &roots {
            if !self.roots.contains(root) {
                let _ = self.watcher.watch(root, RecursiveMode::Recursive);
            }
        }
        self.roots = roots;
    }
}

/// Scans a course off the Tokio threads, without holding the database.
async fn scan_course(
    app: &AppState,
    course_path: &Path,
) -> Option<(Option<CourseRoot>, ScanOutcome)> {
    let permit = app.try_acquire_blocking_task()?;
    let course_path = course_path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let (root, outcome) = scan_registered_course(&course_path)?;
        Some((root, outcome.ok()?))
    })
    .await
    .ok()
    .flatten()
}

/// Applies a course in a transaction of its own, releasing the database between courses.
async fn apply_course(
    app: &AppState,
    library_id: &str,
    outcome: ScanOutcome,
    registered_root: &CourseRoot,
    root: Option<CourseRoot>,
) -> Option<(RescanSummary, Option<CourseRoot>)> {
    let database = app.database.clone().lock_owned().await;
    let permit = app.try_acquire_blocking_task()?;
    let library_id_owned = library_id.to_owned();
    let registered_root = registered_root.clone();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let mut database = database;
        // The mode comes from the host, the same one the scan's scanner uses.
        let summary = learnvault_core::apply_incremental_scan(
            &mut database,
            &library_id_owned,
            &outcome,
            KeyMode::for_host(),
            root.as_ref().unwrap_or(&registered_root).as_path(),
        )
        .ok()?;
        Some((summary, root))
    })
    .await
    .ok()
    .flatten()
}

/// Fills in what a course can be used without: a detected cover, durations, page counts and
/// hashes. Returns how many media rows were updated.
pub(crate) async fn enrich_course(app: &AppState, library_id: &str, root: &CourseRoot) -> u64 {
    if let Some(permit) = app.try_acquire_blocking_task() {
        let covers_dir = crate::covers::covers_dir(&app.config.database_path);
        let library_id = library_id.to_owned();
        let root = root.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            crate::covers::auto_detect_course_cover(&covers_dir, &library_id, root.as_path())
        })
        .await;
    }
    probe_course_media(app, library_id, root.as_path()).await
}

/// Probes missing media durations (`ffprobe`) and PDF page counts outside the database lock.
///
/// Rows are read in bounded pages and each finished page is persisted in its own transaction, so
/// an interrupted or failed probe keeps the batches already committed and the next run continues
/// from the remaining rows.
async fn probe_course_media(app: &AppState, library_id: &str, course_root: &Path) -> u64 {
    let mut total = 0u64;
    let mut cursor: Option<String> = None;
    let mut unprobed = HashSet::new();
    loop {
        if app.indexer.inner.cancel.load(Ordering::SeqCst) {
            return total;
        }
        let batch = {
            let database = app.database.clone().lock_owned().await;
            let Some(permit) = app.try_acquire_blocking_task() else {
                return total;
            };
            let library_id = library_id.to_owned();
            let after = cursor.clone();
            match tokio::task::spawn_blocking(move || {
                let _permit = permit;
                learnvault_core::list_unprobed_media(
                    &database,
                    &library_id,
                    after.as_deref(),
                    learnvault_core::PROBE_BATCH_LIMIT,
                )
            })
            .await
            {
                Ok(Ok(batch)) => batch,
                _ => return total,
            }
        };
        let learnvault_core::UnprobedBatch {
            media,
            cursor: next_cursor,
            has_more,
        } = batch;
        unprobed.extend(media.iter().map(|item| item.media_id.clone()));
        if !media.is_empty() {
            let Some(permit) = app.try_acquire_blocking_task() else {
                return total;
            };
            let root = course_root.to_path_buf();
            let indexer = app.indexer.inner.clone();
            let library = library_id.to_owned();
            let updates: Vec<learnvault_core::MediaMetadataUpdate> =
                tokio::task::spawn_blocking(move || {
                    let _permit = permit;
                    probe_media_batch(&root, &library, &indexer.failed, &indexer.cancel, media)
                })
                .await
                .unwrap_or_default();
            if !updates.is_empty() {
                let mut database = app.database.clone().lock_owned().await;
                let Some(permit) = app.try_acquire_blocking_task() else {
                    return total;
                };
                let updated = tokio::task::spawn_blocking(move || {
                    let _permit = permit;
                    learnvault_core::update_media_metadata(&mut database, &updates).unwrap_or(0)
                })
                .await
                .unwrap_or(0);
                total += updated as u64;
                app.indexer.note_probed(updated as u64).await;
            }
        }
        if !has_more {
            break;
        }
        let Some(next_cursor) = next_cursor else {
            break;
        };
        cursor = Some(next_cursor);
    }
    // Every page was read: forget the files of this course that no longer wait for a probe.
    app.indexer
        .inner
        .failed
        .retain(|library, media| library != library_id || unprobed.contains(media));
    total
}

/// Probes one bounded page of media, outside the database lock.
///
/// Each file mostly waits for its own `ffprobe` process, so a few run at once. Half the
/// processors at most, and never more than four, leaves room for playback on small hosts.
/// Cancellation is read before each file: the ones not started stay unprobed, not failed.
fn probe_media_batch(
    root: &Path,
    library_id: &str,
    failed: &FailedProbes,
    cancel: &AtomicBool,
    pending: Vec<learnvault_core::UnprobedMedia>,
) -> Vec<learnvault_core::MediaMetadataUpdate> {
    let workers = std::thread::available_parallelism()
        .map_or(1, |count| count.get() / 2)
        .clamp(1, 4)
        .min(pending.len());
    let next = AtomicUsize::new(0);
    let probe = || {
        std::iter::from_fn(|| pending.get(next.fetch_add(1, Ordering::Relaxed)))
            .take_while(|_| !cancel.load(Ordering::SeqCst))
            .filter_map(|item| probe_media(root, library_id, failed, item))
            .collect::<Vec<_>>()
    };
    std::thread::scope(|scope| {
        let running: Vec<_> = (0..workers).map(|_| scope.spawn(probe)).collect();
        running
            .into_iter()
            .flat_map(|worker| worker.join().unwrap_or_default())
            .collect()
    })
}

fn probe_media(
    root: &Path,
    library_id: &str,
    failed: &FailedProbes,
    item: &learnvault_core::UnprobedMedia,
) -> Option<learnvault_core::MediaMetadataUpdate> {
    let duration_seconds = if item.needs_duration {
        failed.run(library_id, item, Probe::Duration, || {
            crate::transcode::probe_media_duration(root, &item.relative_path)
        })
    } else {
        None
    };
    let page_count = if item.needs_page_count {
        failed.run(library_id, item, Probe::PageCount, || {
            learnvault_core::try_probe_pdf_page_count(root, &item.relative_path)
        })
    } else {
        None
    };
    let content_hash = if item.needs_hash {
        learnvault_core::probe_media_hash(root, &item.relative_path)
    } else {
        None
    };
    (duration_seconds.is_some() || page_count.is_some() || content_hash.is_some()).then(|| {
        learnvault_core::MediaMetadataUpdate {
            media_id: item.media_id.clone(),
            duration_seconds,
            page_count,
            content_hash,
            size: item.size,
            mtime: item.mtime,
        }
    })
}

/// `GET /api/indexing` — state of the job for any authenticated session.
pub(crate) async fn status(State(state): State<AppState>, headers: HeaderMap) -> Response {
    match authenticated_user(&state, &headers).await {
        Ok(Some(user)) if !user.must_change_credentials => {
            private_no_store(Json(state.indexer.snapshot().await).into_response())
        }
        Ok(Some(_)) => credentials_required(),
        Err(StateError::Capacity) => service_unavailable(),
        Ok(None) | Err(_) => status_private_no_store(StatusCode::UNAUTHORIZED),
    }
}

#[derive(Serialize)]
struct CancelResponse {
    cancelled: bool,
}

/// `POST /api/indexing/cancel` — interrupts the running job (administrator only).
pub(crate) async fn cancel(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let user = match authenticated_user(&state, &headers).await {
        Ok(Some(user)) => user,
        Err(StateError::Capacity) => return service_unavailable(),
        Ok(None) | Err(_) => return status_private_no_store(StatusCode::UNAUTHORIZED),
    };
    if !same_origin(&headers) {
        return csrf_failed();
    }
    if !user.is_admin {
        return status_private_no_store(StatusCode::FORBIDDEN);
    }
    if user.must_change_credentials {
        return credentials_required();
    }
    if state.indexer.cancel().await {
        private_no_store(Json(CancelResponse { cancelled: true }).into_response())
    } else {
        status_private_no_store(StatusCode::CONFLICT)
    }
}

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::Duration;

    use notify::{
        Event, EventKind,
        event::{AccessKind, AccessMode, CreateKind, Flag, ModifyKind, RemoveKind, RenameMode},
    };
    use tempfile::TempDir;

    use super::{Indexer, IndexingProgress, IndexingSnapshot, IndexingStatus, wakes_indexer};
    use crate::{AppState, Config, courses::RegisteredCourse};

    fn state(root: &TempDir) -> AppState {
        let config = Config {
            listen_addr: "127.0.0.1:0".parse().unwrap(),
            database_path: root.path().join("data").join("learnvault.sqlite"),
            library_root: None,
            web_root: None,
            admin_username: None,
            admin_password: None,
            cookie_secure: false,
            update_check: false,
            auto_backup: None,
            ai: None,
            transcription: None,
        };
        AppState::new(config)
    }

    fn register(state: &AppState, root: &TempDir) {
        fs::create_dir_all(root.path().join("Curso")).unwrap();
        let course_root = learnvault_core::CourseRoot::resolve(&root.path().join("Curso")).unwrap();
        state.courses.write().unwrap().push(RegisteredCourse {
            id: "curso-1".to_owned(),
            title: "Curso".to_owned(),
            root: course_root,
        });
    }

    fn media_count(state: &AppState) -> i64 {
        state
            .database
            .try_lock()
            .unwrap()
            .connection()
            .query_row("SELECT COUNT(*) FROM media", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn filesystem_events_wake_indexing_only_when_needed() {
        for kind in [
            EventKind::Access(AccessKind::Open(AccessMode::Any)),
            EventKind::Access(AccessKind::Read),
            EventKind::Access(AccessKind::Close(AccessMode::Read)),
        ] {
            assert!(!wakes_indexer(&Event::new(kind)), "{kind:?}");
        }

        for kind in [
            EventKind::Create(CreateKind::File),
            EventKind::Modify(ModifyKind::Any),
            EventKind::Modify(ModifyKind::Name(RenameMode::Both)),
            EventKind::Remove(RemoveKind::File),
            EventKind::Access(AccessKind::Close(AccessMode::Write)),
        ] {
            assert!(wakes_indexer(&Event::new(kind)), "{kind:?}");
        }

        assert!(wakes_indexer(
            &Event::new(EventKind::Other).set_flag(Flag::Rescan)
        ));
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn reading_a_lesson_does_not_wake_the_watcher() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        register(&state, &root);
        let lesson = root.path().join("Curso/lesson.pdf");
        fs::write(&lesson, b"synthetic lesson").unwrap();

        let indexer = Indexer::default();
        let _watcher = indexer.watch(&state).expect("inotify watcher starts");

        fs::read(&lesson).unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(500), indexer.inner.wake.notified())
                .await
                .is_err(),
            "opening an unchanged lesson must not request another scan"
        );

        fs::write(&lesson, b"updated synthetic lesson").unwrap();
        tokio::time::timeout(Duration::from_secs(3), indexer.inner.wake.notified())
            .await
            .expect("changing the lesson still requests a scan");
    }

    #[tokio::test]
    async fn an_empty_library_finishes_with_no_progress() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        let indexer = Indexer::default();

        indexer.execute(&state).await;

        let snapshot = indexer.snapshot().await;
        assert_eq!(snapshot.status, IndexingStatus::Done);
        assert_eq!(snapshot.courses_total, 0);
        assert!(snapshot.started_at.is_some() && snapshot.finished_at.is_some());
        assert_eq!(snapshot.progress, IndexingProgress::default());
    }

    #[tokio::test]
    async fn every_course_is_catalogued_before_the_first_one_is_enriched() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        for name in ["A", "B", "C"] {
            let folder = root.path().join(name);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("aula.mp4"), name).unwrap();
            state.courses.write().unwrap().push(RegisteredCourse {
                id: format!("curso-{name}"),
                title: name.to_owned(),
                root: learnvault_core::CourseRoot::resolve(&folder).unwrap(),
            });
        }
        let indexer = Indexer::default();
        let job = tokio::spawn({
            let (state, indexer) = (state.clone(), indexer.clone());
            async move { indexer.execute(&state).await }
        });

        while !job.is_finished() {
            let snapshot = indexer.snapshot().await;
            if snapshot.courses_completed > 0 {
                assert_eq!(snapshot.progress.added, 3, "{snapshot:?}");
            }
            tokio::task::yield_now().await;
        }
        job.await.unwrap();
        assert_eq!(indexer.snapshot().await.courses_completed, 3);
    }

    #[tokio::test]
    async fn a_rejected_file_is_probed_again_only_after_a_change_or_a_manual_rescan() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        register(&state, &root);
        // A PDF, so the probe needs no external tool.
        let broken = b"%PDF-1.4 no page tree here";
        let fixed = b"%PDF-1.4 /Type /Pages /Count 3";
        assert!(broken.len() < fixed.len());
        let lesson = root.path().join("Curso/lesson.pdf");
        let mtime = std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        // Same size and mtime as the catalog row, whatever the content.
        let write = |content: &[u8]| {
            let mut bytes = content.to_vec();
            bytes.resize(64, b' ');
            fs::write(&lesson, bytes).unwrap();
            let file = fs::File::options().write(true).open(&lesson).unwrap();
            file.set_modified(mtime).unwrap();
        };
        let pages = || -> Option<i64> {
            state
                .database
                .try_lock()
                .unwrap()
                .connection()
                .query_row("SELECT page_count FROM media", [], |row| row.get(0))
                .unwrap()
        };

        write(broken);
        state.indexer.execute(&state).await;
        write(fixed);
        state.indexer.execute(&state).await;
        assert_eq!(pages(), None, "an unchanged failure is not read again");

        state.indexer.start_manual(1).await;
        let course = state.courses_snapshot().remove(0);
        super::enrich_course(&state, &course.id, &course.root).await;
        assert_eq!(pages(), Some(3), "a manual rescan reads it again");
    }

    #[test]
    fn a_probe_batch_covers_every_file_once() {
        let root = tempfile::tempdir().unwrap();
        let pending: Vec<_> = (0..23)
            .map(|index| {
                let relative_path = format!("{index}.pdf");
                fs::write(root.path().join(&relative_path), format!("file {index}")).unwrap();
                learnvault_core::UnprobedMedia {
                    media_id: format!("{index:02}"),
                    relative_path,
                    kind: learnvault_core::MediaKind::Material,
                    needs_duration: false,
                    needs_page_count: false,
                    needs_hash: true,
                    size: 0,
                    mtime: 0,
                }
            })
            .collect();
        let expected: Vec<_> = pending.iter().map(|item| item.media_id.clone()).collect();

        let failed = Default::default();
        let cancel = std::sync::atomic::AtomicBool::new(true);
        let probe =
            |pending| super::probe_media_batch(root.path(), "curso-1", &failed, &cancel, pending);
        assert!(probe(pending.clone()).is_empty(), "cancelled before a file");
        cancel.store(false, super::Ordering::SeqCst);
        let mut probed: Vec<_> = probe(pending)
            .into_iter()
            .map(|update| update.media_id)
            .collect();
        probed.sort();

        assert_eq!(probed, expected);
        assert!(probe(Vec::new()).is_empty());
    }

    #[tokio::test]
    async fn new_changed_and_removed_files_are_counted_across_runs() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        register(&state, &root);
        let indexer = Indexer::default();
        let lesson = root.path().join("Curso/aula.mp4");

        fs::write(&lesson, b"primeira versao").unwrap();
        indexer.execute(&state).await;
        assert_eq!(indexer.snapshot().await.progress.added, 1);
        assert_eq!(media_count(&state), 1);

        fs::write(&lesson, b"segunda versao, maior").unwrap();
        indexer.execute(&state).await;
        let changed = indexer.snapshot().await;
        assert_eq!(changed.progress.changed, 1, "o job anterior é substituído");
        assert_eq!(changed.progress.added, 0);

        fs::remove_file(&lesson).unwrap();
        indexer.execute(&state).await;
        assert_eq!(indexer.snapshot().await.progress.removed, 1);
        assert_eq!(media_count(&state), 1, "nenhuma linha é apagada");
    }

    #[tokio::test]
    async fn cancelling_before_the_job_keeps_the_catalogue_untouched() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        register(&state, &root);
        fs::write(root.path().join("Curso/aula.mp4"), b"conteudo").unwrap();
        let indexer = Indexer::default();

        // Simulates a cancellation accepted while an automatic job was running.
        *indexer.inner.snapshot.lock().await = IndexingSnapshot {
            status: IndexingStatus::Running,
            cancelable: true,
            ..IndexingSnapshot::default()
        };
        assert!(indexer.cancel().await);
        indexer.execute(&state).await;

        assert_eq!(indexer.snapshot().await.status, IndexingStatus::Cancelled);
        assert_eq!(
            media_count(&state),
            0,
            "o cancelamento não aplica a varredura"
        );
    }

    #[tokio::test]
    async fn a_cancelled_flag_does_not_leak_into_the_next_run() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        register(&state, &root);
        fs::write(root.path().join("Curso/aula.mp4"), b"conteudo").unwrap();
        let indexer = Indexer::default();

        indexer
            .inner
            .cancel
            .store(true, std::sync::atomic::Ordering::SeqCst);
        indexer.execute(&state).await;
        assert_eq!(indexer.snapshot().await.status, IndexingStatus::Cancelled);

        indexer.execute(&state).await;
        let snapshot = indexer.snapshot().await;
        assert_eq!(snapshot.status, IndexingStatus::Done);
        assert_eq!(snapshot.progress.added, 1);
    }

    #[tokio::test]
    async fn an_unavailable_course_marks_the_job_as_failed() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        let missing = tempfile::tempdir().unwrap();
        let missing_root = missing.path().join("library/Curso");
        fs::create_dir_all(&missing_root).unwrap();
        state.courses.write().unwrap().push(RegisteredCourse {
            id: "curso-1".to_owned(),
            title: "Curso".to_owned(),
            root: learnvault_core::CourseRoot::resolve(&missing_root).unwrap(),
        });
        fs::remove_dir_all(missing.path().join("library")).unwrap();
        let indexer = Indexer::default();

        indexer.execute(&state).await;

        let snapshot = indexer.snapshot().await;
        assert_eq!(snapshot.status, IndexingStatus::Error);
        assert_eq!(snapshot.last_error, Some("course_unavailable"));
        assert_eq!(snapshot.courses_completed, 0);
        let json = serde_json::to_string(&snapshot).unwrap();
        assert!(!json.contains(missing.path().to_str().unwrap()));
    }

    #[tokio::test]
    async fn a_renamed_course_root_is_marked_missing_and_restored_with_progress_intact() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        register(&state, &root);
        let indexer = Indexer::default();
        let course = root.path().join("Curso");
        let moved = root.path().join("Curso movido");
        fs::write(course.join("aula.mp4"), b"conteudo").unwrap();

        indexer.execute(&state).await;
        assert_eq!(indexer.snapshot().await.progress.added, 1);

        let media_id: String = {
            let db = state.database.try_lock().unwrap();
            let media_id: String = db
                .connection()
                .query_row("SELECT media_id FROM media", [], |row| row.get(0))
                .unwrap();
            learnvault_core::record_position(&db, "owner-1", &media_id, 42).unwrap();
            learnvault_core::set_completed(&db, "owner-1", &media_id, true).unwrap();
            media_id
        };

        fs::rename(&course, &moved).unwrap();
        indexer.execute(&state).await;
        let after_rename = indexer.snapshot().await;
        assert_eq!(after_rename.status, IndexingStatus::Done);
        assert_eq!(after_rename.last_error, None);
        assert_eq!(after_rename.courses_completed, 1);
        assert_eq!(after_rename.progress.removed, 1);
        let serialized = serde_json::to_string(&after_rename).unwrap();
        assert!(!serialized.contains(root.path().to_str().unwrap()));
        assert!(!serialized.contains("Curso"));

        {
            let db = state.database.try_lock().unwrap();
            let availability: String = db
                .connection()
                .query_row(
                    "SELECT availability FROM media WHERE media_id = ?1",
                    [&media_id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(availability, "missing");
        }

        fs::rename(&moved, &course).unwrap();
        indexer.execute(&state).await;
        let after_restore = indexer.snapshot().await;
        assert_eq!(after_restore.status, IndexingStatus::Done);
        assert_eq!(after_restore.last_error, None);
        assert_eq!(after_restore.courses_completed, 1);
        assert_eq!(after_restore.progress.added, 0);

        {
            let db = state.database.try_lock().unwrap();
            let availability: String = db
                .connection()
                .query_row(
                    "SELECT availability FROM media WHERE media_id = ?1",
                    [&media_id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(availability, "available");
            let progress = learnvault_core::study_progress(&db, "owner-1", &media_id)
                .unwrap()
                .expect("study progress must stay intact");
            assert_eq!(progress.position_seconds, 42);
            assert!(progress.completed);
        }
    }

    #[tokio::test]
    async fn a_manual_rescan_takes_over_an_automatic_run_but_not_another_manual_one() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        let running = state.rescan_lock.clone().lock_owned().await;

        state.indexer.start_manual(1).await;
        assert!(crate::catalog::manual_rescan_lock(&state).await.is_none());

        *state.indexer.inner.snapshot.lock().await = IndexingSnapshot {
            status: IndexingStatus::Running,
            cancelable: true,
            ..Default::default()
        };
        let request = tokio::spawn({
            let state = state.clone();
            async move { crate::catalog::manual_rescan_lock(&state).await.is_some() }
        });
        while !state.indexer.inner.cancel.load(super::Ordering::SeqCst) {
            tokio::task::yield_now().await;
        }
        drop(running);
        assert!(request.await.unwrap());
    }

    #[tokio::test]
    async fn only_a_run_that_changes_the_catalog_moves_changed_at() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        register(&state, &root);
        fs::write(root.path().join("Curso/aula.mp4"), b"conteudo").unwrap();
        let indexer = state.indexer.clone();
        let changed = async |at: Option<i64>| {
            // A second is the resolution of the field, so each run starts from a marked value.
            indexer.inner.snapshot.lock().await.changed_at = at;
            indexer.execute(&state).await;
            indexer.snapshot().await.changed_at
        };

        assert!(changed(None).await.is_some(), "the first run found a file");
        assert_eq!(changed(Some(1)).await, Some(1), "nothing new");
        fs::write(root.path().join("Curso/outra.mp4"), b"novo conteudo").unwrap();
        assert_ne!(changed(Some(1)).await, Some(1), "a new file");
        assert_eq!(changed(Some(1)).await, Some(1));
        fs::rename(root.path().join("Curso"), root.path().join("Fora")).unwrap();
        assert_ne!(changed(Some(1)).await, Some(1), "the course went away");
        assert_eq!(changed(Some(1)).await, Some(1), "still away");
    }

    #[tokio::test]
    async fn losing_a_second_course_moves_changed_at_while_the_error_code_stays_the_same() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        let second = tempfile::tempdir().unwrap();
        let first_root = root.path().join("library/Curso A");
        let second_root = second.path().join("library/Curso B");
        fs::create_dir_all(&first_root).unwrap();
        fs::create_dir_all(&second_root).unwrap();
        for (id, path) in [
            ("curso-a", first_root.as_path()),
            ("curso-b", second_root.as_path()),
        ] {
            state.courses.write().unwrap().push(RegisteredCourse {
                id: id.to_owned(),
                title: id.to_owned(),
                root: learnvault_core::CourseRoot::resolve(path).unwrap(),
            });
        }
        let indexer = state.indexer.clone();
        indexer.execute(&state).await;
        assert_eq!(indexer.snapshot().await.last_error, None);

        // An unreadable or absent parent makes the course unavailable instead of empty.
        fs::remove_dir_all(root.path().join("library")).unwrap();
        let changed_now = |snapshot: &IndexingSnapshot| snapshot.changed_at;
        // The field has one-second resolution, so each run starts from a marked value.
        indexer.inner.snapshot.lock().await.changed_at = Some(1);
        indexer.execute(&state).await;
        let after_first = indexer.snapshot().await;
        assert_eq!(after_first.last_error, Some("course_unavailable"));
        assert_ne!(
            changed_now(&after_first),
            Some(1),
            "first unavailable course"
        );

        fs::remove_dir_all(second.path().join("library")).unwrap();
        indexer.inner.snapshot.lock().await.changed_at = Some(1);
        indexer.execute(&state).await;
        assert_eq!(
            indexer.snapshot().await.last_error,
            Some("course_unavailable")
        );
        assert_ne!(
            indexer.snapshot().await.changed_at,
            Some(1),
            "the second unavailable course changes the catalog too"
        );
    }

    #[tokio::test]
    async fn a_manual_rescan_defers_the_job_instead_of_dropping_it() {
        let root = tempfile::tempdir().unwrap();
        let state = state(&root);
        register(&state, &root);
        fs::write(root.path().join("Curso/aula.mp4"), b"conteudo").unwrap();
        let indexer = state.indexer.clone();
        indexer.start_manual(1).await;
        let manual_rescan = state.rescan_lock.clone().lock_owned().await;
        let job = tokio::spawn({
            let state = state.clone();
            let indexer = indexer.clone();
            async move { indexer.execute(&state).await }
        });
        tokio::time::sleep(Duration::from_millis(100)).await;
        indexer
            .publish_manual(
                IndexingProgress {
                    files_seen: 3,
                    ..Default::default()
                },
                0,
                None,
            )
            .await;
        let snapshot = indexer.snapshot().await;
        assert_eq!(
            snapshot.status,
            IndexingStatus::Running,
            "automatic indexing must leave active manual status alone"
        );
        assert!(!snapshot.cancelable);
        assert_eq!(snapshot.progress.files_seen, 3);

        drop(manual_rescan);
        job.await.unwrap();

        assert_eq!(indexer.snapshot().await.status, IndexingStatus::Done);
        assert!(!indexer.snapshot().await.cancelable);
        assert_eq!(media_count(&state), 1);
    }

    #[tokio::test]
    async fn manual_progress_is_live_non_cancelable_and_finalized() {
        let indexer = Indexer::default();
        indexer.start_manual(2).await;
        indexer
            .publish_manual(
                IndexingProgress {
                    files_seen: 7,
                    added: 2,
                    ..Default::default()
                },
                1,
                None,
            )
            .await;
        let snapshot = indexer.snapshot().await;
        assert_eq!(snapshot.status, IndexingStatus::Running);
        assert_eq!(snapshot.courses_total, 2);
        assert_eq!(snapshot.courses_completed, 1);
        assert_eq!(snapshot.progress.files_seen, 7);
        assert!(!snapshot.cancelable);
        assert!(!indexer.cancel().await);

        indexer
            .publish_manual(IndexingProgress::default(), 1, Some("course_unavailable"))
            .await;
        indexer.finish_manual(None, Some(Vec::new())).await;
        let snapshot = indexer.snapshot().await;
        assert_eq!(snapshot.status, IndexingStatus::Error);
        assert!(snapshot.finished_at.is_some());
        assert_eq!(snapshot.last_error, Some("course_unavailable"));
    }

    #[tokio::test]
    async fn manual_rescan_fingerprint_distinguishes_unavailable_course_ids() {
        let indexer = Indexer::default();
        let finish = async |ids: Option<&[&str]>| {
            {
                let mut snapshot = indexer.inner.snapshot.lock().await;
                *snapshot = IndexingSnapshot {
                    status: IndexingStatus::Running,
                    courses_total: 2,
                    changed_at: Some(1),
                    ..IndexingSnapshot::default()
                };
            }
            indexer
                .finish_manual(
                    Some("indexing_failed"),
                    ids.map(|ids| ids.iter().map(|id| (*id).to_owned()).collect()),
                )
                .await;
            indexer.snapshot().await.changed_at
        };
        assert_ne!(finish(Some(&["curso-a"])).await, Some(1));
        assert_eq!(
            finish(Some(&["curso-a"])).await,
            Some(1),
            "the same unavailable course does not move changed_at"
        );
        assert_ne!(
            finish(Some(&["curso-b"])).await,
            Some(1),
            "a different unavailable course moves changed_at"
        );
        assert_eq!(
            finish(None).await,
            Some(1),
            "an aborted manual run keeps the previous fingerprint"
        );
    }
}
