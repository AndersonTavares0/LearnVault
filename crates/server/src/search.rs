//! Global search over notes, catalog titles and subtitle cues.
//!
//! The route is authenticated: the owner is always the session user, so notes can only be
//! found by the person who wrote them. Course titles come from the server registry and are
//! refreshed in the FTS index before each query; lesson titles come from the catalog paths.
//! The query is bound as a parameter by [`learnvault_core::search`]; this adapter only
//! validates the HTTP shape and adds presentation metadata.

use std::collections::{HashMap, hash_map::Entry};

use axum::{
    Json,
    extract::{RawQuery, State},
    http::HeaderMap,
    response::{IntoResponse, Response},
};
use learnvault_core::{Database, SearchResults, SubtitleLessonOwner};
use serde::{Deserialize, Serialize};

use crate::study::{run_study, study_failure_response, user_or_response};

/// Results per group when the client does not ask for a limit.
const DEFAULT_SEARCH_LIMIT: usize = 10;

#[derive(Debug, Deserialize)]
struct SearchQuery {
    q: Option<String>,
    limit: Option<usize>,
}

#[derive(Serialize)]
struct SearchResponse {
    notes: Vec<NoteResult>,
    courses: Vec<CourseResult>,
    lessons: Vec<LessonResult>,
    flashcards: Vec<FlashcardResult>,
    bookmarks: Vec<BookmarkResult>,
    subtitles: Vec<SubtitleResult>,
}

#[derive(Serialize)]
struct SubtitleResult {
    cue_id: i64,
    subtitle_name: String,
    media_id: String,
    course_id: String,
    course_title: String,
    lesson_path: String,
    lesson_title: String,
    start_ms: i64,
    end_ms: i64,
    snippet: String,
}

#[derive(Serialize)]
struct FlashcardResult {
    card_id: String,
    media_id: String,
    course_id: String,
    course_title: String,
    lesson_path: String,
    lesson_title: String,
    position_seconds: Option<i64>,
    snippet: String,
}

#[derive(Serialize)]
struct BookmarkResult {
    bookmark_id: String,
    kind: String,
    media_id: String,
    course_id: String,
    course_title: String,
    lesson_path: String,
    lesson_title: String,
    position_seconds: i64,
    snippet: String,
}

#[derive(Serialize)]
struct NoteResult {
    note_id: String,
    media_id: String,
    course_id: String,
    course_title: String,
    lesson_path: String,
    lesson_title: String,
    position_seconds: i64,
    updated_at: i64,
    /// Matched fragment; `<mark>` and `</mark>` wrap the highlighted terms.
    snippet: String,
}

#[derive(Serialize)]
struct CourseResult {
    course_id: String,
    title: String,
}

#[derive(Serialize)]
struct LessonResult {
    course_id: String,
    course_title: String,
    media_id: String,
    path: String,
    title: String,
}

/// `GET /api/search?q=&limit=` — notes of the session user plus shared course/lesson titles.
///
/// A missing or too-short query is a valid request with empty groups, not an error.
pub(crate) async fn search(
    State(state): State<crate::AppState>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let user = match user_or_response(&state, &headers).await {
        Ok(user) => user,
        Err(failure) => return failure.into_response(),
    };
    let Some(query) =
        serde_urlencoded::from_str::<SearchQuery>(raw.as_deref().unwrap_or_default()).ok()
    else {
        return crate::catalog::private_no_store(
            (
                axum::http::StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "invalid_query" })),
            )
                .into_response(),
        );
    };
    let limit = query.limit.unwrap_or(DEFAULT_SEARCH_LIMIT);
    let text = query.q.unwrap_or_default();
    let owner = user.user_id;
    let admin = user.is_admin;

    let registered = state.courses_snapshot();
    let sources = state.sources_snapshot();
    let mut base_titles: HashMap<String, String> = registered
        .iter()
        .map(|course| (course.id.clone(), course.title.clone()))
        .collect();
    let mut base_index: Vec<(String, String)> = registered
        .iter()
        .map(|course| (course.id.clone(), course.title.clone()))
        .collect();

    let outcome = run_study(&state, move |db| {
        let allowed = if admin {
            None
        } else {
            learnvault_core::list_user_course_access(db, &owner)?
        };
        let is_allowed = |id: &str| {
            allowed
                .as_ref()
                .is_none_or(|ids| ids.iter().any(|candidate| candidate == id))
        };
        for source in &sources {
            let roots = learnvault_core::list_roots(db, &source.id)?;
            let all_titles = crate::catalog::root_titles(&roots);
            for (root, title) in roots.iter().zip(all_titles) {
                base_index.push((root.library_id.clone(), title));
            }
            base_index.push((source.id.clone(), source.name.clone()));

            let visible: Vec<_> = roots
                .into_iter()
                .filter(|root| is_allowed(&root.library_id))
                .collect();
            let visible_titles = crate::catalog::root_titles(&visible);
            for (root, title) in visible.into_iter().zip(visible_titles) {
                base_titles.insert(root.library_id, title);
            }
            if is_allowed(&source.id) {
                base_titles
                    .entry(source.id.clone())
                    .or_insert_with(|| source.name.clone());
            }
        }
        // A title given by an administrator replaces the folder name in the index and the results.
        let given = learnvault_core::list_course_titles(db)?;
        for (id, title) in &mut base_index {
            if let Some(name) = given.get(id) {
                title.clone_from(name);
            }
        }
        for (id, title) in &mut base_titles {
            if let Some(name) = given.get(id) {
                title.clone_from(name);
            }
        }
        learnvault_core::sync_course_index(db, &base_index)?;
        let indexed_titles: HashMap<String, String> = base_index.into_iter().collect();
        let results = learnvault_core::search(db, &owner, admin, &text, limit)?;
        present(results, &base_titles, &indexed_titles, &text, db)
    })
    .await;

    match outcome {
        Ok(response) => crate::catalog::private_no_store(Json(response).into_response()),
        Err(failure) => study_failure_response(failure),
    }
}

