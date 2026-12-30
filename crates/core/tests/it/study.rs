//! Tests of the persistence and update of study progress.
//!
//! The core receives `owner_id` and `media_id` — opaque identifiers — and keeps the resume
//! position and the lesson's completion. The `owner_id` is the isolation boundary: one owner's data
//! is never visible to another. No case touches the file system.

use learnvault_core::paths::relative_path_key;
use learnvault_core::{
    Database, Error, KeyMode, MAX_RECENT_STUDY, StudyCursor, create_study_note, delete_study_note,
    list_all_study_notes, list_study_notes, recent_study, record_position, reward_summary,
    set_completed, set_completed_elsewhere, study_page, study_progress, study_summary_on,
    update_study_note,
};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const LIB: &str = "bib-1";
const OWNER: &str = "aluno-1";
const OTHER: &str = "aluno-2";

/// Known instant written straight to the database. Any real write uses the system
/// clock, which is orders of magnitude larger, so the comparison does not depend on waiting.
const SEEDED_AT: i64 = 1_000;

fn key(path: &str) -> String {
    relative_path_key(path, KeyMode::for_host()).expect("caminho de teste válido")
}

fn library_db() -> Result<Database, Box<dyn std::error::Error>> {
    let db = Database::open_in_memory()?;
    db.connection().execute(
        "INSERT INTO library (library_id, available) VALUES (?1, 1)",
        [LIB],
    )?;
    Ok(db)
}

fn insert_media(db: &Database, media_id: &str, availability: &str) -> rusqlite::Result<usize> {
    let path = format!("curso/{media_id}.mp4");
    db.connection().execute(
        "INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        rusqlite::params![media_id, LIB, path, key(&path), 1024, 1_760_000_000, availability],
    )
}

/// Writes a study state with a controlled `updated_at`, without going through the API.
fn seed(
    db: &Database,
    owner_id: &str,
    media_id: &str,
    position_seconds: i64,
    completed: bool,
    updated_at: i64,
) -> rusqlite::Result<usize> {
    db.connection().execute(
        "INSERT INTO study_state (owner_id, media_id, position_seconds, completed, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![
            owner_id,
            media_id,
            position_seconds,
            i64::from(completed),
            updated_at
        ],
    )
}

/// Marks an active day straight in `study_day`, without depending on the system clock.
fn seed_day(db: &Database, owner_id: &str, day: &str) -> rusqlite::Result<usize> {
    db.connection().execute(
        "INSERT INTO study_day (owner_id, day, last_at) VALUES (?1, ?2, ?3)",
        rusqlite::params![owner_id, day, SEEDED_AT],
    )
}

/// Reads `(position_seconds, completed, updated_at)` straight from the database.
fn row(db: &Database, owner_id: &str, media_id: &str) -> Option<(i64, i64, i64)> {
    db.connection()
        .query_row(
            "SELECT position_seconds, completed, updated_at FROM study_state
             WHERE owner_id = ?1 AND media_id = ?2",
            rusqlite::params![owner_id, media_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .ok()
}

fn recent_ids(db: &Database, owner_id: &str, limit: usize) -> Vec<String> {
    recent_study(db, owner_id, limit)
        .expect("consulta de recentes")
        .into_iter()
        .map(|state| state.media_id)
        .collect()
}

fn count(db: &Database, table: &str) -> i64 {
    db.connection()
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .expect("contagem")
}

/// Content of the media rows, to prove that progress does not change any column.
fn media_snapshot(db: &Database) -> Vec<(String, String, String, i64, i64, String)> {
    let conn = db.connection();
    let mut statement = conn
        .prepare(
            "SELECT media_id, library_id, relative_path, size, mtime, availability
             FROM media ORDER BY media_id",
        )
        .expect("preparo da consulta");
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
            ))
        })
        .expect("consulta de mídia");

    rows.map(|row| row.expect("linha de mídia")).collect()
}

#[test]
fn progress_of_an_unknown_pair_is_absent_and_is_not_an_error() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;

    assert!(study_progress(&db, OWNER, "m1")?.is_none());
    Ok(())
}

#[test]
fn recording_a_position_creates_the_row_with_default_completion() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;

    let state = record_position(&db, OWNER, "m1", 42)?;

    assert_eq!(state.position_seconds, 42);
    assert!(!state.completed, "uma posição nova não conclui a aula");
    assert!(state.updated_at > SEEDED_AT, "o estado real usa o relógio");
    assert_eq!(row(&db, OWNER, "m1"), Some((42, 0, state.updated_at)));
    Ok(())
}

#[test]
fn recording_a_position_preserves_completion() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    set_completed(&db, OWNER, "m1", true)?;

    let state = record_position(&db, OWNER, "m1", 90)?;

    assert!(
        state.completed,
        "concluir e depois avançar não desfaz a conclusão"
    );
    assert_eq!(state.position_seconds, 90);
    assert_eq!(row(&db, OWNER, "m1").map(|r| r.1), Some(1));
    Ok(())
}

