//! Contracts of the sync journal, the local outbox and the conflict rules.

use learnvault_core::{
    Database, ReviewRating, SyncOperation, SyncOperationInput, SyncPayload, acknowledge_operations,
    apply_operations, enqueue_operation, pending_count, pending_operations, pull_operations,
    push_operations, queue_bookmark_create, queue_bookmark_delete, queue_completed,
    queue_completed_elsewhere, queue_flashcard_create, queue_flashcard_delete, queue_note_create,
    queue_note_delete, queue_position, queue_review, reset_pull_cursor, reward_summary,
    set_completed, study_progress, sync_state,
};
use learnvault_core::{
    MAX_SYNC_BATCH, OutboxTally, PushOperationResult, PushOperationStatus, RefusedOperations,
    RefusedReason, discard_refused, outbox_tally, record_push_results,
};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const OWNER: &str = "desktop-local";

fn database() -> Database {
    let db = Database::open_in_memory().expect("banco em memória deve abrir");
    db.connection()
        .execute_batch(
            "INSERT INTO library (library_id, available) VALUES ('library-1', 1);
             INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
             VALUES ('m1', 'library-1', 'curso/aula.mp4', 'curso/aula.mp4', 1024, 1760000000, 'available');",
        )
        .expect("catálogo mínimo de teste");
    db
}

fn progress(media_id: &str, position_seconds: i64, completed: bool) -> SyncPayload {
    SyncPayload::Progress {
        media_id: media_id.to_owned(),
        position_seconds,
        completed,
        elsewhere: false,
    }
}

fn note(note_id: &str, content: &str, updated_at: i64) -> SyncPayload {
    SyncPayload::Note {
        note_id: note_id.to_owned(),
        media_id: "m1".to_owned(),
        position_seconds: 10,
        content: content.to_owned(),
        created_at: 1_000,
        updated_at,
    }
}

fn input(op_id: &str, client_at: i64, payload: SyncPayload) -> SyncOperationInput {
    SyncOperationInput {
        op_id: op_id.to_owned(),
        client_at,
        payload,
    }
}

fn card_created(card_id: &str, front: &str, back: &str, created_at: i64) -> SyncPayload {
    SyncPayload::FlashcardCreated {
        card_id: card_id.to_owned(),
        media_id: "m1".to_owned(),
        position_seconds: Some(10),
        front: front.to_owned(),
        back: back.to_owned(),
        created_at,
        interval_days: None,
        next_due: None,
        updated_at: None,
        text_updated_at: None,
    }
}

fn card_updated(card_id: &str, front: &str, back: &str, updated_at: i64) -> SyncPayload {
    SyncPayload::FlashcardUpdated {
        card_id: card_id.to_owned(),
        front: front.to_owned(),
        back: back.to_owned(),
        updated_at,
    }
}

fn card_front(db: &Database, card_id: &str) -> String {
    db.connection()
        .query_row(
            "SELECT front FROM flashcard WHERE card_id = ?1",
            [card_id],
            |row| row.get(0),
        )
        .expect("o cartão deve existir")
}

fn count(db: &Database, table: &str) -> i64 {
    db.connection()
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .expect("a contagem deve ser consultável")
}

#[test]
fn replaying_the_same_operation_applies_it_once() -> TestResult {
    let db = database();
    let operation = input("op-1", 100, progress("m1", 42, false));

    let first = push_operations(&db, OWNER, "device-a", std::slice::from_ref(&operation))?;
    assert_eq!((first.applied, first.duplicated), (1, 0));
    let second = push_operations(&db, OWNER, "device-a", &[operation])?;
    assert_eq!(
        (second.applied, second.duplicated),
        (0, 1),
        "o mesmo op_id é uma duplicata"
    );

    assert_eq!(count(&db, "sync_operation"), 1);
    assert_eq!(count(&db, "study_state"), 1);
    let position: i64 = db.connection().query_row(
        "SELECT position_seconds FROM study_state WHERE owner_id = ?1 AND media_id = 'm1'",
        [OWNER],
        |row| row.get(0),
    )?;
    assert_eq!(position, 42);
    Ok(())
}

#[test]
fn an_operation_id_from_another_owner_is_refused() -> TestResult {
    let db = database();
    db.connection().execute_batch(
        "INSERT INTO user (user_id, username, password_hash, is_admin, created_at)
         VALUES ('intruder', 'intruder', 'x', 0, 1);",
    )?;
    let operation = input("op-1", 100, progress("m1", 42, false));
    push_operations(&db, OWNER, "device-a", std::slice::from_ref(&operation))?;

    let refused = push_operations(&db, "intruder", "device-z", &[operation]);
    assert!(
        matches!(
            refused,
            Err(learnvault_core::Error::InvalidSyncOperation { .. })
        ),
        "um op_id de outro dono não pode virar duplicata silenciosa"
    );
    assert_eq!(count(&db, "sync_operation"), 1);
    Ok(())
}

#[test]
fn pull_returns_new_operations_in_order_and_skips_the_own_device() -> TestResult {
    let db = database();
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[
            // Three different lessons: a newer progress of the same lesson would replace the older one.
            input("op-1", 100, progress("m1", 10, false)),
            input("op-2", 110, progress("m2", 20, false)),
            input("op-3", 120, progress("m3", 30, false)),
        ],
    )?;

    let first = pull_operations(&db, OWNER, "device-b", 0, 2)?;
    assert_eq!(first.items.len(), 2);
    assert!(first.has_more, "a terceira operação ainda não veio");
    assert!(first.items[0].seq < first.items[1].seq);

    let second = pull_operations(&db, OWNER, "device-b", first.cursor, 2)?;
    assert_eq!(second.items.len(), 1);
    assert!(!second.has_more);
    assert_eq!(second.items[0].op_id, "op-3");

    let own = pull_operations(&db, OWNER, "device-a", 0, 10)?;
    assert!(
        own.items.is_empty(),
        "o dispositivo não deve receber as próprias operações"
    );

    let empty = pull_operations(&db, OWNER, "device-b", second.cursor, 10)?;
    assert!(empty.items.is_empty());
    assert_eq!(empty.cursor, second.cursor);
    Ok(())
}

