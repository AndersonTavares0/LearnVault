//! Rescan policy: persists the result of a scan and decides what changes.
//!
//! A scan never deletes records. Files found are inserted or
//! updated; files previously known and not found are only marked as
//! missing when the scan really covered the area where they were. If a
//! subtree could not be read, its records are preserved; if the location of the
//! error is imprecise, no absence is recorded in that scan.
//!
//! The identity of the media is the `media_id`, never the path. A file that reappears at the
//! same normalized key reuses the existing row and, with it, the associated progress: the
//! missing row stays in the database and becomes available again.
//!
//! A file that changes path also keeps its identity: when the old row is
//! missing and the new file is not known, size, mtime and a sampled hash of the
//! content recognize the same file. The hash is read only from the ends of the file, and
//! only for new files or files with changed metadata; without it (unreadable file or
//! row from before the migration), the decision falls back to size and mtime, and is only taken when the
//! candidate is unique.
//!
//! The whole application happens in a single transaction. Either the entire scan is
//! recorded, or nothing changes — including the history and the library's state.

use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use sha2::{Digest, Sha256};

use rusqlite::OptionalExtension;

use crate::db::{Database, now_unix_seconds};
use crate::error::{Error, Result};
use crate::ids::new_media_id;
use crate::paths::{KeyMode, relative_path_key};
use crate::scanner::{MediaKind, ScanOutcome, ScannedFile, classify, scan};

/// Bytes read at each end of the file for the sampled hash.
const SAMPLE_BYTES: u64 = 64 * 1024;

/// Summary of what a scan changed in the catalog.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct RescanSummary {
    /// Record of this scan in the `scan` table: a new one, or the previous one when the scan
    /// found nothing to change.
    pub scan_id: i64,
    /// Tells whether the scan covered the whole library.
    ///
    /// `false` means some area could not be read. This does not prevent recording
    /// absences in the areas that were verified.
    pub complete: bool,
    /// New files inserted into the catalog.
    pub inserted: usize,
    /// Already-known records that the scan reaffirmed.
    pub updated: usize,
    /// Records whose size, mtime or content changed.
    pub changed: usize,
    /// Records whose file changed path and kept its identity.
    pub moved: usize,
    /// Records marked as missing.
    pub marked_missing: usize,
    /// Records preserved because they are in an unverified area.
    pub preserved: usize,
    /// Normalized keys contested by more than one file in this scan.
    pub ambiguous: Vec<String>,
}

/// Applies an already-performed scan to the catalog, without touching the file system.
///
/// The function is pure with respect to the disk: it receives the result of [`scan`] and persists the
/// decisions. This allows testing the policy without assembling a real library and keeps
/// the file-system read isolated at the scanner's boundary.
///
/// Since there is no root, new or changed files do not receive a sampled hash; move detection
/// uses only size and mtime. [`apply_incremental_scan`] receives the root and
/// confirms the move by content.
///
/// `mode` must be the same mode with which the result was produced. The files' keys
/// already come ready in [`ScanOutcome`], but the unverified areas are
/// normalized here: using a different mode from the scanner would make an unreadable directory not
/// cover the records it should protect. [`rescan`] guarantees coherence by using
/// the host's own mode, the same as [`scan`].
pub fn apply_scan(
    db: &mut Database,
    library_id: &str,
    outcome: &ScanOutcome,
    mode: KeyMode,
) -> Result<RescanSummary> {
    apply(db, library_id, outcome, mode, None)
}

/// Applies a scan, reading the root only for the sampled hash of new or
/// changed files.
///
/// The library stays read-only: the hash is read from the ends of the file, never
/// written. It is the form used by [`rescan`] and by automatic indexing.
pub fn apply_incremental_scan(
    db: &mut Database,
    library_id: &str,
    outcome: &ScanOutcome,
    mode: KeyMode,
    root: &Path,
) -> Result<RescanSummary> {
    apply(db, library_id, outcome, mode, Some(root))
}

/// Already-known media row, read in a single snapshot before the decisions.
struct KnownMedia {
    media_id: String,
    relative_path: String,
    size: i64,
    mtime: i64,
    availability: String,
    content_hash: Option<String>,
}

