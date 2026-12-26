//! HTTP tests of the sync journal.
//!
//! The owner is always the session's user: the cases prove isolation by owner, the
//! idempotence of `op_id`, the monotonic cursor and the read that ignores the device
//! itself. No case touches the physical library.

use axum::{
    body::Body,
    http::{Request, StatusCode},
    response::Response,
};
use http_body_util::BodyExt;
use learnvault_core::{Database, KeyMode};
use learnvault_server::{AppState, Config, build_router, hash_password};
use serde_json::{Value, json};
use tempfile::TempDir;
use tower::ServiceExt;

const ADMIN: &str = "admin";
const ADMIN_PASSWORD: &str = "uma senha local muito segura";
const READER: &str = "reader";
const READER_PASSWORD: &str = "senha local longa para aluno";

fn config(temp: &TempDir) -> Config {
    let mut config = Config::from_args([
        "learnvault-server",
        "--database",
        temp.path().join("sync.sqlite").to_str().unwrap(),
        "--library-root",
        temp.path().to_str().unwrap(),
    ])
    .unwrap();
    config.admin_username = Some(ADMIN.to_owned());
    config.admin_password = Some(ADMIN_PASSWORD.to_owned());
    config.cookie_secure = false;
    config
}

fn seed(temp: &TempDir) {
    let db = Database::open(temp.path().join("sync.sqlite")).unwrap();
    db.connection()
        .execute_batch("INSERT INTO library (library_id, available) VALUES ('library-1', 1);")
        .unwrap();
    let path = "curso/m1.mp4";
    let key = learnvault_core::paths::relative_path_key(path, KeyMode::for_host()).unwrap();
    db.connection()
        .execute_batch(&format!(
            "INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
             VALUES ('m1', 'library-1', '{path}', '{key}', 1024, 1760000000, 'available');"
        ))
        .unwrap();
}

fn seed_user(temp: &TempDir, user_id: &str, username: &str, password: &str) {
    let hash = hash_password(password).unwrap();
    Database::open(temp.path().join("sync.sqlite"))
        .unwrap()
        .connection()
        .execute_batch(&format!(
            "INSERT INTO user (user_id, username, password_hash, is_admin, created_at, must_change_credentials)
             VALUES ('{user_id}', '{username}', '{hash}', 0, 1, 0);"
        ))
        .unwrap();
}

async fn login(app: &axum::Router, username: &str, password: &str) -> String {
    let response = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"username":"{username}","password":"{password}"}}"#
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK, "login de teste");
    response.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned()
}