#[test]
fn pull_is_isolated_per_owner() -> TestResult {
    let db = database();
    push_operations(
        &db,
        "owner-a",
        "device-a",
        &[input("op-a", 100, progress("m1", 10, false))],
    )?;
    push_operations(
        &db,
        "owner-b",
        "device-b",
        &[input("op-b", 100, progress("m1", 20, false))],
    )?;

    let a = pull_operations(&db, "owner-a", "device-b", 0, 10)?;
    assert_eq!(a.items.len(), 1);
    assert_eq!(a.items[0].op_id, "op-a");
    let b = pull_operations(&db, "owner-b", "device-a", 0, 10)?;
    assert_eq!(b.items.len(), 1);
    assert_eq!(b.items[0].op_id, "op-b");
    Ok(())
}

#[test]
fn progress_is_last_write_wins_with_clamping_and_monotonic_completion() -> TestResult {
    let db = database();
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-1", 100, progress("m1", 120, false))],
    )?;

    // A newer write wins.
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-2", 200, progress("m1", 30, false))],
    )?;
    // An old write does not move the position back.
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-3", 150, progress("m1", 900, false))],
    )?;
    let (position, completed): (i64, i64) = db.connection().query_row(
        "SELECT position_seconds, completed FROM study_state WHERE owner_id = ?1",
        [OWNER],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!((position, completed), (30, 0));

    // Completing with an old instant still preserves the observed completion.
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-4", 50, progress("m1", 30, true))],
    )?;
    let (position, completed): (i64, i64) = db.connection().query_row(
        "SELECT position_seconds, completed FROM study_state WHERE owner_id = ?1",
        [OWNER],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!((position, completed), (30, 1));

    // Completion is monotonic: not even a newer write unmarks what was already observed,
    // and a later old write does not move the position back.
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-5", 400, progress("m1", 40, false))],
    )?;
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-6", 300, progress("m1", 100, false))],
    )?;
    let (position, completed): (i64, i64) = db.connection().query_row(
        "SELECT position_seconds, completed FROM study_state WHERE owner_id = ?1",
        [OWNER],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!((position, completed), (40, 1));

    // Out-of-range values are rejected like the REST endpoints do, and never journaled.
    let outcome = push_operations(
        &db,
        OWNER,
        "device-a",
        &[
            input("op-7", 500, progress("m1", -50, false)),
            input("op-8", 600, progress("m1", i64::MAX, false)),
        ],
    )?;
    assert_eq!((outcome.applied, outcome.rejected), (0, 2));
    let position: i64 = db.connection().query_row(
        "SELECT position_seconds FROM study_state WHERE owner_id = ?1",
        [OWNER],
        |row| row.get(0),
    )?;
    assert_eq!(position, 40);
    Ok(())
}

#[test]
fn divergent_note_versions_keep_a_conflict_copy() -> TestResult {
    let db = database();
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-1", 100, note("note-1", "primeiro", 100))],
    )?;
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-2", 200, note("note-1", "segundo", 200))],
    )?;

    let main: (String, String) = db.connection().query_row(
        "SELECT content, sync_version FROM study_note WHERE note_id = 'note-1'",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!(main.0, "segundo");
    assert_eq!(main.1, "op-2");
    let copy: String = db.connection().query_row(
        "SELECT content FROM study_note WHERE note_id = 'note-1~op-1'",
        [],
        |row| row.get(0),
    )?;
    assert_eq!(copy, "primeiro", "o texto antigo nunca se perde");
    assert_eq!(count(&db, "study_note"), 2);

    // Replay and identical content do not create new copies.
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-2", 200, note("note-1", "segundo", 200))],
    )?;
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-3", 300, note("note-1", "segundo", 300))],
    )?;
    assert_eq!(count(&db, "study_note"), 2);

    // An older version also survives as a copy.
    push_operations(
        &db,
        OWNER,
        "device-c",
        &[input("op-0", 300, note("note-1", "terceiro", 300))],
    )?;
    let main: String = db.connection().query_row(
        "SELECT content FROM study_note WHERE note_id = 'note-1'",
        [],
        |row| row.get(0),
    )?;
    assert_eq!(main, "segundo");
    let older: String = db.connection().query_row(
        "SELECT content FROM study_note WHERE note_id = 'note-1~op-0'",
        [],
        |row| row.get(0),
    )?;
    assert_eq!(older, "terceiro");
    Ok(())
}

#[test]
fn flashcard_reviews_are_append_only() -> TestResult {
    let db = database();
    let card = learnvault_core::create_flashcard(&db, OWNER, "m1", "frente", "verso", None)?;
    let review = |rating: &str, reviewed_at: i64| SyncPayload::FlashcardReview {
        card_id: card.card_id.clone(),
        rating: rating.to_owned(),
        reviewed_at,
        follows: None,
    };

    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-1", 100, review("good", 100))],
    )?;
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-1", 100, review("good", 100))],
    )?;
    assert_eq!(count(&db, "flashcard_review"), 1, "replay não duplica");

    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-2", 200, review("again", 200))],
    )?;
    assert_eq!(count(&db, "flashcard_review"), 2);
    let (interval, due): (i64, i64) = db.connection().query_row(
        "SELECT interval_days, next_due FROM flashcard WHERE card_id = ?1",
        [&card.card_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!((interval, due), (0, 800), "again reagenda em 10 minutos");
    Ok(())
}

#[test]
fn preferences_are_last_write_wins_with_clamped_speeds() -> TestResult {
    let db = database();
    let preference = |video: i64, audio: i64, language: &str| SyncPayload::Preference {
        video_speed: video,
        audio_speed: audio,
        subtitle_language: language.to_owned(),
    };

    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-1", 100, preference(100, 100, ""))],
    )?;
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-2", 200, preference(400, 10, "pt-BR"))],
    )?;
    let stored: (i64, i64, String) = db.connection().query_row(
        "SELECT video_speed, audio_speed, subtitle_language FROM player_preference WHERE owner_id = ?1",
        [OWNER],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    assert_eq!(stored, (300, 50, "pt-BR".to_owned()));

    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-3", 150, preference(200, 200, "en"))],
    )?;
    let speed: i64 = db.connection().query_row(
        "SELECT video_speed FROM player_preference WHERE owner_id = ?1",
        [OWNER],
        |row| row.get(0),
    )?;
    assert_eq!(speed, 300, "a escrita mais antiga não vence");
    Ok(())
}