fn apply(
    db: &mut Database,
    library_id: &str,
    outcome: &ScanOutcome,
    mode: KeyMode,
    root: Option<&Path>,
) -> Result<RescanSummary> {
    let tx = db.conn.transaction()?;

    // The library must exist before the media and the history, which reference it.
    tx.execute(
        "INSERT INTO library (library_id, available) VALUES (?1, 0)
         ON CONFLICT (library_id) DO NOTHING",
        rusqlite::params![library_id],
    )?;

    let unverified = unverified_prefixes(outcome, mode);
    let freeze_absences = outcome.inaccessible.iter().any(|path| path == ".");
    let covered = |key: &str| freeze_absences || is_covered_by_unverified(key, &unverified);

    let complete = outcome.inaccessible.is_empty();
    let previous_scan = last_clean_scan(&tx, library_id)?;
    let writes_before = total_changes(&tx)?;
    let scan_id = insert_scan(&tx, library_id, "completed", complete)?;
    // The history is a set of areas, not a list: repeating the same path must not
    // violate the primary key and undo the whole scan because of a duplicate.
    let unverified_areas: BTreeSet<&str> =
        outcome.inaccessible.iter().map(String::as_str).collect();
    for path in unverified_areas {
        tx.execute(
            "INSERT INTO scan_inaccessible (scan_id, relative_path) VALUES (?1, ?2)",
            rusqlite::params![scan_id, path],
        )?;
    }

    // Files found, indexed by normalized key. A key contested by
    // more than one file is ambiguous: neither is applied, because choosing one
    // arbitrarily would tie the identity of one file to the content of the other.
    let mut found: BTreeMap<&str, &ScannedFile> = BTreeMap::new();
    let mut ambiguous: BTreeSet<String> = BTreeSet::new();
    for file in &outcome.files {
        if found
            .insert(file.relative_path_key.as_str(), file)
            .is_some()
        {
            ambiguous.insert(file.relative_path_key.clone());
        }
    }

    let mut summary = RescanSummary {
        scan_id,
        complete,
        ambiguous: ambiguous.iter().cloned().collect(),
        ..RescanSummary::default()
    };

    let known = known_media(&tx, library_id)?;
    let moves = MoveIndex::new(&known, &found, &covered);
    // Identities already relocated in this scan: the old row cannot be marked as
    // missing after the file was found at the new path.
    let mut moved_ids: BTreeSet<String> = BTreeSet::new();

    for (key, file) in &found {
        if ambiguous.contains(*key) {
            continue;
        }

        let size = size_as_integer(file.size);
        match known.get(*key) {
            Some(row) => {
                let metadata_changed = row.size != size || row.mtime != file.mtime;
                if !metadata_changed
                    && row.availability == "available"
                    && row.relative_path == file.relative_path
                {
                    summary.updated += 1;
                    continue;
                }
                let mut content_hash = row.content_hash.clone();
                let mut content_changed = false;
                if metadata_changed {
                    match root.and_then(|root| sampled_hash(root, &file.relative_path)) {
                        Some(hash) => {
                            content_changed = row.content_hash.as_deref() != Some(hash.as_str());
                            content_hash = Some(hash);
                        }
                        // Without a hash, the metadata has already proven the change.
                        None => content_changed = true,
                    }
                }
                if content_changed {
                    summary.changed += 1;
                }
                tx.execute(
                    "UPDATE media
                     SET relative_path = ?1, size = ?2, mtime = ?3, availability = 'available',
                         content_hash = ?4,
                         duration_seconds = CASE WHEN size <> ?2 OR mtime <> ?3 THEN NULL ELSE duration_seconds END,
                         page_count = CASE WHEN size <> ?2 OR mtime <> ?3 THEN NULL ELSE page_count END
                     WHERE media_id = ?5
                       AND (relative_path <> ?1 OR size <> ?2 OR mtime <> ?3
                            OR availability <> 'available' OR content_hash IS NOT ?4)",
                    rusqlite::params![
                        file.relative_path,
                        size,
                        file.mtime,
                        content_hash,
                        row.media_id
                    ],
                )?;
                summary.updated += 1;
            }
            None => {
                let hash = root.and_then(|root| sampled_hash(root, &file.relative_path));
                match moves.moved(&moved_ids, size, file.mtime, hash.as_deref()) {
                    Some(media_id) => {
                        // Same file at another path: the identity is preserved and,
                        // with it, the notes, the markers and the progress.
                        tx.execute(
                            "UPDATE media
                             SET relative_path = ?1, relative_path_key = ?2, size = ?3,
                                 mtime = ?4, availability = 'available', content_hash = ?5
                             WHERE media_id = ?6",
                            rusqlite::params![
                                file.relative_path,
                                key,
                                size,
                                file.mtime,
                                hash,
                                media_id
                            ],
                        )?;
                        moved_ids.insert(media_id.clone());
                        summary.moved += 1;
                        summary.updated += 1;
                    }
                    None => {
                        tx.execute(
                            "INSERT INTO media
                                 (media_id, library_id, relative_path, relative_path_key,
                                  size, mtime, availability, content_hash)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'available', ?7)",
                            rusqlite::params![
                                new_media_id(),
                                library_id,
                                file.relative_path,
                                key,
                                size,
                                file.mtime,
                                hash,
                            ],
                        )?;
                        summary.inserted += 1;
                    }
                }
            }
        }
    }

    for (key, row) in &known {
        if found.contains_key(key.as_str()) || moved_ids.contains(&row.media_id) {
            continue;
        }
        if row.availability != "available" {
            continue;
        }
        if covered(key) {
            summary.preserved += 1;
            continue;
        }

        tx.execute(
            "UPDATE media SET availability = 'missing' WHERE media_id = ?1",
            rusqlite::params![row.media_id],
        )?;
        summary.marked_missing += 1;
    }

    // `available` only means that the root was reached in this scan; it does not claim that
    // the catalog is intact. A partial scan also reaches the root — whoever needs to
    // know whether some area was left out of the read consults `complete`, in the summary.
    if let Some(root) = root {
        crate::subtitles::index_subtitles_in(&tx, library_id, root)?;
    }

    tx.execute(
        "UPDATE library SET available = 1 WHERE library_id = ?1 AND available <> 1",
        rusqlite::params![library_id],
    )?;

    // The periodic check visits every course and most never change. Repeating the previous
    // record would cost one disk write per course, so it is rolled back instead. The two
    // expected writes are the new scan record and the removal of the previous one.
    if complete
        && total_changes(&tx)? == writes_before + 2
        && let Some(previous) = previous_scan
    {
        summary.scan_id = previous;
        return Ok(summary);
    }

    tx.commit()?;
    Ok(summary)
}

