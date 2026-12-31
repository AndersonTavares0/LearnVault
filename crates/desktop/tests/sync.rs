//! The desktop's offline queue: durability, replay with the same `op_id` and application of
//! what arrives from the server.

use learnvault_core::{
    Database, KeyMode, SyncOperation, SyncOperationInput, SyncPayload, apply_operations,
    pull_operations, push_operations,
};
use learnvault_desktop::{DesktopState, IpcErrorCode, study, sync};

type TestResult = Result<(), Box<dyn std::error::Error>>;

/// Converts the IPC error (which does not implement `Error`) into a test error.
fn ok<T>(result: Result<T, learnvault_desktop::IpcError>) -> Result<T, Box<dyn std::error::Error>> {
    result.map_err(|error| format!("{error:?}").into())
}

/// Opens (or reopens) the desktop's local database.
fn database(path: &std::path::Path) -> Database {
    Database::open(path).expect("o banco local deve abrir")
}

fn seed(db: &Database) {
    let key =
        learnvault_core::paths::relative_path_key("curso/aula.mp4", KeyMode::for_host()).unwrap();
    db.connection()
        .execute_batch(&format!(
            "INSERT INTO library (library_id, available) VALUES ('library-1', 1);
             INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
             VALUES ('m1', 'library-1', 'curso/aula.mp4', '{key}', 1024, 1760000000, 'available');"
        ))
        .unwrap();
}

/// Seeds one media row with a shared content hash so the two databases pair it during sync.
fn seed_sync_media(db: &Database, media_id: &str, library_id: &str) -> TestResult {
    let key =
        learnvault_core::paths::relative_path_key("curso/aula.mp4", KeyMode::for_host()).unwrap();
    db.connection().execute_batch(&format!(
        "INSERT OR IGNORE INTO library (library_id, available) VALUES ('{library_id}', 1);
         INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability, content_hash)
         VALUES ('{media_id}', '{library_id}', 'curso/aula.mp4', '{key}', 4096, 1760000000, 'available', 'hash-shared');"
    ))?;
    Ok(())
}

#[test]
fn every_syncable_write_lands_in_the_durable_outbox() -> TestResult {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("desktop.sqlite");
    {
        let db = database(&path);
        seed(&db);

        ok(study::record_position(&db, "m1", 42))?;
        ok(study::set_completed(&db, "m1", true))?;
        let note = ok(study::create_note(&db, "m1", 10, "primeira anotação"))?;
        ok(study::update_note(&db, &note.note_id, "anotação revisada"))?;
        let card = ok(study::create_flashcard(&db, "m1", "frente", "verso", None))?;
        ok(study::update_flashcard(
            &db,
            &card.card_id,
            "frente revisada",
            "verso",
        ))?;
        ok(study::review_flashcard(&db, &card.card_id, "good"))?;
        ok(study::create_bookmark(&db, "m1", 30, "marcador"))?;
        ok(study::save_playback_preference(&db, 125, 100, "pt-BR"))?;

        // Deletions are also syncable writes.
        let deleted_note = ok(study::create_note(&db, "m1", 20, "nota descartada"))?;
        ok(study::delete_note(&db, &deleted_note.note_id))?;
        let deleted_card = ok(study::create_flashcard(&db, "m1", "frente", "verso", None))?;
        ok(study::delete_flashcard(&db, &deleted_card.card_id))?;
        let deleted_bookmark = ok(study::create_bookmark(&db, "m1", 40, "marcador descartado"))?;
        ok(study::delete_bookmark(&db, &deleted_bookmark.bookmark_id))?;

        let pending = ok(sync::pending(&db, 100))?;
        let kinds: Vec<&str> = pending
            .iter()
            .map(|operation| match operation.payload {
                SyncPayload::Progress { .. } => "progress",
                SyncPayload::Note { .. } => "note",
                SyncPayload::NoteDeleted { .. } => "note_deleted",
                SyncPayload::Bookmark { .. } => "bookmark",
                SyncPayload::BookmarkDeleted { .. } => "bookmark_deleted",
                SyncPayload::FlashcardCreated { .. } => "flashcard_created",
                SyncPayload::FlashcardUpdated { .. } => "flashcard_updated",
                SyncPayload::FlashcardDeleted { .. } => "flashcard_deleted",
                SyncPayload::FlashcardReview { .. } => "flashcard_review",
                SyncPayload::FlashcardReviewUndone { .. } => "flashcard_review_undone",
                SyncPayload::Preference { .. } => "preference",
            })
            .collect();
        assert_eq!(
            kinds,
            vec![
                "progress",
                "note",
                "note",
                "flashcard_created",
                "flashcard_updated",
                "flashcard_review",
                "bookmark",
                "preference",
                "note",
                "note_deleted",
                "flashcard_created",
                "flashcard_deleted",
                "bookmark",
                "bookmark_deleted",
            ]
        );
        // The synced version is marked on the local row.
        let version: Option<String> = db.connection().query_row(
            "SELECT sync_version FROM study_note WHERE note_id = ?1",
            [&note.note_id],
            |row| row.get(0),
        )?;
        assert!(
            version.is_some(),
            "a anotação local aponta a versão da fila"
        );
    }

    // Reopening the application preserves the queue and the device identity.
    let db = database(&path);
    let pending = ok(sync::pending(&db, 100))?;
    assert_eq!(pending.len(), 14, "o outbox sobrevive à reinicialização");
    let state = ok(sync::state(&db))?;
    assert!(!state.device_id.is_empty());
    assert_eq!(ok(sync::state(&db))?.device_id, state.device_id);
    Ok(())
}

