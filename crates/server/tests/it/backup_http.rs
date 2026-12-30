use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use learnvault_core::Database;
use learnvault_server::{
    AppState, BackupOptions, Command, Config, RestoreOptions, build_router, execute_backup,
    execute_restore, parse_command,
};
use tempfile::TempDir;
use tower::ServiceExt;

fn config(temp: &TempDir) -> Config {
    let mut config = Config::from_args([
        "learnvault-server",
        "--database",
        temp.path().join("learnvault.sqlite").to_str().unwrap(),
    ])
    .unwrap();
    config.admin_username = Some("admin".to_owned());
    config.admin_password = Some("uma senha local muito segura".to_owned());
    config.cookie_secure = false;
    config
}

async fn login(app: &axum::Router) -> String {
    let response = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"username":"admin","password":"uma senha local muito segura"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    response.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned()
}

#[tokio::test]
async fn backup_command_is_parsed_from_cli_args() {
    let cmd = parse_command([
        "learnvault-server",
        "backup",
        "--database",
        "custom/path.sqlite",
        "--output",
        "backups/my-backup.sqlite",
    ])
    .unwrap();

    assert_eq!(
        cmd,
        Command::Backup(BackupOptions {
            database_path: "custom/path.sqlite".into(),
            output_path: "backups/my-backup.sqlite".into(),
        })
    );
}

#[tokio::test]
async fn restore_command_is_parsed_from_cli_args() {
    let cmd = parse_command([
        "learnvault-server",
        "restore",
        "--backup",
        "backups/my-backup.sqlite",
        "--database",
        "custom/path.sqlite",
    ])
    .unwrap();

    assert_eq!(
        cmd,
        Command::Restore(RestoreOptions {
            backup_path: "backups/my-backup.sqlite".into(),
            database_path: "custom/path.sqlite".into(),
        })
    );
}