#[test]
fn marking_completed_preserves_the_position() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    record_position(&db, OWNER, "m1", 42)?;

    let state = set_completed(&db, OWNER, "m1", true)?;

    assert_eq!(
        state.position_seconds, 42,
        "marcar a conclusão não pode mover o ponto de retomada"
    );
    assert!(state.completed);
    assert_eq!(row(&db, OWNER, "m1").map(|r| r.0), Some(42));
    Ok(())
}

#[test]
fn a_lesson_studied_elsewhere_is_completed_without_counting_as_study_done_now() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    insert_media(&db, "m2", "available")?;
    // Watched halfway today, so today already counts and must not count twice.
    record_position(&db, OWNER, "m2", 30)?;
    let before = reward_summary(&db, OWNER)?;
    let watched = row(&db, OWNER, "m2").unwrap();

    set_completed_elsewhere(&db, OWNER, "m1", true)?;
    set_completed_elsewhere(&db, OWNER, "m2", true)?;

    assert_eq!(row(&db, OWNER, "m1"), Some((0, 1, 0)));
    assert_eq!(row(&db, OWNER, "m2"), Some((30, 1, watched.2)));
    let after = reward_summary(&db, OWNER)?;
    assert_eq!(after.xp, before.xp);
    assert_eq!(after.missions, before.missions);
    assert_eq!(after.study.current_streak, before.study.current_streak);
    assert_eq!(after.study.longest_streak, before.study.longest_streak);
    assert_eq!(after.study.active_days_year, before.study.active_days_year);
    assert_eq!(after.completed_lessons, 2);

    set_completed_elsewhere(&db, OWNER, "m1", false)?;
    set_completed_elsewhere(&db, OWNER, "m2", false)?;
    assert_eq!(row(&db, OWNER, "m2"), Some(watched), "undo");
    assert_eq!(reward_summary(&db, OWNER)?, before);

    // Finishing it here later is rewarded as usual.
    set_completed(&db, OWNER, "m1", true)?;
    assert!(reward_summary(&db, OWNER)?.xp > before.xp);
    Ok(())
}

#[test]
fn repeating_the_same_position_does_not_touch_the_timestamp() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    seed(&db, OWNER, "m1", 42, true, SEEDED_AT)?;

    let state = record_position(&db, OWNER, "m1", 42)?;

    assert_eq!(
        state.updated_at, SEEDED_AT,
        "reenviar o mesmo valor não é uma alteração"
    );
    assert_eq!(state.position_seconds, 42);
    assert!(state.completed);
    assert_eq!(row(&db, OWNER, "m1"), Some((42, 1, SEEDED_AT)));
    Ok(())
}

#[test]
fn repeating_the_same_completion_does_not_touch_the_timestamp() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    seed(&db, OWNER, "m1", 7, true, SEEDED_AT)?;

    let state = set_completed(&db, OWNER, "m1", true)?;

    assert_eq!(
        state.updated_at, SEEDED_AT,
        "reenviar a mesma conclusão não é uma alteração"
    );
    assert_eq!(state.position_seconds, 7);
    assert_eq!(row(&db, OWNER, "m1"), Some((7, 1, SEEDED_AT)));
    Ok(())
}

#[test]
fn a_real_change_moves_the_timestamp() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    seed(&db, OWNER, "m1", 42, false, SEEDED_AT)?;

    let moved = record_position(&db, OWNER, "m1", 43)?;
    assert!(
        moved.updated_at > SEEDED_AT,
        "uma posição diferente é uma alteração real"
    );

    let completed = set_completed(&db, OWNER, "m1", true)?;
    assert!(
        completed.updated_at > SEEDED_AT,
        "uma conclusão diferente é uma alteração real"
    );

    let cleared = set_completed(&db, OWNER, "m1", false)?;
    assert!(
        cleared.updated_at > SEEDED_AT,
        "desmarcar também é alteração"
    );
    Ok(())
}

#[test]
fn repeating_operations_neither_reorder_nor_change_recent_study() -> TestResult {
    let db = library_db()?;
    for media in ["m1", "m2", "m3"] {
        insert_media(&db, media, "available")?;
    }
    seed(&db, OWNER, "m1", 10, false, 300)?;
    seed(&db, OWNER, "m2", 20, true, 200)?;
    seed(&db, OWNER, "m3", 30, false, 100)?;

    assert_eq!(recent_ids(&db, OWNER, 10), ["m1", "m2", "m3"]);

    record_position(&db, OWNER, "m1", 10)?;
    set_completed(&db, OWNER, "m2", true)?;

    assert_eq!(
        recent_ids(&db, OWNER, 10),
        ["m1", "m2", "m3"],
        "operações repetidas não podem reordenar os recentes"
    );
    assert_eq!(row(&db, OWNER, "m1"), Some((10, 0, 300)));
    assert_eq!(row(&db, OWNER, "m2"), Some((20, 1, 200)));
    assert_eq!(row(&db, OWNER, "m3"), Some((30, 0, 100)));
    Ok(())
}