#[test]
fn a_retried_batch_is_not_duplicated_on_the_server() -> TestResult {
    let desktop_dir = tempfile::tempdir()?;
    let desktop = database(&desktop_dir.path().join("desktop.sqlite"));
    seed(&desktop);
    ok(study::record_position(&desktop, "m1", 90))?;
    ok(study::set_completed(&desktop, "m1", true))?;

    let state = ok(sync::state(&desktop))?;
    let batch = ok(sync::pending(&desktop, 100))?;
    assert_eq!(
        batch.len(),
        1,
        "a segunda escrita de progresso substitui a primeira na fila"
    );

    // The server is another database; the same batch is sent twice.
    let server_dir = tempfile::tempdir()?;
    let server = database(&server_dir.path().join("server.sqlite"));
    seed(&server);
    let first = push_operations(&server, "usr-1", &state.device_id, &batch)?;
    assert_eq!((first.applied, first.duplicated), (1, 0));
    let retry = push_operations(&server, "usr-1", &state.device_id, &batch)?;
    assert_eq!((retry.applied, retry.duplicated), (0, 1));

    // Only after the acceptance does the desktop clear the queue.
    let accepted: Vec<String> = batch
        .iter()
        .map(|operation| operation.op_id.clone())
        .collect();
    assert_eq!(ok(sync::acknowledge(&desktop, &accepted))?, 1);
    assert!(ok(sync::pending(&desktop, 100))?.is_empty());

    let progress: (i64, i64) = server.connection().query_row(
        "SELECT position_seconds, completed FROM study_state WHERE owner_id = 'usr-1'",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!(progress, (90, 1));
    Ok(())
}

#[test]
fn pulled_operations_apply_locally_and_advance_the_cursor() -> TestResult {
    let desktop_dir = tempfile::tempdir()?;
    let desktop = database(&desktop_dir.path().join("desktop.sqlite"));
    seed(&desktop);
    let local = ok(sync::state(&desktop))?;

    // The server received a write from another device.
    let server_dir = tempfile::tempdir()?;
    let server = database(&server_dir.path().join("server.sqlite"));
    seed(&server);
    push_operations(
        &server,
        "usr-1",
        "device-other",
        &[SyncOperationInput {
            op_id: "op-remote".to_owned(),
            client_at: 100,
            payload: SyncPayload::Progress {
                media_id: "m1".to_owned(),
                position_seconds: 120,
                completed: true,
                elsewhere: false,
            },
        }],
    )?;

    let page = pull_operations(&server, "usr-1", &local.device_id, 0, 100)?;
    assert_eq!(page.items.len(), 1);
    assert_eq!(ok(sync::apply(&desktop, &page.items, page.cursor))?, 1);
    let after = ok(sync::state(&desktop))?;
    assert_eq!(after.pull_cursor, page.cursor);

    let progress = ok(study::progress(&desktop, "m1"))?;
    assert_eq!(progress.position_seconds, 120);
    assert!(progress.completed);

    // Reapplying the same page does not duplicate the effect.
    ok(sync::apply(&desktop, &page.items, page.cursor))?;
    assert_eq!(ok(study::progress(&desktop, "m1"))?.position_seconds, 120);
    Ok(())
}

#[test]
fn a_pulled_note_does_not_overwrite_a_divergent_local_note() -> TestResult {
    let desktop_dir = tempfile::tempdir()?;
    let desktop = database(&desktop_dir.path().join("desktop.sqlite"));
    seed(&desktop);
    let note = ok(study::create_note(&desktop, "m1", 10, "local"))?;

    let remote: Vec<SyncOperation> = vec![SyncOperation {
        seq: 1,
        op_id: "op-remote".to_owned(),
        device_id: "device-other".to_owned(),
        client_at: 200,
        payload: SyncPayload::Note {
            note_id: note.note_id.clone(),
            media_id: "m1".to_owned(),
            position_seconds: 10,
            content: "remoto".to_owned(),
            created_at: 200,
            updated_at: 200,
        },
    }];
    ok(sync::apply(&desktop, &remote, 1))?;

    let notes = ok(study::list_notes(&desktop, Some("m1")))?;
    assert_eq!(notes.len(), 2, "o texto remoto vira uma cópia");
    let contents: Vec<&str> = notes.iter().map(|note| note.content.as_str()).collect();
    assert!(contents.contains(&"local"));
    assert!(contents.contains(&"remoto"));
    Ok(())
}

#[test]
fn a_progress_error_is_still_reported_without_touching_the_queue() -> TestResult {
    let dir = tempfile::tempdir()?;
    let db = database(&dir.path().join("desktop.sqlite"));
    seed(&db);

    let missing = study::record_position(&db, "desconhecida", 1);
    assert!(matches!(missing, Err(error) if error.code == IpcErrorCode::MediaNotFound));
    assert!(ok(sync::pending(&db, 10))?.is_empty());
    Ok(())
}

#[test]
fn applying_remote_operations_keeps_a_cursor_even_without_effect() -> TestResult {
    let dir = tempfile::tempdir()?;
    let db = database(&dir.path().join("desktop.sqlite"));
    seed(&db);

    // Operation whose media does not exist locally: it does not fail and does not lose the cursor.
    let operations = vec![SyncOperation {
        seq: 4,
        op_id: "op-ghost".to_owned(),
        device_id: "device-other".to_owned(),
        client_at: 100,
        payload: SyncPayload::Progress {
            media_id: "ghost".to_owned(),
            position_seconds: 5,
            completed: true,
            elsewhere: false,
        },
    }];
    assert_eq!(ok(sync::apply(&db, &operations, 4))?, 1);
    let state = ok(sync::state(&db))?;
    assert_eq!(state.pull_cursor, 4);
    assert!(!state.device_id.is_empty());
    Ok(())
}

#[test]
fn applying_a_legacy_operation_without_a_cursor_does_not_regress() -> TestResult {
    let dir = tempfile::tempdir()?;
    let db = database(&dir.path().join("desktop.sqlite"));
    seed(&db);
    let operation = SyncOperation {
        seq: 9,
        op_id: "op-1".to_owned(),
        device_id: "device-other".to_owned(),
        client_at: 100,
        payload: SyncPayload::Progress {
            media_id: "m1".to_owned(),
            position_seconds: 5,
            completed: false,
            elsewhere: false,
        },
    };
    apply_operations(&db, "desktop-local", &[operation], 9)?;
    assert_eq!(ok(sync::state(&db))?.pull_cursor, 9);
    Ok(())
}

fn spawn_test_server(
    server_db: std::sync::Arc<std::sync::Mutex<Database>>,
    outdated: bool,
) -> (String, std::sync::Arc<std::sync::atomic::AtomicBool>) {
    spawn_test_server_for_user(server_db, outdated, "usr-1", true)
}

fn spawn_test_server_for_user(
    server_db: std::sync::Arc<std::sync::Mutex<Database>>,
    outdated: bool,
    user_id: &str,
    is_admin: bool,
) -> (String, std::sync::Arc<std::sync::atomic::AtomicBool>) {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, Ordering};

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    listener.set_nonblocking(true).expect("nonblocking");
    let addr = listener.local_addr().expect("local addr");
    let stop = std::sync::Arc::new(AtomicBool::new(false));
    let stop_thread = stop.clone();
    let user_id = user_id.to_owned();

    std::thread::spawn(move || {
        while !stop_thread.load(Ordering::SeqCst) {
            let Ok((mut stream, _)) = listener.accept() else {
                std::thread::sleep(std::time::Duration::from_millis(5));
                continue;
            };
            let _ = stream.set_nonblocking(false);
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request_line = String::new();
            if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
                continue;
            }
            let mut parts = request_line.split_whitespace();
            let method = parts.next().unwrap_or("");
            let target = parts.next().unwrap_or("");
            let mut content_length = 0usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" || line == "\n" {
                    break;
                }
                if let Some(value) = line
                    .to_ascii_lowercase()
                    .strip_prefix("content-length:")
                    .and_then(|v| v.trim().parse::<usize>().ok())
                {
                    content_length = value;
                }
            }
            let mut body_bytes = vec![0u8; content_length];
            if content_length > 0 {
                let _ = reader.read_exact(&mut body_bytes);
            }

            let (status, resp_body) = if outdated {
                ("404 Not Found", r#"{"error":"not_found"}"#.to_owned())
            } else if method == "GET" && target == "/api/sync/media" {
                let db = server_db.lock().unwrap();
                let items =
                    learnvault_core::list_sync_media_for_user(&db, &user_id, is_admin).unwrap();
                (
                    "200 OK",
                    serde_json::json!({
                        "protocol": learnvault_core::SYNC_PROTOCOL_VERSION,
                        "items": items
                    })
                    .to_string(),
                )
            } else if method == "POST" && target == "/api/sync/push" {
                let req: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap();
                let device_id = req["device_id"].as_str().unwrap();
                let ops: Vec<SyncOperationInput> =
                    serde_json::from_value(req["operations"].clone()).unwrap();
                let db = server_db.lock().unwrap();
                let outcome = learnvault_core::push_operations_for_user(
                    &db, &user_id, is_admin, device_id, &ops,
                )
                .unwrap();
                ("200 OK", serde_json::to_string(&outcome).unwrap())
            } else if method == "GET" && target.starts_with("/api/sync/pull") {
                let query = target.split_once('?').map_or("", |(_, q)| q);
                let mut device = String::new();
                let mut cursor = 0i64;
                for pair in query.split('&') {
                    if let Some((k, v)) = pair.split_once('=') {
                        match k {
                            "device" => device = v.to_owned(),
                            "cursor" => cursor = v.parse().unwrap_or(0),
                            _ => {}
                        }
                    }
                }
                let db = server_db.lock().unwrap();
                let batch = learnvault_core::pull_operations_for_user(
                    &db, &user_id, is_admin, &device, cursor, 200,
                )
                .unwrap();
                ("200 OK", serde_json::to_string(&batch).unwrap())
            } else {
                ("404 Not Found", r#"{"error":"not_found"}"#.to_owned())
            };
            let reply = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                resp_body.len()
            );
            let _ = stream.write_all(reply.as_bytes());
        }
    });

    (format!("http://{addr}"), stop)
}

