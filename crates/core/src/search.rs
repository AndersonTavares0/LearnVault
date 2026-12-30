//! Global search over study notes, the catalog and subtitle cues, backed by SQLite FTS5.
//!
//! Notes are private: every note query joins `study_note` on the authenticated owner.
//! Course and lesson titles are shared metadata, and subtitle cues follow the same
//! availability, removal and course-access filters as the rest of the catalog. The index
//! tables are maintained by the triggers created in the migration, so create, update and
//! delete stay correct without a rebuild; course titles come from the server registry and
//! are refreshed by [`sync_course_index`] before a search.
//!
//! The caller never supplies FTS5 syntax: [`fts_query`] quotes every term as a prefix
//! query, so operators like `NEAR`, `*` or `-` are searched literally. The query is bound
//! as a SQL parameter, never interpolated.

use std::collections::{HashMap, hash_map::Entry};

use rusqlite::OptionalExtension;

use crate::catalog::{
    Availability, CatalogNode, NodeRole, build_catalog_below, shape_course_catalog,
};
use crate::db::Database;
use crate::error::Result;
use crate::scanner::{MediaKind, classify};

/// Shortest accepted query in Unicode scalar values. Shorter queries return no results.
pub const MIN_SEARCH_QUERY_CHARS: usize = 2;

/// Longest accepted query in Unicode scalar values. Longer input is truncated before use.
pub const MAX_SEARCH_QUERY_CHARS: usize = 100;

/// Largest number of results returned by each group.
pub const MAX_SEARCH_RESULTS: usize = 50;

/// Most terms taken from one query. Extra terms are ignored.
const MAX_QUERY_TERMS: usize = 8;

const LESSON_CANDIDATE_PAGE_SIZE: usize = 200;

/// Bounds classification when most FTS matches are non-media.
/// Lessons ranked beyond this many candidates may be omitted.
const MAX_LESSON_CANDIDATES: usize = 2_000;

/// A note matched by the query.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchNoteHit {
    /// Identifier of the note.
    pub note_id: String,
    /// Media (lesson) the note belongs to.
    pub media_id: String,
    /// Course that owns the media.
    pub course_id: String,
    /// Relative path of the lesson, used to open it at the note timestamp.
    pub relative_path: String,
    /// Player position in seconds.
    pub position_seconds: i64,
    /// Last edit in seconds since the Unix epoch.
    pub updated_at: i64,
    /// Matched fragment with `<mark>`/`</mark>` around the terms.
    pub snippet: String,
}

/// A lesson whose path matched the query.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchLessonHit {
    /// Media identity.
    pub media_id: String,
    /// Course that owns the media.
    pub course_id: String,
    /// Relative path of the matched file inside the course.
    pub relative_path: String,
    /// Catalog path when the reader opens a folder rather than the matched file.
    pub lesson_path: Option<String>,
}

/// A flashcard matched by the query.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchFlashcardHit {
    /// Card identity.
    pub card_id: String,
    /// Media (lesson) the card belongs to.
    pub media_id: String,
    /// Course that owns the media.
    pub course_id: String,
    /// Relative path inside the course.
    pub relative_path: String,
    /// Optional timestamp in the lesson when the card was created.
    pub position_seconds: Option<i64>,
    /// Matched fragment with `<mark>`/`</mark>` around the terms.
    pub snippet: String,
}

/// A subtitle cue matched by the query.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchSubtitleHit {
    /// Cue identity inside its subtitle file.
    pub cue_id: i64,
    /// Subtitle file media identity.
    pub media_id: String,
    /// Course that owns the subtitle file.
    pub course_id: String,
    /// Relative path of the subtitle file inside the course.
    pub relative_path: String,
    /// Cue start in milliseconds.
    pub start_ms: i64,
    /// Cue end in milliseconds.
    pub end_ms: i64,
    /// Matched fragment with `<mark>`/`</mark>` around the terms.
    pub snippet: String,
}

/// A bookmark or PDF annotation matched by the query.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchBookmarkHit {
    /// Identifier of the bookmark or annotation.
    pub bookmark_id: String,
    /// Kind of mark: `"bookmark"` (time in seconds) or `"pdf"` (page number).
    pub kind: String,
    /// Media (lesson) the mark belongs to.
    pub media_id: String,
    /// Course that owns the media.
    pub course_id: String,
    /// Relative path inside the course.
    pub relative_path: String,
    /// Playback position in seconds, or 1-based page number for PDFs.
    pub position_seconds: i64,
    /// Matched fragment with `<mark>`/`</mark>` around the terms.
    pub snippet: String,
}

