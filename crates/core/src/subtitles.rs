//! On-demand indexing of subtitle files for global FTS5 search.
//!
//! Only the course's own `.vtt` and `.srt` files are read, through the confined opener
//! shared with media streaming, and each file is capped at [`MAX_SUBTITLE_BYTES`]. The
//! library stays read-only: the bytes are parsed into cue rows and the original file is
//! never written, moved, renamed or duplicated.
//!
//! Indexing is incremental. `subtitle_index` records the `(mtime, size)` of every file
//! that was examined; unchanged files are skipped without opening them. Files that are
//! missing, explicitly removed, too large or no longer an indexable subtitle lose their
//! cue rows and state. The external-content FTS5 table follows `subtitle_cue` through
//! triggers, so deletes and replacements never leave stale matches behind.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};

use crate::db::{Database, now_unix_seconds};
use crate::error::Result;
use crate::media::open_confined_file;
use crate::scanner::{MediaKind, classify};

/// Maximum subtitle file size read for indexing, in bytes.
pub const MAX_SUBTITLE_BYTES: u64 = 1_000_000;

/// A single subtitle cue parsed from a course file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedCue {
    /// Cue start in milliseconds from the beginning of the lesson.
    pub start_ms: i64,
    /// Cue end in milliseconds from the beginning of the lesson.
    pub end_ms: i64,
    /// Plain cue text (markup and control tags removed).
    pub text: String,
}

/// Fingerprint of one available local audio or video file that can be transcribed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranscriptionSource {
    /// Course containing the source file.
    pub library_id: String,
    /// Opaque media identity used by the player and subtitle cues.
    pub media_id: String,
    /// Current path inside the course root.
    pub relative_path: String,
    /// Current source size in bytes.
    pub size: i64,
    /// Current source modification time in Unix seconds.
    pub mtime: i64,
    /// Sampled SHA-256 content identity, when the scanner has computed it.
    pub content_hash: Option<String>,
}

/// Durable metadata for a generated subtitle track.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GeneratedSubtitle {
    /// Opaque identity of the playable media that owns this track.
    pub media_id: String,
    /// Source size captured when the track was generated.
    pub size: i64,
    /// Source modification time captured when the track was generated.
    pub mtime: i64,
    /// Source content identity captured when the track was generated, when available.
    pub content_hash: Option<String>,
    /// Whisper language code, or `auto`.
    pub language: String,
    /// Creation time in Unix seconds.
    pub created_at: i64,
}

/// Summary of one subtitle indexing pass.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SubtitleIndexSummary {
    /// Files parsed and written in this pass.
    pub indexed: usize,
    /// Cue rows written across those files.
    pub cues: usize,
    /// Files skipped because their `(mtime, size)` already matched.
    pub unchanged: usize,
    /// Media rows whose stale cue/index state was removed.
    pub cleared: usize,
    /// Files that could not be opened or read and stay queued for the next scan.
    pub unreadable: usize,
}

/// Remote subtitle selected for an incremental read outside the database lock.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteSubtitleCandidate {
    /// Stable catalog identity, revalidated before cues are written.
    pub media_id: String,
    /// Final library ID after remote roots have been split.
    pub library_id: String,
    /// Source-relative path accepted by `CourseSource::read_range`.
    pub relative_path: String,
    /// Indexed fingerprint captured before the remote read.
    pub mtime: i64,
    /// Indexed fingerprint captured before the remote read.
    pub size: i64,
}

/// Result of reading one remote subtitle. An unreadable item preserves its previous cues.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteSubtitleRead {
    /// Complete bytes matching the scanned file size.
    Bytes(Vec<u8>),
    /// Metadata reports a file over the indexing cap; no bytes were requested.
    TooLarge,
    /// The source failed or returned a short/changed response.
    Unreadable,
}

/// Finds a current local audio or video source by its stable media identity.
pub fn transcription_source(db: &Database, media_id: &str) -> Result<Option<TranscriptionSource>> {
    transcription_source_in(db.connection(), media_id)
}