#[test]
fn bookmarks_are_idempotent_and_unknown_media_stays_in_the_log() -> TestResult {
    let db = database();
    let bookmark = SyncPayload::Bookmark {
        bookmark_id: "bookmark-1".to_owned(),
        media_id: "m1".to_owned(),
        position_seconds: 30,
        label: "ideia".to_owned(),
        created_at: 100,
    };
    push_operations(&db, OWNER, "device-a", &[input("op-1", 100, bookmark)])?;
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[
            input("op-1", 100, progress("m1", 0, false)),
            input(
                "op-2",
                200,
                SyncPayload::Bookmark {
                    bookmark_id: "bookmark-1".to_owned(),
                    media_id: "m1".to_owned(),
                    position_seconds: 30,
                    label: "ideia".to_owned(),
                    created_at: 100,
                },
            ),
        ],
    )?;
    assert_eq!(count(&db, "media_bookmark"), 1);

    // Unknown media: the operation enters the journal, but there is no orphan row.
    let outcome = push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-3", 300, progress("ghost", 10, true))],
    )?;
    assert_eq!(outcome.applied, 1);
    assert_eq!(count(&db, "study_state"), 0);
    assert_eq!(count(&db, "sync_operation"), 3);
    Ok(())
}

#[test]
fn outbox_survives_and_acknowledges_only_accepted_operations() -> TestResult {
    let db = database();
    let state = sync_state(&db, OWNER)?;
    let again = sync_state(&db, OWNER)?;
    assert_eq!(state.device_id, again.device_id, "o dispositivo é estável");
    assert_eq!(state.pull_cursor, 0);

    let first = enqueue_operation(&db, OWNER, &state.device_id, &progress("m1", 5, false), 100)?;
    let second = enqueue_operation(&db, OWNER, &state.device_id, &note("n1", "texto", 110), 110)?;
    let pending = pending_operations(&db, OWNER, 10)?;
    assert_eq!(pending.len(), 2);
    assert_eq!(pending[0].op_id, first);
    assert_eq!(pending[1].op_id, second);

    // An interrupted send keeps the queue; the same `op_id` is resent.
    assert_eq!(pending_operations(&db, OWNER, 10)?[0].op_id, first);
    let accepted = push_operations(&db, OWNER, &state.device_id, &pending)?;
    assert_eq!(accepted.applied, 2);
    assert_eq!(acknowledge_operations(&db, OWNER, &[first, second])?, 2);
    assert!(pending_operations(&db, OWNER, 10)?.is_empty());
    Ok(())
}

#[test]
fn refused_results_stay_queued_apart_until_accepted() -> TestResult {
    let db = database();
    let mut refused = RefusedOperations::new();
    let queue =
        |position| enqueue_operation(&db, OWNER, "desk", &note("n", "text", position), position);
    let (applied, forbidden, rejected, waiting) = (queue(1)?, queue(2)?, queue(3)?, queue(4)?);
    let result = |op_id: &String, status| PushOperationResult {
        op_id: op_id.clone(),
        status,
    };

    let removed = record_push_results(
        &db,
        OWNER,
        &[
            result(&applied, PushOperationStatus::Applied),
            result(&forbidden, PushOperationStatus::Forbidden),
            result(&rejected, PushOperationStatus::Rejected),
        ],
        &mut refused,
    )?;
    assert_eq!(removed, 1);
    let counts = |refused: &RefusedOperations| {
        outbox_tally(&db, OWNER, refused).map(|tally: OutboxTally| {
            (
                tally.pending,
                tally.unmatched,
                tally.forbidden,
                tally.rejected,
            )
        })
    };
    assert_eq!(counts(&refused)?, (1, 0, 1, 1));

    // Access comes back: the next answer accepts it and it leaves the refused list.
    record_push_results(
        &db,
        OWNER,
        &[result(&forbidden, PushOperationStatus::Duplicate)],
        &mut refused,
    )?;
    let first = queue(5)?;
    refused.insert(first.clone(), RefusedReason::Unmatched);
    assert_eq!(counts(&refused)?, (1, 1, 0, 1));

    // Another operation takes the place of a confirmed one: same counts, nothing is deleted.
    let seen = outbox_tally(&db, OWNER, &refused)?.refused_token;
    acknowledge_operations(&db, OWNER, &[first])?;
    refused.insert(queue(6)?, RefusedReason::Unmatched);
    assert_eq!(counts(&refused)?, (1, 1, 0, 1));
    assert!(!discard_refused(&db, OWNER, &mut refused, seen)?);
    assert_eq!(pending_count(&db, OWNER)?, 3);

    let seen = outbox_tally(&db, OWNER, &refused)?.refused_token;
    assert!(discard_refused(&db, OWNER, &mut refused, seen)?);
    assert!(refused.is_empty());
    let left = pending_operations(&db, OWNER, 10)?;
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].op_id, waiting);
    Ok(())
}

#[test]
fn the_queue_is_readable_past_one_batch_of_operations_that_stay() -> TestResult {
    let db = database();
    for position in 0..=MAX_SYNC_BATCH as i64 {
        enqueue_operation(&db, OWNER, "desk", &note("n", "text", position), position)?;
    }
    assert_eq!(
        pending_operations(&db, OWNER, MAX_SYNC_BATCH * 2)?.len(),
        MAX_SYNC_BATCH + 1
    );
    Ok(())
}