/// Grouped search results.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SearchResults {
    /// Notes of the current owner, best match first.
    pub notes: Vec<SearchNoteHit>,
    /// Course identities whose title matched, best match first.
    pub course_ids: Vec<String>,
    /// Lessons whose path matched, best match first.
    pub lessons: Vec<SearchLessonHit>,
    /// Flashcards of the current owner whose front or back matched.
    pub flashcards: Vec<SearchFlashcardHit>,
    /// Time bookmarks and PDF annotations of the current owner.
    pub bookmarks: Vec<SearchBookmarkHit>,
    /// Subtitle cues of available, accessible course files.
    pub subtitles: Vec<SearchSubtitleHit>,
}

/// Refreshes the standalone course index when the registered courses change.
///
/// The registry is configuration, not database state, so this runs before a search with
/// the server's snapshot. Retaining the same rows avoids rewriting FTS on each query.
pub fn sync_course_index(db: &Database, courses: &[(String, String)]) -> Result<()> {
    let conn = db.connection();
    let tx = conn.unchecked_transaction()?;
    let existing = {
        let mut statement = tx.prepare("SELECT course_id, title FROM course_fts ORDER BY rowid")?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect::<rusqlite::Result<Vec<(String, String)>>>()?
    };
    if existing == courses {
        tx.commit()?;
        return Ok(());
    }
    tx.execute("DELETE FROM course_fts", [])?;
    {
        let mut statement =
            tx.prepare("INSERT INTO course_fts (course_id, title) VALUES (?1, ?2)")?;
        for (course_id, title) in courses {
            statement.execute(rusqlite::params![course_id, title])?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// Searches notes of one owner and the shared course/lesson titles.
///
/// `limit` is clamped to [`MAX_SEARCH_RESULTS`]. A query shorter than
/// [`MIN_SEARCH_QUERY_CHARS`] returns empty groups without touching SQLite.
pub fn search(
    db: &Database,
    owner_id: &str,
    is_admin: bool,
    query: &str,
    limit: usize,
) -> Result<SearchResults> {
    crate::study::validate_owner(owner_id)?;
    let limit = limit.min(MAX_SEARCH_RESULTS);
    let Some(match_query) = fts_query(query) else {
        return Ok(SearchResults::default());
    };
    if limit == 0 {
        return Ok(SearchResults::default());
    }

    let conn = db.connection();

    let mut notes = Vec::new();
    {
        let mut statement = conn.prepare(&format!(
            "SELECT n.note_id, n.media_id, m.library_id, m.relative_path,
                    n.position_seconds, n.updated_at,
                    snippet(study_note_fts, 0, '<mark>', '</mark>', '…', 16)
             FROM study_note_fts
             JOIN study_note n ON n.rowid = study_note_fts.rowid
             JOIN media m ON m.media_id = n.media_id
             WHERE study_note_fts MATCH ?1 AND n.owner_id = ?2
               AND NOT EXISTS (SELECT 1
                                 FROM media_removal r
                                WHERE r.library_id = m.library_id
                                  AND r.media_id = m.media_id)
               AND {access_predicate}
             ORDER BY rank
             LIMIT ?4",
            access_predicate = access_predicate("m.library_id"),
        ))?;
        let rows = statement.query_map(
            rusqlite::params![match_query, owner_id, is_admin, limit as i64],
            |row| {
                Ok(SearchNoteHit {
                    note_id: row.get(0)?,
                    media_id: row.get(1)?,
                    course_id: row.get(2)?,
                    relative_path: row.get(3)?,
                    position_seconds: row.get(4)?,
                    updated_at: row.get(5)?,
                    snippet: row.get(6)?,
                })
            },
        )?;
        for row in rows {
            notes.push(row?);
        }
    }

    let mut lessons = Vec::new();
    {
        // Break rank ties by row ID so each page visits a distinct set of candidates.
        let mut statement = conn.prepare(&format!(
            "SELECT m.media_id, m.library_id, m.relative_path, m.size
             FROM media_fts
             JOIN media m ON m.rowid = media_fts.rowid
             WHERE media_fts MATCH ?1
               AND NOT EXISTS (SELECT 1
                                 FROM media_removal r
                                WHERE r.library_id = m.library_id
                                  AND r.media_id = m.media_id)
               AND {access_predicate}
             ORDER BY rank, media_fts.rowid
             LIMIT ?4 OFFSET ?5",
            access_predicate = access_predicate("m.library_id"),
        ))?;
        let mut text_lessons = HashMap::new();
        'pages: for offset in (0..MAX_LESSON_CANDIDATES).step_by(LESSON_CANDIDATE_PAGE_SIZE) {
            let page_size = LESSON_CANDIDATE_PAGE_SIZE.min(MAX_LESSON_CANDIDATES - offset);
            let rows = statement.query_map(
                rusqlite::params![
                    match_query,
                    owner_id,
                    is_admin,
                    page_size as i64,
                    offset as i64,
                ],
                |row| {
                    Ok((
                        SearchLessonHit {
                            media_id: row.get(0)?,
                            course_id: row.get(1)?,
                            relative_path: row.get(2)?,
                            lesson_path: None,
                        },
                        row.get::<_, i64>(3)?,
                    ))
                },
            )?;
            let mut candidates = 0;
            for row in rows {
                candidates += 1;
                let (mut hit, raw_size) = row?;
                let Ok(size) = u64::try_from(raw_size) else {
                    continue;
                };
                let file_name = hit
                    .relative_path
                    .rsplit('/')
                    .next()
                    .unwrap_or(&hit.relative_path);
                if classify(file_name, size) != MediaKind::Media {
                    if !is_text_file(file_name) || hit.relative_path.split('/').count() < 3 {
                        continue;
                    }
                    // Only build the same catalog the reader uses for courses with a text match.
                    let paths = match text_lessons.entry(hit.course_id.clone()) {
                        Entry::Occupied(entry) => entry.into_mut(),
                        Entry::Vacant(entry) => {
                            entry.insert(text_lesson_paths(db, &hit.course_id)?)
                        }
                    };
                    let Some(path) = paths.get(&hit.media_id) else {
                        continue;
                    };
                    hit.lesson_path = Some(path.clone());
                }
                lessons.push(hit);
                if lessons.len() == limit {
                    break 'pages;
                }
            }
            if candidates < page_size {
                break;
            }
        }
    }

    let mut course_ids = Vec::new();
    {
        let mut statement = conn.prepare(&format!(
            "SELECT course_id FROM course_fts
             WHERE course_fts MATCH ?1
               AND {access_predicate}
             ORDER BY rank
             LIMIT ?4",
            access_predicate = access_predicate("course_fts.course_id"),
        ))?;
        let rows = statement.query_map(
            rusqlite::params![match_query, owner_id, is_admin, limit as i64],
            |row| row.get::<_, String>(0),
        )?;
        for row in rows {
            course_ids.push(row?);
        }
    }

    let mut flashcards = Vec::new();
    {
        let mut statement = conn.prepare(&format!(
            "SELECT f.card_id, f.media_id, m.library_id, m.relative_path, f.position_seconds,
                    snippet(flashcard_fts, -1, '<mark>', '</mark>', '…', 16)
             FROM flashcard_fts
             JOIN flashcard f ON f.rowid = flashcard_fts.rowid
             JOIN media m ON m.media_id = f.media_id
             WHERE flashcard_fts MATCH ?1 AND f.owner_id = ?2
               AND NOT EXISTS (SELECT 1
                                 FROM media_removal r
                                WHERE r.library_id = m.library_id
                                  AND r.media_id = m.media_id)
               AND {access_predicate}
             ORDER BY rank
             LIMIT ?4",
            access_predicate = access_predicate("m.library_id"),
        ))?;
        let rows = statement.query_map(
            rusqlite::params![match_query, owner_id, is_admin, limit as i64],
            |row| {
                Ok(SearchFlashcardHit {
                    card_id: row.get(0)?,
                    media_id: row.get(1)?,
                    course_id: row.get(2)?,
                    relative_path: row.get(3)?,
                    position_seconds: row.get(4)?,
                    snippet: row.get(5)?,
                })
            },
        )?;
        for row in rows {
            flashcards.push(row?);
        }
    }

    let mut bookmarks = Vec::new();
    {
        let mut statement = conn.prepare(&format!(
            "SELECT b.bookmark_id, b.media_id, m.library_id, m.relative_path, b.position_seconds,
                    snippet(media_bookmark_fts, 0, '<mark>', '</mark>', '…', 16)
             FROM media_bookmark_fts
             JOIN media_bookmark b ON b.rowid = media_bookmark_fts.rowid
             JOIN media m ON m.media_id = b.media_id
             WHERE media_bookmark_fts MATCH ?1 AND b.owner_id = ?2
               AND NOT EXISTS (SELECT 1
                                 FROM media_removal r
                                WHERE r.library_id = m.library_id
                                  AND r.media_id = m.media_id)
               AND {access_predicate}
             ORDER BY rank
             LIMIT ?4",
            access_predicate = access_predicate("m.library_id"),
        ))?;
        let rows = statement.query_map(
            rusqlite::params![match_query, owner_id, is_admin, limit as i64],
            |row| {
                Ok(SearchBookmarkHit {
                    bookmark_id: row.get(0)?,
                    kind: "bookmark".to_owned(),
                    media_id: row.get(1)?,
                    course_id: row.get(2)?,
                    relative_path: row.get(3)?,
                    position_seconds: row.get(4)?,
                    snippet: row.get(5)?,
                })
            },
        )?;
        for row in rows {
            bookmarks.push(row?);
        }
    }

    if bookmarks.len() < limit {
        let remaining = (limit - bookmarks.len()) as i64;
        let mut statement = conn.prepare(&format!(
            "SELECT a.annotation_id, a.media_id, m.library_id, m.relative_path, a.page,
                    snippet(pdf_annotation_fts, -1, '<mark>', '</mark>', '…', 16)
             FROM pdf_annotation_fts
             JOIN pdf_annotation a ON a.rowid = pdf_annotation_fts.rowid
             JOIN media m ON m.media_id = a.media_id
             WHERE pdf_annotation_fts MATCH ?1 AND a.owner_id = ?2
               AND NOT EXISTS (SELECT 1
                                 FROM media_removal r
                                WHERE r.library_id = m.library_id
                                  AND r.media_id = m.media_id)
               AND {access_predicate}
             ORDER BY rank
             LIMIT ?4",
            access_predicate = access_predicate("m.library_id"),
        ))?;
        let rows = statement.query_map(
            rusqlite::params![match_query, owner_id, is_admin, remaining],
            |row| {
                Ok(SearchBookmarkHit {
                    bookmark_id: row.get(0)?,
                    kind: "pdf".to_owned(),
                    media_id: row.get(1)?,
                    course_id: row.get(2)?,
                    relative_path: row.get(3)?,
                    position_seconds: row.get(4)?,
                    snippet: row.get(5)?,
                })
            },
        )?;
        for row in rows {
            bookmarks.push(row?);
        }
    }

    let mut subtitles = Vec::new();
    {
        // FTS5 returns equal ranks in rowid (cue) order. A second ORDER BY term would make
        // SQLite sort every match in a temporary B-tree before applying the limit.
        let mut statement = conn.prepare(&format!(
            "SELECT c.cue_id, c.media_id, m.library_id, m.relative_path, c.start_ms, c.end_ms,
                    snippet(subtitle_cue_fts, 0, '<mark>', '</mark>', '…', 16)
             FROM subtitle_cue_fts
             JOIN subtitle_cue c ON c.rowid = subtitle_cue_fts.rowid
             JOIN media m ON m.media_id = c.media_id
             WHERE subtitle_cue_fts MATCH ?1
               AND m.availability = 'available'
               AND NOT EXISTS (SELECT 1
                                 FROM media_removal r
                                WHERE r.library_id = m.library_id
                                  AND r.media_id = m.media_id)
               AND {access_predicate}
             ORDER BY rank
             LIMIT ?4",
            access_predicate = access_predicate("m.library_id"),
        ))?;
        let rows = statement.query_map(
            rusqlite::params![match_query, owner_id, is_admin, limit as i64],
            |row| {
                Ok(SearchSubtitleHit {
                    cue_id: row.get(0)?,
                    media_id: row.get(1)?,
                    course_id: row.get(2)?,
                    relative_path: row.get(3)?,
                    start_ms: row.get(4)?,
                    end_ms: row.get(5)?,
                    snippet: row.get(6)?,
                })
            },
        )?;
        for row in rows {
            subtitles.push(row?);
        }
    }

    Ok(SearchResults {
        notes,
        course_ids,
        lessons,
        flashcards,
        bookmarks,
        subtitles,
    })
}

fn is_text_file(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, extension)| {
        ["txt", "md", "markdown"]
            .iter()
            .any(|candidate| extension.eq_ignore_ascii_case(candidate))
    })
}