#[test]
fn recent_study_is_ordered_from_the_most_recent_change() -> TestResult {
    let db = library_db()?;
    for media in ["m1", "m2", "m3"] {
        insert_media(&db, media, "available")?;
    }
    seed(&db, OWNER, "m1", 0, false, 100)?;
    seed(&db, OWNER, "m2", 0, false, 300)?;
    seed(&db, OWNER, "m3", 0, false, 200)?;

    assert_eq!(recent_ids(&db, OWNER, 10), ["m2", "m3", "m1"]);
    Ok(())
}

#[test]
fn recent_study_breaks_ties_by_media_id() -> TestResult {
    let db = library_db()?;
    for media in ["m1", "m2"] {
        insert_media(&db, media, "available")?;
    }
    seed(&db, OWNER, "m2", 0, false, 500)?;
    seed(&db, OWNER, "m1", 0, false, 500)?;

    assert_eq!(
        recent_ids(&db, OWNER, 10),
        ["m1", "m2"],
        "o empate precisa de uma ordem determinística"
    );
    Ok(())
}

#[test]
fn recent_study_respects_the_limit_and_an_empty_limit() -> TestResult {
    let db = library_db()?;
    for media in ["m1", "m2", "m3"] {
        insert_media(&db, media, "available")?;
    }
    seed(&db, OWNER, "m1", 0, false, 100)?;
    seed(&db, OWNER, "m2", 0, false, 200)?;
    seed(&db, OWNER, "m3", 0, false, 300)?;

    assert_eq!(recent_ids(&db, OWNER, 2), ["m3", "m2"]);
    assert!(recent_ids(&db, OWNER, 0).is_empty());
    Ok(())
}

#[test]
fn recent_study_never_exceeds_its_ceiling() -> TestResult {
    let db = library_db()?;
    let total = MAX_RECENT_STUDY + 5;
    for index in 0..total {
        let media = format!("m{index:04}");
        insert_media(&db, &media, "available")?;
        seed(&db, OWNER, &media, 0, false, index as i64)?;
    }

    let states = recent_study(&db, OWNER, usize::MAX)?;

    assert_eq!(
        states.len(),
        MAX_RECENT_STUDY,
        "o teto é fixo e não depende de configuração"
    );
    assert_eq!(states[0].media_id, format!("m{:04}", total - 1));
    assert_eq!(
        states.last().map(|state| state.media_id.as_str()),
        Some(format!("m{:04}", total - MAX_RECENT_STUDY).as_str()),
        "o teto corta os mais antigos, não os mais recentes"
    );
    assert!(
        !states.iter().any(|state| state.media_id == "m0000"),
        "o mais antigo fica fora do teto"
    );
    Ok(())
}

#[test]
fn study_progress_is_isolated_by_owner() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    record_position(&db, OWNER, "m1", 42)?;
    set_completed(&db, OWNER, "m1", true)?;

    assert!(study_progress(&db, OTHER, "m1")?.is_none());

    let other = record_position(&db, OTHER, "m1", 7)?;
    assert_eq!(other.position_seconds, 7);
    assert!(!other.completed);

    assert_eq!(
        row(&db, OWNER, "m1").map(|r| (r.0, r.1)),
        Some((42, 1)),
        "o progresso do primeiro dono não pode ser alterado pelo segundo"
    );
    assert_eq!(recent_ids(&db, OWNER, 10), ["m1"]);
    assert_eq!(recent_ids(&db, OTHER, 10), ["m1"]);
    assert_eq!(
        recent_study(&db, OTHER, 10)?[0].position_seconds,
        7,
        "cada dono vê o próprio progresso"
    );
    Ok(())
}

#[test]
fn progress_is_isolated_between_media() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    insert_media(&db, "m2", "available")?;

    record_position(&db, OWNER, "m1", 11)?;
    record_position(&db, OWNER, "m2", 22)?;
    set_completed(&db, OWNER, "m2", true)?;

    assert_eq!(
        study_progress(&db, OWNER, "m1")?.map(|s| s.position_seconds),
        Some(11)
    );
    assert_eq!(
        study_progress(&db, OWNER, "m2")?.map(|state| state.completed),
        Some(true)
    );
    Ok(())
}