/// Keeps only registered courses, so a result always has a page to open.
fn present(
    results: SearchResults,
    titles: &HashMap<String, String>,
    indexed_titles: &HashMap<String, String>,
    query: &str,
    db: &Database,
) -> learnvault_core::Result<SearchResponse> {
    let notes = results
        .notes
        .into_iter()
        .filter_map(|hit| {
            let course_title = titles.get(&hit.course_id)?.clone();
            Some(NoteResult {
                note_id: hit.note_id,
                media_id: hit.media_id,
                course_id: hit.course_id,
                course_title,
                lesson_title: lesson_title(&hit.relative_path),
                lesson_path: hit.relative_path,
                position_seconds: hit.position_seconds,
                updated_at: hit.updated_at,
                snippet: hit.snippet,
            })
        })
        .collect();
    let courses = results
        .course_ids
        .into_iter()
        .filter_map(|course_id| {
            let title = titles.get(&course_id)?.clone();
            if indexed_titles
                .get(&course_id)
                .is_some_and(|indexed| indexed != &title)
                && !title_matches_query(&title, query)
            {
                return None;
            }
            Some(CourseResult { course_id, title })
        })
        .collect();
    let lessons = results
        .lessons
        .into_iter()
        .filter_map(|hit| {
            let course_title = titles.get(&hit.course_id)?.clone();
            Some(LessonResult {
                course_id: hit.course_id,
                course_title,
                media_id: hit.media_id,
                title: lesson_title(&hit.relative_path),
                path: hit.lesson_path.unwrap_or(hit.relative_path),
            })
        })
        .collect();
    let flashcards = results
        .flashcards
        .into_iter()
        .filter_map(|hit| {
            let course_title = titles.get(&hit.course_id)?.clone();
            Some(FlashcardResult {
                card_id: hit.card_id,
                media_id: hit.media_id,
                course_id: hit.course_id,
                course_title,
                lesson_title: lesson_title(&hit.relative_path),
                lesson_path: hit.relative_path,
                position_seconds: hit.position_seconds,
                snippet: hit.snippet,
            })
        })
        .collect();
    let bookmarks = results
        .bookmarks
        .into_iter()
        .filter_map(|hit| {
            let course_title = titles.get(&hit.course_id)?.clone();
            Some(BookmarkResult {
                bookmark_id: hit.bookmark_id,
                kind: hit.kind,
                media_id: hit.media_id,
                course_id: hit.course_id,
                course_title,
                lesson_title: lesson_title(&hit.relative_path),
                lesson_path: hit.relative_path,
                position_seconds: hit.position_seconds,
                snippet: hit.snippet,
            })
        })
        .collect();
    let mut subtitle_owners: HashMap<String, HashMap<String, SubtitleLessonOwner>> = HashMap::new();
    let mut subtitles = Vec::new();
    for hit in results.subtitles {
        let Some(course_title) = titles.get(&hit.course_id).cloned() else {
            continue;
        };
        let owners = match subtitle_owners.entry(hit.course_id.clone()) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => {
                entry.insert(learnvault_core::subtitle_lesson_owners(db, &hit.course_id)?)
            }
        };
        let Some(owner) = owners.get(&hit.media_id) else {
            continue;
        };
        subtitles.push(SubtitleResult {
            cue_id: hit.cue_id,
            subtitle_name: hit
                .relative_path
                .rsplit('/')
                .next()
                .unwrap_or_default()
                .to_owned(),
            media_id: owner.media_id.clone(),
            course_id: hit.course_id,
            course_title,
            lesson_path: owner.path.clone(),
            lesson_title: owner.title.clone(),
            start_ms: hit.start_ms,
            end_ms: hit.end_ms,
            snippet: hit.snippet,
        });
    }
    Ok(SearchResponse {
        notes,
        courses,
        lessons,
        flashcards,
        bookmarks,
        subtitles,
    })
}

/// Verifies that a user's visible course title actually matches the search terms when the
/// shared `course_fts` row carried an extra parent disambiguator hidden from this user.
fn title_matches_query(title: &str, query: &str) -> bool {
    let title_tokens: Vec<String> = title
        .split(|c: char| !c.is_alphanumeric())
        .filter(|token| !token.is_empty())
        .map(str::to_lowercase)
        .collect();
    let mut query_terms = query
        .split_whitespace()
        .filter(|term| term.chars().any(char::is_alphanumeric))
        .peekable();
    if query_terms.peek().is_none() {
        return false;
    }
    query_terms.all(|term| {
        term.split(|c: char| !c.is_alphanumeric())
            .filter(|part| !part.is_empty())
            .all(|part| {
                let needle = part.to_lowercase();
                title_tokens.iter().any(|token| token.starts_with(&needle))
            })
    })
}

/// Lesson title from its relative path: file name without extension, cleaned like the catalog.
pub(crate) fn lesson_title(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    learnvault_core::catalog::clean_node_title(stem)
}

#[cfg(test)]
mod tests {
    use super::lesson_title;

    #[test]
    fn lesson_titles_drop_the_extension_and_number_prefix() {
        assert_eq!(lesson_title("Module/01 - Ownership.mp4"), "Ownership");
        assert_eq!(lesson_title("Just A File.mkv"), "Just A File");
        assert_eq!(lesson_title("2024"), "2024");
    }
}