#[test]
fn applying_pulled_operations_advances_the_cursor_once() -> TestResult {
    let server = database();
    push_operations(
        &server,
        "user-1",
        "device-a",
        &[
            input("op-1", 100, progress("m1", 77, true)),
            input("op-2", 110, note("note-1", "do outro", 110)),
        ],
    )?;
    let batch = pull_operations(&server, "user-1", "device-b", 0, 10)?;
    assert_eq!(batch.items.len(), 2);

    // The device replicates another owner's local state; the conflict rule is the same.
    let local = database();
    let applied = apply_operations(&local, OWNER, &batch.items, batch.cursor)?;
    assert_eq!(applied, 2);
    assert_eq!(sync_state(&local, OWNER)?.pull_cursor, batch.cursor);
    assert!(
        !sync_state(&local, OWNER)?.device_id.is_empty(),
        "aplicar antes da primeira leitura não pode gravar um dispositivo vazio"
    );

    let (position, completed): (i64, i64) = local.connection().query_row(
        "SELECT position_seconds, completed FROM study_state WHERE owner_id = ?1",
        [OWNER],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!((position, completed), (77, 1));
    assert_eq!(count(&local, "study_note"), 1);

    // Reapplying the same page is harmless for progress and notes.
    let retry: Vec<SyncOperation> = batch.items.clone();
    apply_operations(&local, OWNER, &retry, 1)?;
    assert_eq!(count(&local, "study_note"), 1);
    assert_eq!(
        sync_state(&local, OWNER)?.pull_cursor,
        batch.cursor,
        "o cursor nunca retrocede"
    );
    Ok(())
}

#[test]
fn a_failed_enqueue_rolls_back_the_study_write() -> TestResult {
    let db = database();
    let failed = learnvault_core::queue_note_create(&db, OWNER, "", "m1", 10, "anotação");
    assert!(matches!(
        failed,
        Err(learnvault_core::Error::InvalidSyncOperation { .. })
    ));
    assert_eq!(
        count(&db, "study_note"),
        0,
        "a escrita de estudo volta atrás"
    );
    assert_eq!(count(&db, "sync_outbox"), 0, "nada fica na fila");

    let note = learnvault_core::queue_note_create(&db, OWNER, "device-a", "m1", 10, "anotação")?;
    assert_eq!(count(&db, "study_note"), 1);
    assert_eq!(count(&db, "sync_outbox"), 1);
    let version: Option<String> = db.connection().query_row(
        "SELECT sync_version FROM study_note WHERE note_id = ?1",
        [&note.note_id],
        |row| row.get(0),
    )?;
    assert!(version.is_some(), "a versão é marcada na mesma transação");
    Ok(())
}

#[test]
fn two_devices_apply_note_versions_in_any_order_to_the_same_rows() -> TestResult {
    let operations: Vec<SyncOperation> = ["op-1", "op-2", "op-3"]
        .iter()
        .enumerate()
        .map(|(index, op_id)| SyncOperation {
            seq: index as i64 + 1,
            op_id: (*op_id).to_owned(),
            device_id: "device-a".to_owned(),
            client_at: 100 + index as i64,
            payload: note("note-1", &format!("versão {index}"), 100 + index as i64),
        })
        .collect();

    let first = database();
    let second = database();
    apply_operations(&first, OWNER, &operations, operations.last().unwrap().seq)?;
    // The second order arrives out of order and must end up in the same rows.
    let reordered: Vec<SyncOperation> = operations
        .iter()
        .rev()
        .cloned()
        .chain(std::iter::once(operations[1].clone()))
        .collect();
    apply_operations(&second, OWNER, &reordered, operations.last().unwrap().seq)?;

    let rows = |db: &Database| -> Vec<(String, String, String)> {
        let mut statement = db
            .connection()
            .prepare("SELECT note_id, content, sync_version FROM study_note ORDER BY note_id ASC")
            .expect("a consulta de anotações deve preparar");
        statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                ))
            })
            .expect("as anotações devem ser consultáveis")
            .map(|row| row.expect("linha válida"))
            .collect()
    };
    assert_eq!(rows(&first), rows(&second));
    assert_eq!(rows(&first).len(), 3, "principal + duas cópias de conflito");
    Ok(())
}

#[test]
fn an_interrupted_pull_resumes_without_duplicating() -> TestResult {
    let server = database();
    push_operations(
        &server,
        "user-1",
        "device-a",
        &[
            input("op-1", 100, note("note-1", "um", 100)),
            input("op-2", 200, note("note-2", "dois", 200)),
            input("op-3", 300, note("note-3", "três", 300)),
        ],
    )?;
    let local = database();
    let mut cursor = 0;
    let mut applied = 0;
    loop {
        let batch = pull_operations(&server, "user-1", "device-b", cursor, 2)?;
        if batch.items.is_empty() {
            break;
        }
        applied += apply_operations(&local, OWNER, &batch.items, batch.cursor)?;
        cursor = sync_state(&local, OWNER)?.pull_cursor;
        if !batch.has_more {
            break;
        }
    }
    assert_eq!(applied, 3);
    assert_eq!(count(&local, "study_note"), 3);
    assert_eq!(cursor, 3);
    Ok(())
}

#[test]
fn completion_recorded_locally_is_preserved_when_an_older_sync_arrives() -> TestResult {
    let db = database();
    learnvault_core::record_position(&db, OWNER, "m1", 10)?;
    set_completed(&db, OWNER, "m1", true)?;
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-1", 1, progress("m1", 5, false))],
    )?;
    let (position, completed): (i64, i64) = db.connection().query_row(
        "SELECT position_seconds, completed FROM study_state WHERE owner_id = ?1",
        [OWNER],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert!(completed == 1, "conclusão local não é desfeita");
    assert_eq!(position, 10, "a posição local mais nova vence");
    Ok(())
}

#[test]
fn a_deleted_note_disappears_on_the_other_device() -> TestResult {
    let device_a = database();
    let note = queue_note_create(&device_a, OWNER, "device-a", "m1", 10, "rascunho")?;
    let created = pending_operations(&device_a, OWNER, 10)?;
    let server = database();
    push_operations(&server, OWNER, "device-a", &created)?;

    let device_b = database();
    let batch = pull_operations(&server, OWNER, "device-b", 0, 10)?;
    apply_operations(&device_b, OWNER, &batch.items, batch.cursor)?;
    assert_eq!(count(&device_b, "study_note"), 1);

    assert!(queue_note_delete(
        &device_a,
        OWNER,
        "device-a",
        &note.note_id
    )?);
    let accepted: Vec<String> = created
        .iter()
        .map(|operation| operation.op_id.clone())
        .collect();
    acknowledge_operations(&device_a, OWNER, &accepted)?;
    let deleted = pending_operations(&device_a, OWNER, 10)?;
    assert_eq!(deleted.len(), 1, "só a exclusão continua pendente");
    push_operations(&server, OWNER, "device-a", &deleted)?;

    let batch = pull_operations(&server, OWNER, "device-b", batch.cursor, 10)?;
    apply_operations(&device_b, OWNER, &batch.items, batch.cursor)?;
    assert_eq!(
        count(&device_b, "study_note"),
        0,
        "a exclusão chega ao outro dispositivo"
    );
    assert_eq!(count(&server, "study_note"), 0);
    Ok(())
}

#[test]
fn a_stale_create_does_not_resurrect_a_deleted_note() -> TestResult {
    let db = database();
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-1", 1_000, note("note-1", "rascunho", 1_000))],
    )?;
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input(
            "op-2",
            2_000,
            SyncPayload::NoteDeleted {
                note_id: "note-1".to_owned(),
            },
        )],
    )?;
    assert_eq!(count(&db, "study_note"), 0);
    assert_eq!(count(&db, "sync_tombstone"), 1);

    // An old create that arrives late is ignored.
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-3", 3_000, note("note-1", "rascunho", 1_500))],
    )?;
    assert_eq!(
        count(&db, "study_note"),
        0,
        "um create antigo não ressuscita a nota"
    );

    // An edit newer than the deletion still wins.
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-4", 4_000, note("note-1", "novo", 2_500))],
    )?;
    assert_eq!(count(&db, "study_note"), 1);
    Ok(())
}