/// Reads the library and applies the result to the catalog.
///
/// If the root cannot be read, the attempt is recorded as a failed scan,
/// without changing the media, the study state or the library's availability.
pub fn rescan(db: &mut Database, library_id: &str, root: &Path) -> Result<RescanSummary> {
    apply_rescan_result(db, library_id, scan(root), root)
}

/// Applies a pre-scanned local filesystem outcome to the catalog database.
///
/// Allows callers to walk the filesystem outside the database lock and acquire it only
/// for the persistence transaction.
pub fn apply_rescan_result(
    db: &mut Database,
    library_id: &str,
    outcome: Result<ScanOutcome>,
    root: &Path,
) -> Result<RescanSummary> {
    match outcome {
        // The host key mode must match the one used during directory scanning.
        Ok(outcome) => apply_incremental_scan(db, library_id, &outcome, KeyMode::for_host(), root),
        Err(scan_error) => Err(record_failed_scan(db, library_id, scan_error)),
    }
}

/// Applies the result of a source that has already been walked, without touching the network or the disk.
///
/// It lets a remote adapter read the tree outside the database lock and only then write
/// the catalog. A failure of the source is recorded in the history exactly like a failure of a
/// local scan, preserving the existing media and progress.
pub fn apply_source_scan(
    db: &mut Database,
    library_id: &str,
    outcome: std::result::Result<ScanOutcome, crate::source::SourceError>,
) -> Result<RescanSummary> {
    match outcome {
        Ok(outcome) => apply_scan(db, library_id, &outcome, KeyMode::for_host()),
        Err(error) => Err(record_failed_scan(db, library_id, error.into())),
    }
}

/// Records the attempt that failed, preserving the original failure as the cause.
fn record_failed_scan(db: &mut Database, library_id: &str, scan_error: Error) -> Error {
    match write_failed_scan(db, library_id) {
        Ok(()) => scan_error,
        Err(history_error) => Error::ScanHistoryNotRecorded {
            scan_error: Box::new(scan_error),
            history_error,
        },
    }
}

/// Records the history of the attempt that failed in a transaction of its own.
fn write_failed_scan(db: &mut Database, library_id: &str) -> rusqlite::Result<()> {
    let tx = db.conn.transaction()?;

    // The library row is needed for the history's foreign key. If it
    // already exists, nothing changes: a failed scan does not alter availability.
    tx.execute(
        "INSERT INTO library (library_id, available) VALUES (?1, 0)
         ON CONFLICT (library_id) DO NOTHING",
        rusqlite::params![library_id],
    )?;
    insert_scan(&tx, library_id, "failed", false)?;

    tx.commit()
}

/// Inserts the scan record, drops every superseded one and returns the generated identifier.
///
/// Every reader looks only at the newest scan, and the periodic reconcile would otherwise add
/// one row per course every few minutes for the life of the database.
/// Rows written by this connection so far.
fn total_changes(tx: &rusqlite::Transaction<'_>) -> rusqlite::Result<i64> {
    tx.query_row("SELECT total_changes()", [], |row| row.get(0))
}

/// The library's last scan, when it finished and read everything.
fn last_clean_scan(
    tx: &rusqlite::Transaction<'_>,
    library_id: &str,
) -> rusqlite::Result<Option<i64>> {
    let last = tx
        .query_row(
            "SELECT scan_id, status = 'completed' AND complete = 1 FROM scan
              WHERE library_id = ?1 ORDER BY scan_id DESC LIMIT 1",
            [library_id],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, bool>(1)?)),
        )
        .optional()?;
    Ok(last.and_then(|(scan_id, clean)| clean.then_some(scan_id)))
}