#[test]
fn protocol_2_syncs_two_databases_with_different_media_ids_end_to_end() -> TestResult {
    let desktop_dir = tempfile::tempdir()?;
    let desktop_db = database(&desktop_dir.path().join("desktop.sqlite"));
    let key1 =
        learnvault_core::paths::relative_path_key("curso/aula1.mp4", KeyMode::for_host()).unwrap();
    let key2 =
        learnvault_core::paths::relative_path_key("curso/local-only.mp4", KeyMode::for_host())
            .unwrap();
    desktop_db.connection().execute_batch(&format!(
        "INSERT INTO library (library_id, available) VALUES ('local-lib', 1);
         INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability, content_hash)
         VALUES ('local-m1', 'local-lib', 'curso/aula1.mp4', '{key1}', 4096, 1760000000, 'available', 'hash-shared');
         INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability, content_hash)
         VALUES ('local-only', 'local-lib', 'curso/local-only.mp4', '{key2}', 1024, 1760000000, 'available', 'hash-only');"
    ))?;

    let server_dir = tempfile::tempdir()?;
    let server_db = database(&server_dir.path().join("server.sqlite"));
    server_db.connection().execute_batch(&format!(
        "INSERT INTO library (library_id, available) VALUES ('server-lib', 1);
         INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability, content_hash)
         VALUES ('server-m1', 'server-lib', 'curso/aula1.mp4', '{key1}', 4096, 1760000000, 'available', 'hash-shared');"
    ))?;

    // Queue a progress write for the shared lesson and one for an unmapped lesson.
    ok(study::record_position(&desktop_db, "local-m1", 120))?;
    ok(study::create_note(
        &desktop_db,
        "local-m1",
        120,
        "from desktop",
    ))?;
    ok(study::record_position(&desktop_db, "local-only", 15))?;

    // Also create a note on the server under its own media ID before syncing.
    learnvault_core::push_operations_for_user(
        &server_db,
        "usr-1",
        true,
        "browser-device",
        &[SyncOperationInput {
            op_id: "33333333-3333-4333-8333-333333333333".to_owned(),
            client_at: 200,
            payload: SyncPayload::Note {
                note_id: "srv-note-1".to_owned(),
                media_id: "server-m1".to_owned(),
                position_seconds: 60,
                content: "from server".to_owned(),
                created_at: 200,
                updated_at: 200,
            },
        }],
    )?;

    let server_arc = std::sync::Arc::new(std::sync::Mutex::new(server_db));
    let (url, stop) = spawn_test_server(server_arc.clone(), false);
    let desktop_mutex = std::sync::Mutex::new(desktop_db);

    let summary = sync::run(&desktop_mutex, &url, "learnvault_session=test")
        .map_err(|err| format!("sync failed: {err:?}"))?;
    stop.store(true, std::sync::atomic::Ordering::SeqCst);

    assert_eq!(summary.pushed, 2);
    assert_eq!(summary.pulled, 1);
    assert_eq!(summary.pending, 0);

    let srv = server_arc.lock().unwrap();
    let srv_pos: i64 = srv.connection().query_row(
        "SELECT position_seconds FROM study_state WHERE owner_id = 'usr-1' AND media_id = 'server-m1'",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(srv_pos, 120);

    let dsk = desktop_mutex.lock().unwrap();
    assert_eq!(
        ok(sync::pending_count(&dsk))?,
        1,
        "local-only op stays queued"
    );
    let local_note_media: String = dsk.connection().query_row(
        "SELECT media_id FROM study_note WHERE note_id = 'srv-note-1'",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(local_note_media, "local-m1");
    Ok(())
}

#[test]
fn outdated_server_keeps_outbox_intact() -> TestResult {
    let desktop_dir = tempfile::tempdir()?;
    let desktop_db = database(&desktop_dir.path().join("desktop.sqlite"));
    seed(&desktop_db);
    ok(study::record_position(&desktop_db, "m1", 55))?;

    let server_dir = tempfile::tempdir()?;
    let server_arc = std::sync::Arc::new(std::sync::Mutex::new(database(
        &server_dir.path().join("server.sqlite"),
    )));
    let (url, stop) = spawn_test_server(server_arc, true);
    let desktop_mutex = std::sync::Mutex::new(desktop_db);

    let err = sync::run(&desktop_mutex, &url, "learnvault_session=test")
        .expect_err("must fail against v1 server");
    stop.store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(err, sync::SyncFailure::ServerOutdated);
    assert_eq!(ok(sync::pending_count(&desktop_mutex.lock().unwrap()))?, 1);
    Ok(())
}

#[test]
fn revoked_course_note_stays_queued_until_access_is_restored() -> TestResult {
    let desktop_dir = tempfile::tempdir()?;
    let desktop_db = database(&desktop_dir.path().join("desktop.sqlite"));
    let key1 =
        learnvault_core::paths::relative_path_key("curso/aula1.mp4", KeyMode::for_host()).unwrap();
    desktop_db.connection().execute_batch(&format!(
        "INSERT INTO library (library_id, available) VALUES ('local-lib', 1);
         INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability, content_hash)
         VALUES ('local-m1', 'local-lib', 'curso/aula1.mp4', '{key1}', 4096, 1760000000, 'available', 'hash-shared');"
    ))?;

    let server_dir = tempfile::tempdir()?;
    let mut server_db = database(&server_dir.path().join("server.sqlite"));
    server_db.connection().execute_batch(&format!(
        "INSERT INTO user (user_id, username, password_hash, is_admin, created_at)
         VALUES ('student-1', 'student', 'hash', 0, 1760000000);
         INSERT INTO library (library_id, available) VALUES ('server-lib', 1);
         INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability, content_hash)
         VALUES ('server-m1', 'server-lib', 'curso/aula1.mp4', '{key1}', 4096, 1760000000, 'available', 'hash-shared');"
    ))?;
    learnvault_core::set_user_course_access(
        &mut server_db,
        "student-1",
        Some(&["server-lib".to_owned()]),
    )?;

    let server_arc = std::sync::Arc::new(std::sync::Mutex::new(server_db));
    let (url, stop) = spawn_test_server_for_user(server_arc.clone(), false, "student-1", false);
    let desktop_mutex = std::sync::Mutex::new(desktop_db);

    // Initial sync while the student has access pairs the course media.
    let initial = sync::run(&desktop_mutex, &url, "learnvault_session=test")
        .map_err(|err| format!("initial sync failed: {err:?}"))?;
    assert_eq!(initial.pending, 0);

    // Revoke course access on the server, then record an offline note on desktop.
    learnvault_core::set_user_course_access(
        &mut server_arc.lock().unwrap(),
        "student-1",
        Some(&[]),
    )?;
    let note = ok(study::create_note(
        &desktop_mutex.lock().unwrap(),
        "local-m1",
        45,
        "offline note during revocation",
    ))?;

    let while_revoked = sync::run(&desktop_mutex, &url, "learnvault_session=test")
        .map_err(|err| format!("revoked sync failed: {err:?}"))?;
    assert_eq!(while_revoked.pushed, 0);
    // No lesson to match it with: still queued, but not counted as waiting.
    assert_eq!(while_revoked.pending, 0);
    assert_eq!(ok(sync::pending_count(&desktop_mutex.lock().unwrap()))?, 1);

    let server_notes_while_revoked: i64 = server_arc.lock().unwrap().connection().query_row(
        "SELECT COUNT(*) FROM study_note WHERE owner_id = 'student-1'",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(server_notes_while_revoked, 0);

    // Restore course access and sync again: the queued note must flush to the server.
    learnvault_core::set_user_course_access(
        &mut server_arc.lock().unwrap(),
        "student-1",
        Some(&["server-lib".to_owned()]),
    )?;
    let after_restore = sync::run(&desktop_mutex, &url, "learnvault_session=test")
        .map_err(|err| format!("restored sync failed: {err:?}"))?;
    stop.store(true, std::sync::atomic::Ordering::SeqCst);

    assert_eq!(after_restore.pushed, 1);
    assert_eq!(after_restore.pending, 0);
    assert_eq!(ok(sync::pending_count(&desktop_mutex.lock().unwrap()))?, 0);

    let (saved_media, saved_content): (String, String) =
        server_arc.lock().unwrap().connection().query_row(
            "SELECT media_id, content FROM study_note WHERE owner_id = 'student-1' AND note_id = ?1",
            [&note.note_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
    assert_eq!(saved_media, "server-m1");
    assert_eq!(saved_content, "offline note during revocation");
    Ok(())
}

#[test]
fn refused_changes_are_counted_apart_and_only_they_are_discarded() -> TestResult {
    let server_dir = tempfile::tempdir()?;
    let server_db = database(&server_dir.path().join("server.sqlite"));
    seed_sync_media(&server_db, "remote-media", "server-lib")?;

    let (started_tx, started_rx) = std::sync::mpsc::channel::<()>();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let release_rx = std::sync::Mutex::new(release_rx);
    let hold = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let hold_pull = hold.clone();
    let (url, stop) = spawn_account_server_with_hook(
        std::sync::Arc::new(std::sync::Mutex::new(server_db)),
        move |_| {
            if hold_pull.load(std::sync::atomic::Ordering::SeqCst) {
                let _ = started_tx.send(());
                if let Ok(rx) = release_rx.lock() {
                    let _ = rx.recv();
                }
            }
        },
    );

    let dir = tempfile::tempdir()?;
    let data_dir = dir.path().join("data");
    let state = DesktopState::open(&data_dir, &dir.path().join("config"))
        .map_err(|error| format!("{error:?}"))?;
    let local_db = database(&data_dir.join("learnvault.sqlite"));
    seed_sync_media(&local_db, "local-m1", "local-lib")?;
    // A note above the server's limit is rejected for good.
    learnvault_core::enqueue_operation(
        &local_db,
        "desktop-local",
        "desk",
        &SyncPayload::Note {
            note_id: "too-long".to_owned(),
            media_id: "local-m1".to_owned(),
            position_seconds: 1,
            content: "a".repeat(10_001),
            created_at: 1,
            updated_at: 1,
        },
        1,
    )?;
    ok(state.sync_configure(&url))?;
    ok(state.sync_login("alice", "secret"))?;

    let summary = ok(state.sync_now())?;
    assert_eq!(summary.pending, 0);
    let synced = ok(state.sync_state())?;
    assert_eq!((synced.pending, synced.refused_rejected), (0, 1));

    // A lesson the server does not have: counted apart, but not refused by the server.
    learnvault_core::enqueue_operation(
        &local_db,
        "desktop-local",
        "desk",
        &SyncPayload::Progress {
            media_id: "not-on-server".to_owned(),
            position_seconds: 5,
            completed: false,
            elsewhere: false,
        },
        2,
    )?;

    // Discarding while a run is in flight is refused and deletes nothing.
    hold.store(true, std::sync::atomic::Ordering::SeqCst);
    let in_flight = state.clone();
    let sync_thread = std::thread::spawn(move || in_flight.sync_now());
    started_rx
        .recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| "pull did not start")?;
    assert!(
        state
            .sync_discard_refused(&ok(state.sync_state())?.refused_token)
            .is_err()
    );
    assert_eq!(ok(sync::pending_count(&local_db))?, 2);
    hold.store(false, std::sync::atomic::Ordering::SeqCst);
    release_tx.send(()).map_err(|_| "release pull")?;
    ok(sync_thread.join().map_err(|_| "sync thread panicked")?)?;

    assert!(state.sync_discard_refused(&synced.refused_token).is_err());
    let state_after = ok(state.sync_state())?;
    assert_eq!(
        (
            state_after.pending,
            state_after.refused_unmatched,
            state_after.refused_rejected
        ),
        (0, 1, 1)
    );

    // Queued after the last run: kept, because no run has tried it.
    learnvault_core::enqueue_operation(
        &local_db,
        "desktop-local",
        "desk",
        &SyncPayload::Progress {
            media_id: "local-m1".to_owned(),
            position_seconds: 7,
            completed: false,
            elsewhere: false,
        },
        3,
    )?;
    let discarded = ok(state.sync_discard_refused(&state_after.refused_token))?;
    stop.store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(
        (
            discarded.pending,
            discarded.refused_unmatched,
            discarded.refused_rejected
        ),
        (1, 0, 0)
    );
    assert_eq!(ok(sync::pending_count(&local_db))?, 1);
    Ok(())
}

#[test]
fn server_restore_rewinds_persisted_pull_cursor_and_avoids_repeated_replays() -> TestResult {
    let desktop_dir = tempfile::tempdir()?;
    let desktop_db = database(&desktop_dir.path().join("desktop.sqlite"));
    let key1 =
        learnvault_core::paths::relative_path_key("curso/aula1.mp4", KeyMode::for_host()).unwrap();
    desktop_db.connection().execute_batch(&format!(
        "INSERT INTO library (library_id, available) VALUES ('local-lib', 1);
         INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability, content_hash)
         VALUES ('local-m1', 'local-lib', 'curso/aula1.mp4', '{key1}', 4096, 1760000000, 'available', 'hash-shared');"
    ))?;

    let seed_server = |path: &std::path::Path| -> Result<Database, Box<dyn std::error::Error>> {
        let db = database(path);
        db.connection().execute_batch(&format!(
            "INSERT INTO library (library_id, available) VALUES ('server-lib', 1);
             INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability, content_hash)
             VALUES ('server-m1', 'server-lib', 'curso/aula1.mp4', '{key1}', 4096, 1760000000, 'available', 'hash-shared');"
        ))?;
        Ok(db)
    };

    let server_dir = tempfile::tempdir()?;
    let server_db = seed_server(&server_dir.path().join("server-before.sqlite"))?;
    learnvault_core::push_operations_for_user(
        &server_db,
        "usr-1",
        true,
        "browser-device",
        &[
            SyncOperationInput {
                op_id: "11111111-1111-4111-8111-111111111111".to_owned(),
                client_at: 100,
                payload: SyncPayload::Note {
                    note_id: "srv-note-1".to_owned(),
                    media_id: "server-m1".to_owned(),
                    position_seconds: 10,
                    content: "note 1".to_owned(),
                    created_at: 100,
                    updated_at: 100,
                },
            },
            SyncOperationInput {
                op_id: "22222222-2222-4222-8222-222222222222".to_owned(),
                client_at: 110,
                payload: SyncPayload::Note {
                    note_id: "srv-note-2".to_owned(),
                    media_id: "server-m1".to_owned(),
                    position_seconds: 20,
                    content: "note 2".to_owned(),
                    created_at: 110,
                    updated_at: 110,
                },
            },
            SyncOperationInput {
                op_id: "33333333-3333-4333-8333-333333333333".to_owned(),
                client_at: 120,
                payload: SyncPayload::Note {
                    note_id: "srv-note-3".to_owned(),
                    media_id: "server-m1".to_owned(),
                    position_seconds: 30,
                    content: "note 3".to_owned(),
                    created_at: 120,
                    updated_at: 120,
                },
            },
        ],
    )?;

    let server_arc = std::sync::Arc::new(std::sync::Mutex::new(server_db));
    let (url, stop) = spawn_test_server(server_arc.clone(), false);
    let desktop_mutex = std::sync::Mutex::new(desktop_db);

    let initial = sync::run(&desktop_mutex, &url, "learnvault_session=test")
        .map_err(|err| format!("initial sync failed: {err:?}"))?;
    assert_eq!(initial.pulled, 3);
    assert_eq!(
        ok(sync::state(&desktop_mutex.lock().unwrap()))?.pull_cursor,
        3
    );

    // Replace the server database with an older backup containing only seq 1.
    let restored_db = seed_server(&server_dir.path().join("server-restored.sqlite"))?;
    learnvault_core::push_operations_for_user(
        &restored_db,
        "usr-1",
        true,
        "browser-device",
        &[SyncOperationInput {
            op_id: "11111111-1111-4111-8111-111111111111".to_owned(),
            client_at: 100,
            payload: SyncPayload::Note {
                note_id: "srv-note-1".to_owned(),
                media_id: "server-m1".to_owned(),
                position_seconds: 10,
                content: "note 1".to_owned(),
                created_at: 100,
                updated_at: 100,
            },
        }],
    )?;
    *server_arc.lock().unwrap() = restored_db;

    let after_restore = sync::run(&desktop_mutex, &url, "learnvault_session=test")
        .map_err(|err| format!("post-restore sync failed: {err:?}"))?;
    assert_eq!(after_restore.pulled, 1);
    assert_eq!(
        ok(sync::state(&desktop_mutex.lock().unwrap()))?.pull_cursor,
        1
    );

    // A second sync without new server operations must not replay from cursor 0 again.
    let steady = sync::run(&desktop_mutex, &url, "learnvault_session=test")
        .map_err(|err| format!("steady sync failed: {err:?}"))?;
    assert_eq!(steady.pulled, 0);
    assert_eq!(
        ok(sync::state(&desktop_mutex.lock().unwrap()))?.pull_cursor,
        1
    );

    // Subsequent new operations on the restored server sync incrementally.
    learnvault_core::push_operations_for_user(
        &server_arc.lock().unwrap(),
        "usr-1",
        true,
        "browser-device",
        &[SyncOperationInput {
            op_id: "44444444-4444-4444-8444-444444444444".to_owned(),
            client_at: 130,
            payload: SyncPayload::Note {
                note_id: "srv-note-4".to_owned(),
                media_id: "server-m1".to_owned(),
                position_seconds: 40,
                content: "note 4".to_owned(),
                created_at: 130,
                updated_at: 130,
            },
        }],
    )?;
    let incremental = sync::run(&desktop_mutex, &url, "learnvault_session=test")
        .map_err(|err| format!("incremental sync failed: {err:?}"))?;
    stop.store(true, std::sync::atomic::Ordering::SeqCst);

    assert_eq!(incremental.pulled, 1);
    assert_eq!(
        ok(sync::state(&desktop_mutex.lock().unwrap()))?.pull_cursor,
        2
    );
    Ok(())
}