#[test]
fn a_deleted_bookmark_disappears_on_the_other_device() -> TestResult {
    let device_a = database();
    let bookmark = queue_bookmark_create(&device_a, OWNER, "device-a", "m1", 30, "ideia")?;
    let created = pending_operations(&device_a, OWNER, 10)?;
    let server = database();
    push_operations(&server, OWNER, "device-a", &created)?;

    let device_b = database();
    let batch = pull_operations(&server, OWNER, "device-b", 0, 10)?;
    apply_operations(&device_b, OWNER, &batch.items, batch.cursor)?;
    assert_eq!(count(&device_b, "media_bookmark"), 1);

    assert!(queue_bookmark_delete(
        &device_a,
        OWNER,
        "device-a",
        &bookmark.bookmark_id
    )?);
    let accepted: Vec<String> = created
        .iter()
        .map(|operation| operation.op_id.clone())
        .collect();
    acknowledge_operations(&device_a, OWNER, &accepted)?;
    let deleted = pending_operations(&device_a, OWNER, 10)?;
    push_operations(&server, OWNER, "device-a", &deleted)?;

    let batch = pull_operations(&server, OWNER, "device-b", batch.cursor, 10)?;
    apply_operations(&device_b, OWNER, &batch.items, batch.cursor)?;
    assert_eq!(count(&device_b, "media_bookmark"), 0);

    // The same old create resent does not resurrect the marker on the server.
    push_operations(
        &server,
        OWNER,
        "device-b",
        &[input(
            "op-stale",
            300,
            SyncPayload::Bookmark {
                bookmark_id: bookmark.bookmark_id.clone(),
                media_id: "m1".to_owned(),
                position_seconds: 30,
                label: "ideia".to_owned(),
                created_at: 100,
            },
        )],
    )?;
    assert_eq!(count(&server, "media_bookmark"), 0);
    Ok(())
}

#[test]
fn deleting_an_absent_row_enqueues_nothing() -> TestResult {
    let db = database();

    assert!(!queue_note_delete(&db, OWNER, "device-a", "missing-note")?);
    assert!(!queue_bookmark_delete(
        &db,
        OWNER,
        "device-a",
        "missing-bookmark"
    )?);

    assert_eq!(pending_count(&db, OWNER)?, 0, "nada entra na fila");
    assert_eq!(count(&db, "sync_tombstone"), 0, "sem linha, sem tombstone");
    Ok(())
}

#[test]
fn a_card_from_one_device_applies_on_the_other_and_accepts_reviews() -> TestResult {
    let device_a = database();
    let card = queue_flashcard_create(
        &device_a,
        OWNER,
        "device-a",
        "m1",
        "pergunta",
        "resposta",
        Some(10),
    )?;
    let created = pending_operations(&device_a, OWNER, 10)?;
    let server = database();
    push_operations(&server, OWNER, "device-a", &created)?;

    let device_b = database();
    let batch = pull_operations(&server, OWNER, "device-b", 0, 10)?;
    apply_operations(&device_b, OWNER, &batch.items, batch.cursor)?;
    assert_eq!(count(&device_b, "flashcard"), 1);
    assert_eq!(card_front(&device_b, &card.card_id), "pergunta");

    // A review of the synced card is no longer dropped: it schedules on both devices.
    let reviewed = queue_review(
        &device_b,
        OWNER,
        "device-b",
        &card.card_id,
        ReviewRating::Good,
    )?;
    assert_eq!(reviewed.interval_days, 1);
    let operations = pending_operations(&device_b, OWNER, 10)?;
    push_operations(&server, OWNER, "device-b", &operations)?;
    let batch = pull_operations(&server, OWNER, "device-a", 0, 10)?;
    apply_operations(&device_a, OWNER, &batch.items, batch.cursor)?;

    assert_eq!(count(&device_a, "flashcard_review"), 1);
    let (interval, due): (i64, i64) = device_a.connection().query_row(
        "SELECT interval_days, next_due FROM flashcard WHERE card_id = ?1",
        [&card.card_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!(
        (interval, due),
        (reviewed.interval_days, reviewed.next_due),
        "os dois dispositivos chegam ao mesmo agendamento"
    );
    Ok(())
}

#[test]
fn card_updates_are_last_write_wins() -> TestResult {
    let db = database();
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input(
            "op-1",
            2_000,
            card_created("card-1", "original", "verso", 2_000),
        )],
    )?;

    // An older edit does not overwrite.
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input(
            "op-2",
            3_000,
            card_updated("card-1", "antiga", "verso", 1_500),
        )],
    )?;
    assert_eq!(card_front(&db, "card-1"), "original");

    // A newer edit wins.
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input(
            "op-3",
            4_000,
            card_updated("card-1", "nova", "verso", 2_500),
        )],
    )?;
    assert_eq!(card_front(&db, "card-1"), "nova");
    Ok(())
}

#[test]
fn a_deleted_card_leaves_a_tombstone_that_blocks_a_stale_create() -> TestResult {
    let device_a = database();
    let card = queue_flashcard_create(
        &device_a, OWNER, "device-a", "m1", "pergunta", "resposta", None,
    )?;
    let created = pending_operations(&device_a, OWNER, 10)?;
    let server = database();
    push_operations(&server, OWNER, "device-a", &created)?;
    let accepted: Vec<String> = created
        .iter()
        .map(|operation| operation.op_id.clone())
        .collect();
    acknowledge_operations(&device_a, OWNER, &accepted)?;

    assert!(queue_flashcard_delete(
        &device_a,
        OWNER,
        "device-a",
        &card.card_id
    )?);
    assert_eq!(count(&device_a, "sync_tombstone"), 1);
    let deleted = pending_operations(&device_a, OWNER, 10)?;
    assert_eq!(deleted.len(), 1, "só a exclusão continua pendente");
    push_operations(&server, OWNER, "device-a", &deleted)?;
    assert_eq!(count(&server, "flashcard"), 0);
    assert_eq!(count(&server, "sync_tombstone"), 1);

    // An old create that arrives late is ignored.
    push_operations(
        &server,
        OWNER,
        "device-b",
        &[input(
            "op-stale",
            4_000,
            card_created(&card.card_id, "pergunta", "resposta", 100),
        )],
    )?;
    assert_eq!(
        count(&server, "flashcard"),
        0,
        "um create antigo não ressuscita o cartão"
    );
    Ok(())
}

