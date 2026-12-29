//! Tests of the personal study-card domain with spaced review (Flashcards).

use learnvault_core::paths::relative_path_key;
use learnvault_core::{
    Database, Error, KeyMode, MAX_FLASHCARD_REVIEWS, ReviewRating, count_due_flashcards,
    count_flashcard_reviews, create_flashcard, delete_flashcard, list_all_flashcards,
    list_flashcard_reviews, list_flashcards, review_flashcard, update_flashcard,
};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const LIB: &str = "bib-cards";
const OWNER: &str = "aluno-flash-1";
const OTHER: &str = "aluno-flash-2";
const MEDIA_A: &str = "midia-a";
const MEDIA_B: &str = "midia-b";

fn key(path: &str) -> String {
    relative_path_key(path, KeyMode::for_host()).expect("caminho de teste válido")
}

fn library_db() -> Result<Database, Box<dyn std::error::Error>> {
    let db = Database::open_in_memory()?;
    db.connection().execute(
        "INSERT INTO library (library_id, available) VALUES (?1, 1)",
        [LIB],
    )?;
    for media_id in [MEDIA_A, MEDIA_B] {
        let path = format!("curso/{media_id}.mp4");
        db.connection().execute(
            "INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'available')",
            rusqlite::params![media_id, LIB, path, key(&path), 1024, 1_760_000_000],
        )?;
    }
    Ok(db)
}

#[test]
fn flashcard_crud_and_isolation_flow() -> TestResult {
    let db = library_db()?;

    // 1. Create a valid card
    let card1 = create_flashcard(
        &db,
        OWNER,
        MEDIA_A,
        "O que é idempotência?",
        "Propriedade de uma operação que pode ser aplicada várias vezes sem mudar o resultado inicial.",
        None,
    )?;
    assert_eq!(card1.front, "O que é idempotência?");
    assert_eq!(card1.interval_days, 0, "novo cartão deve ter intervalo 0");
    assert!(
        card1.next_due <= card1.created_at + 2,
        "novo cartão vence imediatamente"
    );

    let card2 = create_flashcard(
        &db,
        OWNER,
        MEDIA_A,
        "O que é ACID?",
        "Atomicidade, Consistência, Isolamento e Durabilidade.",
        None,
    )?;

    // 2. List the OWNER's cards on MEDIA_A
    let cards = list_flashcards(&db, OWNER, MEDIA_A)?;
    assert_eq!(cards.len(), 2);
    assert_eq!(cards[0].card_id, card1.card_id);
    assert_eq!(cards[1].card_id, card2.card_id);

    // 3. Isolation by owner: OTHER does not see the OWNER's cards
    let other_cards = list_flashcards(&db, OTHER, MEDIA_A)?;
    assert!(
        other_cards.is_empty(),
        "outro dono não deve ver cartões alheios"
    );

    // 4. Isolation by media: on MEDIA_B the list is empty
    let b_cards = list_flashcards(&db, OWNER, MEDIA_B)?;
    assert!(
        b_cards.is_empty(),
        "mídia sem cartões deve devolver lista vazia"
    );

    // 5. Update a card (front and back)
    let updated = update_flashcard(
        &db,
        OWNER,
        &card1.card_id,
        "O que é idempotência na prática?",
        "Operação que pode rodar repetidamente produzindo o mesmo efeito.",
    )?;
    assert_eq!(updated.front, "O que é idempotência na prática?");
    assert_eq!(updated.interval_days, 0, "atualização preserva agendamento");
    assert_eq!(
        updated.next_due, card1.next_due,
        "atualização preserva next_due"
    );

    // OTHER cannot update the OWNER's card
    let unauthorized_update = update_flashcard(&db, OTHER, &card1.card_id, "Tentativa", "Falha");
    assert!(matches!(
        unauthorized_update,
        Err(Error::FlashcardNotFound { .. })
    ));

    // 6. Delete a card
    let deleted = delete_flashcard(&db, OWNER, &card1.card_id)?;
    assert!(deleted, "exclusão com sucesso deve retornar true");

    let remaining = list_flashcards(&db, OWNER, MEDIA_A)?;
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].card_id, card2.card_id);

    // Deletion by another owner affects nothing
    let other_deleted = delete_flashcard(&db, OTHER, &card2.card_id)?;
    assert!(
        !other_deleted,
        "outro dono não consegue excluir cartão alheio"
    );
    assert_eq!(list_flashcards(&db, OWNER, MEDIA_A)?.len(), 1);

    Ok(())
}

/// Reviews only schedule a card that is due, so tests make it due between reviews.
fn make_due(db: &Database, card_id: &str) -> rusqlite::Result<usize> {
    db.connection().execute(
        "UPDATE flashcard SET next_due = 0 WHERE card_id = ?1",
        [card_id],
    )
}

