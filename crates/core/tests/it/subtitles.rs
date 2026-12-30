//! Tests of incremental subtitle indexing and subtitle FTS5 search.

use std::fs;
use std::path::Path;

use learnvault_core::{
    Database, MAX_SUBTITLE_BYTES, RemoteSubtitleRead, apply_remote_subtitle_read, index_subtitles,
    parse_subtitle_cues, remote_subtitle_candidates, rescan, search, set_user_course_access,
};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const LIB: &str = "lib-1";

fn write_file(root: &Path, relative_path: &str, content: &[u8]) -> TestResult {
    let path = root.join(relative_path);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, content)?;
    Ok(())
}

fn indexed_count(db: &Database) -> i64 {
    db.connection()
        .query_row("SELECT COUNT(*) FROM subtitle_index", [], |row| row.get(0))
        .expect("subtitle_index must be readable")
}

#[test]
fn subtitle_cues_are_searchable_with_diacritics_prefix_and_timestamps() -> TestResult {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    write_file(
        root,
        "Course/01 Lesson/01 Video.vtt",
        b"WEBVTT\n\n00:00:01.500 --> 00:00:03.000\nPrograma\xc3\xa7\xc3\xa3o em <b>Rust</b>\n\n00:00:04.000 --> 00:00:05.000\nBorrow checker\n",
    )?;
    let mut db = Database::open_in_memory()?;
    rescan(&mut db, LIB, root)?;

    let found = search(&db, "owner-a", false, "programacao", 20)?;
    assert_eq!(found.subtitles.len(), 1);
    let hit = &found.subtitles[0];
    assert_eq!(hit.start_ms, 1_500);
    assert_eq!(hit.end_ms, 3_000);
    assert_eq!(hit.course_id, LIB);
    assert_eq!(hit.relative_path, "Course/01 Lesson/01 Video.vtt");
    assert!(hit.snippet.contains("<mark>"));
    assert!(hit.snippet.contains("Programação"));

    // Automatic prefix and diacritic folding reach the same cue.
    let prefix = search(&db, "owner-a", false, "prog", 20)?;
    assert_eq!(prefix.subtitles.len(), 1);
    assert_eq!(prefix.subtitles[0].cue_id, hit.cue_id);
    assert_eq!(prefix.subtitles[0].start_ms, 1_500);

    // Raw FTS syntax never leaks through the caller's query.
    assert!(
        search(&db, "owner-a", false, "NEAR(programacao", 20)?
            .subtitles
            .is_empty()
    );
    Ok(())
}

#[test]
fn indexing_is_incremental_and_replaces_changed_cues() -> TestResult {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let subtitle = "Course/01 Lesson/01 Video.srt";
    write_file(
        root,
        subtitle,
        b"1\n00:00:00,000 --> 00:00:01,000\nAlpha term\n",
    )?;
    let mut db = Database::open_in_memory()?;
    rescan(&mut db, LIB, root)?;
    assert_eq!(
        search(&db, "owner-a", false, "alpha", 20)?.subtitles.len(),
        1
    );

    // A second scan with unchanged metadata skips the file without touching its state.
    db.connection()
        .execute("UPDATE subtitle_index SET indexed_at = 42", [])?;
    rescan(&mut db, LIB, root)?;
    let indexed_at: i64 =
        db.connection()
            .query_row("SELECT indexed_at FROM subtitle_index", [], |row| {
                row.get(0)
            })?;
    assert_eq!(indexed_at, 42, "unchanged subtitle must not be re-indexed");

    write_file(
        root,
        subtitle,
        b"1\n00:00:02,000 --> 00:00:03,000\nBeta term with new length\n",
    )?;
    rescan(&mut db, LIB, root)?;
    let beta = search(&db, "owner-a", false, "beta", 20)?;
    assert_eq!(beta.subtitles.len(), 1);
    assert_eq!(beta.subtitles[0].start_ms, 2_000);
    assert!(
        search(&db, "owner-a", false, "alpha", 20)?
            .subtitles
            .is_empty(),
        "replaced cues must not stay in FTS"
    );
    Ok(())
}