fn insert_scan(
    tx: &rusqlite::Transaction<'_>,
    library_id: &str,
    status: &str,
    complete: bool,
) -> rusqlite::Result<i64> {
    tx.execute(
        "INSERT INTO scan (library_id, status, completed_at, complete)
         VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![library_id, status, now_unix_seconds(), complete],
    )?;
    let scan_id = tx.last_insert_rowid();
    // One pass for all libraries: a database that already grew is cleaned by its first scan,
    // instead of walking the whole table again for each course.
    tx.execute_batch(
        "DELETE FROM scan_inaccessible
          WHERE scan_id NOT IN (SELECT MAX(scan_id) FROM scan GROUP BY library_id);
         DELETE FROM scan
          WHERE scan_id NOT IN (SELECT MAX(scan_id) FROM scan GROUP BY library_id);",
    )?;
    Ok(scan_id)
}

/// Lists the library's known rows, indexed by normalized key.
fn known_media(
    tx: &rusqlite::Transaction<'_>,
    library_id: &str,
) -> rusqlite::Result<BTreeMap<String, KnownMedia>> {
    let mut statement = tx.prepare(
        "SELECT relative_path_key, media_id, size, mtime, availability, content_hash,
                relative_path
         FROM media WHERE library_id = ?1 ORDER BY relative_path_key",
    )?;
    let rows = statement.query_map(rusqlite::params![library_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            KnownMedia {
                media_id: row.get(1)?,
                size: row.get(2)?,
                mtime: row.get(3)?,
                availability: row.get(4)?,
                content_hash: row.get(5)?,
                relative_path: row.get(6)?,
            },
        ))
    })?;

    let mut collected = BTreeMap::new();
    for row in rows {
        let (key, media) = row?;
        collected.insert(key, media);
    }
    Ok(collected)
}

/// Missing candidates indexed by hash and by metadata.
///
/// The scan of a large library cannot compare every new file with every old row:
/// the index keeps the move decision at constant time and keeps the rule of
/// refusing any ambiguous choice.
struct MoveIndex<'a> {
    by_hash: BTreeMap<&'a str, Vec<&'a str>>,
    by_metadata: BTreeMap<(i64, i64), Vec<&'a KnownMedia>>,
}

impl<'a> MoveIndex<'a> {
    fn new(
        known: &'a BTreeMap<String, KnownMedia>,
        found: &BTreeMap<&str, &ScannedFile>,
        covered: &impl Fn(&str) -> bool,
    ) -> Self {
        let mut index = Self {
            by_hash: BTreeMap::new(),
            by_metadata: BTreeMap::new(),
        };
        for (key, row) in known {
            if found.contains_key(key.as_str()) || covered(key) {
                continue;
            }
            if let Some(hash) = row.content_hash.as_deref() {
                index.by_hash.entry(hash).or_default().push(&row.media_id);
            }
            index
                .by_metadata
                .entry((row.size, row.mtime))
                .or_default()
                .push(row);
        }
        index
    }

    /// Returns the missing identity that matches the new file, when the choice is
    /// unique. A confirmed hash wins; metadata can only fill in a missing hash, not
    /// override conflicting hashes. Several eligible rows make the move ambiguous.
    fn moved(
        &self,
        moved_ids: &BTreeSet<String>,
        size: i64,
        mtime: i64,
        hash: Option<&str>,
    ) -> Option<String> {
        if let Some(ids) = hash.and_then(|hash| self.by_hash.get(hash)) {
            return unique_unclaimed(ids.iter().copied(), moved_ids).map(str::to_owned);
        }
        let candidates = self
            .by_metadata
            .get(&(size, mtime))?
            .iter()
            .filter(|row| hash.is_none() || row.content_hash.is_none())
            .map(|row| row.media_id.as_str());
        unique_unclaimed(candidates, moved_ids).map(str::to_owned)
    }
}

/// Returns the only identifier not yet relocated, or `None` when there are zero or several.
fn unique_unclaimed<'a>(
    ids: impl Iterator<Item = &'a str>,
    moved_ids: &BTreeSet<String>,
) -> Option<&'a str> {
    let mut fresh = ids.filter(|media_id| !moved_ids.contains(*media_id));
    match (fresh.next(), fresh.next()) {
        (Some(media_id), None) => Some(media_id),
        _ => None,
    }
}