#[test]
fn an_unknown_media_is_reported_and_nothing_is_written() -> TestResult {
    let db = library_db()?;

    for result in [
        record_position(&db, OWNER, "m-inexistente", 10).map(|_| ()),
        set_completed(&db, OWNER, "m-inexistente", true).map(|_| ()),
    ] {
        match result {
            Err(Error::MediaNotFound { media_id }) => assert_eq!(media_id, "m-inexistente"),
            other => panic!("esperava Error::MediaNotFound, obtive {other:?}"),
        }
    }

    assert_eq!(count(&db, "study_state"), 0);
    Ok(())
}

#[test]
fn progress_is_read_and_written_while_the_media_is_missing() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "missing")?;

    let recorded = record_position(&db, OWNER, "m1", 33)?;
    assert_eq!(recorded.position_seconds, 33);

    let completed = set_completed(&db, OWNER, "m1", true)?;
    assert!(completed.completed);
    assert_eq!(completed.position_seconds, 33);

    let read = study_progress(&db, OWNER, "m1")?.expect("a linha persiste");
    assert_eq!(read.position_seconds, 33);
    assert!(read.completed);
    Ok(())
}

#[test]
fn a_position_above_one_day_is_rejected() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    assert!(matches!(
        record_position(&db, OWNER, "m1", i64::MAX),
        Err(Error::InvalidStudyPosition { .. })
    ));
    assert!(matches!(
        record_position(&db, OWNER, "m1", 86_401),
        Err(Error::InvalidStudyPosition { .. })
    ));
    assert!(record_position(&db, OWNER, "m1", 86_400).is_ok());
    Ok(())
}

#[test]
fn a_negative_position_is_rejected_without_creating_a_row() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;

    match record_position(&db, OWNER, "m1", -1) {
        Err(Error::InvalidStudyPosition { position_seconds }) => assert_eq!(position_seconds, -1),
        other => panic!("esperava Error::InvalidStudyPosition, obtive {other:?}"),
    }

    assert_eq!(count(&db, "study_state"), 0);
    Ok(())
}

#[test]
fn an_empty_owner_is_rejected_everywhere() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;

    for owner in ["", "   ", "\t"] {
        for result in [
            record_position(&db, owner, "m1", 10).map(|_| ()),
            set_completed(&db, owner, "m1", true).map(|_| ()),
            study_progress(&db, owner, "m1").map(|_| ()),
            recent_study(&db, owner, 10).map(|_| ()),
        ] {
            match result {
                Err(Error::InvalidOwnerId) => {}
                other => panic!("esperava Error::InvalidOwnerId para {owner:?}, obtive {other:?}"),
            }
        }
    }

    assert_eq!(count(&db, "study_state"), 0);
    Ok(())
}

#[test]
fn a_failed_write_leaves_the_previous_state_intact() -> TestResult {
    let directory = tempfile::tempdir()?;
    let path = directory.path().join("learnvault.sqlite");
    let db = Database::open(&path)?;
    db.connection().execute(
        "INSERT INTO library (library_id, available) VALUES (?1, 1)",
        [LIB],
    )?;
    insert_media(&db, "m1", "available")?;
    seed(&db, OWNER, "m1", 10, false, SEEDED_AT)?;

    // Deterministic failure injection, created by another connection to the same file.
    {
        let injected = rusqlite::Connection::open(&path)?;
        injected.execute_batch(
            "CREATE TRIGGER falha_no_progresso BEFORE UPDATE ON study_state
             BEGIN SELECT RAISE(ABORT, 'falha injetada'); END;",
        )?;
    }

    let result = record_position(&db, OWNER, "m1", 99);

    match result {
        Err(Error::Database(_)) => {}
        other => panic!("esperava a falha injetada no banco, obtive {other:?}"),
    }
    assert_eq!(
        row(&db, OWNER, "m1"),
        Some((10, 0, SEEDED_AT)),
        "uma falha não pode deixar estado parcial"
    );
    Ok(())
}

#[test]
fn recording_progress_does_not_touch_other_tables() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    let media_before = media_snapshot(&db);
    let scan_before = count(&db, "scan");
    let library_before = count(&db, "library");

    record_position(&db, OWNER, "m1", 10)?;
    set_completed(&db, OWNER, "m1", true)?;

    assert_eq!(
        media_snapshot(&db),
        media_before,
        "o progresso não altera nenhuma coluna de mídia"
    );
    assert_eq!(count(&db, "scan"), scan_before);
    assert_eq!(count(&db, "library"), library_before);
    assert_eq!(count(&db, "study_state"), 1);
    Ok(())
}

#[test]
fn progress_of_an_unknown_media_is_reported_on_read() -> TestResult {
    let db = library_db()?;

    match study_progress(&db, OWNER, "m-inexistente") {
        Err(Error::MediaNotFound { media_id }) => assert_eq!(media_id, "m-inexistente"),
        other => panic!("esperava Error::MediaNotFound, obtive {other:?}"),
    }
    Ok(())
}