fn transcription_source_in(
    conn: &Connection,
    media_id: &str,
) -> Result<Option<TranscriptionSource>> {
    let source = conn
        .query_row(
            "SELECT m.media_id, m.library_id, m.relative_path, m.size, m.mtime, m.content_hash
             FROM media m
             WHERE m.media_id = ?1 AND m.availability = 'available'
               AND NOT EXISTS (SELECT 1 FROM media_removal r
                                WHERE r.library_id = m.library_id AND r.media_id = m.media_id)",
            [media_id],
            |row| {
                Ok(TranscriptionSource {
                    media_id: row.get(0)?,
                    library_id: row.get(1)?,
                    relative_path: row.get(2)?,
                    size: row.get(3)?,
                    mtime: row.get(4)?,
                    content_hash: row.get(5)?,
                })
            },
        )
        .optional()?;
    Ok(source.filter(|source| {
        source.size >= 0
            && source.mtime >= 0
            && classify(file_name(&source.relative_path), source.size as u64) == MediaKind::Media
            && crate::rescan::is_probable_av_extension(&source.relative_path)
    }))
}

/// Returns generated-track metadata without exposing cues for a missing or removed source.
/// A changed available source invalidates the track and its FTS rows before returning `None`.
pub fn available_generated_subtitle(
    db: &mut Database,
    media_id: &str,
) -> Result<Option<GeneratedSubtitle>> {
    let tx = db.conn.transaction()?;
    let track = read_generated_subtitle(&tx, media_id)?;
    let Some(track) = track else {
        tx.commit()?;
        return Ok(None);
    };
    let current = tx
        .query_row(
            "SELECT m.size, m.mtime, m.content_hash, m.availability,
                    EXISTS (SELECT 1 FROM media_removal r
                             WHERE r.library_id = m.library_id AND r.media_id = m.media_id)
             FROM media m WHERE m.media_id = ?1",
            [media_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)? != 0,
                ))
            },
        )
        .optional()?;
    match current {
        Some((size, mtime, content_hash, availability, false)) if availability == "available" => {
            if same_source_fingerprint(
                track.size,
                track.mtime,
                track.content_hash.as_deref(),
                size,
                mtime,
                content_hash.as_deref(),
            ) {
                tx.commit()?;
                Ok(Some(track))
            } else {
                clear_generated_subtitle_in(&tx, media_id)?;
                tx.commit()?;
                Ok(None)
            }
        }
        _ => {
            // Missing and explicitly removed media keep their generated rows on disk, but
            // they remain invisible until the original lesson is available again.
            tx.commit()?;
            Ok(None)
        }
    }
}

/// Returns the generated track metadata stored for a media identity, if any.
pub fn generated_subtitle(db: &Database, media_id: &str) -> Result<Option<GeneratedSubtitle>> {
    read_generated_subtitle(db.connection(), media_id)
}

fn read_generated_subtitle(conn: &Connection, media_id: &str) -> Result<Option<GeneratedSubtitle>> {
    Ok(conn
        .query_row(
            "SELECT media_id, size, mtime, content_hash, language, created_at
             FROM generated_subtitle WHERE media_id = ?1",
            [media_id],
            |row| {
                Ok(GeneratedSubtitle {
                    media_id: row.get(0)?,
                    size: row.get(1)?,
                    mtime: row.get(2)?,
                    content_hash: row.get(3)?,
                    language: row.get(4)?,
                    created_at: row.get(5)?,
                })
            },
        )
        .optional()?)
}

/// Returns the indexed cues stored against a playable media identity.
pub fn generated_subtitle_cues(db: &Database, media_id: &str) -> Result<Vec<ParsedCue>> {
    let mut statement = db.connection().prepare(
        "SELECT start_ms, end_ms, text FROM subtitle_cue
         WHERE media_id = ?1 ORDER BY start_ms, cue_id",
    )?;
    let rows = statement.query_map([media_id], |row| {
        Ok(ParsedCue {
            start_ms: row.get(0)?,
            end_ms: row.get(1)?,
            text: row.get(2)?,
        })
    })?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(Into::into)
}

/// Whether a physical subtitle media identity has at least one usable indexed cue.
pub fn has_subtitle_cues(db: &Database, media_id: &str) -> Result<bool> {
    Ok(db.connection().query_row(
        "SELECT EXISTS (SELECT 1 FROM subtitle_cue WHERE media_id = ?1)",
        [media_id],
        |row| row.get::<_, i64>(0),
    )? != 0)
}

