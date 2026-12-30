//! Contracts of typed persistence for authentication and sessions.

use learnvault_core::{
    AuthSession, AuthUser, Database, Error, bootstrap_admin, can_user_access_course,
    create_session, create_session_for_verified_password, create_user, delete_session, delete_user,
    find_user_by_username, list_users, prune_expired_sessions, record_session_activity,
    session_user, set_user_course_access, touch_session, update_credentials,
    update_credentials_and_session, update_user_admin,
};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const USER_ID: &str = "usr-admin";
const USERNAME: &str = "admin";
const PASSWORD_HASH: &str = "$argon2id$v=19$m=65536,t=2,p=1$c2FsdA$hash";
const TOKEN_HASH: &str = "token-hash-sha256";

#[test]
fn existing_auth_tables_are_available_without_a_new_migration() -> TestResult {
    let db = Database::open_in_memory()?;

    assert_eq!(
        db.schema_version()?,
        learnvault_core::CURRENT_SCHEMA_VERSION
    );
    for table in ["user", "session"] {
        let exists: i64 = db.connection().query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [table],
            |row| row.get(0),
        )?;
        assert_eq!(
            exists, 1,
            "a tabela {table} deve continuar sendo reutilizada"
        );
    }
    Ok(())
}

#[test]
fn bootstrap_admin_is_idempotent_and_lookup_is_case_insensitive() -> TestResult {
    let mut db = Database::open_in_memory()?;

    assert!(bootstrap_admin(
        &mut db,
        USER_ID,
        USERNAME,
        PASSWORD_HASH,
        1_700_000_000,
    )?);
    assert!(!bootstrap_admin(
        &mut db,
        "usr-other",
        "ADMIN",
        "another-hash",
        1_700_000_001,
    )?);

    let user: AuthUser = find_user_by_username(&db, "ADMIN")?.expect("admin deve existir");
    assert_eq!(user.user_id, USER_ID);
    assert_eq!(user.username, USERNAME);
    assert_eq!(user.password_hash, PASSWORD_HASH);
    assert!(user.is_admin);
    assert!(user.must_change_credentials);
    Ok(())
}

#[test]
fn login_session_creation_requires_the_current_password_hash() -> TestResult {
    let mut db = Database::open_in_memory()?;
    bootstrap_admin(&mut db, USER_ID, USERNAME, PASSWORD_HASH, 1_000)?;
    assert!(create_session_for_verified_password(
        &db,
        TOKEN_HASH,
        USER_ID,
        PASSWORD_HASH,
        2_000,
        1_000,
        None,
    )?);

    update_credentials(&mut db, USER_ID, USERNAME, "new-hash")?;

    assert!(!create_session_for_verified_password(
        &db,
        "obsolete",
        USER_ID,
        PASSWORD_HASH,
        2_000,
        1_000,
        None,
    )?);
    assert!(session_user(&db, TOKEN_HASH, 1_100)?.is_none());
    assert!(session_user(&db, "obsolete", 1_100)?.is_none());
    assert!(create_session_for_verified_password(
        &db, "current", USER_ID, "new-hash", 2_000, 1_000, None,
    )?);
    Ok(())
}

#[test]
fn disabled_users_cannot_log_in_and_their_sessions_are_rejected() -> TestResult {
    let mut db = Database::open_in_memory()?;
    bootstrap_admin(&mut db, USER_ID, USERNAME, PASSWORD_HASH, 1_000)?;
    assert!(create_session_for_verified_password(
        &db,
        TOKEN_HASH,
        USER_ID,
        PASSWORD_HASH,
        2_000,
        1_000,
        Some("test-agent"),
    )?);
    assert!(session_user(&db, TOKEN_HASH, 1_100)?.is_some());

    db.connection()
        .execute("UPDATE user SET disabled = 1 WHERE user_id = ?1", [USER_ID])?;

    assert!(session_user(&db, TOKEN_HASH, 1_100)?.is_none());
    assert!(!create_session_for_verified_password(
        &db,
        "new-token",
        USER_ID,
        PASSWORD_HASH,
        2_000,
        1_000,
        None,
    )?);

    db.connection()
        .execute("UPDATE user SET disabled = 0 WHERE user_id = ?1", [USER_ID])?;
    assert!(session_user(&db, TOKEN_HASH, 1_100)?.is_some());
    let agent: Option<String> = db.connection().query_row(
        "SELECT user_agent FROM session WHERE token_hash = ?1",
        [TOKEN_HASH],
        |row| row.get(0),
    )?;
    assert_eq!(agent.as_deref(), Some("test-agent"));
    Ok(())
}