#[test]
fn a_real_change_promotes_the_media_in_recent_study() -> TestResult {
    let db = library_db()?;
    for media in ["m1", "m2"] {
        insert_media(&db, media, "available")?;
    }
    seed(&db, OWNER, "m1", 10, false, 100)?;
    seed(&db, OWNER, "m2", 20, false, 200)?;
    assert_eq!(recent_ids(&db, OWNER, 10), ["m2", "m1"]);

    record_position(&db, OWNER, "m1", 99)?;

    assert_eq!(
        recent_ids(&db, OWNER, 10),
        ["m1", "m2"],
        "uma mudança real torna a mídia a mais recente"
    );
    Ok(())
}

#[test]
fn a_write_from_another_owner_does_not_touch_the_row() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    insert_media(&db, "m2", "available")?;
    record_position(&db, OWNER, "m1", 42)?;
    set_completed(&db, OWNER, "m1", true)?;
    let before = row(&db, OWNER, "m1");

    record_position(&db, OTHER, "m1", 7)?;
    set_completed(&db, OTHER, "m1", true)?;
    record_position(&db, OTHER, "m2", 5)?;

    assert_eq!(
        row(&db, OWNER, "m1"),
        before,
        "nenhuma escrita de outro dono pode tocar a linha do primeiro"
    );
    assert_eq!(
        recent_ids(&db, OWNER, 10),
        ["m1"],
        "os recentes de um dono não incluem mídias do outro"
    );

    let mut other_ids = recent_ids(&db, OTHER, 10);
    other_ids.sort();
    assert_eq!(other_ids, ["m1", "m2"]);
    Ok(())
}

#[test]
fn the_first_write_of_a_neutral_value_still_creates_the_state() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    insert_media(&db, "m2", "available")?;

    let cleared = set_completed(&db, OWNER, "m1", false)?;
    assert!(!cleared.completed);
    assert_eq!(cleared.position_seconds, 0);
    assert!(
        cleared.updated_at > SEEDED_AT,
        "a primeira chamada é atividade do usuário"
    );

    let at_zero = record_position(&db, OWNER, "m2", 0)?;
    assert_eq!(at_zero.position_seconds, 0);
    assert_eq!(count(&db, "study_state"), 2);
    Ok(())
}

#[test]
fn set_completed_is_idempotent_when_already_false() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    seed(&db, OWNER, "m1", 5, false, SEEDED_AT)?;

    let state = set_completed(&db, OWNER, "m1", false)?;

    assert_eq!(state.updated_at, SEEDED_AT);
    assert_eq!(row(&db, OWNER, "m1"), Some((5, 0, SEEDED_AT)));
    Ok(())
}

#[test]
fn the_position_boundaries_are_accepted() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;

    assert_eq!(record_position(&db, OWNER, "m1", 0)?.position_seconds, 0);
    assert_eq!(
        record_position(&db, OWNER, "m1", 86_400)?.position_seconds,
        86_400
    );
    Ok(())
}

#[test]
fn validation_happens_before_any_write() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;

    match record_position(&db, "", "m1", -1) {
        Err(Error::InvalidOwnerId) => {}
        other => panic!("o dono é validado primeiro: {other:?}"),
    }
    match record_position(&db, OWNER, "m-inexistente", -1) {
        Err(Error::InvalidStudyPosition { .. }) => {}
        other => panic!("a posição é validada antes da mídia: {other:?}"),
    }

    assert_eq!(count(&db, "study_state"), 0);
    Ok(())
}

#[test]
fn recent_study_of_an_owner_without_progress_is_empty() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;

    assert!(recent_study(&db, OWNER, 10)?.is_empty());
    assert!(recent_study(&db, OWNER, 0)?.is_empty());
    Ok(())
}

#[test]
fn set_completed_is_atomic_under_failure() -> TestResult {
    let directory = tempfile::tempdir()?;
    let path = directory.path().join("learnvault.sqlite");
    let db = Database::open(&path)?;
    db.connection().execute(
        "INSERT INTO library (library_id, available) VALUES (?1, 1)",
        [LIB],
    )?;
    insert_media(&db, "m1", "available")?;
    seed(&db, OWNER, "m1", 10, false, SEEDED_AT)?;

    {
        let injected = rusqlite::Connection::open(&path)?;
        injected.execute_batch(
            "CREATE TRIGGER falha_na_conclusao BEFORE UPDATE ON study_state
             BEGIN SELECT RAISE(ABORT, 'falha injetada'); END;",
        )?;
    }

    match set_completed(&db, OWNER, "m1", true) {
        Err(Error::Database(_)) => {}
        other => panic!("esperava a falha injetada no banco, obtive {other:?}"),
    }
    assert_eq!(row(&db, OWNER, "m1"), Some((10, 0, SEEDED_AT)));
    Ok(())
}