#[test]
fn consecutive_progress_writes_leave_one_pending_operation() -> TestResult {
    let db = database();
    let state = sync_state(&db, OWNER)?;

    queue_position(&db, OWNER, &state.device_id, "m1", 10)?;
    let newest = queue_position(&db, OWNER, &state.device_id, "m1", 42)?;

    assert_eq!(pending_count(&db, OWNER)?, 1, "só a posição mais nova fica");
    let pending = pending_operations(&db, OWNER, 10)?;
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].payload, progress("m1", 42, false));
    assert_eq!(newest.position_seconds, 42);
    Ok(())
}

#[test]
fn coalescing_keeps_the_completion_flag_of_the_dropped_operation() -> TestResult {
    let db = database();
    let state = sync_state(&db, OWNER)?;

    queue_completed(&db, OWNER, &state.device_id, "m1", true)?;
    queue_position(&db, OWNER, &state.device_id, "m1", 5)?;

    let pending = pending_operations(&db, OWNER, 10)?;
    assert_eq!(pending.len(), 1, "só uma posição pendente por mídia");
    assert_eq!(
        pending[0].payload,
        progress("m1", 5, true),
        "a conclusão não pode sumir ao coalescer a posição"
    );
    Ok(())
}

#[test]
fn a_future_client_clock_is_clamped_to_the_server_time() -> TestResult {
    let db = database();
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-1", i64::MAX, progress("m1", 10, false))],
    )?;
    let stored_client_at: i64 = db.connection().query_row(
        "SELECT client_at FROM sync_operation WHERE op_id = 'op-1'",
        [],
        |row| row.get(0),
    )?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_secs() as i64;
    assert!(
        stored_client_at <= now,
        "o instante recebido é limitado ao instante do servidor"
    );

    // A write with the real clock still wins over the future write.
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-2", now, progress("m1", 77, false))],
    )?;
    let position: i64 = db.connection().query_row(
        "SELECT position_seconds FROM study_state WHERE owner_id = ?1 AND media_id = 'm1'",
        [OWNER],
        |row| row.get(0),
    )?;
    assert_eq!(position, 77);
    Ok(())
}

#[test]
fn flashcard_backfill_preserves_srs_interval_and_due_date() -> TestResult {
    let source = database();
    let card = learnvault_core::create_flashcard(&source, OWNER, "m1", "Q", "A", None)?;
    let reviewed = learnvault_core::review_flashcard(
        &source,
        OWNER,
        &card.card_id,
        learnvault_core::ReviewRating::Good,
    )?;
    assert!(reviewed.interval_days >= 1);

    let batch = pull_operations(&source, OWNER, "desktop-client", 0, 50)?;
    let replica = database();
    apply_operations(&replica, OWNER, &batch.items, batch.cursor)?;

    let synced = learnvault_core::list_flashcards(&replica, OWNER, "m1")?;
    assert_eq!(synced.len(), 1);
    assert_eq!(synced[0].interval_days, reviewed.interval_days);
    assert_eq!(synced[0].next_due, reviewed.next_due);
    Ok(())
}

#[test]
fn reapplying_unchanged_progress_advances_study_state_updated_at() -> TestResult {
    let db = database();
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-1", 100, progress("m1", 120, false))],
    )?;
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-2", 300, progress("m1", 120, false))],
    )?;
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-3", 250, progress("m1", 45, false))],
    )?;

    let (pos, updated_at): (i64, i64) = db.connection().query_row(
        "SELECT position_seconds, updated_at FROM study_state WHERE owner_id = ?1 AND media_id = 'm1'",
        [OWNER],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!(pos, 120);
    assert_eq!(updated_at, 300);

    let batch = pull_operations(&db, OWNER, "device-c", 0, 10)?;
    assert_eq!(batch.items.len(), 1);
    match &batch.items[0].payload {
        SyncPayload::Progress {
            position_seconds, ..
        } => assert_eq!(*position_seconds, 120),
        other => panic!("unexpected payload: {other:?}"),
    }
    Ok(())
}

#[test]
fn reviewing_a_card_does_not_suppress_a_concurrent_offline_text_edit() -> TestResult {
    let server = database();
    push_operations(
        &server,
        OWNER,
        "device-a",
        &[input(
            "op-create",
            100,
            SyncPayload::FlashcardCreated {
                card_id: "card-concurrent".to_owned(),
                media_id: "m1".to_owned(),
                position_seconds: None,
                front: "Q1".to_owned(),
                back: "A1".to_owned(),
                created_at: 100,
                interval_days: None,
                next_due: None,
                updated_at: None,
                text_updated_at: None,
            },
        )],
    )?;
    // Device B reviews the card at t = 200 before Device A reconnects.
    push_operations(
        &server,
        OWNER,
        "device-b",
        &[input(
            "op-review",
            200,
            SyncPayload::FlashcardReview {
                card_id: "card-concurrent".to_owned(),
                rating: "good".to_owned(),
                reviewed_at: 200,
                follows: None,
            },
        )],
    )?;
    // Device A edited the card text offline at t = 150 and now syncs.
    push_operations(
        &server,
        OWNER,
        "device-a",
        &[input(
            "op-edit",
            150,
            SyncPayload::FlashcardUpdated {
                card_id: "card-concurrent".to_owned(),
                front: "Q1 edited".to_owned(),
                back: "A1 edited".to_owned(),
                updated_at: 150,
            },
        )],
    )?;
    // Even an older review arriving at t = 120 must not move updated_at backwards.
    push_operations(
        &server,
        OWNER,
        "device-c",
        &[input(
            "op-old-review",
            120,
            SyncPayload::FlashcardReview {
                card_id: "card-concurrent".to_owned(),
                rating: "hard".to_owned(),
                reviewed_at: 120,
                follows: None,
            },
        )],
    )?;

    let cards = learnvault_core::list_flashcards(&server, OWNER, "m1")?;
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].front, "Q1 edited");
    assert_eq!(cards[0].back, "A1 edited");
    assert_eq!(cards[0].updated_at, 200);
    Ok(())
}