/// SHA-256 hash of the size and of the ends of the file.
///
/// Files of up to two samples are read whole. An unreadable file has no hash:
/// the move decision falls back to metadata and never fails the scan because of it.
///
/// shortcut: a file changed in the middle without changing size or mtime is not detected,
/// because the sampled hash is only computed when the metadata changes; revisit when there is
/// an event source reliable enough to dispense with the comparison.
/// Computes the sampled SHA-256 content hash of a confined regular file under `root`.
///
/// Never follows symlinks or escapes `root`. Returns `None` if the file cannot be read.
#[must_use]
pub fn probe_media_hash(root: &Path, relative_path: &str) -> Option<String> {
    sampled_hash(root, relative_path)
}

fn sampled_hash(root: &Path, relative_path: &str) -> Option<String> {
    sampled_hash_with(root, relative_path, |_| {})
}

/// `sampled_hash` with a seam called after the walk chose the file and before it is opened.
///
/// The file is opened through the confined opener and inspected on the handle, so a candidate
/// replaced by a link in between is refused instead of followed.
fn sampled_hash_with(
    root: &Path,
    relative_path: &str,
    before_open: impl FnOnce(&Path),
) -> Option<String> {
    before_open(&root.join(relative_path));
    let mut file = crate::media::open_confined_file(root, relative_path).ok()?;
    let length = file.metadata().ok()?.len();
    let sample_len = usize::try_from(SAMPLE_BYTES).ok()?;
    let mut sample = Vec::with_capacity(sample_len.saturating_mul(2));

    if length <= SAMPLE_BYTES.saturating_mul(2) {
        file.read_to_end(&mut sample).ok()?;
    } else {
        let mut head = vec![0; sample_len];
        file.read_exact(&mut head).ok()?;
        file.seek(SeekFrom::End(-(SAMPLE_BYTES as i64))).ok()?;
        let mut tail = vec![0; sample_len];
        file.read_exact(&mut tail).ok()?;
        sample.extend_from_slice(&head);
        sample.extend_from_slice(&tail);
    }

    let mut digest = Sha256::new();
    digest.update(length.to_le_bytes());
    digest.update(&sample);
    Some(
        digest
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
    )
}

/// Normalizes the unverified areas into key prefixes.
///
/// An entry that cannot be normalized cannot match any existing row;
/// it only makes the scan partial.
fn unverified_prefixes(outcome: &ScanOutcome, mode: KeyMode) -> Vec<String> {
    outcome
        .inaccessible
        .iter()
        .filter(|path| path.as_str() != ".")
        .filter_map(|path| relative_path_key(path, mode).ok())
        .collect()
}

/// Tells whether the key is inside an area the scan did not verify.
fn is_covered_by_unverified(key: &str, unverified: &[String]) -> bool {
    unverified.iter().any(|prefix| {
        key == prefix
            || (key.len() > prefix.len()
                && key.starts_with(prefix.as_str())
                && key.as_bytes()[prefix.len()] == b'/')
    })
}

/// Converts the size in bytes to the signed integer used by SQLite.
///
/// Sizes above `i64::MAX` (unfeasible on any real file system)
/// saturate at the limit instead of failing or panicking.
fn size_as_integer(size: u64) -> i64 {
    i64::try_from(size).unwrap_or(i64::MAX)
}

/// Maximum number of database rows examined per probe batch.
pub const PROBE_BATCH_LIMIT: usize = 50;

/// Media file that still lacks probed duration or PDF page count.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnprobedMedia {
    /// Stable media identifier.
    pub media_id: String,
    /// Relative path inside the library root.
    pub relative_path: String,
    /// Classified kind of the file.
    pub kind: MediaKind,
    /// Recorded size when the batch was read, used to reject stale probe results.
    pub size: i64,
    /// Recorded modification time when the batch was read, used to reject stale probe results.
    pub mtime: i64,
    /// True when audio/video duration has not been probed yet.
    pub needs_duration: bool,
    /// True when PDF page count has not been probed yet.
    pub needs_page_count: bool,
    /// True when the sampled content hash has not been recorded yet.
    pub needs_hash: bool,
}

/// One bounded page of media awaiting probe, in catalog path order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnprobedBatch {
    /// Media rows in this page that still need probing.
    pub media: Vec<UnprobedMedia>,
    /// Key of the last row examined, used as the cursor for the next page.
    pub cursor: Option<String>,
    /// True when the page was full, so another page may follow.
    pub has_more: bool,
}

/// Probed metadata to persist onto an existing `media` row.
#[derive(Debug, Clone, PartialEq)]
pub struct MediaMetadataUpdate {
    /// Stable media identifier.
    pub media_id: String,
    /// Probed duration in seconds (for audio/video).
    pub duration_seconds: Option<f64>,
    /// Probed page count (for PDFs).
    pub page_count: Option<i64>,
    /// Sampled content hash (`media.content_hash`), when computed.
    pub content_hash: Option<String>,
    /// Size recorded when the probe started; a mismatch means the file changed.
    pub size: i64,
    /// Modification time recorded when the probe started; a mismatch means the file changed.
    pub mtime: i64,
}