#[test]
fn remote_reads_preserve_old_cues_on_failure_and_ignore_stale_candidates() -> TestResult {
    let dir = tempfile::tempdir()?;
    write_file(
        dir.path(),
        "Course/01 Lesson/01 Video.vtt",
        b"WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOriginal remote cue\n",
    )?;
    let mut db = Database::open_in_memory()?;
    rescan(&mut db, LIB, dir.path())?;
    db.connection().execute(
        "UPDATE subtitle_index SET indexed_mtime = indexed_mtime - 1",
        [],
    )?;

    let candidates = remote_subtitle_candidates(
        &db,
        &[LIB.to_owned()],
        &["Course/01 Lesson/01 Video.vtt".to_owned()],
    )?;
    assert_eq!(candidates.len(), 1);
    let candidate = &candidates[0];
    assert_eq!(candidate.library_id, LIB);
    assert_eq!(candidate.relative_path, "Course/01 Lesson/01 Video.vtt");
    assert!(!apply_remote_subtitle_read(
        &mut db,
        candidate,
        RemoteSubtitleRead::Unreadable,
    )?);
    assert_eq!(
        search(&db, "owner-a", false, "original", 20)?
            .subtitles
            .len(),
        1,
        "failed remote reads leave the last valid cues available"
    );

    db.connection().execute(
        "UPDATE media SET mtime = mtime + 1 WHERE media_id = ?1",
        [&candidate.media_id],
    )?;
    assert!(!apply_remote_subtitle_read(
        &mut db,
        candidate,
        RemoteSubtitleRead::Bytes(
            b"WEBVTT\n\n00:00:03.000 --> 00:00:04.000\nStale remote cue\n".to_vec(),
        ),
    )?);
    assert_eq!(
        search(&db, "owner-a", false, "stale", 20)?.subtitles.len(),
        0,
        "a changed fingerprint invalidates the read snapshot"
    );
    Ok(())
}

#[test]
fn oversized_subtitles_are_skipped_without_reading_or_modifying_the_file() -> TestResult {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let content = format!(
        "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n{}\n",
        "x".repeat(MAX_SUBTITLE_BYTES as usize)
    );
    let relative = "Course/01 Lesson/01 Video.vtt";
    write_file(root, relative, content.as_bytes())?;
    let before = fs::read(root.join(relative))?;
    let mut db = Database::open_in_memory()?;
    rescan(&mut db, LIB, root)?;

    assert_eq!(fs::read(root.join(relative))?, before);
    assert_eq!(
        search(&db, "owner-a", false, "xxxx", 20)?.subtitles.len(),
        0
    );
    assert_eq!(
        indexed_count(&db),
        1,
        "the oversized file state is recorded"
    );

    db.connection()
        .execute("UPDATE subtitle_index SET indexed_at = 42", [])?;
    rescan(&mut db, LIB, root)?;
    let indexed_at: i64 =
        db.connection()
            .query_row("SELECT indexed_at FROM subtitle_index", [], |row| {
                row.get(0)
            })?;
    assert_eq!(indexed_at, 42, "oversized file must not be re-read");
    Ok(())
}

#[test]
fn missing_and_explicitly_removed_subtitles_lose_their_cues() -> TestResult {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let first_name = "Course/01 Lesson/01 Video.vtt";
    let second_name = "Course/01 Lesson/02 Video.vtt";
    write_file(
        root,
        first_name,
        b"WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nRemoval marker\n",
    )?;
    write_file(
        root,
        second_name,
        b"WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nMissing marker\n",
    )?;
    let mut db = Database::open_in_memory()?;
    rescan(&mut db, LIB, root)?;
    assert_eq!(
        search(&db, "owner-a", false, "removal", 20)?
            .subtitles
            .len(),
        1
    );
    assert_eq!(
        search(&db, "owner-a", false, "missing", 20)?
            .subtitles
            .len(),
        1
    );

    let media_id: String = db.connection().query_row(
        "SELECT media_id FROM media WHERE relative_path = ?1",
        [first_name],
        |row| row.get(0),
    )?;
    db.connection().execute(
        "INSERT INTO media_removal (library_id, media_id, removed_at) VALUES (?1, ?2, 1)",
        rusqlite::params![LIB, media_id],
    )?;
    let summary = index_subtitles(&mut db, LIB, root)?;
    assert!(summary.cleared >= 1);
    assert!(
        search(&db, "owner-a", false, "removal", 20)?
            .subtitles
            .is_empty()
    );
    let cues: i64 = db.connection().query_row(
        "SELECT COUNT(*) FROM subtitle_cue WHERE media_id = ?1",
        [&media_id],
        |row| row.get(0),
    )?;
    assert_eq!(cues, 0);

    db.connection()
        .execute("DELETE FROM media_removal WHERE media_id = ?1", [&media_id])?;
    fs::remove_file(root.join(second_name))?;
    rescan(&mut db, LIB, root)?;
    assert!(
        search(&db, "owner-a", false, "missing", 20)?
            .subtitles
            .is_empty()
    );
    Ok(())
}