/// Loopback server with two accounts selected by the session cookie from `POST /api/login`.
fn spawn_account_server(
    server_db: std::sync::Arc<std::sync::Mutex<Database>>,
) -> (String, std::sync::Arc<std::sync::atomic::AtomicBool>) {
    spawn_account_server_with_hook(server_db, |_| {})
}

/// Same server, calling `on_pull` with the account before answering a pull request.
fn spawn_account_server_with_hook(
    server_db: std::sync::Arc<std::sync::Mutex<Database>>,
    on_pull: impl Fn(&str) + Send + Sync + 'static,
) -> (String, std::sync::Arc<std::sync::atomic::AtomicBool>) {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, Ordering};

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    listener.set_nonblocking(true).expect("nonblocking");
    let addr = listener.local_addr().expect("local addr");
    let stop = std::sync::Arc::new(AtomicBool::new(false));
    let stop_thread = stop.clone();
    let on_pull = std::sync::Arc::new(on_pull);

    std::thread::spawn(move || {
        while !stop_thread.load(Ordering::SeqCst) {
            let Ok((mut stream, _)) = listener.accept() else {
                std::thread::sleep(std::time::Duration::from_millis(5));
                continue;
            };
            let _ = stream.set_nonblocking(false);
            let server_db = server_db.clone();
            let on_pull = on_pull.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
                    return;
                }
                let mut parts = request_line.split_whitespace();
                let method = parts.next().unwrap_or("");
                let target = parts.next().unwrap_or("");
                let mut content_length = 0usize;
                let mut cookie = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0
                        || line == "\r\n"
                        || line == "\n"
                    {
                        break;
                    }
                    let lower = line.to_ascii_lowercase();
                    if let Some(value) = lower.strip_prefix("content-length:") {
                        content_length = value.trim().parse().unwrap_or(0);
                    }
                    if lower.starts_with("cookie:") {
                        cookie = line
                            .split_once(':')
                            .map_or(String::new(), |(_, value)| value.trim().to_owned());
                    }
                }
                let mut body_bytes = vec![0u8; content_length];
                if content_length > 0 {
                    let _ = reader.read_exact(&mut body_bytes);
                }
                let session_user = cookie.split(';').find_map(|pair| {
                    pair.trim()
                        .strip_prefix("learnvault_session=")
                        .map(str::to_owned)
                });
                let (status, resp_body, set_cookie): (&str, String, Option<&str>) = if method
                    == "POST"
                    && target == "/api/login"
                {
                    let body: serde_json::Value =
                        serde_json::from_slice(&body_bytes).unwrap_or_default();
                    match body["username"].as_str() {
                        Some("alice") => (
                            "200 OK",
                            r#"{"ok":true}"#.to_owned(),
                            Some("learnvault_session=usr-a; Path=/; HttpOnly"),
                        ),
                        Some("bob") => (
                            "200 OK",
                            r#"{"ok":true}"#.to_owned(),
                            Some("learnvault_session=usr-b; Path=/; HttpOnly"),
                        ),
                        _ => (
                            "401 Unauthorized",
                            r#"{"error":"invalid_credentials"}"#.to_owned(),
                            None,
                        ),
                    }
                } else if method == "POST" && target == "/api/logout" {
                    ("200 OK", r#"{"ok":true}"#.to_owned(), None)
                } else if let Some(user_id) = session_user
                    .as_deref()
                    .filter(|user| *user == "usr-a" || *user == "usr-b")
                {
                    if method == "GET" && target == "/api/sync/media" {
                        let db = server_db.lock().unwrap();
                        let items =
                            learnvault_core::list_sync_media_for_user(&db, user_id, true).unwrap();
                        (
                            "200 OK",
                            serde_json::json!({
                                "protocol": learnvault_core::SYNC_PROTOCOL_VERSION,
                                "items": items
                            })
                            .to_string(),
                            None,
                        )
                    } else if method == "POST" && target == "/api/sync/push" {
                        let req: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap();
                        let device_id = req["device_id"].as_str().unwrap();
                        let ops: Vec<SyncOperationInput> =
                            serde_json::from_value(req["operations"].clone()).unwrap();
                        let db = server_db.lock().unwrap();
                        let outcome = learnvault_core::push_operations_for_user(
                            &db, user_id, true, device_id, &ops,
                        )
                        .unwrap();
                        ("200 OK", serde_json::to_string(&outcome).unwrap(), None)
                    } else if method == "GET" && target.starts_with("/api/sync/pull") {
                        let query = target.split_once('?').map_or("", |(_, q)| q);
                        let mut device = String::new();
                        let mut cursor = 0i64;
                        for pair in query.split('&') {
                            if let Some((key, value)) = pair.split_once('=') {
                                match key {
                                    "device" => device = value.to_owned(),
                                    "cursor" => cursor = value.parse().unwrap_or(0),
                                    _ => {}
                                }
                            }
                        }
                        let batch = {
                            let db = server_db.lock().unwrap();
                            learnvault_core::pull_operations_for_user(
                                &db, user_id, true, &device, cursor, 200,
                            )
                            .unwrap()
                        };
                        on_pull(user_id);
                        ("200 OK", serde_json::to_string(&batch).unwrap(), None)
                    } else {
                        ("404 Not Found", r#"{"error":"not_found"}"#.to_owned(), None)
                    }
                } else {
                    (
                        "401 Unauthorized",
                        r#"{"error":"invalid_session"}"#.to_owned(),
                        None,
                    )
                };
                let cookie_header = set_cookie
                    .map(|value| format!("Set-Cookie: {value}\r\n"))
                    .unwrap_or_default();
                let reply = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\n{cookie_header}Content-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                    resp_body.len()
                );
                let _ = stream.write_all(reply.as_bytes());
            });
        }
    });

    (format!("http://{addr}"), stop)
}