fn text_lesson_paths(db: &Database, course_id: &str) -> Result<HashMap<String, String>> {
    let prefix: Option<String> = db
        .connection()
        .query_row(
            "SELECT prefix FROM library_root WHERE library_id = ?1",
            [course_id],
            |row| row.get(0),
        )
        .optional()?;
    let skip = prefix
        .as_deref()
        .map_or(0, |prefix| prefix.split('/').count());
    let (nodes, _) = shape_course_catalog(build_catalog_below(db, course_id, skip)?);
    let mut paths = HashMap::new();
    collect_text_lesson_paths(nodes, &mut paths);
    Ok(paths)
}

fn collect_text_lesson_paths(nodes: Vec<CatalogNode>, paths: &mut HashMap<String, String>) {
    for node in nodes {
        let files = node.files.iter().chain(&node.loose_files);
        // Match the reader's choice: a video or a readable PDF takes precedence over text.
        if node.role == NodeRole::Lesson
            && !files.clone().any(|file| {
                file.kind == MediaKind::Media
                    || (file.availability == Availability::Available
                        && file
                            .name
                            .rsplit_once('.')
                            .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("pdf")))
            })
            && let Some(text) = files
                .filter(|file| file.availability == Availability::Available)
                .find(|file| is_text_file(&file.name))
        {
            paths.insert(text.media_id.clone(), node.path);
        }
        collect_text_lesson_paths(node.children, paths);
    }
}