#[test]
fn study_summary_counts_streak_and_current_week() -> TestResult {
    let db = library_db()?;
    for day in ["2026-10-19", "2026-10-20", "2026-10-21"] {
        seed_day(&db, OWNER, day)?;
    }

    let summary = study_summary_on(&db, OWNER, "2026-10-21")?;
    assert_eq!(summary.current_streak, 3);
    assert_eq!(summary.longest_streak, 3);
    assert_eq!(summary.today, "2026-10-21");
    assert!(summary.today_active);
    assert!(!summary.at_risk);
    assert_eq!(summary.week_active_days, 3);
    assert_eq!(summary.days.len(), 7);
    assert_eq!(summary.days[0].day, "2026-10-19");
    assert_eq!(summary.days[6].day, "2026-10-25");
    assert_eq!(summary.days.iter().filter(|day| day.active).count(), 3);
    Ok(())
}

#[test]
fn study_summary_lists_active_days_of_the_last_year_in_order() -> TestResult {
    let db = library_db()?;
    // 2025-10-21 is 376 days before 2026-11-01 and falls outside the window; 2025-11-10 is 356 days before and inside it.
    for day in ["2025-10-21", "2025-11-10", "2026-10-21", "2026-11-01"] {
        seed_day(&db, OWNER, day)?;
    }

    let summary = study_summary_on(&db, OWNER, "2026-11-01")?;
    assert_eq!(
        summary.active_days_year,
        vec!["2025-11-10", "2026-10-21", "2026-11-01"]
    );
    Ok(())
}

#[test]
fn study_summary_counts_all_completed_lessons_for_progress_rewards() -> TestResult {
    let db = library_db()?;
    for id in ["done-1", "done-2", "open"] {
        insert_media(&db, id, "available")?;
    }
    seed(&db, OWNER, "done-1", 10, true, SEEDED_AT)?;
    seed(&db, OWNER, "done-2", 10, true, SEEDED_AT + 1)?;
    seed(&db, OWNER, "open", 10, false, SEEDED_AT + 2)?;
    seed(&db, OTHER, "open", 10, true, SEEDED_AT + 3)?;

    let summary = study_summary_on(&db, OWNER, "2026-10-21")?;
    assert_eq!(summary.completed_lessons, 2);
    Ok(())
}

#[test]
fn study_summary_keeps_yesterday_streak_at_risk() -> TestResult {
    let db = library_db()?;
    seed_day(&db, OWNER, "2026-10-20")?;
    seed_day(&db, OWNER, "2026-10-21")?;

    let summary = study_summary_on(&db, OWNER, "2026-10-22")?;
    assert_eq!(summary.current_streak, 2);
    assert!(!summary.today_active);
    assert!(summary.at_risk);
    Ok(())
}

#[test]
fn study_summary_resets_after_a_gap_but_keeps_the_record() -> TestResult {
    let db = library_db()?;
    for day in [
        "2026-09-01",
        "2026-09-02",
        "2026-09-03",
        "2026-09-04",
        "2026-09-05",
    ] {
        seed_day(&db, OWNER, day)?;
    }

    let summary = study_summary_on(&db, OWNER, "2026-10-22")?;
    assert_eq!(summary.current_streak, 0);
    assert!(!summary.at_risk);
    assert_eq!(summary.longest_streak, 5);
    Ok(())
}

#[test]
fn study_summary_week_starts_on_monday() -> TestResult {
    let db = library_db()?;
    seed_day(&db, OWNER, "2026-10-18")?; // domingo anterior
    seed_day(&db, OWNER, "2026-10-19")?; // segunda da semana corrente

    let summary = study_summary_on(&db, OWNER, "2026-10-25")?;
    assert_eq!(summary.days[0].day, "2026-10-19");
    assert_eq!(summary.week_active_days, 1);
    Ok(())
}

#[test]
fn study_summary_rejects_invalid_day_and_isolates_owners() -> TestResult {
    let db = library_db()?;
    seed_day(&db, OWNER, "2026-10-21")?;
    seed_day(&db, OTHER, "2026-10-20")?;

    match study_summary_on(&db, OWNER, "2026-02-30") {
        Err(Error::InvalidStudyDay { day }) => assert_eq!(day, "2026-02-30"),
        other => panic!("esperava dia inválido, obtive {other:?}"),
    }

    assert_eq!(
        study_summary_on(&db, OWNER, "2026-10-21")?.week_active_days,
        1
    );
    let other = study_summary_on(&db, OTHER, "2026-10-21")?;
    assert_eq!(other.week_active_days, 1);
    assert_eq!(other.current_streak, 1);
    assert!(other.at_risk);
    Ok(())
}

