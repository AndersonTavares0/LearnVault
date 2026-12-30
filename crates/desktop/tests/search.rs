//! Tests of the desktop's global search at the IPC boundary.
//!
//! They do not bring up the webview: they exercise `DesktopState::search`, which the
//! `#[tauri::command]` command only wraps. The target is the contract observable by the frontend —
//! snake_case shape identical to the server's, fixed local owner, another owner's notes left out of the
//! result and no influence on the physical library.

use std::fs;
use std::path::Path;

use learnvault_desktop::{DesktopState, SearchResultsDto};

/// Desktop state with an external course imported and scanned.
fn configured(root: &Path) -> DesktopState {
    let state = DesktopState::open(&root.join("data"), &root.join("config")).unwrap();
    let course = root.join("Acervo privado");
    fs::create_dir_all(&course).unwrap();
    fs::write(course.join("01 - Ownership.mp4"), b"video").unwrap();
    state.import_course(|| Some(course)).unwrap();
    state.rescan().unwrap();
    state
}

/// Desktop state with an external course containing a lesson and its subtitle.
fn configured_with_subtitle(root: &Path) -> DesktopState {
    let state = DesktopState::open(&root.join("data"), &root.join("config")).unwrap();
    let course = root.join("Acervo privado");
    fs::create_dir_all(&course).unwrap();
    fs::write(course.join("01 - Ownership.mp4"), b"video").unwrap();
    fs::write(
        course.join("01 - Ownership.en.vtt"),
        b"WEBVTT\n\n00:00:01.500 --> 00:00:03.000\nOwnership guarantees memory safety\n",
    )
    .unwrap();
    state.import_course(|| Some(course)).unwrap();
    state.rescan().unwrap();
    state
}

/// Identity of the lesson media scanned, read straight from the local database.
fn owner_media_id(root: &Path) -> String {
    let database =
        learnvault_core::Database::open(root.join("data").join("learnvault.sqlite")).unwrap();
    database
        .connection()
        .query_row(
            "SELECT media_id FROM media WHERE relative_path LIKE '%.mp4'",
            [],
            |row| row.get(0),
        )
        .unwrap()
}

/// Identity of the only media scanned, read straight from the local database.
fn media_id(root: &Path) -> String {
    let database =
        learnvault_core::Database::open(root.join("data").join("learnvault.sqlite")).unwrap();
    database
        .connection()
        .query_row("SELECT media_id FROM media", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn search_finds_the_local_owner_notes_and_catalog_titles() {
    let root = tempfile::tempdir().unwrap();
    let state = configured(root.path());
    let media = media_id(root.path());
    state
        .create_note(&media, 42, "Ownership borrow checker notes")
        .unwrap();

    let found: SearchResultsDto = state.search("borrow", None).unwrap();
    assert_eq!(found.notes.len(), 1);
    assert_eq!(found.notes[0].media_id, media);
    assert_eq!(found.notes[0].lesson_title, "Ownership");
    assert_eq!(found.notes[0].position_seconds, 42);
    assert!(found.notes[0].snippet.contains("<mark>"));
    assert!(found.notes[0].updated_at > 0);

    let lessons = state.search("ownership", None).unwrap();
    assert_eq!(lessons.lessons.len(), 1);
    assert_eq!(lessons.lessons[0].title, "Ownership");
    assert_eq!(lessons.lessons[0].media_id, media);
}

#[test]
fn search_never_returns_notes_from_another_owner() {
    let root = tempfile::tempdir().unwrap();
    let state = configured(root.path());
    let media = media_id(root.path());
    let database =
        learnvault_core::Database::open(root.path().join("data").join("learnvault.sqlite"))
            .unwrap();
    learnvault_core::create_study_note(&database, "another-owner", &media, 0, "borrow secret")
        .unwrap();

    let found = state.search("borrow", None).unwrap();
    assert!(
        found.notes.is_empty(),
        "notas de outro dono não podem aparecer"
    );
}

#[test]
fn short_queries_and_missing_terms_return_empty_groups() {
    let root = tempfile::tempdir().unwrap();
    let state = configured(root.path());
    let media = media_id(root.path());
    state.create_note(&media, 0, "ownership").unwrap();

    let short: SearchResultsDto = state.search("o", None).unwrap();
    assert_eq!(short, SearchResultsDto::default());
    let absent = state.search("nothing-matches-this", None).unwrap();
    assert!(absent.notes.is_empty() && absent.courses.is_empty() && absent.lessons.is_empty());
}

#[test]
fn a_limit_above_the_ceiling_is_capped_by_the_core() {
    let root = tempfile::tempdir().unwrap();
    let state = configured(root.path());
    let found = state.search("ownership", Some(usize::MAX)).unwrap();
    assert_eq!(found.lessons.len(), 1);
}

#[test]
fn search_finds_subtitles_with_owning_lesson_metadata() {
    let root = tempfile::tempdir().unwrap();
    let state = configured_with_subtitle(root.path());
    let owner = owner_media_id(root.path());

    let found = state.search("guarantees", None).unwrap();
    assert_eq!(found.subtitles.len(), 1);
    let hit = &found.subtitles[0];
    assert!(hit.cue_id > 0);
    assert_eq!(hit.subtitle_name, "01 - Ownership.en.vtt");
    assert_eq!(hit.media_id, owner);
    assert_eq!(hit.course_title, "Acervo privado");
    assert_eq!(hit.lesson_path, "01 - Ownership.mp4");
    assert_eq!(hit.lesson_title, "Ownership");
    assert_eq!(hit.start_ms, 1500);
    assert_eq!(hit.end_ms, 3000);
    assert!(hit.snippet.contains("<mark>"));
    assert!(hit.snippet.contains("guarantees"));
}

#[test]
fn search_omits_subtitles_when_the_owning_lesson_was_removed() {
    let root = tempfile::tempdir().unwrap();
    let state = configured_with_subtitle(root.path());
    let owner = owner_media_id(root.path());
    let database =
        learnvault_core::Database::open(root.path().join("data").join("learnvault.sqlite"))
            .unwrap();
    let course_id: String = database
        .connection()
        .query_row(
            "SELECT library_id FROM media WHERE media_id = ?1",
            [owner.as_str()],
            |row| row.get(0),
        )
        .unwrap();
    database
        .connection()
        .execute_batch(&format!(
            "INSERT INTO media_removal (library_id, media_id, removed_at)
             VALUES ('{course_id}', '{owner}', 1);"
        ))
        .unwrap();

    let found = state.search("guarantees", None).unwrap();
    assert!(found.subtitles.is_empty());
}