fn push_request(cookie: &str, body: Value) -> Request<Body> {
    Request::post("/api/sync/push")
        .header("origin", "http://localhost")
        .header("cookie", cookie)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn pull_request(uri: &str, cookie: &str) -> Request<Body> {
    Request::get(uri)
        .header("cookie", cookie)
        .body(Body::empty())
        .unwrap()
}

async fn json_body(response: Response) -> Value {
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

fn progress(op_id: &str, position: i64, completed: bool) -> Value {
    json!({
        "op_id": op_id,
        "client_at": 100,
        "payload": { "kind": "progress", "media_id": "m1", "position_seconds": position, "completed": completed }
    })
}

#[tokio::test]
async fn push_and_pull_require_a_session() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());

    let push = app
        .clone()
        .oneshot(
            Request::post("/api/sync/push")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({ "device_id": "d1", "operations": [] }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(push.status(), StatusCode::UNAUTHORIZED);

    let pull = app
        .oneshot(pull_request("/api/sync/pull?device=d1", ""))
        .await
        .unwrap();
    assert_eq!(pull.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn push_requires_the_same_origin() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let response = app
        .oneshot(
            Request::post("/api/sync/push")
                .header("cookie", &cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({ "device_id": "d1", "operations": [progress("fb10961c-7a64-5fd8-8cc3-e2b62e6215d3", 5, false)] })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert_eq!(json_body(response).await["error"], "csrf_failed");
}

#[tokio::test]
async fn push_is_idempotent_and_pull_skips_the_same_device() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let body = json!({ "device_id": "device-a", "operations": [progress("fb10961c-7a64-5fd8-8cc3-e2b62e6215d3", 90, true)] });
    let first = app
        .clone()
        .oneshot(push_request(&cookie, body.clone()))
        .await
        .unwrap();
    assert_eq!(first.status(), StatusCode::OK);
    let outcome = json_body(first).await;
    assert_eq!(outcome["applied"], 1);
    assert_eq!(outcome["duplicated"], 0);
    assert!(outcome["cursor"].as_i64().unwrap() >= 1);

    let replay = app
        .clone()
        .oneshot(push_request(&cookie, body))
        .await
        .unwrap();
    let replay = json_body(replay).await;
    assert_eq!(replay["applied"], 0);
    assert_eq!(replay["duplicated"], 1);

    let own = app
        .clone()
        .oneshot(pull_request("/api/sync/pull?device=device-a", &cookie))
        .await
        .unwrap();
    assert_eq!(own.status(), StatusCode::OK);
    assert_eq!(json_body(own).await["items"].as_array().unwrap().len(), 0);

    let other = app
        .oneshot(pull_request(
            "/api/sync/pull?device=device-b&cursor=0&limit=10",
            &cookie,
        ))
        .await
        .unwrap();
    let pulled = json_body(other).await;
    let items = pulled["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["op_id"], "fb10961c-7a64-5fd8-8cc3-e2b62e6215d3");
    assert_eq!(items[0]["device_id"], "device-a");
    assert_eq!(items[0]["payload"]["kind"], "progress");
    assert_eq!(pulled["has_more"], false);
}

#[tokio::test]
async fn operations_are_isolated_per_session_user() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    seed_user(&temp, "usr-reader", READER, READER_PASSWORD);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let admin_cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let reader_cookie = login(&app, READER, READER_PASSWORD).await;

    let admin_push = app
        .clone()
        .oneshot(push_request(
            &admin_cookie,
            json!({ "device_id": "device-a", "operations": [progress("136cea27-37d5-5cb9-8e24-aee8836d5045", 10, false)] }),
        ))
        .await
        .unwrap();
    assert_eq!(admin_push.status(), StatusCode::OK);
    let reader_push = app
        .clone()
        .oneshot(push_request(
            &reader_cookie,
            json!({ "device_id": "device-b", "operations": [progress("1f6dbdc9-2b4b-5ee9-afca-aa64eab6c1d7", 20, false)] }),
        ))
        .await
        .unwrap();
    assert_eq!(reader_push.status(), StatusCode::OK);

    let reader_pull = app
        .clone()
        .oneshot(pull_request(
            "/api/sync/pull?device=device-c",
            &reader_cookie,
        ))
        .await
        .unwrap();
    let items = json_body(reader_pull).await;
    let op_ids: Vec<&str> = items["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["op_id"].as_str().unwrap())
        .collect();
    assert_eq!(op_ids, vec!["1f6dbdc9-2b4b-5ee9-afca-aa64eab6c1d7"]);

    let admin_pull = app
        .oneshot(pull_request(
            "/api/sync/pull?device=device-c",
            &admin_cookie,
        ))
        .await
        .unwrap();
    let items = json_body(admin_pull).await;
    let op_ids: Vec<&str> = items["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["op_id"].as_str().unwrap())
        .collect();
    assert_eq!(op_ids, vec!["136cea27-37d5-5cb9-8e24-aee8836d5045"]);
}

#[tokio::test]
async fn an_empty_device_is_refused_on_pull() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let response = app
        .oneshot(pull_request("/api/sync/pull?device=", &cookie))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(json_body(response).await["error"], "invalid_sync_operation");
}

#[tokio::test]
async fn an_operation_for_unknown_media_is_logged_without_a_progress_row() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let response = app
        .oneshot(push_request(
            &cookie,
            json!({
                "device_id": "device-a",
                "operations": [{
                    "op_id": "4427f04d-d81d-5583-a785-e21dec2793ae",
                    "client_at": 100,
                    "payload": { "kind": "progress", "media_id": "ghost", "position_seconds": 5, "completed": true }
                }]
            }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(json_body(response).await["applied"], 1);

    let db = Database::open(temp.path().join("sync.sqlite")).unwrap();
    let progress: i64 = db
        .connection()
        .query_row(
            "SELECT COUNT(*) FROM study_state WHERE media_id = 'ghost'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(progress, 0);
    let logged: i64 = db
        .connection()
        .query_row("SELECT COUNT(*) FROM sync_operation", [], |row| row.get(0))
        .unwrap();
    assert_eq!(logged, 1, "a operação continua no diário");
}

fn study_post(uri: &str, cookie: &str, body: Value) -> Request<Body> {
    Request::post(uri)
        .header("origin", "http://localhost")
        .header("cookie", cookie)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[tokio::test]
async fn a_browser_write_reaches_a_device_that_syncs_and_is_not_returned_to_the_writer() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    // Before any device exists, a browser write is plain: nothing is journaled.
    let plain = app
        .clone()
        .oneshot(study_post(
            "/api/study/position",
            &cookie,
            json!({ "media_id": "m1", "position_seconds": 11 }),
        ))
        .await
        .unwrap();
    assert_eq!(plain.status(), StatusCode::OK);

    // A desktop connects: it gets the state that existed (the 11 seconds) in its first pull.
    let first = json_body(
        app.clone()
            .oneshot(pull_request("/api/sync/pull?device=desktop", &cookie))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(first["items"].as_array().unwrap().len(), 1);
    assert_eq!(first["items"][0]["payload"]["position_seconds"], 11);
    let cursor = first["cursor"].as_i64().unwrap();

    // Now a browser write is journaled and delivered, and a note travels with its version.
    app.clone()
        .oneshot(study_post(
            "/api/study/position",
            &cookie,
            json!({ "media_id": "m1", "position_seconds": 95 }),
        ))
        .await
        .unwrap();
    let note = app
        .clone()
        .oneshot(study_post(
            "/api/study/notes",
            &cookie,
            json!({ "media_id": "m1", "position_seconds": 3, "content": "from the browser" }),
        ))
        .await
        .unwrap();
    assert_eq!(note.status(), StatusCode::CREATED);

    let next = json_body(
        app.clone()
            .oneshot(pull_request(
                &format!("/api/sync/pull?device=desktop&cursor={cursor}"),
                &cookie,
            ))
            .await
            .unwrap(),
    )
    .await;
    let kinds: Vec<&str> = next["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["payload"]["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds.len(), 2, "{next}");
    assert!(kinds.contains(&"progress") && kinds.contains(&"note"));
    assert!(
        next["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["device_id"] == "server")
    );

    // Delivered once.
    let again = json_body(
        app.clone()
            .oneshot(pull_request(
                &format!("/api/sync/pull?device=desktop&cursor={}", next["cursor"]),
                &cookie,
            ))
            .await
            .unwrap(),
    )
    .await;
    assert!(again["items"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn the_server_device_id_is_reserved_and_another_user_never_sees_the_journal() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    seed_user(&temp, "u2", READER, READER_PASSWORD);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let admin = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let reader = login(&app, READER, READER_PASSWORD).await;

    let reserved = app
        .clone()
        .oneshot(pull_request("/api/sync/pull?device=server", &admin))
        .await
        .unwrap();
    assert_eq!(reserved.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // The admin syncs a device and writes in a browser; the reader's pull stays empty.
    app.clone()
        .oneshot(pull_request("/api/sync/pull?device=desktop", &admin))
        .await
        .unwrap();
    app.clone()
        .oneshot(study_post(
            "/api/study/position",
            &admin,
            json!({ "media_id": "m1", "position_seconds": 50 }),
        ))
        .await
        .unwrap();
    let theirs = json_body(
        app.clone()
            .oneshot(pull_request("/api/sync/pull?device=reader-pc", &reader))
            .await
            .unwrap(),
    )
    .await;
    assert!(theirs["items"].as_array().unwrap().is_empty());
}

fn note(op_id: &str) -> Value {
    json!({
        "op_id": op_id,
        "client_at": 100,
        "payload": {
            "kind": "note", "note_id": format!("note-{op_id}"), "media_id": "m1",
            "position_seconds": 5, "content": "synthetic", "created_at": 100, "updated_at": 100
        }
    })
}

fn note_deleted(op_id: &str) -> Value {
    json!({
        "op_id": op_id,
        "client_at": 101,
        "payload": { "kind": "note_deleted", "note_id": "note-other" }
    })
}

async fn push_ops(app: &axum::Router, cookie: &str, device: &str, operations: Vec<Value>) {
    let response = app
        .clone()
        .oneshot(push_request(
            cookie,
            json!({ "device_id": device, "operations": operations }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
}

async fn pull_json(app: &axum::Router, cookie: &str, query: &str) -> Value {
    let response = app
        .clone()
        .oneshot(pull_request(&format!("/api/sync/pull?{query}"), cookie))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    json_body(response).await
}

fn op_ids(batch: &Value) -> Vec<&str> {
    batch["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["op_id"].as_str().unwrap())
        .collect()
}

fn set_course_access(temp: &TempDir, user_id: &str, course_id: Option<&str>) {
    let db = Database::open(temp.path().join("sync.sqlite")).unwrap();
    db.connection()
        .execute(
            "DELETE FROM user_course_access WHERE user_id = ?1",
            [user_id],
        )
        .unwrap();
    if let Some(course_id) = course_id {
        db.connection()
            .execute(
                "INSERT INTO user_course_access (user_id, course_id) VALUES (?1, ?2)",
                [user_id, course_id],
            )
            .unwrap();
    }
}

#[tokio::test]
async fn pull_applies_the_current_course_grant_and_restores_on_regrant() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    seed_user(&temp, "reader-id", READER, READER_PASSWORD);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, READER, READER_PASSWORD).await;

    push_ops(
        &app,
        &cookie,
        "device-a",
        vec![
            note("fd2be7f8-e95b-5c4a-8123-16e693011cbf"),
            note_deleted("30032a87-4aa4-58af-99aa-1e4900a23ea7"),
        ],
    )
    .await;
    let before = pull_json(&app, &cookie, "device=device-b&cursor=0").await;
    assert_eq!(
        op_ids(&before),
        [
            "fd2be7f8-e95b-5c4a-8123-16e693011cbf",
            "30032a87-4aa4-58af-99aa-1e4900a23ea7"
        ]
    );

    // The grant is revoked: the course-linked note is no longer served to another device.
    set_course_access(&temp, "reader-id", Some("library-2"));
    let after = pull_json(&app, &cookie, "device=device-c&cursor=0").await;
    assert_eq!(
        op_ids(&after),
        ["30032a87-4aa4-58af-99aa-1e4900a23ea7"],
        "{after}"
    );

    // Granting the course again makes the journal entry visible to a device that has not passed it.
    set_course_access(&temp, "reader-id", Some("library-1"));
    let again = pull_json(&app, &cookie, "device=device-d&cursor=0").await;
    assert_eq!(
        op_ids(&again),
        [
            "fd2be7f8-e95b-5c4a-8123-16e693011cbf",
            "30032a87-4aa4-58af-99aa-1e4900a23ea7"
        ]
    );
}

#[tokio::test]
async fn pull_advances_the_cursor_across_a_page_made_only_of_filtered_operations() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    seed_user(&temp, "reader-id", READER, READER_PASSWORD);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, READER, READER_PASSWORD).await;

    push_ops(
        &app,
        &cookie,
        "device-a",
        vec![
            note("00000000-0000-4000-8000-000000000001"),
            note("00000000-0000-4000-8000-000000000002"),
            note("00000000-0000-4000-8000-000000000003"),
        ],
    )
    .await;
    set_course_access(&temp, "reader-id", Some("library-2"));

    // Everything is filtered: the page is empty, the cursor moved past it and there is nothing more.
    let empty = pull_json(&app, &cookie, "device=device-b&cursor=0&limit=2").await;
    assert!(op_ids(&empty).is_empty(), "{empty}");
    let cursor = empty["cursor"].as_i64().unwrap();
    assert!(cursor >= 3, "{empty}");
    assert_eq!(empty["has_more"], false);
    let next = pull_json(&app, &cookie, &format!("device=device-b&cursor={cursor}")).await;
    assert!(op_ids(&next).is_empty());
    assert_eq!(next["cursor"], cursor);

    // A visible operation behind a full page of filtered ones is still reached with a small limit.
    push_ops(
        &app,
        &cookie,
        "device-a",
        vec![note_deleted("394d9865-3b36-5f95-8fb5-08fa0ba93354")],
    )
    .await;
    let reached = pull_json(&app, &cookie, "device=device-e&cursor=0&limit=2").await;
    assert_eq!(
        op_ids(&reached),
        ["394d9865-3b36-5f95-8fb5-08fa0ba93354"],
        "{reached}"
    );
    assert_eq!(reached["has_more"], false);
}

#[tokio::test]
async fn pull_for_an_administrator_ignores_course_access_rows() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    push_ops(
        &app,
        &cookie,
        "device-a",
        vec![note("fd2be7f8-e95b-5c4a-8123-16e693011cbf")],
    )
    .await;
    let admin_id: String = Database::open(temp.path().join("sync.sqlite"))
        .unwrap()
        .connection()
        .query_row(
            "SELECT user_id FROM user WHERE username = ?1",
            [ADMIN],
            |r| r.get(0),
        )
        .unwrap();
    set_course_access(&temp, &admin_id, Some("library-2"));
    let pulled = pull_json(&app, &cookie, "device=device-b&cursor=0").await;
    assert_eq!(op_ids(&pulled), ["fd2be7f8-e95b-5c4a-8123-16e693011cbf"]);
}

#[tokio::test]
async fn push_enforces_current_course_grants_for_updates_reviews_and_deletions() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    seed_user(&temp, "reader-id", READER, READER_PASSWORD);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, READER, READER_PASSWORD).await;

    push_ops(
        &app,
        &cookie,
        "device-a",
        vec![
            note("00000000-0000-4000-8000-000000000009"),
            json!({
                "op_id": "456cb387-24d6-52aa-a3dc-d279e745dab5",
                "client_at": 100,
                "payload": {
                    "kind": "bookmark",
                    "bookmark_id": "bookmark-1",
                    "media_id": "m1",
                    "position_seconds": 15,
                    "label": "Intro",
                    "created_at": 100
                }
            }),
            json!({
                "op_id": "300125c2-f363-576e-85f6-ecf7af7a3616",
                "client_at": 100,
                "payload": {
                    "kind": "flashcard_created",
                    "card_id": "card-1",
                    "media_id": "m1",
                    "front": "Question",
                    "back": "Answer",
                    "created_at": 100
                }
            }),
        ],
    )
    .await;

    // Seed an authorized second library + media and a pre-existing untrimmed note row on m1.
    {
        let db = Database::open(temp.path().join("sync.sqlite")).unwrap();
        let m2_key =
            learnvault_core::paths::relative_path_key("curso2/m2.mp4", KeyMode::for_host())
                .unwrap();
        db.connection()
            .execute_batch(&format!(
                "INSERT INTO library (library_id, available) VALUES ('library-2', 1);
                 INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
                 VALUES ('m2', 'library-2', 'curso2/m2.mp4', '{m2_key}', 1024, 1760000000, 'available');
                 INSERT INTO study_note (note_id, owner_id, media_id, position_seconds, content, created_at, updated_at, sync_version)
                 VALUES (' note-legacy ', 'reader-id', 'm1', 12, 'secret legacy', 100, 100, '01-legacy');
                 INSERT INTO study_note (note_id, owner_id, media_id, position_seconds, content, created_at, updated_at, sync_version)
                 VALUES ('note-admin-secret', 'admin-other', 'm1', 5, 'admin only', 100, 100, '01-admin');"
            ))
            .unwrap();
    }

    // Revoke course library-1 access, keeping library-2 accessible.
    set_course_access(&temp, "reader-id", Some("library-2"));

    let blocked = [
        json!({
            "op_id": "509b166a-dc12-529d-8e52-af59f6d9e9e0",
            "client_at": 200,
            "payload": { "kind": "note_deleted", "note_id": "note-00000000-0000-4000-8000-000000000009" }
        }),
        json!({
            "op_id": "98406630-528b-5b5f-bac4-209c0d60f1e8",
            "client_at": 200,
            "payload": { "kind": "bookmark_deleted", "bookmark_id": "bookmark-1" }
        }),
        json!({
            "op_id": "a7370eb0-4d72-5bb9-b6a1-e32ec364bc79",
            "client_at": 200,
            "payload": {
                "kind": "flashcard_updated",
                "card_id": "card-1",
                "front": "Tampered",
                "back": "Tampered",
                "updated_at": 200
            }
        }),
        json!({
            "op_id": "de8575b5-0e24-5870-b43c-5665eefb7f9d",
            "client_at": 200,
            "payload": {
                "kind": "flashcard_review",
                "card_id": "card-1",
                "rating": "good",
                "reviewed_at": 200
            }
        }),
        json!({
            "op_id": "500a72ce-9e8a-5a3e-9199-c4ed8d06781b",
            "client_at": 200,
            "payload": { "kind": "flashcard_deleted", "card_id": "card-1" }
        }),
        json!({
            "op_id": "387bcd9c-7b0e-5276-9d0b-48ca28c5d92b",
            "client_at": 200,
            "payload": { "kind": "note_deleted", "note_id": " note-00000000-0000-4000-8000-000000000009 " }
        }),
        json!({
            "op_id": "a74ccb45-4a8f-5223-97e8-424018975486",
            "client_at": 200,
            "payload": { "kind": "bookmark_deleted", "bookmark_id": " bookmark-1 " }
        }),
        json!({
            "op_id": "2feb2ade-e8cd-5232-b270-2e6f29557274",
            "client_at": 200,
            "payload": {
                "kind": "flashcard_updated",
                "card_id": " card-1 ",
                "front": "Tampered",
                "back": "Tampered",
                "updated_at": 200
            }
        }),
        json!({
            "op_id": "3523170f-7bbc-5229-9916-57fec534e488",
            "client_at": 200,
            "payload": { "kind": "flashcard_deleted", "card_id": " card-1 " }
        }),
        json!({
            "op_id": "caf9d820-8bf0-5b79-9270-4ca73aa71df4",
            "client_at": 200,
            "payload": {
                "kind": "note",
                "note_id": " note-00000000-0000-4000-8000-000000000009 ",
                "media_id": "m2",
                "position_seconds": 9,
                "content": "rebound",
                "created_at": 200,
                "updated_at": 200
            }
        }),
        json!({
            "op_id": "f328c926-ce1e-56bb-a2d8-b8096ec590f5",
            "client_at": 200,
            "payload": {
                "kind": "flashcard_created",
                "card_id": " card-1 ",
                "media_id": "m2",
                "front": "Rebound",
                "back": "Rebound",
                "created_at": 200
            }
        }),
        json!({
            "op_id": "b842aa0d-c1c7-5825-a520-f03deac6c070",
            "client_at": 200,
            "payload": {
                "kind": "note",
                "note_id": " note-legacy ",
                "media_id": "m2",
                "position_seconds": 12,
                "content": "exfiltrate",
                "created_at": 200,
                "updated_at": 200
            }
        }),
    ];

    for op in blocked {
        let resp = app
            .clone()
            .oneshot(push_request(
                &cookie,
                json!({ "device_id": "device-a", "operations": [op] }),
            ))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND, "{op}");
        assert_eq!(json_body(resp).await["error"], "media_not_found");
    }

    // Unknown/offline-only IDs and another user's ID remain accepted (no oracle or mutation).
    push_ops(
        &app,
        &cookie,
        "device-a",
        vec![
            json!({
                "op_id": "e1727c75-084d-52ec-b562-d70871f80f19",
                "client_at": 201,
                "payload": { "kind": "bookmark_deleted", "bookmark_id": "bookmark-offline" }
            }),
            json!({
                "op_id": "c7ada498-7935-5d8f-a5e6-2413db94a69a",
                "client_at": 201,
                "payload": { "kind": "flashcard_deleted", "card_id": "card-offline" }
            }),
            json!({
                "op_id": "ad432ce6-673e-53cb-be8a-dea91db0dc57",
                "client_at": 201,
                "payload": { "kind": "note_deleted", "note_id": "note-admin-secret" }
            }),
        ],
    )
    .await;

    let db = Database::open(temp.path().join("sync.sqlite")).unwrap();
    let conn = db.connection();
    let note_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM study_note WHERE note_id = 'note-00000000-0000-4000-8000-000000000009'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let bookmark_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM media_bookmark WHERE bookmark_id = 'bookmark-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let card_front: String = conn
        .query_row(
            "SELECT front FROM flashcard WHERE card_id = 'card-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let review_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM flashcard_review WHERE card_id = 'card-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(note_count, 1);
    assert_eq!(bookmark_count, 1);
    assert_eq!(card_front, "Question");
    assert_eq!(review_count, 0);
}

#[tokio::test]
async fn push_rejects_operations_whose_op_id_is_not_a_uuid() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let body = json!({ "device_id": "dev-1", "operations": [progress("not-a-uuid", 5, false)] });
    let response = app
        .clone()
        .oneshot(push_request(&cookie, body))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let outcome = json_body(response).await;
    assert_eq!(
        (outcome["applied"].as_i64(), outcome["rejected"].as_i64()),
        (Some(0), Some(1))
    );
}

#[tokio::test]
async fn push_rejects_oversized_batch_even_when_malformed_ops_would_shrink_it() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let mut ops = Vec::with_capacity(learnvault_core::MAX_SYNC_BATCH + 1);
    for idx in 0..learnvault_core::MAX_SYNC_BATCH - 1 {
        ops.push(progress(
            &format!("00000000-0000-4000-8000-{idx:012}"),
            idx as i64,
            false,
        ));
    }
    ops.push(progress("not-a-uuid-1", 1, false));
    ops.push(progress("not-a-uuid-2", 2, false));
    assert_eq!(ops.len(), learnvault_core::MAX_SYNC_BATCH + 1);

    let response = app
        .oneshot(push_request(
            &cookie,
            json!({ "device_id": "dev-1", "operations": ops }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(json_body(response).await["error"], "invalid_sync_operation");
}

#[tokio::test]
async fn sync_media_requires_session_and_respects_course_grants() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    seed_user(&temp, "u-reader", READER, READER_PASSWORD);
    let path2 = "private/m2.mp4";
    let key2 = learnvault_core::paths::relative_path_key(path2, KeyMode::for_host()).unwrap();
    Database::open(temp.path().join("sync.sqlite"))
        .unwrap()
        .connection()
        .execute_batch(&format!(
            "INSERT INTO library (library_id, available) VALUES ('library-2', 1);
             INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability, content_hash)
             VALUES ('m2', 'library-2', '{path2}', '{key2}', 2048, 1760000000, 'available', 'hash-m2');
             INSERT INTO user_course_access (user_id, course_id) VALUES ('u-reader', 'library-1');"
        ))
        .unwrap();

    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let unauth = app
        .clone()
        .oneshot(Request::get("/api/sync/media").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    let reader_cookie = login(&app, READER, READER_PASSWORD).await;
    let reader_resp = app
        .clone()
        .oneshot(
            Request::get("/api/sync/media")
                .header("cookie", &reader_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reader_resp.status(), StatusCode::OK);
    let reader_body = json_body(reader_resp).await;
    assert_eq!(reader_body["protocol"], 2);
    let reader_items = reader_body["items"].as_array().unwrap();
    assert_eq!(reader_items.len(), 1);
    assert_eq!(reader_items[0]["media_id"], "m1");
    assert_eq!(reader_items[0]["course_id"], "library-1");
    assert_eq!(reader_items[0]["path"], "curso/m1.mp4");

    let admin_cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let admin_resp = app
        .oneshot(
            Request::get("/api/sync/media")
                .header("cookie", &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(admin_resp.status(), StatusCode::OK);
    let admin_body = json_body(admin_resp).await;
    let admin_items = admin_body["items"].as_array().unwrap();
    assert_eq!(admin_items.len(), 2);
    assert_eq!(admin_items[1]["hash"], "hash-m2");
}

#[tokio::test]
async fn protocol_2_push_reports_per_operation_results_and_pull_reports_server_cursor() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp);
    seed_user(&temp, "u-reader", READER, READER_PASSWORD);
    let path2 = "private/m2.mp4";
    let key2 = learnvault_core::paths::relative_path_key(path2, KeyMode::for_host()).unwrap();
    Database::open(temp.path().join("sync.sqlite"))
        .unwrap()
        .connection()
        .execute_batch(&format!(
            "INSERT INTO library (library_id, available) VALUES ('library-2', 1);
             INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
             VALUES ('m2', 'library-2', '{path2}', '{key2}', 2048, 1760000000, 'available');
             INSERT INTO user_course_access (user_id, course_id) VALUES ('u-reader', 'library-1');"
        ))
        .unwrap();

    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let reader_cookie = login(&app, READER, READER_PASSWORD).await;

    let allowed = "11111111-1111-4111-8111-111111111111";
    let forbidden = "22222222-2222-4222-8222-222222222222";
    let batch = json!({
        "protocol": 2,
        "device_id": "dev-r1",
        "operations": [
            progress(allowed, 30, false),
            {
                "op_id": forbidden,
                "client_at": 100,
                "payload": { "kind": "progress", "media_id": "m2", "position_seconds": 10, "completed": false }
            },
            progress("not-a-uuid", 5, false)
        ]
    });
    let resp = app
        .clone()
        .oneshot(push_request(&reader_cookie, batch.clone()))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let outcome = json_body(resp).await;
    assert_eq!(outcome["protocol"], 2);
    assert_eq!(outcome["applied"], 1);
    assert_eq!(outcome["rejected"], 2);
    let results = outcome["results"].as_array().unwrap();
    assert_eq!(results.len(), 3);
    assert!(results.contains(&json!({ "op_id": allowed, "status": "applied" })));
    assert!(results.contains(&json!({ "op_id": forbidden, "status": "forbidden" })));
    assert!(results.contains(&json!({ "op_id": "not-a-uuid", "status": "rejected" })));

    // Replaying the allowed op reports duplicate.
    let replay = app
        .clone()
        .oneshot(push_request(
            &reader_cookie,
            json!({
                "protocol": 2,
                "device_id": "dev-r1",
                "operations": [progress(allowed, 30, false)]
            }),
        ))
        .await
        .unwrap();
    let replay_body = json_body(replay).await;
    assert_eq!(replay_body["duplicated"], 1);
    assert_eq!(
        replay_body["results"],
        json!([{ "op_id": allowed, "status": "duplicate" }])
    );

    // Pull exposes protocol 2 and server_cursor for restore detection.
    let pull = app
        .oneshot(pull_request(
            "/api/sync/pull?device=dev-r2&cursor=0",
            &reader_cookie,
        ))
        .await
        .unwrap();
    assert_eq!(pull.status(), StatusCode::OK);
    let pulled = json_body(pull).await;
    assert_eq!(pulled["protocol"], 2);
    assert!(pulled["server_cursor"].as_i64().unwrap() >= 1);
}