/// Safe single-file audio/video extensions eligible for `ffprobe` duration probing.
///
/// Playlists like `.m3u8` are deliberately excluded.
#[must_use]
pub fn is_probable_av_extension(relative_path: &str) -> bool {
    let Some(ext) = relative_path.rsplit('.').next() else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp4"
            | "m4v"
            | "mov"
            | "webm"
            | "mkv"
            | "ts"
            | "ogv"
            | "avi"
            | "wmv"
            | "flv"
            | "mp3"
            | "wav"
            | "ogg"
            | "oga"
            | "m4a"
            | "flac"
            | "aac"
            | "opus"
            | "weba"
            | "wma"
    )
}

/// True when the relative path has a `.pdf` extension (case-insensitive).
#[must_use]
pub fn is_pdf_path(relative_path: &str) -> bool {
    relative_path
        .rsplit('.')
        .next()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
}

/// Reads one bounded page of available media that still need duration or PDF page count probing.
///
/// The page is ordered by `relative_path_key` and starts after `after` (exclusive), so a caller
/// can keep probing in batches without selecting the same rows again. Every examined row advances
/// the cursor, including rows that need no probe and files whose probe fails.
pub fn list_unprobed_media(
    db: &Database,
    library_id: &str,
    after: Option<&str>,
    limit: usize,
) -> Result<UnprobedBatch> {
    let limit = i64::try_from(limit.max(1)).unwrap_or(i64::MAX);
    let mut statement = db.connection().prepare(
        "SELECT media_id, relative_path, relative_path_key, size, mtime,
                duration_seconds, page_count, content_hash
         FROM media
         WHERE library_id = ?1
           AND availability = 'available'
           AND (duration_seconds IS NULL OR page_count IS NULL OR (content_hash IS NULL AND size > 0))
           AND (?2 IS NULL OR relative_path_key > ?2)
           AND NOT EXISTS (SELECT 1
                             FROM media_removal r
                            WHERE r.library_id = media.library_id
                              AND r.media_id = media.media_id)
         ORDER BY relative_path_key
         LIMIT ?3",
    )?;
    let rows = statement.query_map(rusqlite::params![library_id, after, limit], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, i64>(4)?,
            row.get::<_, Option<f64>>(5)?,
            row.get::<_, Option<i64>>(6)?,
            row.get::<_, Option<String>>(7)?,
        ))
    })?;
    let mut media = Vec::new();
    let mut cursor = None;
    let mut examined = 0usize;
    for row in rows {
        let (
            media_id,
            relative_path,
            relative_path_key,
            size,
            mtime,
            duration_seconds,
            page_count,
            content_hash,
        ) = row?;
        examined += 1;
        cursor = Some(relative_path_key);
        let size_u64 = u64::try_from(size).unwrap_or(0);
        let name = relative_path.rsplit('/').next().unwrap_or(&relative_path);
        let kind = classify(name, size_u64);
        let needs_duration = duration_seconds.is_none()
            && kind == MediaKind::Media
            && is_probable_av_extension(&relative_path);
        let needs_page_count = page_count.is_none() && is_pdf_path(&relative_path);
        let needs_hash = content_hash.is_none() && size > 0 && kind != MediaKind::Subtitle;
        if needs_duration || needs_page_count || needs_hash {
            media.push(UnprobedMedia {
                media_id,
                relative_path,
                kind,
                size,
                mtime,
                needs_duration,
                needs_page_count,
                needs_hash,
            });
        }
    }
    Ok(UnprobedBatch {
        media,
        has_more: examined == usize::try_from(limit).unwrap_or(usize::MAX),
        cursor,
    })
}

/// Persists probed `duration_seconds` / `page_count` values in one transaction.
///
/// Each update is tied to the size and modification time recorded when the batch was read, and
/// to a row that is still available. A file that changed after the batch was read keeps its
/// current metadata instead of receiving an obsolete probe result.
pub fn update_media_metadata(db: &mut Database, updates: &[MediaMetadataUpdate]) -> Result<usize> {
    if updates.is_empty() {
        return Ok(0);
    }
    let tx = db.conn.transaction()?;
    let mut updated = 0usize;
    {
        let mut stmt = tx.prepare(
            "UPDATE media
                SET duration_seconds = COALESCE(?2, duration_seconds),
                    page_count = COALESCE(?3, page_count),
                    content_hash = COALESCE(?4, content_hash)
              WHERE media_id = ?1
                AND availability = 'available'
                AND size = ?5
                AND mtime = ?6",
        )?;
        for item in updates {
            let duration = item
                .duration_seconds
                .filter(|d| d.is_finite() && *d > 0.0 && *d <= 864_000.0);
            let pages = item.page_count.filter(|p| *p > 0 && *p <= 100_000);
            let hash = item
                .content_hash
                .as_deref()
                .map(str::trim)
                .filter(|h| !h.is_empty());
            if duration.is_none() && pages.is_none() && hash.is_none() {
                continue;
            }
            updated += stmt.execute(rusqlite::params![
                item.media_id,
                duration,
                pages,
                hash,
                item.size,
                item.mtime
            ])?;
        }
    }
    tx.commit()?;
    Ok(updated)
}