#[test]
fn signing_in_starts_the_new_account_from_the_beginning_of_its_journal() -> TestResult {
    let server_dir = tempfile::tempdir()?;
    let server_db = database(&server_dir.path().join("server.sqlite"));
    seed_sync_media(&server_db, "remote-media", "server-lib")?;
    let note = |op_id: &str, note_id: &str, client_at: i64| SyncOperationInput {
        op_id: op_id.to_owned(),
        client_at,
        payload: SyncPayload::Note {
            note_id: note_id.to_owned(),
            media_id: "remote-media".to_owned(),
            position_seconds: 10,
            content: format!("note {note_id}"),
            created_at: client_at,
            updated_at: client_at,
        },
    };
    // Interleaved owners: B has an older operation (seq 2) before A's latest (seq 3),
    // and a newer one (seq 4) after it. Reusing A's cursor 3 would miss seq 2.
    learnvault_core::push_operations_for_user(
        &server_db,
        "usr-a",
        true,
        "other-device",
        &[note("11111111-1111-4111-8111-111111111111", "note-a1", 100)],
    )?;
    learnvault_core::push_operations_for_user(
        &server_db,
        "usr-b",
        true,
        "other-device",
        &[note("22222222-2222-4222-8222-222222222222", "note-b1", 110)],
    )?;
    learnvault_core::push_operations_for_user(
        &server_db,
        "usr-a",
        true,
        "other-device",
        &[note("33333333-3333-4333-8333-333333333333", "note-a2", 120)],
    )?;
    learnvault_core::push_operations_for_user(
        &server_db,
        "usr-b",
        true,
        "other-device",
        &[note("44444444-4444-4444-8444-444444444444", "note-b2", 130)],
    )?;

    let server_arc = std::sync::Arc::new(std::sync::Mutex::new(server_db));
    let (url, stop) = spawn_account_server(server_arc);
    let dir = tempfile::tempdir()?;
    let data_dir = dir.path().join("data");
    let config_dir = dir.path().join("config");
    let state = DesktopState::open(&data_dir, &config_dir).map_err(|error| format!("{error:?}"))?;
    {
        let local_db = database(&data_dir.join("learnvault.sqlite"));
        seed_sync_media(&local_db, "local-m1", "local-lib")?;
    }

    ok(state.sync_configure(&url))?;
    ok(state.sync_login("alice", "secret"))?;
    let first = ok(state.sync_now())?;
    assert_eq!(first.pulled, 2);
    assert_eq!(ok(state.sync_state())?.pull_cursor, 3);

    ok(state.sync_logout())?;
    ok(state.sync_login("bob", "secret"))?;
    assert_eq!(
        ok(state.sync_state())?.pull_cursor,
        0,
        "a new account starts from the beginning of its journal"
    );
    let second = ok(state.sync_now())?;
    stop.store(true, std::sync::atomic::Ordering::SeqCst);

    assert_eq!(second.pulled, 2, "both of Bob's operations must arrive");
    assert_eq!(ok(state.sync_state())?.pull_cursor, 4);
    let local_db = database(&data_dir.join("learnvault.sqlite"));
    let mut stmt = local_db
        .connection()
        .prepare("SELECT content FROM study_note ORDER BY content")?;
    let notes: Vec<String> = stmt
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    assert_eq!(
        notes,
        vec![
            "note note-a1",
            "note note-a2",
            "note note-b1",
            "note note-b2"
        ]
    );
    Ok(())
}