/// Renders cues as a WebVTT document.
#[must_use]
pub fn render_webvtt(cues: &[ParsedCue]) -> String {
    let time = |ms: i64| {
        format!(
            "{:02}:{:02}:{:02}.{:03}",
            ms / 3_600_000,
            ms / 60_000 % 60,
            ms / 1_000 % 60,
            ms % 1_000
        )
    };
    let mut vtt = String::from("WEBVTT\n");
    for cue in cues {
        let text = cue
            .text
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        vtt.push_str(&format!(
            "\n{} --> {}\n{text}\n",
            time(cue.start_ms),
            time(cue.end_ms)
        ));
    }
    vtt
}

/// Atomically replaces generated cues and metadata after rechecking the source fingerprint.
/// Returns `false` if the source became unavailable or changed while the job ran.
pub fn publish_generated_subtitle(
    db: &mut Database,
    source: &TranscriptionSource,
    language: &str,
    cues: &[ParsedCue],
) -> Result<bool> {
    let tx = db.conn.transaction()?;
    let current = tx
        .query_row(
            "SELECT size, mtime, content_hash, availability,
                    EXISTS (SELECT 1 FROM media_removal r
                             WHERE r.library_id = media.library_id AND r.media_id = media.media_id)
             FROM media WHERE media_id = ?1",
            [&source.media_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)? != 0,
                ))
            },
        )
        .optional()?;
    let Some((size, mtime, content_hash, availability, false)) = current else {
        tx.commit()?;
        return Ok(false);
    };
    if availability != "available" {
        tx.commit()?;
        return Ok(false);
    }
    if !same_source_fingerprint(
        source.size,
        source.mtime,
        source.content_hash.as_deref(),
        size,
        mtime,
        content_hash.as_deref(),
    ) || cues.is_empty()
    {
        // The stale rule of the existing track belongs to the rescan and the reader.
        return Ok(false);
    }

    tx.execute(
        "DELETE FROM subtitle_cue WHERE media_id = ?1",
        [&source.media_id],
    )?;
    tx.execute(
        "INSERT INTO generated_subtitle (media_id, size, mtime, content_hash, language, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (media_id) DO UPDATE SET
             size = excluded.size, mtime = excluded.mtime,
             content_hash = excluded.content_hash, language = excluded.language,
             created_at = excluded.created_at",
        params![
            source.media_id,
            size,
            mtime,
            content_hash,
            language,
            now_unix_seconds()
        ],
    )?;
    {
        let mut insert = tx.prepare(
            "INSERT INTO subtitle_cue (media_id, start_ms, end_ms, text)
             VALUES (?1, ?2, ?3, ?4)",
        )?;
        for cue in cues {
            insert.execute(params![source.media_id, cue.start_ms, cue.end_ms, cue.text])?;
        }
    }
    tx.commit()?;
    Ok(true)
}

/// Deletes a generated track and its FTS rows in one transaction.
pub fn delete_generated_subtitle(db: &mut Database, media_id: &str) -> Result<bool> {
    let tx = db.conn.transaction()?;
    let deleted = clear_generated_subtitle_in(&tx, media_id)?;
    tx.commit()?;
    Ok(deleted)
}

fn clear_generated_subtitle_in(conn: &Connection, media_id: &str) -> Result<bool> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM generated_subtitle WHERE media_id = ?1)",
        [media_id],
        |row| Ok(row.get::<_, i64>(0)? != 0),
    )?;
    if !exists {
        return Ok(false);
    }
    conn.execute("DELETE FROM subtitle_cue WHERE media_id = ?1", [media_id])?;
    conn.execute(
        "DELETE FROM generated_subtitle WHERE media_id = ?1",
        [media_id],
    )?;
    Ok(true)
}

fn same_source_fingerprint(
    saved_size: i64,
    saved_mtime: i64,
    saved_hash: Option<&str>,
    current_size: i64,
    current_mtime: i64,
    current_hash: Option<&str>,
) -> bool {
    match (saved_hash, current_hash) {
        (Some(saved), Some(current)) => saved == current,
        _ => saved_size == current_size && saved_mtime == current_mtime,
    }
}