#[tokio::test]
async fn execute_backup_and_restore_via_cli_helpers() {
    let temp = TempDir::new().unwrap();
    let original_db = temp.path().join("original.sqlite");
    let backup_file = temp.path().join("backup.sqlite");
    let restored_db = temp.path().join("restored.sqlite");

    let db = Database::open(&original_db).unwrap();
    db.connection()
        .execute(
            "INSERT INTO library (library_id, available) VALUES ('lib-cli-test', 1)",
            [],
        )
        .unwrap();

    execute_backup(&BackupOptions {
        database_path: original_db.clone(),
        output_path: backup_file.clone(),
    })
    .unwrap();

    assert!(backup_file.is_file());

    execute_restore(&RestoreOptions {
        backup_path: backup_file,
        database_path: restored_db.clone(),
    })
    .unwrap();

    let r_db = Database::open(&restored_db).unwrap();
    let count: i64 = r_db
        .connection()
        .query_row(
            "SELECT COUNT(*) FROM library WHERE library_id = 'lib-cli-test'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn backup_endpoint_requires_admin_and_serves_valid_sqlite_stream() {
    let temp = TempDir::new().unwrap();
    let cfg = config(&temp);
    let state = AppState::initialize(cfg).await.unwrap();
    let app = build_router(state);

    // Without authentication -> 401
    let unauth = app
        .clone()
        .oneshot(
            Request::get("/api/admin/backup")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // With admin login -> 200 OK and a valid download
    let cookie = login(&app).await;
    let response = app
        .clone()
        .oneshot(
            Request::get("/api/admin/backup")
                .header("cookie", cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers().get("content-type").unwrap(),
        "application/x-sqlite3"
    );
    assert_eq!(
        response.headers().get("cache-control").unwrap(),
        "private, no-store"
    );
    let disposition = response
        .headers()
        .get("content-disposition")
        .unwrap()
        .to_str()
        .unwrap();
    assert!(disposition.starts_with("attachment; filename=\"learnvault-backup-"));

    let body = response.into_body().collect().await.unwrap().to_bytes();
    assert!(body.starts_with(b"SQLite format 3\0"));

    // The temporary file leaves the disk when the body finishes being consumed.
    let leftovers = std::fs::read_dir(temp.path())
        .unwrap()
        .filter_map(Result::ok)
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with(".learnvault-backup-")
        })
        .count();
    assert_eq!(leftovers, 0);
}

// ---- restore and encrypted backup over HTTP ----

const PASSPHRASE: &str = "uma frase secreta longa";

async fn app_with_marker(temp: &TempDir) -> (axum::Router, String) {
    let state = AppState::initialize(config(temp)).await.unwrap();
    let app = build_router(state);
    let cookie = login(&app).await;
    (app, cookie)
}

fn set_marker(temp: &TempDir, id: &str) {
    let db = Database::open(temp.path().join("learnvault.sqlite")).unwrap();
    db.connection()
        .execute(
            "INSERT INTO library (library_id, available) VALUES (?1, 1)",
            [id],
        )
        .unwrap();
}

fn has_marker(temp: &TempDir, id: &str) -> bool {
    let db = Database::open(temp.path().join("learnvault.sqlite")).unwrap();
    db.connection()
        .query_row(
            "SELECT COUNT(*) FROM library WHERE library_id = ?1",
            [id],
            |row| row.get::<_, i64>(0),
        )
        .unwrap()
        == 1
}

async fn body_bytes(response: axum::response::Response) -> Vec<u8> {
    response
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec()
}

async fn plain_backup(app: &axum::Router, cookie: &str) -> Vec<u8> {
    let response = app
        .clone()
        .oneshot(
            Request::get("/api/admin/backup")
                .header("cookie", cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    body_bytes(response).await
}

async fn encrypted_backup(app: &axum::Router, cookie: &str) -> Vec<u8> {
    let response = app
        .clone()
        .oneshot(
            Request::post("/api/admin/backup/encrypted")
                .header("cookie", cookie)
                .header("origin", "http://localhost")
                .body(Body::from(format!(r#"{{"passphrase":"{PASSPHRASE}"}}"#)))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        response.headers()["content-disposition"]
            .to_str()
            .unwrap()
            .ends_with(".lvbackup\"")
    );
    body_bytes(response).await
}

async fn restore(
    app: &axum::Router,
    cookie: &str,
    origin: &str,
    passphrase: Option<&str>,
    body: Vec<u8>,
) -> (StatusCode, serde_json::Value) {
    let mut request = Request::post("/api/admin/backup/restore")
        .header("cookie", cookie)
        .header("origin", origin);
    if let Some(passphrase) = passphrase {
        request = request.header("x-backup-passphrase", passphrase);
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::from(body)).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = body_bytes(response).await;
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}

async fn still_serving(app: &axum::Router, cookie: &str) {
    let response = app
        .clone()
        .oneshot(
            Request::get("/api/admin/backup")
                .header("cookie", cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn plain_restore_round_trip_replaces_data_and_signs_everyone_out() {
    let temp = TempDir::new().unwrap();
    let (app, cookie) = app_with_marker(&temp).await;
    set_marker(&temp, "lib-before");
    let backup = plain_backup(&app, &cookie).await;
    set_marker(&temp, "lib-after");

    let (status, json) = restore(&app, &cookie, "http://localhost", None, backup).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert_eq!(json["restored"], true);
    let safety = json["safety_copy"].as_str().unwrap();
    assert!(temp.path().join(safety).is_file());
    assert!(has_marker(&temp, "lib-before"));
    assert!(!has_marker(&temp, "lib-after"));
    // The safety copy still holds the pre-restore data.
    assert!(
        Database::open(temp.path().join(safety))
            .unwrap()
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM library WHERE library_id = 'lib-after'",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap()
            == 1
    );

    // Old session is gone; a fresh sign-in works and the server keeps serving.
    let stale = app
        .clone()
        .oneshot(
            Request::get("/api/admin/backup")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stale.status(), StatusCode::UNAUTHORIZED);
    let fresh = login(&app).await;
    still_serving(&app, &fresh).await;
}

#[tokio::test]
async fn a_good_backup_replaces_a_damaged_live_database() {
    let temp = TempDir::new().unwrap();
    let (app, cookie) = app_with_marker(&temp).await;
    set_marker(&temp, "lib-before");
    let backup = plain_backup(&app, &cookie).await;
    let live = temp.path().join("learnvault.sqlite");
    // Damages a table that the restore request itself never reads.
    let page: usize = {
        let db = Database::open(&live).unwrap();
        db.connection()
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .unwrap();
        db.connection()
            .query_row(
                "SELECT rootpage FROM sqlite_master WHERE name = 'media_bookmark'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap() as usize
    };
    let mut bytes = std::fs::read(&live).unwrap();
    bytes[(page - 1) * 4096..page * 4096].fill(0xAA);
    std::fs::write(&live, &bytes).unwrap();

    let (status, json) = restore(&app, &cookie, "http://localhost", None, backup).await;

    assert_eq!(status, StatusCode::OK, "{json}");
    let safety = std::fs::read(temp.path().join(json["safety_copy"].as_str().unwrap())).unwrap();
    assert_eq!(
        safety[(page - 1) * 4096..page * 4096],
        bytes[(page - 1) * 4096..page * 4096]
    );
    assert!(has_marker(&temp, "lib-before"));
    still_serving(&app, &login(&app).await).await;
}

#[tokio::test]
async fn encrypted_round_trip_and_rejections_leave_the_database_untouched() {
    let temp = TempDir::new().unwrap();
    let (app, cookie) = app_with_marker(&temp).await;
    set_marker(&temp, "lib-before");
    let sealed = encrypted_backup(&app, &cookie).await;
    assert!(sealed.starts_with(b"LVBACKUP1\n"));
    assert!(!sealed.windows(15).any(|w| w == b"SQLite format 3"));
    set_marker(&temp, "lib-after");

    // Wrong passphrase, missing passphrase and a tampered byte are all the same opaque error.
    let mut tampered = sealed.clone();
    let last = tampered.len() - 1;
    tampered[last] ^= 1;
    for (passphrase, body) in [
        (Some("frase errada, bem longa"), sealed.clone()),
        (None, sealed.clone()),
        (Some(PASSPHRASE), tampered),
    ] {
        let (status, json) = restore(&app, &cookie, "http://localhost", passphrase, body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(json["error"], "backup_decrypt_failed");
        assert!(has_marker(&temp, "lib-after"));
        still_serving(&app, &cookie).await;
    }

    let (status, json) = restore(&app, &cookie, "http://localhost", Some(PASSPHRASE), sealed).await;
    assert_eq!(status, StatusCode::OK, "{json}");
    assert!(has_marker(&temp, "lib-before"));
    assert!(!has_marker(&temp, "lib-after"));
    // No upload or plaintext temp file is left in the data directory.
    let leftovers = std::fs::read_dir(temp.path())
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().starts_with(".learnvault-"))
        .count();
    assert_eq!(leftovers, 0);
}

#[tokio::test]
async fn bad_backups_are_refused_without_touching_the_running_database() {
    let temp = TempDir::new().unwrap();
    let (app, cookie) = app_with_marker(&temp).await;
    set_marker(&temp, "lib-live");

    let newer = temp.path().join("newer.sqlite");
    {
        let db = Database::open(&newer).unwrap();
        db.connection()
            .execute_batch("PRAGMA user_version = 9999")
            .unwrap();
    }
    let cases = [
        (std::fs::read(&newer).unwrap(), "backup_schema_too_new"),
        (b"not a database at all".to_vec(), "backup_not_learnvault"),
    ];
    for (body, code) in cases {
        let (status, json) = restore(&app, &cookie, "http://localhost", None, body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{code}");
        assert_eq!(json["error"], code);
        assert!(has_marker(&temp, "lib-live"));
        still_serving(&app, &cookie).await;
    }
}

#[tokio::test]
async fn restore_and_encrypted_backup_require_admin_and_same_origin() {
    let temp = TempDir::new().unwrap();
    let (app, cookie) = app_with_marker(&temp).await;
    let backup = plain_backup(&app, &cookie).await;

    let (status, json) = restore(&app, &cookie, "http://evil.example", None, backup.clone()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(json["error"], "csrf_failed");
    let cross = app
        .clone()
        .oneshot(
            Request::post("/api/admin/backup/encrypted")
                .header("cookie", &cookie)
                .header("origin", "http://evil.example")
                .body(Body::from(format!(r#"{{"passphrase":"{PASSPHRASE}"}}"#)))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cross.status(), StatusCode::FORBIDDEN);

    let created = app
        .clone()
        .oneshot(
            Request::post("/api/admin/users")
                .header("cookie", &cookie)
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"username":"aluno","password":"outra senha bem segura"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(created.status().is_success(), "{}", created.status());
    let login_response = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"username":"aluno","password":"outra senha bem segura"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let student = login_response.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    let (status, _) = restore(&app, &student, "http://localhost", None, backup).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let short = app
        .clone()
        .oneshot(
            Request::post("/api/admin/backup/encrypted")
                .header("cookie", &cookie)
                .header("origin", "http://localhost")
                .body(Body::from(r#"{"passphrase":"curta"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(short.status(), StatusCode::BAD_REQUEST);
    still_serving(&app, &cookie).await;

    for (cookie, expected) in [(&student, StatusCode::FORBIDDEN), (&cookie, StatusCode::OK)] {
        let response = app
            .clone()
            .oneshot(
                Request::get("/api/admin/backup/automatic")
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), expected);
        if expected == StatusCode::OK {
            let json: serde_json::Value =
                serde_json::from_slice(&body_bytes(response).await).unwrap();
            assert_eq!(json["enabled"], true);
            assert_eq!(json["last_backup_at"], serde_json::Value::Null);
        }
    }
}

#[tokio::test]
async fn restore_preserves_json_413_backup_too_large_for_content_length_above_framing_limit() {
    let temp = TempDir::new().unwrap();
    let (app, cookie) = app_with_marker(&temp).await;
    let over_limit = (1024_u64 * 1024 * 1024) + 66 + 1;

    let response = app
        .clone()
        .oneshot(
            Request::post("/api/admin/backup/restore")
                .header("cookie", &cookie)
                .header("origin", "http://localhost")
                .header("content-length", over_limit.to_string())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(
        response.headers().get("cache-control").unwrap(),
        "private, no-store"
    );
    let bytes = body_bytes(response).await;
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["error"], "backup_too_large");
}

#[tokio::test]
async fn restore_rejects_zero_admin_database_with_422_and_preserves_live_state() {
    let temp = TempDir::new().unwrap();
    let (app, cookie) = app_with_marker(&temp).await;
    set_marker(&temp, "lib-live");

    let zero_admin_path = temp.path().join("desktop-zero-admin.sqlite");
    {
        let db = Database::open(&zero_admin_path).unwrap();
        db.connection()
            .execute(
                "INSERT INTO library (library_id, available) VALUES ('lib-desktop', 1)",
                [],
            )
            .unwrap();
    }
    let zero_admin_bytes = std::fs::read(&zero_admin_path).unwrap();

    let (status, json) = restore(&app, &cookie, "http://localhost", None, zero_admin_bytes).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{json}");
    assert_eq!(json["error"], "no_admin_user");
    assert!(has_marker(&temp, "lib-live"));
    assert!(!has_marker(&temp, "lib-desktop"));
    // Admin session stays intact because the rejected restore rolled back before swapping.
    still_serving(&app, &cookie).await;
}

#[tokio::test]
async fn restore_rejects_weak_default_admin_on_non_loopback_listener() {
    let temp = TempDir::new().unwrap();
    let mut cfg = config(&temp);
    cfg.listen_addr = "0.0.0.0:18090".parse().unwrap();
    let state = AppState::initialize(cfg).await.unwrap();
    let app = build_router(state);
    let cookie = login(&app).await;
    set_marker(&temp, "lib-live");

    let weak_admin_path = temp.path().join("weak-admin.sqlite");
    {
        let mut db = Database::open(&weak_admin_path).unwrap();
        let hash = learnvault_server::hash_password("uma senha temporaria").unwrap();
        learnvault_core::bootstrap_admin_with_change_required(
            &mut db,
            "usr-admin",
            "admin",
            &hash,
            100,
            true,
        )
        .unwrap();
    }
    let bytes = std::fs::read(&weak_admin_path).unwrap();
    let (status, json) = restore(&app, &cookie, "http://localhost", None, bytes).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{json}");
    assert_eq!(json["error"], "invalid_backup_database");
    assert!(has_marker(&temp, "lib-live"));
    still_serving(&app, &cookie).await;
}

#[tokio::test]
async fn initialize_sweeps_orphaned_backup_and_restore_temp_entries() {
    let temp = TempDir::new().unwrap();
    std::fs::write(temp.path().join(".learnvault-backup-old.sqlite"), b"stale").unwrap();
    std::fs::create_dir(temp.path().join(".learnvault-restore-dir")).unwrap();
    std::fs::write(
        temp.path().join(".learnvault-restore-dir/upload.tmp"),
        b"stale",
    )
    .unwrap();

    std::fs::create_dir(temp.path().join(".learnvault-staging-dir")).unwrap();

    let _state = AppState::initialize(config(&temp)).await.unwrap();
    assert!(!temp.path().join(".learnvault-backup-old.sqlite").exists());
    assert!(!temp.path().join(".learnvault-restore-dir").exists());
    assert!(!temp.path().join(".learnvault-staging-dir").exists());
}