/// Maximum bytes read into memory when probing a PDF's page count.
const MAX_PDF_PROBE_BYTES: u64 = 16 * 1024 * 1024;
const PDF_HEAD_BYTES: usize = 512 * 1024;
const PDF_TAIL_BYTES: usize = 2 * 1024 * 1024;

/// Reads a confined PDF file under `root` and estimates its page count in pure Rust.
///
/// Never follows symlinks or escapes `root`. Returns `None` if the file cannot be read,
/// is not a valid PDF header, or no page count marker can be parsed.
#[must_use]
pub fn probe_pdf_page_count(root: &Path, relative_path: &str) -> Option<i64> {
    try_probe_pdf_page_count(root, relative_path).ok().flatten()
}

/// Like [`probe_pdf_page_count`], keeping apart a file that was read and holds no page count
/// (`Ok(None)`) from one that could not be read (`Err`).
pub fn try_probe_pdf_page_count(root: &Path, relative_path: &str) -> std::io::Result<Option<i64>> {
    let mut file =
        crate::media::open_confined_file(root, relative_path).map_err(std::io::Error::other)?;
    let len = file.metadata()?.len();
    if len < 8 {
        return Ok(None);
    }
    if len <= MAX_PDF_PROBE_BYTES {
        let mut buf = Vec::new();
        file.read_to_end(&mut buf)?;
        return Ok(parse_pdf_page_count(&buf));
    }
    // Large PDF: read header (for linearized /N) and trailer/end (for root /Pages /Count).
    let mut head = Vec::with_capacity(PDF_HEAD_BYTES);
    (&mut file)
        .take(PDF_HEAD_BYTES as u64)
        .read_to_end(&mut head)?;
    if !has_pdf_header(&head) {
        return Ok(None);
    }
    if let Some(linear) = parse_linearized_count(&head) {
        return Ok(Some(linear));
    }
    let tail_offset = len.saturating_sub(PDF_TAIL_BYTES as u64);
    file.seek(SeekFrom::Start(tail_offset))?;
    let mut tail = Vec::with_capacity(PDF_TAIL_BYTES);
    file.read_to_end(&mut tail)?;
    Ok(parse_pages_count(&tail).or_else(|| parse_pages_count(&head)))
}

fn has_pdf_header(bytes: &[u8]) -> bool {
    let window = &bytes[..bytes.len().min(1024)];
    find_subslice(window, b"%PDF-").is_some()
}

fn parse_pdf_page_count(bytes: &[u8]) -> Option<i64> {
    if !has_pdf_header(bytes) {
        return None;
    }
    if let Some(n) = parse_linearized_count(bytes) {
        return Some(n);
    }
    if let Some(n) = parse_pages_count(bytes) {
        return Some(n);
    }
    count_leaf_page_objects(bytes)
}

fn parse_linearized_count(bytes: &[u8]) -> Option<i64> {
    let head = &bytes[..bytes.len().min(4096)];
    let pos = find_subslice(head, b"/Linearized")?;
    let dict_end = find_subslice(&head[pos..], b">>").map(|off| pos + off)?;
    let dict = &head[pos..dict_end];
    let mut cursor = 0usize;
    while let Some(rel) = find_subslice(&dict[cursor..], b"/N") {
        let at = cursor + rel + 2;
        if let Some(val) = parse_pdf_int_after(&dict[at..])
            && (1..=100_000).contains(&val)
        {
            return Some(val);
        }
        cursor = at;
    }
    None
}

fn parse_pages_count(bytes: &[u8]) -> Option<i64> {
    let mut best: Option<i64> = None;
    let mut idx = 0usize;
    while let Some(rel) = find_subslice(&bytes[idx..], b"/Type") {
        let after_type = idx + rel + 5;
        let rest = skip_pdf_ws(&bytes[after_type..]);
        if let Some(after_pages) = rest.strip_prefix(b"/Pages")
            && !after_pages
                .first()
                .is_some_and(|b| b.is_ascii_alphanumeric())
        {
            // Search backwards for `<<` (start of dict) and forwards for `>>` (end of dict).
            let dict_start = bytes[..after_type]
                .windows(2)
                .rposition(|w| w == b"<<")
                .unwrap_or_else(|| after_type.saturating_sub(512));
            let dict_end = find_subslice(&bytes[after_type..], b">>")
                .map(|off| (after_type + off).min(dict_start + 4096))
                .unwrap_or_else(|| (after_type + 512).min(bytes.len()));
            if dict_start < dict_end {
                let dict = &bytes[dict_start..dict_end];
                if let Some(count) = find_count_in_dict(dict) {
                    best = Some(best.map_or(count, |prev| prev.max(count)));
                }
            }
        }
        idx = after_type;
    }
    best
}