/// Plans remote reads from the catalog after a scan has been applied and roots promoted.
/// The returned snapshots can be read without holding a database lock.
pub fn remote_subtitle_candidates(
    db: &Database,
    library_ids: &[String],
    observed_paths: &[String],
) -> Result<Vec<RemoteSubtitleCandidate>> {
    let conn = db.connection();
    let observed_paths: HashSet<&str> = observed_paths.iter().map(String::as_str).collect();
    let mut candidates = Vec::new();
    for library_id in library_ids {
        let mut statement = conn.prepare(
            "SELECT m.media_id, m.relative_path, m.size, m.mtime
             FROM media m
             WHERE m.library_id = ?1
               AND m.availability = 'available'
               AND NOT EXISTS (SELECT 1 FROM media_removal r
                                WHERE r.library_id = m.library_id AND r.media_id = m.media_id)
               AND (lower(m.relative_path) LIKE '%.vtt' OR lower(m.relative_path) LIKE '%.srt')
               AND NOT EXISTS (
                   SELECT 1 FROM subtitle_index s
                   WHERE m.mtime <> 0 AND m.size <> 0 AND s.media_id = m.media_id
                     AND s.indexed_mtime = m.mtime AND s.indexed_size = m.size
               )
             ORDER BY m.relative_path_key",
        )?;
        let rows = statement.query_map(params![library_id], |row| {
            Ok(RemoteSubtitleCandidate {
                media_id: row.get(0)?,
                library_id: library_id.clone(),
                relative_path: row.get(1)?,
                size: row.get(2)?,
                mtime: row.get(3)?,
            })
        })?;
        for row in rows {
            let candidate = row?;
            if candidate.size >= 0
                && candidate.mtime >= 0
                && observed_paths.contains(candidate.relative_path.as_str())
            {
                candidates.push(candidate);
            }
        }
    }
    Ok(candidates)
}

