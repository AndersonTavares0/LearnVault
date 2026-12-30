//! Tests of bounded media metadata probing and version-guarded persistence.

use learnvault_core::paths::relative_path_key;
use learnvault_core::{
    Database, KeyMode, MediaMetadataUpdate, PROBE_BATCH_LIMIT, UnprobedMedia, list_unprobed_media,
    probe_media_hash, try_probe_pdf_page_count, update_media_metadata,
};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const LIB: &str = "bib-1";

fn key(path: &str) -> String {
    relative_path_key(path, KeyMode::for_host()).expect("test path must be valid")
}

fn library_db(db: &Database) -> rusqlite::Result<usize> {
    db.connection().execute(
        "INSERT INTO library (library_id, available) VALUES (?1, 1)",
        [LIB],
    )
}

fn insert_media(
    db: &Database,
    media_id: &str,
    path: &str,
    size: i64,
    mtime: i64,
    availability: &str,
) -> rusqlite::Result<usize> {
    db.connection().execute(
        "INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        rusqlite::params![media_id, LIB, path, key(path), size, mtime, availability],
    )
}

fn ids(media: &[UnprobedMedia]) -> Vec<&str> {
    media.iter().map(|item| item.media_id.as_str()).collect()
}

fn update(item: &UnprobedMedia, seconds: f64) -> MediaMetadataUpdate {
    MediaMetadataUpdate {
        media_id: item.media_id.clone(),
        duration_seconds: Some(seconds),
        page_count: None,
        content_hash: Some(format!("hash-{}", item.media_id)),
        size: item.size,
        mtime: item.mtime,
    }
}

fn hash_of(db: &Database, media_id: &str) -> Option<String> {
    db.connection()
        .query_row(
            "SELECT content_hash FROM media WHERE media_id = ?1",
            [media_id],
            |row| row.get(0),
        )
        .expect("media row must exist")
}

fn duration_of(db: &Database, media_id: &str) -> Option<f64> {
    db.connection()
        .query_row(
            "SELECT duration_seconds FROM media WHERE media_id = ?1",
            [media_id],
            |row| row.get(0),
        )
        .expect("media row must exist")
}

#[test]
fn pages_pending_media_and_skips_rows_that_need_no_probe() -> TestResult {
    let db = Database::open_in_memory()?;
    library_db(&db)?;
    for (id, path) in [
        ("m1", "A/a.mp4"),
        ("m2", "A/b.pdf"),
        ("m3", "A/c.srt"),
        ("m4", "A/d.mp4"),
        ("m5", "A/e.pdf"),
    ] {
        insert_media(&db, id, path, 1024, 1_760_000_000, "available")?;
    }

    let first = list_unprobed_media(&db, LIB, None, 2)?;
    assert_eq!(ids(&first.media), ["m1", "m2"]);
    assert!(first.has_more);

    let second = list_unprobed_media(&db, LIB, first.cursor.as_deref(), 2)?;
    assert_eq!(ids(&second.media), ["m4"]);
    assert!(second.has_more);

    let third = list_unprobed_media(&db, LIB, second.cursor.as_deref(), 2)?;
    assert_eq!(ids(&third.media), ["m5"]);
    assert!(!third.has_more);
    assert_eq!(third.cursor.as_deref(), Some(key("A/e.pdf").as_str()));
    Ok(())
}

#[test]
fn stale_results_never_overwrite_a_changed_or_missing_file() -> TestResult {
    let mut db = Database::open_in_memory()?;
    library_db(&db)?;
    insert_media(&db, "m1", "A/a.mp4", 10, 100, "available")?;

    let batch = list_unprobed_media(&db, LIB, None, PROBE_BATCH_LIMIT)?;
    let item = &batch.media[0];
    assert_eq!((item.size, item.mtime), (10, 100));

    // The file changed after the batch was read; the probe result is obsolete.
    db.connection().execute(
        "UPDATE media SET size = 20, mtime = 200 WHERE media_id = 'm1'",
        [],
    )?;
    assert_eq!(update_media_metadata(&mut db, &[update(item, 42.0)])?, 0);
    assert_eq!(duration_of(&db, "m1"), None);

    // A fresh batch carries the new version, so its result is accepted.
    let batch = list_unprobed_media(&db, LIB, None, PROBE_BATCH_LIMIT)?;
    let item = &batch.media[0];
    assert_eq!((item.size, item.mtime), (20, 200));
    assert_eq!(update_media_metadata(&mut db, &[update(item, 42.0)])?, 1);
    assert_eq!(duration_of(&db, "m1"), Some(42.0));

    // A row removed from the catalog after the read is not resurrected.
    db.connection().execute(
        "UPDATE media SET availability = 'missing' WHERE media_id = 'm1'",
        [],
    )?;
    assert_eq!(update_media_metadata(&mut db, &[update(item, 7.0)])?, 0);
    assert_eq!(duration_of(&db, "m1"), Some(42.0));
    Ok(())
}