#[test]
fn flashcard_spaced_repetition_scheduling_rules() -> TestResult {
    let db = library_db()?;

    let card = create_flashcard(&db, OWNER, MEDIA_A, "Pergunta 1", "Resposta 1", None)?;
    assert_eq!(card.interval_days, 0);

    // 1. 'Good' review on a new card (interval_days == 0):
    // Must set an interval of 1 day (86400s)
    let rev1 = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Good)?;
    assert_eq!(rev1.interval_days, 1);
    assert!(rev1.next_due >= rev1.updated_at + 86400 - 2);

    // 2. Subsequent 'Good' review (interval_days == 1):
    // Must double the interval to 2 days
    make_due(&db, &card.card_id)?;
    let rev2 = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Good)?;
    assert_eq!(rev2.interval_days, 2);
    assert!(rev2.next_due >= rev2.updated_at + 2 * 86400 - 2);

    // 3. Subsequent 'Good' review (interval_days == 2):
    // Must double to 4 days
    make_due(&db, &card.card_id)?;
    let rev3 = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Good)?;
    assert_eq!(rev3.interval_days, 4);

    // 4. 'Again' review on a card with an interval:
    // Must reset the interval to 0 and be due in 10 minutes (600s)
    make_due(&db, &card.card_id)?;
    let rev_again = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Again)?;
    assert_eq!(rev_again.interval_days, 0, "Again zera o intervalo");
    assert!(rev_again.next_due >= rev_again.updated_at + 600 - 2);
    assert!(rev_again.next_due <= rev_again.updated_at + 600 + 5);

    // 5. A new 'Good' after 'Again' starts again at 1 day
    make_due(&db, &card.card_id)?;
    let rev_good_after_again = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Good)?;
    assert_eq!(rev_good_after_again.interval_days, 1);

    // 6. Test of the 365-day ceiling
    // Manually simulates a card with an interval of 200 days
    db.connection().execute(
        "UPDATE flashcard SET interval_days = 200 WHERE card_id = ?1",
        [&card.card_id],
    )?;
    make_due(&db, &card.card_id)?;
    let rev_capped = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Good)?;
    assert_eq!(
        rev_capped.interval_days, 365,
        "intervalo deve respeitar o teto de 365 dias"
    );

    // Good after 365 stays at 365
    make_due(&db, &card.card_id)?;
    let rev_capped_again = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Good)?;
    assert_eq!(rev_capped_again.interval_days, 365);

    // 7. Review isolation: OTHER cannot review
    let unauthorized_rev = review_flashcard(&db, OTHER, &card.card_id, ReviewRating::Good);
    assert!(matches!(
        unauthorized_rev,
        Err(Error::FlashcardNotFound { .. })
    ));

    Ok(())
}

#[test]
fn flashcard_validation_rejects_empty_whitespace_and_oversized() -> TestResult {
    let db = library_db()?;

    // Empty or only spaces
    assert!(matches!(
        create_flashcard(&db, OWNER, MEDIA_A, "", "Resposta", None),
        Err(Error::InvalidFlashcardContent)
    ));
    assert!(matches!(
        create_flashcard(&db, OWNER, MEDIA_A, "   \n\t  ", "Resposta", None),
        Err(Error::InvalidFlashcardContent)
    ));
    assert!(matches!(
        create_flashcard(&db, OWNER, MEDIA_A, "Pergunta", "", None),
        Err(Error::InvalidFlashcardContent)
    ));
    assert!(matches!(
        create_flashcard(&db, OWNER, MEDIA_A, "Pergunta", "   ", None),
        Err(Error::InvalidFlashcardContent)
    ));

    // Excede 4000 escalares Unicode
    let oversized = "a".repeat(4001);
    assert!(matches!(
        create_flashcard(&db, OWNER, MEDIA_A, &oversized, "Resposta", None),
        Err(Error::InvalidFlashcardContent)
    ));
    assert!(matches!(
        create_flashcard(&db, OWNER, MEDIA_A, "Pergunta", &oversized, None),
        Err(Error::InvalidFlashcardContent)
    ));

    // Exactly 4000 scalars is accepted
    let boundary_4000 = "a".repeat(4000);
    let card = create_flashcard(&db, OWNER, MEDIA_A, &boundary_4000, "Resposta", None)?;
    assert_eq!(card.front.len(), 4000);

    // Unknown media
    assert!(matches!(
        create_flashcard(
            &db,
            OWNER,
            "midia-inexistente",
            "Pergunta",
            "Resposta",
            None
        ),
        Err(Error::MediaNotFound { .. })
    ));

    // Negative position is refused
    assert!(matches!(
        create_flashcard(&db, OWNER, MEDIA_A, "Pergunta", "Resposta", Some(-1)),
        Err(Error::InvalidStudyPosition { .. })
    ));

    Ok(())
}