#[test]
fn study_day_is_filled_by_study_state_trigger() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    seed(&db, OWNER, "m1", 10, false, 1_760_000_000)?;

    let rows: i64 = db.connection().query_row(
        "SELECT COUNT(*) FROM study_day WHERE owner_id = ?1",
        [OWNER],
        |row| row.get(0),
    )?;
    assert_eq!(rows, 1, "a inserção em study_state marca o dia local");
    Ok(())
}

#[test]
fn study_notes_crud_and_isolation() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    insert_media(&db, "m2", "available")?;

    // Creates notes out of time order to validate ordering
    let note2 = create_study_note(&db, OWNER, "m1", 120, "Segundo ponto importante")?;
    let note1 = create_study_note(&db, OWNER, "m1", 30, "Primeiro ponto da aula")?;

    // Note for another learner
    create_study_note(&db, OTHER, "m1", 45, "Nota do outro aluno")?;

    // Note on another media
    create_study_note(&db, OWNER, "m2", 10, "Nota de outra aula")?;

    let notes = list_study_notes(&db, OWNER, "m1")?;
    assert_eq!(
        notes.len(),
        2,
        "deve retornar apenas as notas do dono para a mídia"
    );
    assert_eq!(notes[0].note_id, note1.note_id);
    assert_eq!(notes[0].position_seconds, 30);
    assert_eq!(notes[0].content, "Primeiro ponto da aula");
    assert_eq!(notes[1].note_id, note2.note_id);
    assert_eq!(notes[1].position_seconds, 120);

    // Note update
    let updated = update_study_note(&db, OWNER, &note1.note_id, "Primeiro ponto revisado")?;
    assert_eq!(updated.content, "Primeiro ponto revisado");

    // Another owner cannot update the note
    assert!(matches!(
        update_study_note(&db, OTHER, &note1.note_id, "Tentativa indevida"),
        Err(Error::StudyNoteNotFound { .. })
    ));

    // Note deletion
    assert!(delete_study_note(&db, OWNER, &note2.note_id)?);
    let remaining = list_study_notes(&db, OWNER, "m1")?;
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].note_id, note1.note_id);

    // Another owner cannot delete the remaining note
    assert!(!delete_study_note(&db, OTHER, &note1.note_id)?);
    assert_eq!(list_study_notes(&db, OWNER, "m1")?.len(), 1);

    // Global listing of the owner's notes (m1 and m2) enriched with relative_path
    let all_notes = list_all_study_notes(&db, OWNER)?;
    assert_eq!(
        all_notes.len(),
        2,
        "deve retornar todas as notas do dono (m1 e m2)"
    );
    assert_eq!(all_notes[0].note_id, note1.note_id);
    assert_eq!(all_notes[0].relative_path, "curso/m1.mp4");
    assert_eq!(all_notes[1].content, "Nota de outra aula");
    assert_eq!(all_notes[1].relative_path, "curso/m2.mp4");

    // The other learner's global listing must contain only their note
    let other_notes = list_all_study_notes(&db, OTHER)?;
    assert_eq!(other_notes.len(), 1);
    assert_eq!(other_notes[0].content, "Nota do outro aluno");

    Ok(())
}

#[test]
fn study_notes_validation_rules() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;

    // Negative position
    assert!(matches!(
        create_study_note(&db, OWNER, "m1", -1, "Conteúdo"),
        Err(Error::InvalidStudyPosition { .. })
    ));

    // Empty content or only spaces
    assert!(matches!(
        create_study_note(&db, OWNER, "m1", 10, "   "),
        Err(Error::InvalidStudyNoteContent)
    ));

    // Invalid owner
    assert!(matches!(
        create_study_note(&db, "   ", "m1", 10, "Conteúdo"),
        Err(Error::InvalidOwnerId)
    ));

    // Nonexistent media
    assert!(matches!(
        create_study_note(&db, OWNER, "m-inexistente", 10, "Conteúdo"),
        Err(Error::MediaNotFound { .. })
    ));

    Ok(())
}