#[test]
fn a_committed_batch_survives_reopening_the_database() -> TestResult {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("catalog.sqlite");
    let mut db = Database::open(&path)?;
    library_db(&db)?;
    for (id, name) in [("m1", "A/a.mp4"), ("m2", "A/b.mp4"), ("m3", "A/c.mp4")] {
        insert_media(&db, id, name, 1024, 1_760_000_000, "available")?;
    }

    let first = list_unprobed_media(&db, LIB, None, 2)?;
    let updates = first
        .media
        .iter()
        .map(|item| update(item, 12.0))
        .collect::<Vec<_>>();
    assert_eq!(update_media_metadata(&mut db, &updates)?, 2);
    drop(db);

    // Simulates a restart after the first committed batch: only the unfinished row remains.
    let db = Database::open(&path)?;
    let pending = list_unprobed_media(&db, LIB, None, PROBE_BATCH_LIMIT)?;
    assert_eq!(ids(&pending.media), ["m3"]);
    assert_eq!(duration_of(&db, "m1"), Some(12.0));
    assert_eq!(duration_of(&db, "m2"), Some(12.0));
    Ok(())
}

#[test]
fn backfills_missing_content_hashes_and_skips_empty_files_and_subtitles() -> TestResult {
    let dir = tempfile::tempdir()?;
    std::fs::write(dir.path().join("lesson.mp4"), b"hello video bytes")?;
    std::fs::write(dir.path().join("notes.pdf"), b"%PDF-1.4\n%%EOF")?;

    let mut db = Database::open_in_memory()?;
    library_db(&db)?;
    insert_media(&db, "m_video", "lesson.mp4", 17, 100, "available")?;
    db.connection().execute(
        "UPDATE media SET duration_seconds = 10.0 WHERE media_id = 'm_video'",
        [],
    )?;
    insert_media(&db, "m_pdf", "notes.pdf", 14, 100, "available")?;
    db.connection().execute(
        "UPDATE media SET page_count = 1 WHERE media_id = 'm_pdf'",
        [],
    )?;
    insert_media(&db, "m_empty", "empty.mp4", 0, 100, "available")?;
    db.connection().execute(
        "UPDATE media SET duration_seconds = 1.0 WHERE media_id = 'm_empty'",
        [],
    )?;
    insert_media(&db, "m_sub", "lesson.srt", 42, 100, "available")?;

    let batch = list_unprobed_media(&db, LIB, None, PROBE_BATCH_LIMIT)?;
    assert_eq!(ids(&batch.media), ["m_video", "m_pdf"]);
    assert!(batch.media.iter().all(|item| item.needs_hash));
    assert!(!batch.media[0].needs_duration);
    assert!(!batch.media[1].needs_page_count);

    let video_hash = probe_media_hash(dir.path(), "lesson.mp4").expect("video hash");
    let pdf_hash = probe_media_hash(dir.path(), "notes.pdf").expect("pdf hash");
    assert_eq!(probe_media_hash(dir.path(), "missing.mp4"), None);

    // Stale size rejects the hash update.
    assert_eq!(
        update_media_metadata(
            &mut db,
            &[MediaMetadataUpdate {
                media_id: "m_video".to_owned(),
                duration_seconds: None,
                page_count: None,
                content_hash: Some(video_hash.clone()),
                size: 999,
                mtime: 100,
            }],
        )?,
        0
    );
    assert_eq!(hash_of(&db, "m_video"), None);

    // Matching version persists both hashes without touching duration or page count.
    let updates = vec![
        MediaMetadataUpdate {
            media_id: "m_video".to_owned(),
            duration_seconds: None,
            page_count: None,
            content_hash: Some(video_hash.clone()),
            size: 17,
            mtime: 100,
        },
        MediaMetadataUpdate {
            media_id: "m_pdf".to_owned(),
            duration_seconds: None,
            page_count: None,
            content_hash: Some(pdf_hash.clone()),
            size: 14,
            mtime: 100,
        },
    ];
    assert_eq!(update_media_metadata(&mut db, &updates)?, 2);
    assert_eq!(hash_of(&db, "m_video"), Some(video_hash));
    assert_eq!(hash_of(&db, "m_pdf"), Some(pdf_hash));
    assert_eq!(duration_of(&db, "m_video"), Some(10.0));

    // Nothing remains to hash.
    let after = list_unprobed_media(&db, LIB, None, PROBE_BATCH_LIMIT)?;
    assert!(after.media.is_empty());
    Ok(())
}

#[test]
fn a_pdf_without_pages_is_told_apart_from_an_unreadable_one() -> TestResult {
    let dir = tempfile::tempdir()?;
    std::fs::write(dir.path().join("broken.pdf"), "%PDF-1.4 no page tree")?;

    assert_eq!(try_probe_pdf_page_count(dir.path(), "broken.pdf")?, None);
    assert!(try_probe_pdf_page_count(dir.path(), "absent.pdf").is_err());
    Ok(())
}