#[test]
fn flashcard_records_lesson_position_and_appends_review_log() -> TestResult {
    let db = library_db()?;

    let card = create_flashcard(
        &db,
        OWNER,
        MEDIA_A,
        "Em que instante o conceito aparece?",
        "Aos 2 minutos e 5 segundos.",
        Some(125),
    )?;
    assert_eq!(card.position_seconds, Some(125));
    assert_eq!(
        list_flashcards(&db, OWNER, MEDIA_A)?[0].position_seconds,
        Some(125),
        "a posição fica gravada e sobrevive à leitura"
    );

    // A new card is due immediately: it is the same predicate the review queue uses.
    let due_before = list_all_flashcards(&db, OWNER)?
        .into_iter()
        .filter(|card| card.next_due <= card.created_at)
        .count();
    assert_eq!(due_before, 1);

    let first = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Good)?;
    assert_eq!(
        first.position_seconds,
        Some(125),
        "revisar não perde o vínculo"
    );
    assert!(
        first.next_due > first.updated_at,
        "Good tira o cartão da fila até o próximo dia"
    );

    let second = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Again)?;
    assert!(
        second.next_due > second.updated_at,
        "Again devolve o cartão dez minutos depois"
    );

    let reviews = list_flashcard_reviews(&db, OWNER, &card.card_id, 10)?;
    assert_eq!(reviews.len(), 2);
    assert_eq!(
        reviews[0].rating,
        ReviewRating::Again,
        "a revisão mais nova vem primeiro"
    );
    assert_eq!(reviews[0].previous_interval_days, 1);
    assert_eq!(reviews[0].next_due, second.next_due);
    assert_eq!(reviews[1].rating, ReviewRating::Good);
    assert_eq!(reviews[1].previous_interval_days, 0);
    assert_eq!(reviews[1].next_due, first.next_due);
    assert_eq!(count_flashcard_reviews(&db, OWNER, &card.card_id)?, 2);
    assert_eq!(
        list_flashcard_reviews(&db, OWNER, &card.card_id, 1)?.len(),
        1,
        "o limite corta o histórico"
    );
    assert!(
        list_flashcard_reviews(&db, OWNER, &card.card_id, 0)?.is_empty(),
        "limite zero não consulta nada"
    );
    assert!(
        list_flashcard_reviews(&db, OTHER, &card.card_id, 10)?.is_empty(),
        "o histórico é isolado por dono"
    );
    assert_eq!(count_flashcard_reviews(&db, OTHER, &card.card_id)?, 0);

    Ok(())
}

#[test]
fn due_count_matches_the_review_queue() -> TestResult {
    let db = library_db()?;
    assert_eq!(count_due_flashcards(&db, OWNER)?, 0, "sem cartões");

    let never_reviewed = create_flashcard(&db, OWNER, MEDIA_A, "Frente", "Verso", None)?;
    assert_eq!(
        count_due_flashcards(&db, OWNER)?,
        1,
        "cartão nunca revisado vence agora"
    );

    let scheduled = create_flashcard(&db, OWNER, MEDIA_B, "Outra", "Verso", None)?;
    review_flashcard(&db, OWNER, &scheduled.card_id, ReviewRating::Good)?;
    assert_eq!(
        count_due_flashcards(&db, OWNER)?,
        1,
        "um next_due futuro sai da fila"
    );

    review_flashcard(&db, OWNER, &never_reviewed.card_id, ReviewRating::Again)?;
    assert_eq!(
        count_due_flashcards(&db, OWNER)?,
        0,
        "Again também agenda para o futuro"
    );

    let _ = create_flashcard(&db, OTHER, MEDIA_A, "De outro dono", "Verso", None)?;
    assert_eq!(
        count_due_flashcards(&db, OWNER)?,
        0,
        "o cartão de outro dono não entra na contagem"
    );
    assert_eq!(count_due_flashcards(&db, OTHER)?, 1);

    Ok(())
}

#[test]
fn review_list_caps_the_limit() -> TestResult {
    let db = library_db()?;
    let card = create_flashcard(&db, OWNER, MEDIA_A, "Frente", "Verso", None)?;
    for _ in 0..MAX_FLASHCARD_REVIEWS + 2 {
        review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Again)?;
    }

    let reviews = list_flashcard_reviews(&db, OWNER, &card.card_id, usize::MAX)?;
    assert_eq!(reviews.len(), MAX_FLASHCARD_REVIEWS);
    assert_eq!(
        count_flashcard_reviews(&db, OWNER, &card.card_id)?,
        MAX_FLASHCARD_REVIEWS as i64 + 2,
        "a contagem enxerga além do teto"
    );

    Ok(())
}