#[test]
fn study_favorites_courses_and_lessons_round_trip_and_isolate_owners() -> TestResult {
    let db = library_db()?;
    insert_media(&db, "m1", "available")?;
    insert_media(&db, "m2", "available")?;

    let initial = learnvault_core::list_favorites(&db, OWNER)?;
    assert!(initial.course_ids.is_empty());
    assert!(initial.media_ids.is_empty());

    assert!(learnvault_core::set_course_favorite(
        &db, OWNER, "course-1", true
    )?);
    assert!(learnvault_core::set_course_favorite(
        &db, OWNER, "course-1", true
    )?); // idempotente
    assert!(learnvault_core::set_lesson_favorite(
        &db, OWNER, "m1", true
    )?);
    assert!(learnvault_core::set_lesson_favorite(
        &db, OTHER, "m2", true
    )?);

    let owner_favs = learnvault_core::list_favorites(&db, OWNER)?;
    assert_eq!(owner_favs.course_ids, vec!["course-1"]);
    assert_eq!(owner_favs.media_ids, vec!["m1"]);

    let other_favs = learnvault_core::list_favorites(&db, OTHER)?;
    assert!(other_favs.course_ids.is_empty());
    assert_eq!(other_favs.media_ids, vec!["m2"]);

    assert!(!learnvault_core::set_course_favorite(
        &db, OWNER, "course-1", false
    )?);
    assert!(!learnvault_core::set_lesson_favorite(
        &db, OWNER, "m1", false
    )?);

    let after = learnvault_core::list_favorites(&db, OWNER)?;
    assert!(after.course_ids.is_empty());
    assert!(after.media_ids.is_empty());

    assert!(matches!(
        learnvault_core::set_course_favorite(&db, OWNER, "   ", true),
        Err(Error::InvalidFavoriteTarget)
    ));
    assert!(matches!(
        learnvault_core::set_lesson_favorite(&db, OWNER, "inexistente", true),
        Err(Error::MediaNotFound { .. })
    ));

    Ok(())
}

/// 101 lessons: the recents ceiling hides one, the paged state returns every one in the same order.
#[test]
fn study_page_walks_more_than_the_recent_ceiling_without_gaps() -> TestResult {
    let db = library_db()?;
    for n in 0..=MAX_RECENT_STUDY {
        let id = format!("m{n:03}");
        insert_media(&db, &id, "available")?;
        let at = SEEDED_AT + i64::try_from(n / 2)?; // pairs share an instant: the tie-break matters
        seed(&db, OWNER, &id, 5, n % 3 == 0, at)?;
    }
    seed_other_owner_row(&db)?;

    let all = recent_study(&db, OWNER, usize::MAX)?;
    assert_eq!(all.len(), MAX_RECENT_STUDY, "recents keep their ceiling");

    let mut seen = Vec::new();
    let mut after: Option<StudyCursor> = None;
    let mut pages = 0;
    loop {
        let page = study_page(&db, OWNER, None, after.as_ref(), 40)?;
        pages += 1;
        seen.extend(page.items.into_iter().map(|state| state.media_id));
        match page.next {
            Some(cursor) => after = Some(StudyCursor::parse(&cursor.encode()).expect("cursor")),
            None => break,
        }
    }
    assert_eq!(pages, 3);
    assert_eq!(seen.len(), MAX_RECENT_STUDY + 1);
    let mut unique = seen.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), seen.len(), "no duplicate across pages");
    let head: Vec<String> = all.into_iter().map(|state| state.media_id).collect();
    assert_eq!(seen[..MAX_RECENT_STUDY], head[..], "same order as recents");
    Ok(())
}

fn seed_other_owner_row(db: &Database) -> TestResult {
    seed(db, OTHER, "m000", 9, true, SEEDED_AT + 500)?;
    Ok(())
}

#[test]
fn study_page_applies_authorization_removal_and_keeps_missing_media() -> TestResult {
    let db = library_db()?;
    db.connection().execute(
        "INSERT INTO library (library_id, available) VALUES ('bib-2', 1)",
        [],
    )?;
    insert_media(&db, "ok", "available")?;
    insert_media(&db, "gone", "missing")?;
    insert_media(&db, "removed", "available")?;
    let other = format!("outra/{}.mp4", "x");
    db.connection().execute(
        "INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
         VALUES ('forbidden', 'bib-2', ?1, ?2, 1, 1, 'available')",
        rusqlite::params![other, key(&other)],
    )?;
    db.connection().execute(
        "INSERT INTO media_removal (library_id, media_id, removed_at) VALUES (?1, 'removed', 1)",
        [LIB],
    )?;
    for (i, id) in ["ok", "gone", "removed", "forbidden"].iter().enumerate() {
        seed(&db, OWNER, id, 1, false, SEEDED_AT + i64::try_from(i)?)?;
    }

    let ids = |allowed: Option<&[String]>| -> Result<Vec<String>, Box<dyn std::error::Error>> {
        Ok(study_page(&db, OWNER, allowed, None, 10)?
            .items
            .into_iter()
            .map(|state| state.media_id)
            .collect())
    };
    assert_eq!(ids(None)?, ["forbidden", "gone", "ok"]);
    assert_eq!(ids(Some(&[LIB.to_owned()]))?, ["gone", "ok"]);
    assert!(ids(Some(&[]))?.is_empty(), "an empty grant allows nothing");
    assert!(StudyCursor::parse("nope").is_none() && StudyCursor::parse("1.").is_none());
    Ok(())
}