#[test]
fn backfill_preserves_flashcard_text_updated_at_and_update_queue_uses_it() -> TestResult {
    let source = database();
    let card =
        learnvault_core::create_flashcard(&source, OWNER, "m1", "Orig Q", "Orig A", Some(10))?;
    learnvault_core::update_flashcard(&source, OWNER, &card.card_id, "Edited Q", "Edited A")?;
    learnvault_core::review_flashcard(&source, OWNER, &card.card_id, ReviewRating::Good)?;
    source.connection().execute(
        "UPDATE flashcard SET created_at = 100, text_updated_at = 150, updated_at = 200 WHERE card_id = ?1",
        [&card.card_id],
    )?;

    // First-time backfill onto a replica registers the first device while flashcard rows
    // already exist, emitting both updated_at (200) and text_updated_at (150).
    let batch = pull_operations(&source, OWNER, "replica-dev", 0, 50)?;
    assert_eq!(batch.items.len(), 1);
    match &batch.items[0].payload {
        SyncPayload::FlashcardCreated {
            card_id,
            updated_at,
            text_updated_at,
            ..
        } => {
            assert_eq!(card_id, &card.card_id);
            assert_eq!(*updated_at, Some(200));
            assert_eq!(*text_updated_at, Some(150));
        }
        other => panic!("expected backfilled FlashcardCreated, got {other:?}"),
    }

    let replica = database();
    apply_operations(&replica, OWNER, &batch.items, batch.cursor)?;

    let (rep_upd, rep_text): (i64, i64) = replica.connection().query_row(
        "SELECT updated_at, text_updated_at FROM flashcard WHERE card_id = ?1",
        [&card.card_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    assert_eq!(rep_upd, 200);
    assert_eq!(rep_text, 150);

    // An older offline edit at t = 120 cannot overwrite Edited Q (150).
    push_operations(
        &replica,
        OWNER,
        "stale-dev",
        &[input(
            "op-stale",
            120,
            card_updated(&card.card_id, "Stale Q", "Stale A", 120),
        )],
    )?;
    assert_eq!(
        learnvault_core::list_flashcards(&replica, OWNER, "m1")?[0].front,
        "Edited Q"
    );

    // Editing or reviewing a card with a far-future updated_at keeps updated_at monotonic
    // locally while queuing monotonic text_updated_at and the actual reviewed_at timestamp.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_secs() as i64;
    let future_ts = now + 86_400;
    source.connection().execute(
        "UPDATE flashcard SET updated_at = ?1, text_updated_at = 150 WHERE card_id = ?2",
        rusqlite::params![future_ts, &card.card_id],
    )?;
    let updated_card = learnvault_core::queue_flashcard_update(
        &source,
        OWNER,
        "local-dev",
        &card.card_id,
        "Local Q",
        "Local A",
    )?;
    assert_eq!(updated_card.updated_at, future_ts);
    let reviewed_card = learnvault_core::queue_review(
        &source,
        OWNER,
        "local-dev",
        &card.card_id,
        ReviewRating::Hard,
    )?;
    assert_eq!(reviewed_card.updated_at, future_ts);

    let queued = pending_operations(&source, OWNER, 20)?;
    assert_eq!(queued.len(), 2);
    match &queued[0].payload {
        SyncPayload::FlashcardUpdated { updated_at, .. } => {
            assert!(
                *updated_at < future_ts,
                "must emit text_updated_at, not future review updated_at"
            );
        }
        other => panic!("unexpected first queued payload: {other:?}"),
    }
    match &queued[1].payload {
        SyncPayload::FlashcardReview { reviewed_at, .. } => {
            assert!(
                *reviewed_at < future_ts,
                "must emit actual review timestamp, not clamped future updated_at"
            );
        }
        other => panic!("unexpected second queued payload: {other:?}"),
    }
    Ok(())
}

#[test]
fn a_legacy_sync_peer_can_read_old_grades_but_cannot_acknowledge_new_ones() -> TestResult {
    #[derive(serde::Deserialize)]
    struct PublishedReview {
        rating: String,
    }

    let desktop = database();
    let card = queue_flashcard_create(&desktop, OWNER, "writer", "m1", "Q", "A", None)?;
    for grade in [
        ReviewRating::Again,
        ReviewRating::Good,
        ReviewRating::Hard,
        ReviewRating::Easy,
    ] {
        queue_review(&desktop, OWNER, "writer", &card.card_id, grade)?;
    }
    let operations = pending_operations(&desktop, OWNER, 10)?;
    let push: serde_json::Value = serde_json::to_value(&operations)?;
    for (index, expected) in [(1, "again"), (2, "good")] {
        let old: PublishedReview = serde_json::from_value(push[index]["payload"].clone())?;
        assert_eq!(old.rating, expected);
    }
    for (index, expected) in [(3, "hard"), (4, "easy")] {
        let payload = &push[index]["payload"];
        assert_eq!(payload["rating"]["grade"], expected);
        assert!(serde_json::from_value::<PublishedReview>(payload.clone()).is_err());
    }
    let mut unsupported = push[3].clone();
    unsupported["payload"]["rating"]["grade"] = serde_json::json!("future_grade");
    assert!(serde_json::from_value::<SyncOperationInput>(unsupported).is_err());

    let server = database();
    let decoded: Vec<SyncOperationInput> = serde_json::from_value(push)?;
    assert_eq!(
        push_operations(&server, OWNER, "writer", &decoded)?.applied,
        5
    );
    assert_eq!(
        push_operations(&server, OWNER, "writer", &decoded)?.duplicated,
        5
    );
    let batch = pull_operations(&server, OWNER, "reader", 0, 10)?;
    let wire = serde_json::to_value(&batch)?;
    for (index, expected) in [(3, "hard"), (4, "easy")] {
        let payload = &wire["items"][index]["payload"];
        assert_eq!(payload["rating"]["grade"], expected);
        assert!(serde_json::from_value::<PublishedReview>(payload.clone()).is_err());
    }

    let reader = database();
    let resumed: learnvault_core::SyncBatch = serde_json::from_value(wire)?;
    apply_operations(&reader, OWNER, &resumed.items, resumed.cursor)?;
    assert_eq!(
        learnvault_core::count_flashcard_reviews(&reader, OWNER, &card.card_id)?,
        4
    );
    assert_eq!(
        learnvault_core::list_flashcards(&reader, OWNER, "m1")?,
        learnvault_core::list_flashcards(&server, OWNER, "m1")?
    );
    let cursor = sync_state(&reader, OWNER)?.pull_cursor;
    assert!(
        pull_operations(&server, OWNER, "reader", cursor, 10)?
            .items
            .is_empty()
    );
    Ok(())
}

fn note_at(id: &str, position_seconds: i64) -> SyncPayload {
    SyncPayload::Note {
        note_id: id.to_owned(),
        media_id: "m1".to_owned(),
        position_seconds,
        content: "ok".to_owned(),
        created_at: 1_000,
        updated_at: 10,
    }
}

#[test]
fn push_rejects_what_the_rest_endpoints_refuse() -> TestResult {
    let db = database();
    let outcome = push_operations(
        &db,
        OWNER,
        "device-a",
        &[
            input("op-1", 100, note("n1", "   ", 10)),
            input("op-2", 100, note("n2", &"x".repeat(10001), 10)),
            input("op-3", 100, note_at("n3", -1)),
            input("op-4", 100, note_at("n4", 86_401)),
            input("op-5", -1, note("n5", "ok", 10)),
            input("op-6", 100, note("n6", "ok", 10)),
        ],
    )?;
    assert_eq!((outcome.applied, outcome.rejected), (1, 5));
    for bad in ["a/b", "a b", "a\\b", "a\nb"] {
        assert!(push_operations(&db, OWNER, bad, &[]).is_err(), "{bad:?}");
    }
    Ok(())
}

#[test]
fn apply_review_preserves_schedule_when_reviewed_early_except_again() -> TestResult {
    let db = database();
    let card = learnvault_core::create_flashcard(&db, OWNER, "m1", "front", "back", None)?;
    let review = |rating: &str, reviewed_at: i64| SyncPayload::FlashcardReview {
        card_id: card.card_id.clone(),
        rating: rating.to_owned(),
        reviewed_at,
        follows: None,
    };

    // First due review at `card.next_due` sets interval_days = 1, next_due = first_at + 86_400.
    let first_at = card.next_due;
    push_operations(
        &db,
        OWNER,
        "device-a",
        &[input("op-first", first_at, review("good", first_at))],
    )?;
    let (interval_after_first, due_after_first): (i64, i64) = db.connection().query_row(
        "SELECT interval_days, next_due FROM flashcard WHERE card_id = ?1",
        [&card.card_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!(
        (interval_after_first, due_after_first),
        (1, first_at + 86_400)
    );

    // Early "good" review before next_due preserves (interval_days, next_due).
    let early_at = first_at + 100;
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-early-good", early_at, review("good", early_at))],
    )?;
    let (interval_after_early, due_after_early): (i64, i64) = db.connection().query_row(
        "SELECT interval_days, next_due FROM flashcard WHERE card_id = ?1",
        [&card.card_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!(
        (interval_after_early, due_after_early),
        (1, first_at + 86_400)
    );

    // Early "again" resets the schedule.
    let reset_at = first_at + 200;
    push_operations(
        &db,
        OWNER,
        "device-b",
        &[input("op-early-again", reset_at, review("again", reset_at))],
    )?;
    let (interval_after_again, due_after_again): (i64, i64) = db.connection().query_row(
        "SELECT interval_days, next_due FROM flashcard WHERE card_id = ?1",
        [&card.card_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!((interval_after_again, due_after_again), (0, reset_at + 600));
    Ok(())
}

#[test]
fn reset_pull_cursor_rewinds_cursor_and_preserves_device_id() -> TestResult {
    let db = database();
    let initial = sync_state(&db, OWNER)?;
    let operation = SyncOperation {
        seq: 12,
        op_id: "op-reset-1".to_owned(),
        device_id: "other-device".to_owned(),
        client_at: 100,
        payload: progress("m1", 30, false),
    };
    apply_operations(&db, OWNER, &[operation], 12)?;
    assert_eq!(sync_state(&db, OWNER)?.pull_cursor, 12);

    reset_pull_cursor(&db, OWNER)?;
    let after_reset = sync_state(&db, OWNER)?;
    assert_eq!(after_reset.device_id, initial.device_id);
    assert_eq!(after_reset.pull_cursor, 0);

    let replayed = SyncOperation {
        seq: 3,
        op_id: "op-reset-2".to_owned(),
        device_id: "other-device".to_owned(),
        client_at: 110,
        payload: progress("m1", 45, false),
    };
    apply_operations(&db, OWNER, &[replayed], 3)?;
    let after_replay = sync_state(&db, OWNER)?;
    assert_eq!(after_replay.device_id, initial.device_id);
    assert_eq!(after_replay.pull_cursor, 3);
    Ok(())
}

#[test]
fn elsewhere_completion_syncs_without_lesson_rewards_but_preserves_later_study() -> TestResult {
    let device = database();
    let server = database();
    queue_completed_elsewhere(&device, OWNER, "laptop", "m1", true)?;
    let completion = pending_operations(&device, OWNER, 100)?;
    let bare_receiver = database();
    push_operations(&bare_receiver, OWNER, "laptop", &completion)?;
    let bare_summary = reward_summary(&bare_receiver, OWNER)?;
    assert_eq!(bare_summary.xp, 0);
    assert_eq!(bare_summary.completed_lessons, 1);
    assert_eq!(bare_summary.study.week_active_days, 0);
    let bare_days: i64 = bare_receiver.connection().query_row(
        "SELECT COUNT(*) FROM study_day WHERE owner_id = ?1",
        [OWNER],
        |row| row.get(0),
    )?;
    assert_eq!(
        bare_days, 0,
        "a bare completion does not create an epoch day"
    );

    // A later position keeps the elsewhere completion but counts as actual study.
    queue_position(&device, OWNER, "laptop", "m1", 12)?;
    let pending = pending_operations(&device, OWNER, 100)?;
    assert_eq!(pending.len(), 1, "progress operations coalesce");
    push_operations(&server, OWNER, "laptop", &pending)?;
    let batch = pull_operations(&server, OWNER, "reader", 0, 100)?;
    let reader = database();
    apply_operations(&reader, OWNER, &batch.items, batch.cursor)?;

    for (name, db) in [("server", &server), ("reader", &reader)] {
        let progress = study_progress(db, OWNER, "m1")?.expect("lesson stays completed");
        assert!(progress.completed, "{name}");
        assert_eq!(progress.position_seconds, 12, "{name}");
        let summary = reward_summary(db, OWNER)?;
        assert_eq!(summary.xp, 0, "{name}: no lesson XP or weekly goal XP");
        assert_eq!(summary.completed_lessons, 1, "{name}");
        assert_eq!(summary.study.current_streak, 1, "{name}");
        assert_eq!(summary.study.week_active_days, 1, "{name}");
        let days: i64 = db.connection().query_row(
            "SELECT COUNT(*) FROM study_day WHERE owner_id = ?1",
            [OWNER],
            |row| row.get(0),
        )?;
        assert_eq!(days, 1, "{name}: later playback creates a study day");
        let undated: i64 = db.connection().query_row(
            "SELECT COUNT(*) FROM lesson_completion_event
              WHERE owner_id = ?1 AND media_id = 'm1' AND completed_at = 0",
            [OWNER],
            |row| row.get(0),
        )?;
        assert_eq!(undated, 1, "{name}: completion stays undated");
    }
    Ok(())
}
