//! ADR 0007: pulling the journal again from cursor 0 is always harmless, and undoing a review
//! leaves the card as if the review had never been made.

use learnvault_core::{
    Database, ReviewRating, SyncOperation, SyncOperationInput, SyncPayload, apply_operations,
    create_flashcard, delete_study_note, list_flashcard_reviews, list_study_notes, pending_count,
    pending_operations, pull_operations, push_operations, queue_note_delete, queue_note_update,
    queue_review, reset_flashcard, undo_flashcard_review,
};
use serde_json::{Value, json};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const OWNER: &str = "ana";
const OTHER: &str = "bia";
const DAY: i64 = 86_400;

fn database() -> Database {
    let db = Database::open_in_memory().unwrap();
    db.connection()
        .execute_batch(
            "INSERT INTO library (library_id, available) VALUES ('lib', 1);
             INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
             VALUES ('m1', 'lib', 'c/a.mp4', 'c/a.mp4', 1, 1, 'available');",
        )
        .unwrap();
    db
}

/// Every stored row, except the search indexes and the cursor row (its `updated_at` is "now").
fn dump(db: &Database) -> Vec<String> {
    let conn = db.connection();
    let tables: Vec<String> = conn
        .prepare(
            "SELECT name FROM sqlite_master
              WHERE type = 'table' AND name NOT LIKE '%\\_fts%' ESCAPE '\\'
                AND name NOT LIKE 'sqlite%' AND name <> 'sync_state'",
        )
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let mut rows = Vec::new();
    for table in tables {
        let mut statement = conn.prepare(&format!("SELECT * FROM {table}")).unwrap();
        let columns = statement.column_count();
        let mut found = statement.query([]).unwrap();
        while let Some(row) = found.next().unwrap() {
            let values: Vec<_> = (0..columns).map(|i| row.get_ref(i).unwrap()).collect();
            rows.push(format!("{table}: {values:?}"));
        }
    }
    rows.sort();
    rows
}

/// Builds the payload from its wire form, so the format is part of what is tested.
fn payload(value: Value) -> SyncPayload {
    serde_json::from_value(value).unwrap()
}

/// `(op_id, client_at, payload)` list as a journal, in cursor order.
fn journal(operations: Vec<(&str, i64, Value)>) -> Vec<SyncOperation> {
    operations
        .into_iter()
        .enumerate()
        .map(|(index, (op_id, client_at, value))| SyncOperation {
            seq: index as i64 + 1,
            op_id: op_id.to_owned(),
            device_id: "other-device".to_owned(),
            client_at,
            payload: payload(value),
        })
        .collect()
}

fn apply(db: &Database, owner: &str, operations: Vec<(&str, i64, Value)>) {
    apply_operations(db, owner, &journal(operations), 1).unwrap();
}

fn note(id: &str, content: &str, updated_at: i64) -> Value {
    json!({"kind": "note", "note_id": id, "media_id": "m1", "position_seconds": 1,
           "content": content, "created_at": 100, "updated_at": updated_at})
}

fn card(id: &str, created_at: i64) -> Value {
    json!({"kind": "flashcard_created", "card_id": id, "media_id": "m1", "position_seconds": null,
           "front": "Q", "back": "A", "created_at": created_at})
}

fn review(card: &str, rating: &str, reviewed_at: i64) -> Value {
    json!({"kind": "flashcard_review", "card_id": card, "rating": wire(rating), "reviewed_at": reviewed_at})
}

fn undone(card: &str, rating: &str, reviewed_at: i64) -> Value {
    json!({"kind": "flashcard_review_undone", "card_id": card, "rating": wire(rating), "reviewed_at": reviewed_at})
}

fn wire(rating: &str) -> Value {
    match rating {
        "hard" | "easy" => json!({"grade": rating}),
        _ => json!(rating),
    }
}

type ReviewRow = (String, i64, i64, i64, i64, i64);