#[test]
fn last_seen_is_written_at_most_once_per_minute() -> TestResult {
    let mut db = Database::open_in_memory()?;
    bootstrap_admin(&mut db, USER_ID, USERNAME, PASSWORD_HASH, 1_000)?;
    create_session(&mut db, TOKEN_HASH, USER_ID, 100_000)?;
    let seen = |db: &Database| -> rusqlite::Result<(Option<i64>, Option<i64>)> {
        db.connection().query_row(
            "SELECT s.last_seen_at, u.last_seen_at FROM session s JOIN user u USING (user_id)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
    };

    assert!(record_session_activity(&db, TOKEN_HASH, 5_000)?);
    assert_eq!(seen(&db)?, (Some(5_000), Some(5_000)));
    assert!(!record_session_activity(&db, TOKEN_HASH, 5_059)?);
    assert_eq!(seen(&db)?, (Some(5_000), Some(5_000)));
    assert!(record_session_activity(&db, TOKEN_HASH, 5_060)?);
    assert_eq!(seen(&db)?, (Some(5_060), Some(5_060)));
    assert!(!record_session_activity(&db, "unknown", 9_999)?);
    Ok(())
}

#[test]
fn credential_changes_require_the_current_unexpired_session_and_password_hash() -> TestResult {
    let mut db = Database::open_in_memory()?;
    bootstrap_admin(&mut db, USER_ID, USERNAME, PASSWORD_HASH, 1_000)?;
    create_session(&mut db, TOKEN_HASH, USER_ID, 2_000)?;
    assert!(update_credentials_and_session(
        &mut db,
        (TOKEN_HASH, PASSWORD_HASH),
        USERNAME,
        "new-hash",
        "replacement",
        1_100,
        2_100,
    )?);

    for (token, hash, now) in [
        (TOKEN_HASH, "new-hash", 1_200),
        ("replacement", PASSWORD_HASH, 1_200),
        ("replacement", "new-hash", 2_100),
    ] {
        assert!(!update_credentials_and_session(
            &mut db,
            (token, hash),
            USERNAME,
            "unexpected-hash",
            "unexpected-session",
            now,
            3_000,
        )?);
    }
    assert!(session_user(&db, TOKEN_HASH, 1_200)?.is_none());
    assert!(session_user(&db, "unexpected-session", 1_200)?.is_none());
    assert_eq!(
        session_user(&db, "replacement", 1_200)?
            .expect("replacement session remains valid")
            .password_hash,
        "new-hash"
    );
    Ok(())
}

#[test]
fn changing_credentials_is_atomic_and_invalidates_previous_sessions() -> TestResult {
    let mut db = Database::open_in_memory()?;
    bootstrap_admin(&mut db, USER_ID, USERNAME, PASSWORD_HASH, 1_700_000_000)?;
    create_session(&mut db, TOKEN_HASH, USER_ID, 2_000)?;
    update_credentials(&mut db, USER_ID, "owner", "new-hash")?;
    let user = find_user_by_username(&db, "owner")?.unwrap();
    assert!(!user.must_change_credentials);
    assert!(session_user(&db, TOKEN_HASH, 1_999)?.is_none());
    Ok(())
}

#[test]
fn sessions_expire_and_store_only_the_token_hash() -> TestResult {
    let mut db = Database::open_in_memory()?;
    bootstrap_admin(&mut db, USER_ID, USERNAME, PASSWORD_HASH, 1_700_000_000)?;

    create_session(&mut db, TOKEN_HASH, USER_ID, 2_000)?;

    let active: AuthSession = session_user(&db, TOKEN_HASH, 1_999)?.expect("sessão ativa");
    assert_eq!(active.user_id, USER_ID);
    assert_eq!(active.username, USERNAME);
    assert!(active.is_admin);
    assert_eq!(active.expires_at, 2_000);
    assert!(session_user(&db, TOKEN_HASH, 2_000)?.is_none());

    let stored: String = db.connection().query_row(
        "SELECT token_hash FROM session WHERE user_id = ?1",
        [USER_ID],
        |row| row.get(0),
    )?;
    assert_eq!(stored, TOKEN_HASH);
    Ok(())
}

#[test]
fn touches_a_session_forward_and_prunes_only_expired_rows() -> TestResult {
    let mut db = Database::open_in_memory()?;
    bootstrap_admin(&mut db, USER_ID, USERNAME, PASSWORD_HASH, 1_700_000_000)?;
    create_session(&mut db, TOKEN_HASH, USER_ID, 2_000)?;
    create_session(&mut db, "expired-hash", USER_ID, 900)?;

    assert_eq!(touch_session(&db, TOKEN_HASH, 3_000)?, 1);
    assert_eq!(
        session_user(&db, TOKEN_HASH, 2_999)?.map(|s| s.expires_at),
        Some(3_000)
    );

    assert_eq!(prune_expired_sessions(&db, 1_000)?, 1);
    assert!(session_user(&db, "expired-hash", 1_000)?.is_none());
    assert!(session_user(&db, TOKEN_HASH, 1_000)?.is_some());
    assert_eq!(prune_expired_sessions(&db, 1_000)?, 0);
    Ok(())
}

#[test]
fn deleting_a_session_invalidates_it() -> TestResult {
    let mut db = Database::open_in_memory()?;
    bootstrap_admin(&mut db, USER_ID, USERNAME, PASSWORD_HASH, 1_700_000_000)?;
    create_session(&mut db, TOKEN_HASH, USER_ID, 2_000)?;

    delete_session(&mut db, TOKEN_HASH)?;

    assert!(session_user(&db, TOKEN_HASH, 1_999)?.is_none());
    Ok(())
}

#[test]
fn local_users_and_course_permissions_lifecycle() -> TestResult {
    let mut db = Database::open_in_memory()?;
    bootstrap_admin(&mut db, USER_ID, USERNAME, PASSWORD_HASH, 1_700_000_000)?;

    // Creates a student with initial unrestricted access (None)
    let alice = create_user(
        &mut db,
        "usr-alice",
        "alice",
        PASSWORD_HASH,
        1_700_000_100,
        None,
    )?;
    assert_eq!(alice.username, "alice");
    assert!(!alice.is_admin);
    assert_eq!(alice.allowed_course_ids, None);
    assert!(can_user_access_course(&db, "usr-alice", false, "course-a")?);
    assert!(can_user_access_course(&db, "usr-alice", false, "course-b")?);

    // Case-insensitive duplication is refused
    let dup = create_user(
        &mut db,
        "usr-alice-2",
        "ALICE",
        PASSWORD_HASH,
        1_700_000_101,
        None,
    );
    assert!(matches!(dup, Err(Error::UsernameTaken)));

    // Restricts Alice to only course-a
    let restricted = set_user_course_access(&mut db, "usr-alice", Some(&["course-a".to_owned()]))?;
    assert_eq!(restricted, Some(vec!["course-a".to_owned()]));
    assert!(can_user_access_course(&db, "usr-alice", false, "course-a")?);
    assert!(!can_user_access_course(
        &db,
        "usr-alice",
        false,
        "course-b"
    )?);

    // Restricts Alice to zero courses
    let zero_courses = set_user_course_access(&mut db, "usr-alice", Some(&[]))?;
    assert_eq!(zero_courses, Some(Vec::new()));
    assert!(!can_user_access_course(
        &db,
        "usr-alice",
        false,
        "course-a"
    )?);

    // Restores unrestricted access (None)
    let unrestricted = set_user_course_access(&mut db, "usr-alice", None)?;
    assert_eq!(unrestricted, None);
    assert!(can_user_access_course(&db, "usr-alice", false, "course-b")?);

    // Does not allow restricting or removing an administrator
    assert!(matches!(
        set_user_course_access(&mut db, USER_ID, Some(&[])),
        Err(Error::CannotModifyAdminUser)
    ));
    assert!(matches!(
        delete_user(&mut db, USER_ID),
        Err(Error::CannotModifyAdminUser)
    ));

    let users = list_users(&db)?;
    assert_eq!(users.len(), 2);

    assert!(delete_user(&mut db, "usr-alice")?);
    assert!(!delete_user(&mut db, "usr-alice")?);
    assert_eq!(list_users(&db)?.len(), 1);
    Ok(())
}

#[test]
fn feature_permissions_default_off_and_open_sessions_read_changes() -> TestResult {
    let mut db = Database::open_in_memory()?;
    bootstrap_admin(&mut db, USER_ID, USERNAME, PASSWORD_HASH, 1_700_000_000)?;
    create_user(
        &mut db,
        "usr-student",
        "student",
        PASSWORD_HASH,
        1_700_000_100,
        None,
    )?;
    create_session(&mut db, TOKEN_HASH, "usr-student", 2_000_000_000)?;
    let student = session_user(&db, TOKEN_HASH, 1_700_000_200)?.unwrap();
    assert!(!student.can_transcribe && !student.can_use_ai);
    let initial = list_users(&db)?
        .into_iter()
        .find(|user| user.user_id == "usr-student")
        .unwrap();
    assert!(!initial.can_transcribe && !initial.can_use_ai);

    let updated = update_user_admin(
        &mut db,
        USER_ID,
        "usr-student",
        None,
        None,
        Some(true),
        Some(true),
    )?;
    assert!(updated.can_transcribe && updated.can_use_ai);
    let refreshed = session_user(&db, TOKEN_HASH, 1_700_000_201)?.unwrap();
    assert!(refreshed.can_transcribe && refreshed.can_use_ai);

    create_session(&mut db, "admin-token", USER_ID, 2_000_000_000)?;
    let admin = session_user(&db, "admin-token", 1_700_000_201)?.unwrap();
    assert!(admin.can_transcribe && admin.can_use_ai);
    assert!(matches!(
        update_user_admin(&mut db, USER_ID, USER_ID, None, None, Some(false), None),
        Err(Error::CannotModifyAdminUser)
    ));
    Ok(())
}