fn find_count_in_dict(dict: &[u8]) -> Option<i64> {
    let mut cursor = 0usize;
    while let Some(rel) = find_subslice(&dict[cursor..], b"/Count") {
        let at = cursor + rel + 6;
        let next = dict.get(at).copied();
        if !next.is_some_and(|b| b.is_ascii_alphanumeric())
            && let Some(val) = parse_pdf_int_after(&dict[at..])
            && (1..=100_000).contains(&val)
        {
            return Some(val);
        }
        cursor = at;
    }
    None
}

fn count_leaf_page_objects(bytes: &[u8]) -> Option<i64> {
    let mut count = 0i64;
    let mut idx = 0usize;
    while let Some(rel) = find_subslice(&bytes[idx..], b"/Type") {
        let after_type = idx + rel + 5;
        let rest = skip_pdf_ws(&bytes[after_type..]);
        if let Some(after_page) = rest.strip_prefix(b"/Page")
            && !after_page
                .first()
                .is_some_and(|b| b.is_ascii_alphanumeric())
        {
            count += 1;
        }
        idx = after_type;
    }
    (count > 0).then_some(count)
}

fn skip_pdf_ws(mut slice: &[u8]) -> &[u8] {
    while let Some(&b) = slice.first() {
        if matches!(b, b' ' | b'\t' | b'\r' | b'\n' | 0x0C | 0x00) {
            slice = &slice[1..];
        } else {
            break;
        }
    }
    slice
}

fn parse_pdf_int_after(slice: &[u8]) -> Option<i64> {
    let first = slice.first().copied()?;
    if !matches!(first, b' ' | b'\t' | b'\r' | b'\n' | 0x0C | 0x00) {
        return None;
    }
    let digits = skip_pdf_ws(slice);
    let end = digits
        .iter()
        .position(|b| !b.is_ascii_digit())
        .unwrap_or(digits.len());
    if end == 0 {
        return None;
    }
    std::str::from_utf8(&digits[..end]).ok()?.parse().ok()
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

#[cfg(test)]
mod pdf_probe_tests {
    use super::parse_pdf_page_count;

    #[test]
    fn parses_pages_count_from_standard_pdf() {
        let pdf = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 12 >>\nendobj\n";
        assert_eq!(parse_pdf_page_count(pdf), Some(12));
    }

    #[test]
    fn parses_linearized_pdf_page_count() {
        let pdf = b"%PDF-1.7\n1 0 obj\n<< /Linearized 1 /L 12345 /H [ 100 200 ] /O 5 /E 1000 /N 42 /T 12000 >>\nendobj\n";
        assert_eq!(parse_pdf_page_count(pdf), Some(42));
    }

    #[test]
    fn falls_back_to_counting_leaf_page_objects() {
        let pdf = b"%PDF-1.4\n<< /Type /Page >>\n<< /Type/Page >>\n<< /Type /Pages >>\n";
        assert_eq!(parse_pdf_page_count(pdf), Some(2));
    }

    #[test]
    fn rejects_non_pdf_bytes() {
        assert_eq!(parse_pdf_page_count(b"not a pdf /Count 5"), None);
    }
}

#[cfg(all(test, unix))]
mod hashing_confinement_tests {
    use super::{sampled_hash, sampled_hash_with};

    #[test]
    fn hashes_a_regular_file_inside_the_root() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("library");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("lesson.mp4"), b"synthetic").unwrap();

        assert!(sampled_hash(&root, "lesson.mp4").is_some());
    }

    #[test]
    fn candidate_swapped_for_an_outside_link_is_never_hashed() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("library");
        let outside = directory.path().join("outside-marker.bin");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("lesson.mp4"), b"synthetic").unwrap();
        std::fs::write(&outside, b"outside marker").unwrap();

        let hash = sampled_hash_with(&root, "lesson.mp4", |path| {
            std::fs::remove_file(path).unwrap();
            std::os::unix::fs::symlink(&outside, path).unwrap();
        });

        assert_eq!(hash, None, "the outside marker must never be read");
    }

    #[test]
    fn candidate_behind_a_swapped_directory_link_is_never_hashed() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("library");
        let outside = directory.path().join("outside");
        std::fs::create_dir_all(root.join("Course")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("lesson.mp4"), b"outside marker").unwrap();
        std::fs::remove_dir(root.join("Course")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("Course")).unwrap();

        assert_eq!(sampled_hash(&root, "Course/lesson.mp4"), None);
    }
}