#[test]
fn a_sync_in_flight_during_an_account_switch_cannot_apply_or_advance_the_cursor() -> TestResult {
    let server_dir = tempfile::tempdir()?;
    let server_db = database(&server_dir.path().join("server.sqlite"));
    seed_sync_media(&server_db, "remote-media", "server-lib")?;
    let note = |op_id: &str, note_id: &str, client_at: i64| SyncOperationInput {
        op_id: op_id.to_owned(),
        client_at,
        payload: SyncPayload::Note {
            note_id: note_id.to_owned(),
            media_id: "remote-media".to_owned(),
            position_seconds: 10,
            content: format!("note {note_id}"),
            created_at: client_at,
            updated_at: client_at,
        },
    };
    learnvault_core::push_operations_for_user(
        &server_db,
        "usr-a",
        true,
        "other-device",
        &[note("11111111-1111-4111-8111-111111111111", "note-a1", 100)],
    )?;
    learnvault_core::push_operations_for_user(
        &server_db,
        "usr-b",
        true,
        "other-device",
        &[note("22222222-2222-4222-8222-222222222222", "note-b1", 110)],
    )?;

    let (started_tx, started_rx) = std::sync::mpsc::channel::<()>();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let release_rx = std::sync::Arc::new(std::sync::Mutex::new(release_rx));
    let hook_release = release_rx.clone();
    let (url, stop) = spawn_account_server_with_hook(
        std::sync::Arc::new(std::sync::Mutex::new(server_db)),
        move |user_id| {
            if user_id == "usr-a" {
                let _ = started_tx.send(());
                if let Ok(rx) = hook_release.lock() {
                    let _ = rx.recv();
                }
            }
        },
    );

    let dir = tempfile::tempdir()?;
    let data_dir = dir.path().join("data");
    let config_dir = dir.path().join("config");
    let state = DesktopState::open(&data_dir, &config_dir).map_err(|error| format!("{error:?}"))?;
    {
        let local_db = database(&data_dir.join("learnvault.sqlite"));
        seed_sync_media(&local_db, "local-m1", "local-lib")?;
    }
    ok(state.sync_configure(&url))?;
    ok(state.sync_login("alice", "secret"))?;

    let in_flight = state.clone();
    let sync_thread = std::thread::spawn(move || in_flight.sync_now());
    started_rx
        .recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| "alice pull did not start")?;

    ok(state.sync_logout())?;
    ok(state.sync_login("bob", "secret"))?;
    release_tx.send(()).map_err(|_| "release alice pull")?;
    let stale = ok(sync_thread.join().map_err(|_| "sync thread panicked")?)?;
    assert_eq!(stale.error.as_deref(), Some("sync_cancelled"));
    let after_stale = ok(state.sync_state())?;
    assert_eq!(
        after_stale.pull_cursor, 0,
        "the stale run must not advance the new account's cursor"
    );
    assert!(
        after_stale.signed_in,
        "the stale run must not clear the new account's session"
    );

    let bob = ok(state.sync_now())?;
    stop.store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(bob.pulled, 1);
    assert_eq!(ok(state.sync_state())?.pull_cursor, 2);
    let local_db = database(&data_dir.join("learnvault.sqlite"));
    let mut stmt = local_db
        .connection()
        .prepare("SELECT content FROM study_note ORDER BY content")?;
    let notes: Vec<String> = stmt
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    assert_eq!(notes, vec!["note note-b1"]);
    Ok(())
}

#[test]
fn changing_the_server_address_rewinds_the_pull_cursor() -> TestResult {
    let dir = tempfile::tempdir()?;
    let state = DesktopState::open(&dir.path().join("data"), &dir.path().join("config"))
        .map_err(|error| format!("{error:?}"))?;
    ok(state.sync_configure("http://127.0.0.1:8090"))?;
    let operation = SyncOperation {
        seq: 7,
        op_id: "op-ghost".to_owned(),
        device_id: "device-other".to_owned(),
        client_at: 100,
        payload: SyncPayload::Progress {
            media_id: "missing".to_owned(),
            position_seconds: 5,
            completed: false,
            elsewhere: false,
        },
    };
    assert_eq!(ok(state.sync_apply(&[operation], 7))?, 1);
    assert_eq!(ok(state.sync_state())?.pull_cursor, 7);

    ok(state.sync_configure("http://127.0.0.1:8090"))?;
    assert_eq!(
        ok(state.sync_state())?.pull_cursor,
        7,
        "the same server keeps its cursor"
    );
    ok(state.sync_configure("http://127.0.0.1:8091"))?;
    assert_eq!(
        ok(state.sync_state())?.pull_cursor,
        0,
        "a new server starts from the beginning"
    );
    Ok(())
}
