//! The transcript of one lesson, read from the indexed subtitle cues.

use std::collections::HashMap;

use rusqlite::{OptionalExtension, params};

use crate::catalog::subtitle_lesson_owners;
use crate::db::Database;
use crate::error::Result;
use crate::search::fts_query;
use crate::subtitles::ParsedCue;

/// Cues matching a question that are worth considering, and words of it that are searched.
const MAX_MATCHES: usize = 200;
const MAX_QUESTION_TERMS: usize = 32;

/// Transcript of one lesson.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LessonTranscript {
    /// Cues in time order; empty when the lesson has no indexed transcript.
    pub cues: Vec<ParsedCue>,
    /// Indices into `cues` of the cues matching the question, best first.
    pub matches: Vec<usize>,
}

/// Reads the transcript of the lesson played by `media_id`, or `None` when that media is not
/// available.
///
/// One track is used: the first sidecar subtitle of the lesson (by path) that has cues, else the
/// cues keyed by the playable media itself. The caller checks the course grant.
pub fn lesson_transcript(
    db: &Database,
    media_id: &str,
    question: &str,
) -> Result<Option<LessonTranscript>> {
    let Some((library_id, _)) = available_media(db, media_id)? else {
        return Ok(None);
    };
    let mut tracks = Vec::new();
    for (track, owner) in subtitle_lesson_owners(db, &library_id)? {
        if owner.media_id == media_id
            && track != media_id
            && let Some((_, path)) = available_media(db, &track)?
        {
            tracks.push((path, track));
        }
    }
    tracks.sort();

    let mut statement = db.connection().prepare(
        "SELECT cue_id, start_ms, end_ms, text FROM subtitle_cue
         WHERE media_id = ?1 ORDER BY start_ms, cue_id",
    )?;
    for track in tracks
        .iter()
        .map(|(_, track)| track.as_str())
        .chain([media_id])
    {
        let rows = statement
            .query_map([track], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    ParsedCue {
                        start_ms: row.get(1)?,
                        end_ms: row.get(2)?,
                        text: row.get(3)?,
                    },
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if !rows.is_empty() {
            let matches = matching(db, track, question, &rows)?;
            return Ok(Some(LessonTranscript {
                cues: rows.into_iter().map(|(_, cue)| cue).collect(),
                matches,
            }));
        }
    }
    Ok(Some(LessonTranscript::default()))
}

/// Library and path key of a media that is present and was not removed.
fn available_media(db: &Database, media_id: &str) -> Result<Option<(String, String)>> {
    Ok(db
        .connection()
        .query_row(
            "SELECT m.library_id, m.relative_path_key FROM media m
             WHERE m.media_id = ?1 AND m.availability = 'available'
               AND NOT EXISTS (SELECT 1 FROM media_removal r
                                WHERE r.library_id = m.library_id AND r.media_id = m.media_id)",
            [media_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?)
}

/// Ranks the track's cues against any word of the question, through the subtitle FTS index.
fn matching(
    db: &Database,
    track: &str,
    question: &str,
    rows: &[(i64, ParsedCue)],
) -> Result<Vec<usize>> {
    // Words under three letters are mostly articles and prepositions.
    let terms: Vec<String> = question
        .split_whitespace()
        .filter(|word| word.chars().count() >= 3)
        .filter_map(fts_query)
        .take(MAX_QUESTION_TERMS)
        .collect();
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let index: HashMap<i64, usize> = rows
        .iter()
        .enumerate()
        .map(|(position, (cue_id, _))| (*cue_id, position))
        .collect();
    // The row id range keeps the FTS scan inside this track's block of cues.
    let first = index.keys().min().copied().unwrap_or_default();
    let last = index.keys().max().copied().unwrap_or_default();
    let mut statement = db.connection().prepare(
        "SELECT c.cue_id FROM subtitle_cue_fts
         JOIN subtitle_cue c ON c.rowid = subtitle_cue_fts.rowid
         WHERE subtitle_cue_fts MATCH ?1 AND subtitle_cue_fts.rowid BETWEEN ?3 AND ?4
           AND c.media_id = ?2
         ORDER BY rank, c.cue_id LIMIT ?5",
    )?;
    let ids = statement
        .query_map(
            params![terms.join(" OR "), track, first, last, MAX_MATCHES as i64],
            |row| row.get::<_, i64>(0),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids
        .into_iter()
        .filter_map(|cue_id| index.get(&cue_id).copied())
        .collect())
}