#[test]
fn hard_and_easy_ratings_scale_intervals_and_persist_history() -> TestResult {
    let db = library_db()?;
    let card = create_flashcard(&db, OWNER, MEDIA_A, "SRS", "Four grades", None)?;

    let after_hard_zero = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Hard)?;
    assert_eq!(after_hard_zero.interval_days, 0);
    assert!(after_hard_zero.next_due > after_hard_zero.updated_at);

    make_due(&db, &card.card_id)?;
    let after_easy_zero = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Easy)?;
    assert_eq!(after_easy_zero.interval_days, 4);

    make_due(&db, &card.card_id)?;
    let after_hard_four = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Hard)?;
    assert_eq!(after_hard_four.interval_days, 4);

    make_due(&db, &card.card_id)?;
    let after_easy_four = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Easy)?;
    assert_eq!(after_easy_four.interval_days, 12);

    let history = list_flashcard_reviews(&db, OWNER, &card.card_id, 10)?;
    assert_eq!(history.len(), 4);
    assert_eq!(history[0].rating, ReviewRating::Easy);
    assert_eq!(history[1].rating, ReviewRating::Hard);
    Ok(())
}

#[test]
fn removed_media_cards_leave_global_list_and_due_count_without_deletion() -> TestResult {
    let mut db = library_db()?;
    let card_a = create_flashcard(&db, OWNER, MEDIA_A, "Removed front", "Removed back", None)?;
    let card_b = create_flashcard(&db, OWNER, MEDIA_B, "Active front", "Active back", None)?;
    assert_eq!(count_due_flashcards(&db, OWNER)?, 2);
    assert_eq!(list_all_flashcards(&db, OWNER)?.len(), 2);

    learnvault_core::remove_media(&mut db, LIB, MEDIA_A, false)?;

    assert_eq!(count_due_flashcards(&db, OWNER)?, 1);
    let global = list_all_flashcards(&db, OWNER)?;
    assert_eq!(global.len(), 1);
    assert_eq!(global[0].card_id, card_b.card_id);

    // Physical flashcard rows are preserved per data-safety removal rules.
    assert_eq!(list_flashcards(&db, OWNER, MEDIA_A)?.len(), 1);
    assert_eq!(
        list_flashcards(&db, OWNER, MEDIA_A)?[0].card_id,
        card_a.card_id
    );
    Ok(())
}

#[test]
fn reviewing_a_card_that_is_not_due_does_not_compound_the_interval() -> TestResult {
    let db = library_db()?;
    let card = create_flashcard(&db, OWNER, MEDIA_A, "q", "a", None)?;
    let first = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Good)?;
    assert_eq!(first.interval_days, 1);
    for _ in 0..10 {
        let again = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Good)?;
        assert_eq!(again.interval_days, 1);
        assert_eq!(again.next_due, first.next_due);
    }
    let reset = review_flashcard(&db, OWNER, &card.card_id, ReviewRating::Again)?;
    assert_eq!(reset.interval_days, 0);
    assert_eq!(count_flashcard_reviews(&db, OWNER, &card.card_id)?, 12);
    Ok(())
}

#[test]
fn flashcard_position_above_a_day_is_rejected() -> TestResult {
    let db = library_db()?;
    let result = create_flashcard(&db, OWNER, MEDIA_A, "q", "a", Some(86_401));
    assert!(matches!(result, Err(Error::InvalidStudyPosition { .. })));
    Ok(())
}

#[test]
fn reviews_count_lapses_and_save_the_scheduler_state_needed_to_undo() -> TestResult {
    let db = library_db()?;
    let card = create_flashcard(&db, OWNER, MEDIA_A, "Q", "A", None)?;
    let card_id = card.card_id.as_str();
    let state = |sql: &str| -> rusqlite::Result<Vec<(i64, i64)>> {
        db.connection()
            .prepare(sql)?
            .query_map([card_id], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect()
    };

    review_flashcard(&db, OWNER, card_id, ReviewRating::Good)?;
    make_due(&db, card_id)?;
    review_flashcard(&db, OWNER, card_id, ReviewRating::Again)?;

    let (lapses, suspended): (i64, i64) = db.connection().query_row(
        "SELECT lapses, suspended FROM flashcard WHERE card_id = ?1",
        [card_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    assert_eq!((lapses, suspended), (1, 0), "only `again` is a lapse");
    // Each log row keeps the card's due date and lapses from before that review.
    let log = state(
        "SELECT previous_next_due, previous_lapses FROM flashcard_review
          WHERE card_id = ?1 ORDER BY review_id",
    )?;
    assert_eq!(log.len(), 2);
    assert_eq!(log[0], (card.next_due, 0));
    assert_eq!(log[1].1, 0);
    Ok(())
}