/// Schedule of the card and its whole log, with the state saved before each review.
fn schedule(db: &Database, owner: &str, card: &str) -> ((i64, i64, i64), Vec<ReviewRow>) {
    let conn = db.connection();
    let state = conn
        .query_row(
            "SELECT interval_days, next_due, lapses FROM flashcard WHERE owner_id = ?1 AND card_id = ?2",
            [owner, card],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    let log = conn
        .prepare(
            "SELECT rating, reviewed_at, previous_interval_days, previous_next_due, previous_lapses, next_due
               FROM flashcard_review WHERE owner_id = ?1 AND card_id = ?2 ORDER BY reviewed_at, review_id",
        )
        .unwrap()
        .query_map([owner, card], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    (state, log)
}

fn note_ids(db: &Database, owner: &str) -> Vec<String> {
    let mut ids: Vec<_> = list_study_notes(db, owner, "m1")
        .unwrap()
        .into_iter()
        .map(|note| note.note_id)
        .collect();
    ids.sort();
    ids
}

#[test]
fn applying_a_journal_with_every_payload_kind_again_changes_nothing() -> TestResult {
    let bookmark = |id: &str| {
        json!({"kind": "bookmark", "bookmark_id": id, "media_id": "m1", "position_seconds": 5,
               "label": "mark", "created_at": 900})
    };
    let edit = |front: &str, at: i64| json!({"kind": "flashcard_updated", "card_id": "c1", "front": front, "back": "A", "updated_at": at});
    let progress = |position: i64, completed: bool| json!({"kind": "progress", "media_id": "m1", "position_seconds": position, "completed": completed});
    let preference = |speed: i64| json!({"kind": "preference", "video_speed": speed, "audio_speed": 100, "subtitle_language": "pt"});
    let operations = journal(vec![
        ("op-01", 100, progress(10, true)),
        ("op-02", 300, progress(30, false)),
        ("op-03", 200, progress(20, false)),
        // Three texts of one note, one of them saved twice, and an older version arriving last.
        ("op-04", 100, note("n1", "first", 100)),
        ("op-05", 110, note("n1", "first", 110)),
        ("op-06", 120, note("n1", "second", 120)),
        ("op-00", 90, note("n1", "older", 90)),
        // Its first copy is deleted.
        (
            "op-07",
            130,
            json!({"kind": "note_deleted", "note_id": "n1~op-04"}),
        ),
        // Deleted and then written again by a device that had a newer edit.
        ("op-08", 100, note("n2", "gone", 100)),
        (
            "op-09",
            200,
            json!({"kind": "note_deleted", "note_id": "n2"}),
        ),
        ("op-10", 300, note("n2", "back", 300)),
        // The clock of the writer was ahead of the clock of the deleter.
        ("op-11", 900, bookmark("b1")),
        ("op-12", 900, bookmark("b2")),
        (
            "op-13",
            200,
            json!({"kind": "bookmark_deleted", "bookmark_id": "b2"}),
        ),
        // Text edits out of order, one in the same second as the create.
        ("op-14", 100, card("c1", 100)),
        ("op-15", 100, edit("same second", 100)),
        ("op-16", 300, edit("newest", 300)),
        ("op-17", 200, edit("late", 200)),
        ("op-18", 100, card("c2", 100)),
        (
            "op-19",
            200,
            json!({"kind": "flashcard_deleted", "card_id": "c2"}),
        ),
        ("op-20", 1_000, review("c1", "good", 1_000)),
        ("op-21", 3 * DAY, review("c1", "easy", 3 * DAY)),
        ("op-22", 2_000, review("c1", "again", 2_000)),
        ("op-23", 4 * DAY, review("c1", "hard", 4 * DAY)),
        ("op-24", 5 * DAY, undone("c1", "again", 2_000)),
        ("op-25", 100, preference(150)),
        ("op-26", 300, preference(200)),
        ("op-27", 200, preference(120)),
    ]);
    let kinds: std::collections::HashSet<String> = operations
        .iter()
        .map(|operation| {
            serde_json::to_value(&operation.payload).unwrap()["kind"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect();
    assert_eq!(
        kinds.len(),
        11,
        "a new payload kind must be added here: {kinds:?}"
    );

    let db = database();
    apply_operations(&db, OWNER, &operations, 27)?;
    let once = dump(&db);
    assert_eq!(
        note_ids(&db, OWNER),
        ["n1", "n1~op-00", "n2"],
        "the deleted copy is gone and the repeated text made none"
    );
    // Not only the whole replay: it may be interrupted after any operation.
    for operation in &operations {
        apply_operations(&db, OWNER, std::slice::from_ref(operation), 27)?;
        assert_eq!(dump(&db), once, "{operation:?}");
    }
    Ok(())
}

#[test]
fn a_replay_keeps_what_was_done_here_after_the_first_pull() -> TestResult {
    let operations = journal(vec![
        ("op-1", 100, note("edited", "theirs", 100)),
        ("op-2", 100, note("removed", "theirs", 100)),
        // Written by a device whose clock is far ahead.
        (
            "op-3",
            9_000_000_000,
            note("future", "theirs", 9_000_000_000),
        ),
        ("op-4", 100, card("undone", 100)),
        ("op-5", 1_000, review("undone", "good", 1_000)),
        ("op-6", 100, card("reset", 100)),
        ("op-7", 1_000, review("reset", "good", 1_000)),
    ]);
    let db = database();
    apply_operations(&db, OWNER, &operations, 7)?;
    queue_note_update(&db, OWNER, "here", "edited", "mine")?;
    queue_note_delete(&db, OWNER, "here", "removed")?;
    queue_note_delete(&db, OWNER, "here", "future")?;
    undo_flashcard_review(&db, OWNER, "undone")?;
    reset_flashcard(&db, OWNER, "reset")?;

    let before = dump(&db);
    apply_operations(&db, OWNER, &operations, 7)?;
    assert_eq!(dump(&db), before);
    assert_eq!(note_ids(&db, OWNER), ["edited"]);
    Ok(())
}

#[test]
fn a_deleted_note_copy_stays_deleted() -> TestResult {
    let operations = journal(vec![
        ("op-1", 100, note("n1", "first", 100)),
        // The copy will carry an instant later than its deletion.
        ("op-2", 9_000_000_000, note("n1", "second", 9_000_000_000)),
        ("op-3", 9_000_000_000, note("n1", "third", 9_000_000_000)),
    ]);
    let db = database();
    apply_operations(&db, OWNER, &operations, 3)?;
    assert_eq!(note_ids(&db, OWNER), ["n1", "n1~op-1", "n1~op-2"]);
    assert!(delete_study_note(&db, OWNER, "n1~op-1")?);
    assert!(delete_study_note(&db, OWNER, "n1~op-2")?);
    apply_operations(&db, OWNER, &operations, 3)?;
    assert_eq!(note_ids(&db, OWNER), ["n1"]);
    Ok(())
}

#[test]
fn an_old_delete_never_removes_a_newer_edit() -> TestResult {
    // The device edited the note and the card after another one deleted them, and receives the
    // deletes only now. Its own operations are never sent back, so a removal would lose the text.
    let db = database();
    apply(
        &db,
        OWNER,
        vec![
            ("op-1", 100, note("n1", "old", 100)),
            ("op-2", 100, card("c1", 100)),
        ],
    );
    queue_note_update(&db, OWNER, "here", "n1", "newer")?;
    learnvault_core::queue_flashcard_update(&db, OWNER, "here", "c1", "newer", "A")?;
    let deletes = || {
        vec![
            (
                "op-3",
                200,
                json!({"kind": "note_deleted", "note_id": "n1"}),
            ),
            (
                "op-4",
                200,
                json!({"kind": "flashcard_deleted", "card_id": "c1"}),
            ),
        ]
    };
    apply(&db, OWNER, deletes());
    apply(&db, OWNER, deletes());
    assert_eq!(list_study_notes(&db, OWNER, "m1")?[0].content, "newer");
    assert_eq!(
        learnvault_core::list_flashcards(&db, OWNER, "m1")?[0].front,
        "newer"
    );
    Ok(())
}

#[test]
fn a_delete_reaches_every_device_even_when_the_writer_clock_is_ahead() -> TestResult {
    let server = database();
    let future = 9_000_000_000;
    let push = |device: &str, operations: Vec<(&str, i64, Value)>| {
        let operations: Vec<_> = journal(operations)
            .into_iter()
            .map(|operation| SyncOperationInput {
                op_id: operation.op_id,
                client_at: operation.client_at,
                payload: operation.payload,
            })
            .collect();
        push_operations(&server, OWNER, device, &operations).unwrap()
    };
    push(
        "ahead",
        vec![
            ("op-1", future, note("n1", "text", future)),
            ("op-2", future, card("c1", future)),
        ],
    );
    let reader = database();
    let first = pull_operations(&server, OWNER, "reader", 0, 10)?;
    apply_operations(&reader, OWNER, &first.items, first.cursor)?;
    push(
        "ahead",
        vec![
            (
                "op-3",
                future + 1,
                json!({"kind": "note_deleted", "note_id": "n1"}),
            ),
            (
                "op-4",
                future + 1,
                json!({"kind": "flashcard_deleted", "card_id": "c1"}),
            ),
        ],
    );
    let rest = pull_operations(&server, OWNER, "reader", first.cursor, 10)?;
    apply_operations(&reader, OWNER, &rest.items, rest.cursor)?;
    for db in [&server, &reader] {
        assert!(note_ids(db, OWNER).is_empty());
        assert!(learnvault_core::list_flashcards(db, OWNER, "m1")?.is_empty());
    }
    Ok(())
}

/// Due, early and late reviews with every grade.
const HISTORY: [(&str, i64); 7] = [
    ("good", 1_000),
    ("good", 2_000),
    ("again", 3_000),
    ("easy", 10_000),
    ("hard", 5 * DAY),
    ("again", 6 * DAY),
    ("good", 8 * DAY),
];

#[test]
fn an_undo_gives_the_same_schedule_as_never_having_made_the_review() -> TestResult {
    for (skipped, (rating, at)) in HISTORY.iter().enumerate() {
        let expected = database();
        apply(&expected, OWNER, vec![("op-card", 100, card("c1", 100))]);
        for (index, (rating, at)) in HISTORY.iter().enumerate() {
            if index != skipped {
                apply(
                    &expected,
                    OWNER,
                    vec![("op", *at, review("c1", rating, *at))],
                );
            }
        }
        // The undo may arrive at any point, even before the review it undoes.
        for position in 0..=HISTORY.len() {
            let db = database();
            apply(&db, OWNER, vec![("op-card", 100, card("c1", 100))]);
            for index in 0..=HISTORY.len() {
                if index == position {
                    apply(
                        &db,
                        OWNER,
                        vec![("undo", 9 * DAY, undone("c1", rating, *at))],
                    );
                }
                if let Some((rating, at)) = HISTORY.get(index) {
                    apply(&db, OWNER, vec![("op", *at, review("c1", rating, *at))]);
                }
            }
            assert_eq!(
                schedule(&db, OWNER, "c1"),
                schedule(&expected, OWNER, "c1"),
                "review {skipped} undone at position {position}"
            );
            // Repeating the undo, or the review, changes nothing.
            let before = dump(&db);
            apply(
                &db,
                OWNER,
                vec![
                    ("undo-again", 10 * DAY, undone("c1", rating, *at)),
                    ("op", *at, review("c1", rating, *at)),
                ],
            );
            assert_eq!(dump(&db), before);
        }
    }
    Ok(())
}

#[test]
fn reviews_give_the_same_schedule_in_any_order_of_arrival() -> TestResult {
    let ordered = database();
    apply(&ordered, OWNER, vec![("op-card", 100, card("c1", 100))]);
    for (rating, at) in HISTORY {
        apply(&ordered, OWNER, vec![("op", at, review("c1", rating, at))]);
    }
    for start in 0..HISTORY.len() {
        let db = database();
        apply(&db, OWNER, vec![("op-card", 100, card("c1", 100))]);
        for index in 0..HISTORY.len() {
            let (rating, at) = HISTORY[(start + index * 3) % HISTORY.len()];
            apply(&db, OWNER, vec![("op", at, review("c1", rating, at))]);
        }
        assert_eq!(schedule(&db, OWNER, "c1"), schedule(&ordered, OWNER, "c1"));
    }
    Ok(())
}

#[test]
fn two_reviews_made_in_the_same_second_both_count() -> TestResult {
    let (desktop, replica) = (database(), database());
    let card =
        learnvault_core::queue_flashcard_create(&desktop, OWNER, "desktop", "m1", "Q", "A", None)?;
    queue_review(
        &desktop,
        OWNER,
        "desktop",
        &card.card_id,
        ReviewRating::Again,
    )?;
    let twice = queue_review(
        &desktop,
        OWNER,
        "desktop",
        &card.card_id,
        ReviewRating::Again,
    )?;
    assert_eq!(twice.lapses, 2);
    // Undone and graded the same way again: the new review is not the undone one.
    undo_flashcard_review(&desktop, OWNER, &card.card_id)?;
    queue_review(
        &desktop,
        OWNER,
        "desktop",
        &card.card_id,
        ReviewRating::Again,
    )?;
    let log = list_flashcard_reviews(&desktop, OWNER, &card.card_id, 10)?;
    assert_eq!(log.len(), 2);
    assert_ne!(log[0].reviewed_at, log[1].reviewed_at);

    // Every review has an identity of its own on the wire, so none is taken for a repetition.
    let operations: Vec<_> = pending_operations(&desktop, OWNER, 10)?
        .into_iter()
        .map(|operation| (operation.op_id, operation.client_at, operation.payload))
        .collect();
    let mut instants: Vec<i64> = Vec::new();
    for (op_id, client_at, payload) in operations {
        if let SyncPayload::FlashcardReview { reviewed_at, .. } = &payload {
            instants.push(*reviewed_at);
        }
        apply_operations(
            &replica,
            OWNER,
            &[SyncOperation {
                seq: 1,
                op_id,
                device_id: "desktop".into(),
                client_at,
                payload,
            }],
            1,
        )?;
    }
    let distinct: std::collections::HashSet<_> = instants.iter().collect();
    assert_eq!((instants.len(), distinct.len()), (3, 3));
    Ok(())
}

#[test]
fn the_same_review_from_two_operations_counts_once() -> TestResult {
    let db = database();
    apply(
        &db,
        OWNER,
        vec![
            ("op-1", 100, card("c1", 100)),
            ("op-2", 1_000, review("c1", "again", 1_000)),
            ("op-3", 1_000, review("c1", "again", 1_000)),
            // Another grade in the same second is another review.
            ("op-4", 1_000, review("c1", "good", 1_000)),
        ],
    );
    let ((_, _, lapses), log) = schedule(&db, OWNER, "c1");
    assert_eq!((lapses, log.len()), (1, 2));
    Ok(())
}

#[test]
fn undoing_a_review_made_before_a_reset_keeps_the_reset() -> TestResult {
    let db = database();
    apply(
        &db,
        OWNER,
        vec![
            ("op-1", 100, card("c1", 100)),
            ("op-2", 1_000, review("c1", "again", 1_000)),
        ],
    );
    let reset = reset_flashcard(&db, OWNER, "c1")?;
    apply(
        &db,
        OWNER,
        vec![("op-3", 2_000, undone("c1", "again", 1_000))],
    );
    assert_eq!(
        schedule(&db, OWNER, "c1"),
        ((0, reset.next_due, 0), Vec::new())
    );
    Ok(())
}

#[test]
fn a_review_logged_before_the_undo_state_was_saved_can_be_undone() -> TestResult {
    let operations = || {
        vec![
            ("op-1", 100, card("c1", 100)),
            ("op-2", 1_000, review("c1", "again", 1_000)),
            ("op-3", 2_000, review("c1", "again", 2_000)),
            ("op-4", 9_000, review("c1", "good", 9_000)),
        ]
    };
    let (complete, legacy) = (database(), database());
    for db in [&complete, &legacy] {
        apply(db, OWNER, operations());
    }
    legacy.connection().execute(
        "UPDATE flashcard_review SET previous_next_due = NULL, previous_lapses = NULL",
        [],
    )?;
    for db in [&complete, &legacy] {
        apply(
            db,
            OWNER,
            vec![("op-5", 9_500, undone("c1", "again", 2_000))],
        );
    }
    assert_eq!(
        learnvault_core::list_flashcards(&legacy, OWNER, "m1")?,
        learnvault_core::list_flashcards(&complete, OWNER, "m1")?
    );
    Ok(())
}

#[test]
fn accounts_never_affect_each_other() -> TestResult {
    let db = database();
    // The same review and note version ids on both accounts, each with its own card.
    apply(
        &db,
        OWNER,
        vec![
            ("op-1", 100, card("c1", 100)),
            ("op-2", 1_000, review("c1", "good", 1_000)),
            ("op-3", 100, note("n1", "first", 100)),
            ("op-4", 200, note("n1", "second", 200)),
        ],
    );
    let before = schedule(&db, OWNER, "c1");
    apply(
        &db,
        OTHER,
        vec![
            ("op-5", 2_000, review("c1", "again", 2_000)),
            ("op-6", 2_000, undone("c1", "good", 1_000)),
            (
                "op-7",
                2_000,
                json!({"kind": "note_deleted", "note_id": "n1~op-3"}),
            ),
            (
                "op-8",
                2_000,
                json!({"kind": "flashcard_deleted", "card_id": "c1"}),
            ),
        ],
    );
    assert_eq!(schedule(&db, OWNER, "c1"), before);
    assert_eq!(note_ids(&db, OWNER), ["n1", "n1~op-3"]);

    // And the tombstones of one account do not block the other.
    apply(&db, OTHER, vec![("op-9", 100, card("c2", 100))]);
    apply(
        &db,
        OWNER,
        vec![("op-10", 3_000, undone("c2", "good", 1_000))],
    );
    apply(
        &db,
        OTHER,
        vec![("op-11", 1_000, review("c2", "good", 1_000))],
    );
    assert_eq!(schedule(&db, OTHER, "c2").1.len(), 1);
    Ok(())
}

#[test]
fn a_pushed_undo_is_validated_and_no_existing_path_writes_one() -> TestResult {
    let server = database();
    let input = |op_id: &str, value: Value| SyncOperationInput {
        op_id: op_id.into(),
        client_at: 2_000,
        payload: payload(value),
    };
    let outcome = push_operations(
        &server,
        OWNER,
        "desktop",
        &[
            input("op-1", card("c1", 100)),
            input("op-2", review("c1", "easy", 1_000)),
            input("op-3", undone("c1", "easy", 1_000)),
            input("op-4", undone("c1", "unknown", 1_000)),
            input("op-5", undone(" ", "good", 1_000)),
            input("op-6", undone("c1", "good", -1)),
        ],
    )?;
    assert_eq!((outcome.applied, outcome.rejected), (3, 3));
    assert!(schedule(&server, OWNER, "c1").1.is_empty());

    // An older peer refuses a whole batch that holds an unknown kind, so an undo stays local.
    let browser = database();
    pull_operations(&browser, OWNER, "desktop", 0, 10)?;
    let card = create_flashcard(&browser, OWNER, "m1", "Q", "A", None)?;
    queue_review(&browser, OWNER, "server", &card.card_id, ReviewRating::Good)?;
    undo_flashcard_review(&browser, OWNER, &card.card_id)?;
    assert_eq!(pending_count(&browser, OWNER)?, 1);
    let pulled = pull_operations(&browser, OWNER, "desktop", 0, 10)?;
    assert!(!serde_json::to_string(&pulled)?.contains("flashcard_review_undone"));
    Ok(())
}