#[test]
fn subtitle_search_respects_access_and_removal_filters() -> TestResult {
    let first = tempfile::tempdir()?;
    let second = tempfile::tempdir()?;
    write_file(
        first.path(),
        "Course/01 Lesson/01 Video.vtt",
        b"WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nAllowed access word\n",
    )?;
    write_file(
        second.path(),
        "Course/01 Lesson/01 Video.vtt",
        b"WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nRestricted access word\n",
    )?;
    let mut db = Database::open_in_memory()?;
    rescan(&mut db, "lib-1", first.path())?;
    rescan(&mut db, "lib-2", second.path())?;
    db.connection().execute(
        "INSERT INTO user (user_id, username, password_hash, is_admin, created_at)
         VALUES ('owner-a', 'owner-a', 'hash', 0, 1760000000)",
        [],
    )?;
    set_user_course_access(&mut db, "owner-a", Some(&["lib-1".to_owned()]))?;

    let restricted = search(&db, "owner-a", false, "access", 20)?;
    assert_eq!(restricted.subtitles.len(), 1);
    assert_eq!(restricted.subtitles[0].course_id, "lib-1");
    assert_eq!(
        search(&db, "owner-a", true, "access", 20)?.subtitles.len(),
        2
    );

    let media_id: String = db.connection().query_row(
        "SELECT media_id FROM media WHERE library_id = 'lib-1' AND relative_path LIKE '%.vtt'",
        [],
        |row| row.get(0),
    )?;
    db.connection().execute(
        "INSERT INTO media_removal (library_id, media_id, removed_at) VALUES ('lib-1', ?1, 1)",
        [&media_id],
    )?;
    let after_removal = search(&db, "owner-a", true, "access", 20)?;
    assert_eq!(after_removal.subtitles.len(), 1);
    assert_eq!(after_removal.subtitles[0].course_id, "lib-2");
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_symlink_swapped_in_place_is_never_read_for_indexing() -> TestResult {
    use std::os::unix::fs::symlink;

    let dir = tempfile::tempdir()?;
    let outside = tempfile::tempdir()?;
    let root = dir.path();
    let relative = "Course/01 Lesson/01 Video.vtt";
    write_file(
        root,
        relative,
        b"WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nInside text\n",
    )?;
    let secret = outside.path().join("secret.vtt");
    fs::write(
        &secret,
        b"WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOutside secret\n",
    )?;
    let mut db = Database::open_in_memory()?;
    rescan(&mut db, LIB, root)?;

    fs::remove_file(root.join(relative))?;
    symlink(&secret, root.join(relative))?;
    db.connection().execute(
        "UPDATE subtitle_index SET indexed_mtime = indexed_mtime + 1",
        [],
    )?;
    let summary = index_subtitles(&mut db, LIB, root)?;
    assert_eq!(summary.unreadable, 1);
    assert!(
        search(&db, "owner-a", false, "outside", 20)?
            .subtitles
            .is_empty()
    );
    assert_eq!(
        search(&db, "owner-a", false, "inside", 20)?.subtitles.len(),
        1,
        "the previous safe cues stay until the file is readable again"
    );
    Ok(())
}

#[test]
fn parser_keeps_cue_milliseconds_and_strips_unknown_markup() {
    assert_eq!(
        parse_subtitle_cues(
            "srt",
            "1\n00:01:02,500 --> 00:01:04,000\n{\\an8}Line &amp; one\n",
        ),
        vec![learnvault_core::ParsedCue {
            start_ms: 62_500,
            end_ms: 64_000,
            text: "Line & one".to_owned(),
        }]
    );
}
