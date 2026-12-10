//! Tests of bounded media metadata probing and version-guarded persistence.

use learnvault_core::paths::relative_path_key;
use learnvault_core::{
    Database, KeyMode, MediaMetadataUpdate, PROBE_BATCH_LIMIT, UnprobedMedia, list_unprobed_media,
    update_media_metadata,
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
        size: item.size,
        mtime: item.mtime,
    }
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