/// SQL predicate that keeps only rows the caller may open.
///
/// A user without rows in `user_course_access` is unrestricted, which mirrors
/// [`crate::auth::can_user_access_course`]; an administrator always passes. Filtering
/// inside the statement matters: it must happen before `LIMIT`, otherwise a restricted
/// user loses matches that the truncated window already discarded.
fn access_predicate(course_column: &str) -> String {
    format!(
        "(?3 OR NOT EXISTS (SELECT 1 FROM user_course_access a WHERE a.user_id = ?2)
             OR EXISTS (SELECT 1 FROM user_course_access a
                         WHERE a.user_id = ?2 AND a.course_id = {course_column}))"
    )
}

/// Turns arbitrary input into a safe FTS5 prefix query, or `None` when nothing is left.
///
/// Every term is a quoted string, so FTS5 operators are literal text; embedded double
/// quotes are doubled as FTS5 requires. Diacritics are handled by the index tokenizer.
pub fn fts_query(query: &str) -> Option<String> {
    // NUL and other control characters make SQLite binding fail; drop them.
    let query: String = query
        .chars()
        .filter(|c| !c.is_control() || c.is_whitespace())
        .collect();
    let trimmed: String = query.trim().chars().take(MAX_SEARCH_QUERY_CHARS).collect();
    if trimmed.chars().count() < MIN_SEARCH_QUERY_CHARS {
        return None;
    }
    let terms: Vec<String> = trimmed
        .split_whitespace()
        .filter(|term| term.chars().any(char::is_alphanumeric))
        .take(MAX_QUERY_TERMS)
        .map(|term| format!("\"{}\"*", term.replace('"', "\"\"")))
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" AND "))
    }
}