/// Applies one remote read after revalidating identity, path, fingerprint and removal state.
/// A stale candidate is ignored, and transient read failures leave prior cues untouched.
pub fn apply_remote_subtitle_read(
    db: &mut Database,
    candidate: &RemoteSubtitleCandidate,
    read: RemoteSubtitleRead,
) -> Result<bool> {
    let tx = db.conn.transaction()?;
    let current: Option<(String, i64, i64)> = tx
        .query_row(
            "SELECT m.relative_path, m.size, m.mtime
             FROM media m
             WHERE m.media_id = ?1 AND m.library_id = ?2
               AND m.availability = 'available'
               AND NOT EXISTS (SELECT 1 FROM media_removal r
                                WHERE r.library_id = m.library_id AND r.media_id = m.media_id)",
            params![candidate.media_id, candidate.library_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    if current.as_ref()
        != Some(&(
            candidate.relative_path.clone(),
            candidate.size,
            candidate.mtime,
        ))
    {
        tx.commit()?;
        return Ok(false);
    }

    match read {
        RemoteSubtitleRead::Unreadable => {
            tx.commit()?;
            Ok(false)
        }
        RemoteSubtitleRead::TooLarge => {
            clear_subtitle(&tx, &candidate.media_id)?;
            write_subtitle_state(&tx, &candidate.media_id, candidate.mtime, candidate.size)?;
            tx.commit()?;
            Ok(true)
        }
        RemoteSubtitleRead::Bytes(bytes)
            if (candidate.size == 0 || bytes.len() as u64 == candidate.size as u64)
                && bytes.len() as u64 <= MAX_SUBTITLE_BYTES =>
        {
            let text = String::from_utf8_lossy(&bytes);
            let format = extension(&candidate.relative_path).unwrap_or_default();
            let cues = parse_subtitle_cues(format, &text);
            replace_subtitle(
                &tx,
                &candidate.media_id,
                &cues,
                candidate.mtime,
                candidate.size,
            )?;
            tx.commit()?;
            Ok(true)
        }
        RemoteSubtitleRead::Bytes(_) => {
            tx.commit()?;
            Ok(false)
        }
    }
}

/// Removes stale cue state after a complete remote scan confirms absence/removal.
pub fn clear_unavailable_remote_subtitles(
    db: &mut Database,
    library_ids: &[String],
) -> Result<usize> {
    let tx = db.conn.transaction()?;
    let mut cleared = 0;
    for library_id in library_ids {
        let ids = {
            let mut statement = tx.prepare(
                "SELECT m.media_id FROM media m
                 WHERE m.library_id = ?1
                   AND (m.availability <> 'available'
                        OR EXISTS (SELECT 1 FROM media_removal r
                                   WHERE r.library_id = m.library_id AND r.media_id = m.media_id))
                   AND (EXISTS (SELECT 1 FROM subtitle_index s WHERE s.media_id = m.media_id)
                        OR EXISTS (SELECT 1 FROM subtitle_cue c WHERE c.media_id = m.media_id))
                   AND NOT EXISTS (SELECT 1 FROM generated_subtitle g WHERE g.media_id = m.media_id)",
            )?;
            statement
                .query_map(params![library_id], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        for media_id in ids {
            if clear_subtitle(&tx, &media_id)? {
                cleared += 1;
            }
        }
    }
    tx.commit()?;
    Ok(cleared)
}

/// Removes every derived subtitle cue/state for libraries whose remote source was removed.
pub fn clear_remote_subtitles_for_libraries(
    db: &mut Database,
    library_ids: &[String],
) -> Result<usize> {
    let tx = db.conn.transaction()?;
    let mut cleared = 0;
    for library_id in library_ids {
        let ids = {
            let mut statement = tx.prepare(
                "SELECT m.media_id FROM media m
                 WHERE m.library_id = ?1
                   AND (EXISTS (SELECT 1 FROM subtitle_index s WHERE s.media_id = m.media_id)
                        OR EXISTS (SELECT 1 FROM subtitle_cue c WHERE c.media_id = m.media_id))
                   AND NOT EXISTS (SELECT 1 FROM generated_subtitle g WHERE g.media_id = m.media_id)",
            )?;
            statement
                .query_map(params![library_id], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        for media_id in ids {
            if clear_subtitle(&tx, &media_id)? {
                cleared += 1;
            }
        }
    }
    tx.commit()?;
    Ok(cleared)
}

/// Indexes the subtitle files of one library in its own transaction.
pub fn index_subtitles(
    db: &mut Database,
    library_id: &str,
    root: &Path,
) -> Result<SubtitleIndexSummary> {
    let tx = db.conn.transaction()?;
    let summary = index_subtitles_in(&tx, library_id, root)?;
    tx.commit()?;
    Ok(summary)
}

/// Indexes subtitles inside the rescan transaction, before the scan commits.
pub(crate) fn index_subtitles_in(
    conn: &Connection,
    library_id: &str,
    root: &Path,
) -> Result<SubtitleIndexSummary> {
    let mut summary = SubtitleIndexSummary::default();

    let stale_generated = {
        let mut statement = conn.prepare(
            "SELECT g.media_id, g.size, g.mtime, g.content_hash,
                    m.size, m.mtime, m.content_hash, m.availability
             FROM generated_subtitle g
             JOIN media m ON m.media_id = g.media_id
             WHERE m.library_id = ?1",
        )?;
        let rows = statement.query_map(params![library_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, String>(7)?,
            ))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for (media_id, saved_size, saved_mtime, saved_hash, size, mtime, hash, availability) in
        stale_generated
    {
        // Missing files retain their track so reconnecting a library restores it. An available
        // source is cleared only when both hashes differ, or when metadata differs and a hash
        // is absent.
        if availability == "available"
            && !same_source_fingerprint(
                saved_size,
                saved_mtime,
                saved_hash.as_deref(),
                size,
                mtime,
                hash.as_deref(),
            )
            && clear_generated_subtitle_in(conn, &media_id)?
        {
            summary.cleared += 1;
        }
    }

    let media = {
        let mut statement = conn.prepare(
            "SELECT m.media_id, m.relative_path, m.size, m.mtime,
                    m.availability = 'available',
                    EXISTS (SELECT 1 FROM media_removal r
                             WHERE r.library_id = m.library_id AND r.media_id = m.media_id)
             FROM media m
             WHERE m.library_id = ?1
               AND (
                   (m.availability = 'available'
                    AND NOT EXISTS (SELECT 1 FROM media_removal r
                                     WHERE r.library_id = m.library_id AND r.media_id = m.media_id)
                    AND (lower(m.relative_path) LIKE '%.vtt' OR lower(m.relative_path) LIKE '%.srt'))
                   OR EXISTS (SELECT 1 FROM subtitle_index s WHERE s.media_id = m.media_id)
                   OR (EXISTS (SELECT 1 FROM subtitle_cue c WHERE c.media_id = m.media_id)
                       AND NOT EXISTS (SELECT 1 FROM generated_subtitle g WHERE g.media_id = m.media_id))
               )
             ORDER BY m.relative_path_key",
        )?;
        let rows = statement.query_map(params![library_id], |row| {
            Ok(MediaRow {
                media_id: row.get(0)?,
                relative_path: row.get(1)?,
                size: row.get(2)?,
                mtime: row.get(3)?,
                available: row.get::<_, i64>(4)? != 0,
                removed: row.get::<_, i64>(5)? != 0,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    let states = {
        let mut statement = conn.prepare(
            "SELECT s.media_id, s.indexed_mtime, s.indexed_size
             FROM subtitle_index s
             JOIN media m ON m.media_id = s.media_id
             WHERE m.library_id = ?1",
        )?;
        let rows = statement.query_map(params![library_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (row.get::<_, i64>(1)?, row.get::<_, i64>(2)?),
            ))
        })?;
        rows.collect::<rusqlite::Result<HashMap<_, _>>>()?
    };

    for row in media {
        let indexable = row.available
            && !row.removed
            && row.size >= 0
            && row.mtime >= 0
            && classify(file_name(&row.relative_path), row.size as u64) == MediaKind::Subtitle
            && is_indexable_subtitle(&row.relative_path);
        if !indexable {
            if clear_subtitle(conn, &row.media_id)? {
                summary.cleared += 1;
            }
            continue;
        }
        if states.get(&row.media_id) == Some(&(row.mtime, row.size)) {
            summary.unchanged += 1;
            continue;
        }
        match read_subtitle_file(root, &row.relative_path) {
            SubtitleRead::Unreadable => {
                // Keep previous rows and state; a metadata change will retry the file.
                summary.unreadable += 1;
            }
            SubtitleRead::TooLarge => {
                if clear_subtitle(conn, &row.media_id)? {
                    summary.cleared += 1;
                }
                write_subtitle_state(conn, &row.media_id, row.mtime, row.size)?;
            }
            SubtitleRead::Parsed(cues) => {
                replace_subtitle(conn, &row.media_id, &cues, row.mtime, row.size)?;
                summary.indexed += 1;
                summary.cues += cues.len();
            }
        }
    }

    Ok(summary)
}

struct MediaRow {
    media_id: String,
    relative_path: String,
    size: i64,
    mtime: i64,
    available: bool,
    removed: bool,
}

enum SubtitleRead {
    Parsed(Vec<ParsedCue>),
    TooLarge,
    Unreadable,
}

fn clear_subtitle(conn: &Connection, media_id: &str) -> Result<bool> {
    let cues = conn.execute(
        "DELETE FROM subtitle_cue WHERE media_id = ?1",
        params![media_id],
    )?;
    let state = conn.execute(
        "DELETE FROM subtitle_index WHERE media_id = ?1",
        params![media_id],
    )?;
    Ok(cues > 0 || state > 0)
}

fn replace_subtitle(
    conn: &Connection,
    media_id: &str,
    cues: &[ParsedCue],
    mtime: i64,
    size: i64,
) -> Result<()> {
    conn.execute(
        "DELETE FROM subtitle_cue WHERE media_id = ?1",
        params![media_id],
    )?;
    {
        let mut insert = conn.prepare(
            "INSERT INTO subtitle_cue (media_id, start_ms, end_ms, text)
             VALUES (?1, ?2, ?3, ?4)",
        )?;
        for cue in cues {
            insert.execute(params![media_id, cue.start_ms, cue.end_ms, cue.text])?;
        }
    }
    write_subtitle_state(conn, media_id, mtime, size)
}

fn write_subtitle_state(conn: &Connection, media_id: &str, mtime: i64, size: i64) -> Result<()> {
    conn.execute(
        "INSERT INTO subtitle_index (media_id, indexed_mtime, indexed_size, indexed_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (media_id) DO UPDATE SET
             indexed_mtime = excluded.indexed_mtime,
             indexed_size = excluded.indexed_size,
             indexed_at = excluded.indexed_at",
        params![media_id, mtime, size, now_unix_seconds()],
    )?;
    Ok(())
}

fn read_subtitle_file(root: &Path, relative_path: &str) -> SubtitleRead {
    let file = match open_confined_file(root, relative_path) {
        Ok(file) => file,
        Err(_) => return SubtitleRead::Unreadable,
    };
    let length = match file.metadata() {
        Ok(metadata) => metadata.len(),
        Err(_) => return SubtitleRead::Unreadable,
    };
    if length > MAX_SUBTITLE_BYTES {
        return SubtitleRead::TooLarge;
    }
    let mut bytes = Vec::with_capacity(length as usize);
    if file
        .take(MAX_SUBTITLE_BYTES + 1)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return SubtitleRead::Unreadable;
    }
    if bytes.len() as u64 > MAX_SUBTITLE_BYTES {
        return SubtitleRead::TooLarge;
    }
    let text = String::from_utf8_lossy(&bytes);
    let format = extension(relative_path).unwrap_or_default();
    SubtitleRead::Parsed(parse_subtitle_cues(format, &text))
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn extension(path: &str) -> Option<&str> {
    file_name(path)
        .rsplit_once('.')
        .map(|(_, extension)| extension)
}

fn is_indexable_subtitle(path: &str) -> bool {
    extension(path)
        .is_some_and(|value| value.eq_ignore_ascii_case("vtt") || value.eq_ignore_ascii_case("srt"))
}

/// Parses `.vtt` or `.srt` text into non-empty cues with millisecond timestamps.
///
/// Other formats and malformed timing lines are ignored rather than failing the scan.
#[must_use]
pub fn parse_subtitle_cues(format: &str, text: &str) -> Vec<ParsedCue> {
    let format = format.to_ascii_lowercase();
    if format != "vtt" && format != "srt" {
        return Vec::new();
    }
    let normalized = text
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let lines: Vec<&str> = normalized.lines().collect();
    let mut cues = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index].trim();
        if line.is_empty() {
            index += 1;
            continue;
        }
        if format == "vtt"
            && (line.starts_with("WEBVTT")
                || line.starts_with("NOTE")
                || line.starts_with("STYLE")
                || line.starts_with("REGION"))
        {
            index += 1;
            while index < lines.len() && !lines[index].trim().is_empty() {
                index += 1;
            }
            continue;
        }
        let timing_index = if parse_timing(line).is_some() {
            Some(index)
        } else if index + 1 < lines.len() && parse_timing(lines[index + 1].trim()).is_some() {
            Some(index + 1)
        } else {
            None
        };
        let Some(timing_index) = timing_index else {
            index += 1;
            continue;
        };
        let Some((start_ms, end_ms)) = parse_timing(lines[timing_index].trim()) else {
            index = timing_index + 1;
            continue;
        };
        index = timing_index + 1;
        let mut cue_lines = Vec::new();
        while index < lines.len() {
            let text_line = lines[index].trim();
            if text_line.is_empty() || parse_timing(text_line).is_some() {
                break;
            }
            cue_lines.push(text_line);
            index += 1;
        }
        let text = clean_cue_text(&cue_lines);
        if !text.is_empty() && end_ms >= start_ms {
            cues.push(ParsedCue {
                start_ms,
                end_ms,
                text,
            });
        }
    }
    cues
}

fn parse_timing(line: &str) -> Option<(i64, i64)> {
    let (start, rest) = line.split_once("-->")?;
    let end = rest.split_whitespace().next()?;
    let start_ms = parse_timestamp_ms(start.trim())?;
    let end_ms = parse_timestamp_ms(end)?;
    Some((start_ms, end_ms))
}

fn parse_timestamp_ms(value: &str) -> Option<i64> {
    let normalized = value.replace(',', ".");
    let parts: Vec<&str> = normalized.split(':').collect();
    let (hours, minutes, seconds) = match parts.as_slice() {
        [minutes, seconds] => (0_u64, parse_part(minutes)?, *seconds),
        [hours, minutes, seconds] => (parse_part(hours)?, parse_part(minutes)?, *seconds),
        _ => return None,
    };
    let (seconds, millis) = seconds.split_once('.')?;
    let seconds: u64 = parse_part(seconds)?;
    if minutes >= 60 || seconds >= 60 {
        return None;
    }
    let millis = match millis.len() {
        1 => parse_part(millis)? * 100,
        2 => parse_part(millis)? * 10,
        3 => parse_part(millis)?,
        _ => return None,
    };
    let total = hours
        .checked_mul(3_600_000)?
        .checked_add(minutes * 60_000)?
        .checked_add(seconds * 1_000)?
        .checked_add(millis)?;
    i64::try_from(total).ok()
}

fn parse_part(value: &str) -> Option<u64> {
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

fn clean_cue_text(lines: &[&str]) -> String {
    let mut cleaned = lines
        .iter()
        .map(|line| strip_markup(line).trim().to_owned())
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>();
    cleaned.retain(|line| !line.is_empty());
    cleaned.join("\n")
}

fn strip_markup(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    let mut stripped = String::with_capacity(value.len());
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '<' {
            if let Some(close) = chars[index + 1..].iter().position(|&next| next == '>') {
                index += close + 2;
                continue;
            }
            // No closing delimiter remains, so no later opener can be a tag either.
            stripped.extend(&chars[index..]);
            break;
        }
        if chars[index] == '{' && chars.get(index + 1) == Some(&'\\') {
            if let Some(close) = chars[index + 2..].iter().position(|&next| next == '}') {
                index += close + 3;
                continue;
            }
            stripped.extend(&chars[index..]);
            break;
        }
        stripped.push(chars[index]);
        index += 1;
    }
    stripped
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

#[cfg(test)]
mod tests {
    use super::{ParsedCue, parse_subtitle_cues};

    #[test]
    fn parses_vtt_cues_without_header_notes_or_markup() {
        let vtt = "WEBVTT\n\nNOTE a comment\n\n00:00:01.500 --> 00:00:03.250 align:start\n<v Ana>Olá &amp; <b>mundo</b></v>\n\n01:02.000 --> 01:04.000\nSecond\nline\n";
        assert_eq!(
            parse_subtitle_cues("vtt", vtt),
            vec![
                ParsedCue {
                    start_ms: 1_500,
                    end_ms: 3_250,
                    text: "Olá & mundo".to_owned(),
                },
                ParsedCue {
                    start_ms: 62_000,
                    end_ms: 64_000,
                    text: "Second\nline".to_owned(),
                },
            ]
        );
    }

    #[test]
    fn parses_srt_cues_with_commas_and_ignores_bad_timings() {
        let srt = "1\r\n00:00:00,250 --> 00:00:02,000\r\n{\\an8}Programação\r\n\r\n2\r\nnot a timing\r\n\r\n3\r\n00:00:05,000 --> 00:00:04,000\r\nBackwards\r\n";
        assert_eq!(
            parse_subtitle_cues("srt", srt),
            vec![ParsedCue {
                start_ms: 250,
                end_ms: 2_000,
                text: "Programação".to_owned(),
            }]
        );
    }

    #[test]
    fn ignores_unsupported_formats_and_empty_cues() {
        assert!(parse_subtitle_cues("ass", "Dialogue: x").is_empty());
        assert!(
            parse_subtitle_cues("vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<b></b>\n")
                .is_empty()
        );
    }

    #[test]
    fn unclosed_markup_stays_as_text_in_linear_time() {
        let text = "<".repeat(20_000);
        let cues = parse_subtitle_cues(
            "vtt",
            &format!("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n{text}\n"),
        );
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].text, text);
    }
}