#[cfg(test)]
mod tests {
    use super::{MAX_QUERY_TERMS, fts_query};

    #[test]
    fn quoted_terms_neutralize_fts_operators() {
        assert_eq!(
            fts_query("rust ownership").as_deref(),
            Some("\"rust\"* AND \"ownership\"*")
        );
        assert_eq!(
            fts_query("NEAR(foo bar)").as_deref(),
            Some("\"NEAR(foo\"* AND \"bar)\"*")
        );
        assert_eq!(fts_query("a\"b").as_deref(), Some("\"a\"\"b\"*"));
        assert_eq!(fts_query("-*").as_deref(), None);
    }

    #[test]
    fn control_characters_are_stripped_from_the_query() {
        assert_eq!(fts_query("ab\0").as_deref(), Some("\"ab\"*"));
        assert_eq!(fts_query("\0\u{1}\0").as_deref(), None);
    }

    #[test]
    fn short_and_punctuation_only_queries_have_no_terms() {
        assert_eq!(fts_query(" a "), None);
        assert_eq!(fts_query("  "), None);
        assert_eq!(fts_query("！？"), None);
    }

    #[test]
    fn the_term_count_is_capped() {
        let query = (0..(MAX_QUERY_TERMS + 5))
            .map(|index| format!("term{index}"))
            .collect::<Vec<_>>()
            .join(" ");
        let built = fts_query(&query).unwrap();
        assert_eq!(built.matches(" AND ").count(), MAX_QUERY_TERMS - 1);
    }
}
