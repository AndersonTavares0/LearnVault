//! HTTP tests of study progress.
//!
//! The owner of the progress is always the session's user: each case proves that the adapter
//! derives the owner from authentication, validates the typed body, translates the core's errors and
//! persists to the real SQLite database (surviving an equivalent restart of the server).
//! No case reads or writes the physical library.

use axum::{
    body::Body,
    http::{Request, StatusCode},
    response::Response,
};
use http_body_util::BodyExt;
use learnvault_core::{Database, KeyMode};
use learnvault_server::{AppState, Config, build_router, hash_password};
use tempfile::TempDir;
use tower::ServiceExt;

const ADMIN: &str = "admin";
const ADMIN_PASSWORD: &str = "uma senha local muito segura";
const READER: &str = "reader";
const READER_PASSWORD: &str = "senha local longa para aluno";

/// User created by the server bootstrap; owner of the administrator's progress.
const ADMIN_ID: &str = "usr-admin";
/// Ordinary user created by the test itself, to prove isolation by owner.
const READER_ID: &str = "usr-reader";

fn config(temp: &TempDir) -> Config {
    let mut config = Config::from_args([
        "learnvault-server",
        "--database",
        temp.path().join("study.sqlite").to_str().unwrap(),
        "--library-root",
        temp.path().to_str().unwrap(),
    ])
    .unwrap();
    config.admin_username = Some(ADMIN.to_owned());
    config.admin_password = Some(ADMIN_PASSWORD.to_owned());
    config.cookie_secure = false;
    config
}

fn database_path(temp: &TempDir) -> std::path::PathBuf {
    temp.path().join("study.sqlite")
}

/// Prepares the data directory, known media and, optionally, initial study state.
///
/// The database is written before the `AppState` opens: the media rows must exist so
/// that progress is accepted by the schema's foreign key.
fn seed(temp: &TempDir, media: &[&str], states: &[(&str, &str, i64, bool, i64)]) {
    let db = Database::open(database_path(temp)).unwrap();
    db.connection()
        .execute_batch("INSERT INTO library (library_id, available) VALUES ('library-1', 1);")
        .unwrap();
    for media_id in media {
        let path = format!("curso/{media_id}.mp4");
        let key = learnvault_core::paths::relative_path_key(&path, KeyMode::for_host()).unwrap();
        db.connection()
            .execute_batch(&format!(
                "INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
                 VALUES ('{media_id}', 'library-1', '{path}', '{key}', 1024, 1760000000, 'available');"
            ))
            .unwrap();
    }
    for (owner, media_id, position, completed, updated_at) in states {
        db.connection()
            .execute_batch(&format!(
                "INSERT INTO study_state (owner_id, media_id, position_seconds, completed, updated_at)
                 VALUES ('{owner}', '{media_id}', {position}, {}, {updated_at});",
                i64::from(*completed)
            ))
            .unwrap();
    }
}

/// Creates an ordinary user before the `AppState` opens the database.
fn seed_user(temp: &TempDir, user_id: &str, username: &str, password: &str) {
    let hash = hash_password(password).unwrap();
    Database::open(database_path(temp))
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

fn get_with_cookie(uri: &str, cookie: &str) -> Request<Body> {
    Request::get(uri)
        .header("cookie", cookie)
        .body(Body::empty())
        .unwrap()
}

fn post_json(uri: &str, cookie: &str, body: &str) -> Request<Body> {
    Request::post(uri)
        .header("origin", "http://localhost")
        .header("cookie", cookie)
        .header("content-type", "application/json")
        .body(Body::from(body.to_owned()))
        .unwrap()
}

fn put_json(uri: &str, cookie: &str, body: &str) -> Request<Body> {
    Request::put(uri)
        .header("origin", "http://localhost")
        .header("cookie", cookie)
        .header("content-type", "application/json")
        .body(Body::from(body.to_owned()))
        .unwrap()
}

fn delete_with_cookie(uri: &str, cookie: &str) -> Request<Body> {
    Request::delete(uri)
        .header("origin", "http://localhost")
        .header("cookie", cookie)
        .body(Body::empty())
        .unwrap()
}

async fn json_body(response: Response) -> serde_json::Value {
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

fn assert_private_no_store(response: &Response) {
    assert_eq!(
        response
            .headers()
            .get("cache-control")
            .and_then(|value| value.to_str().ok()),
        Some("private, no-store")
    );
}

#[tokio::test]
async fn study_requires_authentication() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());

    let requests = [
        Request::get("/api/study/recent")
            .body(Body::empty())
            .unwrap(),
        Request::get("/api/study/state")
            .body(Body::empty())
            .unwrap(),
        Request::get("/api/study/progress?media_id=m1")
            .body(Body::empty())
            .unwrap(),
        Request::post("/api/study/position")
            .header("origin", "http://localhost")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"media_id":"m1","position_seconds":5}"#))
            .unwrap(),
        Request::post("/api/study/completed")
            .header("origin", "http://localhost")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"media_id":"m1","completed":true}"#))
            .unwrap(),
        Request::get("/api/study/capabilities")
            .body(Body::empty())
            .unwrap(),
        Request::get("/api/study/summary")
            .body(Body::empty())
            .unwrap(),
        Request::get("/api/focus/summary")
            .body(Body::empty())
            .unwrap(),
        Request::get("/api/rewards/summary")
            .body(Body::empty())
            .unwrap(),
        Request::get("/api/rewards/weekly-goal")
            .body(Body::empty())
            .unwrap(),
        Request::get("/api/focus/sessions")
            .body(Body::empty())
            .unwrap(),
        Request::post("/api/focus/sessions")
            .header("origin", "http://localhost")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"id":"s1","kind":"focus","planned_seconds":60,"actual_seconds":60,"completed":true,"started_at":1,"ended_at":61}"#))
            .unwrap(),
        Request::post("/api/rewards/missions/lesson/claim")
            .header("origin", "http://localhost")
            .body(Body::empty())
            .unwrap(),
    ];

    for request in requests {
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_private_no_store(&response);
    }
}

/// The capabilities endpoint is the explicit contract for Study feature detection. It
/// has the same shape as the reference Go service, but reports this server's real
/// values: Rust's media identity is the opaque `media_id`, which survives
/// renames, so `stable_media_identity` is `true` (the reference Go reports the
/// `relative_path`, which is not stable). The response requires a session and is not cacheable.
#[tokio::test]
async fn study_capabilities_reports_the_feature_contract() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let response = app
        .oneshot(get_with_cookie("/api/study/capabilities", &cookie))
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::OK);
    assert_private_no_store(&response);
    let body = json_body(response).await;
    assert_eq!(body["study"], true);
    assert_eq!(body["media_identity"], "media_id");
    assert_eq!(body["stable_media_identity"], true);
    assert_eq!(body["recent_default_limit"].as_u64(), Some(20));
    assert_eq!(
        body["recent_max_limit"].as_u64(),
        Some(learnvault_core::MAX_RECENT_STUDY as u64)
    );
    assert_eq!(body["removal_keeps_progress"], true);
    // The contract is closed: nothing beyond the agreed fields is exposed.
    assert_eq!(body.as_object().unwrap().len(), 6);
}

#[tokio::test]
async fn study_capabilities_rejects_unsupported_methods() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());

    let response = app
        .oneshot(
            Request::post("/api/study/capabilities")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
}

#[tokio::test]
async fn study_rejects_invalid_sessions() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());

    let recent = app
        .clone()
        .oneshot(get_with_cookie(
            "/api/study/recent",
            "learnvault_session=invalid-token",
        ))
        .await
        .unwrap();
    assert_eq!(recent.status(), StatusCode::UNAUTHORIZED);
    assert_private_no_store(&recent);

    let position = app
        .oneshot(post_json(
            "/api/study/position",
            "learnvault_session=invalid-token",
            r#"{"media_id":"m1","position_seconds":5}"#,
        ))
        .await
        .unwrap();
    assert_eq!(position.status(), StatusCode::UNAUTHORIZED);
    assert_private_no_store(&position);
}

#[tokio::test]
async fn study_rejects_requests_when_blocking_capacity_is_saturated() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let state = AppState::initialize(config(&temp)).await.unwrap();
    let app = build_router(state.clone());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let _permits: Vec<_> = std::iter::from_fn(|| state.try_acquire_blocking_task()).collect();

    let recent = app
        .clone()
        .oneshot(get_with_cookie("/api/study/recent", &cookie))
        .await
        .unwrap();
    assert_eq!(recent.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_private_no_store(&recent);
    assert_eq!(json_body(recent).await["error"], "server busy");

    let position = app
        .oneshot(post_json(
            "/api/study/position",
            &cookie,
            r#"{"media_id":"m1","position_seconds":5}"#,
        ))
        .await
        .unwrap();
    assert_eq!(position.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_private_no_store(&position);
}

#[tokio::test]
async fn record_position_round_trips_and_appears_in_recent() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let recorded = app
        .clone()
        .oneshot(post_json(
            "/api/study/position",
            &cookie,
            r#"{"media_id":"m1","position_seconds":42}"#,
        ))
        .await
        .unwrap();
    assert_eq!(recorded.status(), StatusCode::OK);
    assert_private_no_store(&recorded);
    let body = json_body(recorded).await;
    assert_eq!(body["media_id"], "m1");
    assert_eq!(body["position_seconds"], 42);
    assert_eq!(body["completed"], false);
    assert_eq!(body["recorded"], true);
    let updated_at = body["updated_at"].as_i64().expect("instante persistido");
    assert!(updated_at > 1_000, "o estado real usa o relógio");

    let read = app
        .clone()
        .oneshot(get_with_cookie("/api/study/progress?media_id=m1", &cookie))
        .await
        .unwrap();
    assert_eq!(read.status(), StatusCode::OK);
    let read = json_body(read).await;
    assert_eq!(read["recorded"], true);
    assert_eq!(read["position_seconds"], 42);
    assert_eq!(read["completed"], false);
    assert_eq!(read["updated_at"], updated_at);

    let recent = app
        .oneshot(get_with_cookie("/api/study/recent", &cookie))
        .await
        .unwrap();
    assert_eq!(recent.status(), StatusCode::OK);
    let recent = json_body(recent).await;
    assert_eq!(recent["items"].as_array().unwrap().len(), 1);
    assert_eq!(recent["items"][0]["media_id"], "m1");
    assert_eq!(recent["items"][0]["position_seconds"], 42);
}

#[tokio::test]
async fn an_unknown_media_without_progress_is_absent_and_not_an_error() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let response = app
        .oneshot(get_with_cookie("/api/study/progress?media_id=m1", &cookie))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_private_no_store(&response);
    let body = json_body(response).await;
    assert_eq!(body["recorded"], false);
    assert_eq!(body["position_seconds"], 0);
    assert_eq!(body["completed"], false);
    assert!(body["updated_at"].is_null());
}

#[tokio::test]
async fn a_negative_position_is_rejected_and_not_persisted() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let rejected = app
        .clone()
        .oneshot(post_json(
            "/api/study/position",
            &cookie,
            r#"{"media_id":"m1","position_seconds":-1}"#,
        ))
        .await
        .unwrap();
    assert_eq!(rejected.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_private_no_store(&rejected);
    assert_eq!(json_body(rejected).await["error"], "invalid_position");

    let recent = app
        .oneshot(get_with_cookie("/api/study/recent", &cookie))
        .await
        .unwrap();
    let recent = json_body(recent).await;
    assert!(
        recent["items"].as_array().unwrap().is_empty(),
        "uma posição recusada não pode gravar estado"
    );
}

#[tokio::test]
async fn unknown_media_is_rejected_for_reads_and_writes() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let read = app
        .clone()
        .oneshot(get_with_cookie(
            "/api/study/progress?media_id=missing",
            &cookie,
        ))
        .await
        .unwrap();
    assert_eq!(read.status(), StatusCode::NOT_FOUND);
    assert_eq!(json_body(read).await["error"], "media_not_found");

    let position = app
        .clone()
        .oneshot(post_json(
            "/api/study/position",
            &cookie,
            r#"{"media_id":"missing","position_seconds":5}"#,
        ))
        .await
        .unwrap();
    assert_eq!(position.status(), StatusCode::NOT_FOUND);
    assert_private_no_store(&position);

    let completed = app
        .oneshot(post_json(
            "/api/study/completed",
            &cookie,
            r#"{"media_id":"missing","completed":true}"#,
        ))
        .await
        .unwrap();
    assert_eq!(completed.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn completion_and_position_are_independent() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let completed = app
        .clone()
        .oneshot(post_json(
            "/api/study/completed",
            &cookie,
            r#"{"media_id":"m1","completed":true}"#,
        ))
        .await
        .unwrap();
    assert_eq!(completed.status(), StatusCode::OK);
    let completed = json_body(completed).await;
    assert_eq!(completed["completed"], true);
    assert_eq!(completed["position_seconds"], 0);

    let moved = app
        .clone()
        .oneshot(post_json(
            "/api/study/position",
            &cookie,
            r#"{"media_id":"m1","position_seconds":90}"#,
        ))
        .await
        .unwrap();
    let moved = json_body(moved).await;
    assert_eq!(moved["position_seconds"], 90);
    assert_eq!(moved["completed"], true, "avançar não desfaz a conclusão");

    let cleared = app
        .oneshot(post_json(
            "/api/study/completed",
            &cookie,
            r#"{"media_id":"m1","completed":false}"#,
        ))
        .await
        .unwrap();
    let cleared = json_body(cleared).await;
    assert_eq!(cleared["completed"], false);
    assert_eq!(cleared["position_seconds"], 90);
}

#[tokio::test]
async fn marking_a_previous_lesson_elsewhere_keeps_it_out_of_xp_and_study_days() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let response = app
        .clone()
        .oneshot(post_json(
            "/api/study/completed",
            &cookie,
            r#"{"media_id":"m1","completed":true,"elsewhere":true}"#,
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = json_body(response).await;
    assert_eq!(body["completed"], true);
    assert_eq!(
        body["updated_at"], 0,
        "kept undated so it is not study done today"
    );

    let rewards = app
        .clone()
        .oneshot(get_with_cookie("/api/rewards/summary", &cookie))
        .await
        .unwrap();
    let rewards = json_body(rewards).await;
    assert_eq!(rewards["completed_lessons"], 1);
    assert_eq!(rewards["xp"], 0);
    assert_eq!(rewards["study"]["today_active"], false);
    assert_eq!(rewards["study"]["week_active_days"], 0);

    let cleared = app
        .clone()
        .oneshot(post_json(
            "/api/study/completed",
            &cookie,
            r#"{"media_id":"m1","completed":false,"elsewhere":true}"#,
        ))
        .await
        .unwrap();
    let cleared = json_body(cleared).await;
    assert_eq!(cleared["completed"], false);
    let rewards = app
        .clone()
        .oneshot(get_with_cookie("/api/rewards/summary", &cookie))
        .await
        .unwrap();
    assert_eq!(json_body(rewards).await["completed_lessons"], 0);
}

#[tokio::test]
async fn recent_is_ordered_and_respects_the_limit() {
    let temp = tempfile::tempdir().unwrap();
    seed(
        &temp,
        &["m1", "m2", "m3"],
        &[
            (ADMIN_ID, "m1", 30, false, 300),
            (ADMIN_ID, "m2", 20, true, 200),
            (ADMIN_ID, "m3", 10, false, 100),
        ],
    );
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let full = app
        .clone()
        .oneshot(get_with_cookie("/api/study/recent", &cookie))
        .await
        .unwrap();
    let full = json_body(full).await;
    let ids: Vec<_> = full["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["media_id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        ids,
        ["m1", "m2", "m3"],
        "ordem do mais recente ao mais antigo"
    );
    assert_eq!(full["items"][1]["completed"], true);
    assert_eq!(full["items"][1]["position_seconds"], 20);

    let limited = app
        .clone()
        .oneshot(get_with_cookie("/api/study/recent?limit=2", &cookie))
        .await
        .unwrap();
    let limited = json_body(limited).await;
    assert_eq!(limited["items"].as_array().unwrap().len(), 2);
    assert_eq!(limited["items"][0]["media_id"], "m1");
    assert_eq!(limited["items"][1]["media_id"], "m2");

    let empty = app
        .oneshot(get_with_cookie("/api/study/recent?limit=0", &cookie))
        .await
        .unwrap();
    assert!(
        json_body(empty).await["items"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn malformed_queries_are_rejected() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let bad_limit = app
        .clone()
        .oneshot(get_with_cookie("/api/study/recent?limit=abc", &cookie))
        .await
        .unwrap();
    assert_eq!(bad_limit.status(), StatusCode::BAD_REQUEST);
    assert_private_no_store(&bad_limit);
    assert_eq!(json_body(bad_limit).await["error"], "invalid_query");

    let negative_limit = app
        .clone()
        .oneshot(get_with_cookie("/api/study/recent?limit=-1", &cookie))
        .await
        .unwrap();
    assert_eq!(negative_limit.status(), StatusCode::BAD_REQUEST);

    let missing_media = app
        .oneshot(get_with_cookie("/api/study/progress", &cookie))
        .await
        .unwrap();
    assert_eq!(missing_media.status(), StatusCode::BAD_REQUEST);
    assert_eq!(json_body(missing_media).await["error"], "invalid_query");
}

#[tokio::test]
async fn mutations_require_the_same_origin() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let cross_origin = app
        .clone()
        .oneshot(
            Request::post("/api/study/position")
                .header("cookie", &cookie)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"media_id":"m1","position_seconds":5}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cross_origin.status(), StatusCode::FORBIDDEN);
    assert_private_no_store(&cross_origin);
    assert_eq!(json_body(cross_origin).await["error"], "csrf_failed");

    let recent = app
        .oneshot(get_with_cookie("/api/study/recent", &cookie))
        .await
        .unwrap();
    assert!(
        json_body(recent).await["items"]
            .as_array()
            .unwrap()
            .is_empty(),
        "uma mutação cross-origin não pode gravar estado"
    );
}

#[tokio::test]
async fn progress_is_isolated_between_authenticated_users() {
    let temp = tempfile::tempdir().unwrap();
    seed_user(&temp, READER_ID, READER, READER_PASSWORD);
    seed(
        &temp,
        &["m1"],
        &[
            (ADMIN_ID, "m1", 42, true, 300),
            (READER_ID, "m1", 7, false, 200),
        ],
    );
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());

    let admin_cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let admin_read = app
        .clone()
        .oneshot(get_with_cookie(
            "/api/study/progress?media_id=m1",
            &admin_cookie,
        ))
        .await
        .unwrap();
    let admin_read = json_body(admin_read).await;
    assert_eq!(admin_read["position_seconds"], 42);
    assert_eq!(admin_read["completed"], true);

    let reader_cookie = login(&app, READER, READER_PASSWORD).await;
    let reader_read = app
        .clone()
        .oneshot(get_with_cookie(
            "/api/study/progress?media_id=m1",
            &reader_cookie,
        ))
        .await
        .unwrap();
    let reader_read = json_body(reader_read).await;
    assert_eq!(
        reader_read["position_seconds"], 7,
        "cada sessão vê apenas o próprio progresso"
    );
    assert_eq!(reader_read["completed"], false);

    // One owner's write cannot touch the other's row.
    let written = app
        .clone()
        .oneshot(post_json(
            "/api/study/position",
            &reader_cookie,
            r#"{"media_id":"m1","position_seconds":99}"#,
        ))
        .await
        .unwrap();
    assert_eq!(written.status(), StatusCode::OK);

    let admin_after = app
        .oneshot(get_with_cookie(
            "/api/study/progress?media_id=m1",
            &admin_cookie,
        ))
        .await
        .unwrap();
    let admin_after = json_body(admin_after).await;
    assert_eq!(
        admin_after["position_seconds"], 42,
        "a escrita do segundo dono não altera o primeiro"
    );
    assert_eq!(admin_after["completed"], true);
}

#[tokio::test]
async fn progress_persists_across_a_server_restart() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);

    let first_state = AppState::initialize(config(&temp)).await.unwrap();
    let first_app = build_router(first_state.clone());
    let cookie = login(&first_app, ADMIN, ADMIN_PASSWORD).await;

    let recorded = first_app
        .clone()
        .oneshot(post_json(
            "/api/study/position",
            &cookie,
            r#"{"media_id":"m1","position_seconds":55}"#,
        ))
        .await
        .unwrap();
    assert_eq!(recorded.status(), StatusCode::OK);
    let completed = first_app
        .clone()
        .oneshot(post_json(
            "/api/study/completed",
            &cookie,
            r#"{"media_id":"m1","completed":true}"#,
        ))
        .await
        .unwrap();
    assert_eq!(completed.status(), StatusCode::OK);
    drop(first_app);
    drop(first_state);

    // Equivalent restart: a new process would open the same SQLite file.
    let second_state = AppState::initialize(config(&temp)).await.unwrap();
    let second_app = build_router(second_state);
    let cookie = login(&second_app, ADMIN, ADMIN_PASSWORD).await;

    let read = second_app
        .oneshot(get_with_cookie("/api/study/progress?media_id=m1", &cookie))
        .await
        .unwrap();
    assert_eq!(read.status(), StatusCode::OK);
    let read = json_body(read).await;
    assert_eq!(read["recorded"], true, "o progresso sobrevive ao reinício");
    assert_eq!(read["position_seconds"], 55);
    assert_eq!(read["completed"], true);
}

#[tokio::test]
async fn credentials_pending_flag_blocks_study_until_changed() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let mut setup = config(&temp);
    setup.admin_username = None;
    setup.admin_password = None;
    {
        AppState::initialize(setup).await.unwrap();
    }
    // The bootstrap no longer marks the change as pending; the gate still applies to
    // legacy users imported with `must_change_credentials = 1`.
    {
        let database = learnvault_core::Database::open(database_path(&temp)).unwrap();
        database
            .connection()
            .execute("UPDATE user SET must_change_credentials = 1", [])
            .unwrap();
    }
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());

    let cookie = login(&app, "admin", "admin").await;
    let me = app
        .clone()
        .oneshot(get_with_cookie("/api/me", &cookie))
        .await
        .unwrap();
    assert_eq!(json_body(me).await["must_change_credentials"], true);

    let read = app
        .clone()
        .oneshot(get_with_cookie("/api/study/recent", &cookie))
        .await
        .unwrap();
    assert_eq!(read.status(), StatusCode::FORBIDDEN);
    assert_private_no_store(&read);
    assert_eq!(
        json_body(read).await["error"],
        "credentials_change_required"
    );

    // The capabilities endpoint follows the same session boundary: the temporary session
    // must change its credentials before any Study read.
    let capabilities = app
        .clone()
        .oneshot(get_with_cookie("/api/study/capabilities", &cookie))
        .await
        .unwrap();
    assert_eq!(capabilities.status(), StatusCode::FORBIDDEN);
    assert_private_no_store(&capabilities);
    assert_eq!(
        json_body(capabilities).await["error"],
        "credentials_change_required"
    );
}

/// A persisted database already comes out of the migration chain at the current version and **already contains**
/// `study_state` and `study_day`: the first is born in V1 and the second in V5. This test
/// proves it on the real file (not in memory) and checks the constraints the HTTP
/// adapter depends on.
#[tokio::test]
async fn current_database_carries_study_tables_and_constraints() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);

    let db = Database::open(database_path(&temp)).unwrap();
    let version: i64 = db
        .connection()
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(
        version,
        learnvault_core::CURRENT_SCHEMA_VERSION as i64,
        "persisted format matches CURRENT_SCHEMA_VERSION"
    );
    let present: i64 = db
        .connection()
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'study_state'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(present, 1, "a versão 5 contém study_state");
    let day_present: i64 = db
        .connection()
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'study_day'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(day_present, 1, "a versão 5 contém study_day");

    // Foreign key: a nonexistent media is refused and nothing is written.
    assert!(
        db.connection()
            .execute(
                "INSERT INTO study_state (owner_id, media_id, position_seconds, completed, updated_at)
                 VALUES ('usr-admin', 'mid-inexistente', 0, 0, 1)",
                [],
            )
            .is_err(),
        "a chave estrangeira para media deve recusar mídia inexistente"
    );
    // Composite primary key (owner_id, media_id): the duplicate pair is refused.
    db.connection()
        .execute_batch(
            "INSERT INTO study_state (owner_id, media_id, position_seconds, completed, updated_at)
             VALUES ('usr-admin', 'm1', 0, 0, 1);",
        )
        .unwrap();
    assert!(
        db.connection()
            .execute(
                "INSERT INTO study_state (owner_id, media_id, position_seconds, completed, updated_at)
                 VALUES ('usr-admin', 'm1', 0, 0, 2)",
                [],
            )
            .is_err(),
        "o par dono/mídia deve ser único"
    );
    // CHECK: `completed` only accepts 0 or 1.
    assert!(
        db.connection()
            .execute(
                "INSERT INTO study_state (owner_id, media_id, position_seconds, completed, updated_at)
                 VALUES ('usr-outro', 'm1', 0, 2, 1)",
                [],
            )
            .is_err(),
        "completed só aceita 0 ou 1"
    );
    let rows: i64 = db
        .connection()
        .query_row("SELECT COUNT(*) FROM study_state", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 1, "apenas a linha válida persiste");
    drop(db);

    // The server over a persisted database reads and writes progress through the API.
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let written = app
        .clone()
        .oneshot(post_json(
            "/api/study/position",
            &cookie,
            r#"{"media_id":"m1","position_seconds":7}"#,
        ))
        .await
        .unwrap();
    assert_eq!(written.status(), StatusCode::OK);
    let read = app
        .oneshot(get_with_cookie("/api/study/progress?media_id=m1", &cookie))
        .await
        .unwrap();
    assert_eq!(read.status(), StatusCode::OK);
    assert_eq!(json_body(read).await["position_seconds"], 7);
}

/// Several concurrent writes for the same owner/media pair must be serialized
/// without duplicating the row or failing. The server keeps a single SQLite connection behind
/// a `Mutex`, so concurrency is resolved before the database; the test proves the
/// observable invariant (a single upsert and intact responses).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_progress_writes_are_serialized_without_corruption() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let mut tasks = Vec::new();
    for position in 1..=8 {
        let app = app.clone();
        let cookie = cookie.clone();
        tasks.push(tokio::spawn(async move {
            app.oneshot(post_json(
                "/api/study/position",
                &cookie,
                &format!(r#"{{"media_id":"m1","position_seconds":{position}}}"#),
            ))
            .await
            .unwrap()
            .status()
        }));
    }
    for completed in [true, false, true, false] {
        let app = app.clone();
        let cookie = cookie.clone();
        tasks.push(tokio::spawn(async move {
            app.oneshot(post_json(
                "/api/study/completed",
                &cookie,
                &format!(r#"{{"media_id":"m1","completed":{completed}}}"#),
            ))
            .await
            .unwrap()
            .status()
        }));
    }
    for task in tasks {
        assert_eq!(task.await.unwrap(), StatusCode::OK);
    }

    let recent = app
        .oneshot(get_with_cookie("/api/study/recent", &cookie))
        .await
        .unwrap();
    let recent = json_body(recent).await;
    let items = recent["items"].as_array().unwrap();
    assert_eq!(
        items.len(),
        1,
        "o upsert não pode duplicar a linha dono/mídia"
    );
    let position = items[0]["position_seconds"].as_i64().unwrap();
    assert!(
        (1..=8).contains(&position),
        "a posição final precisa ser uma das escritas concorrentes"
    );
}

/// Explicit decision of the adapter: a media removed from the catalog still accepts
/// progress reads and writes — the identity survives the removal —, but stops
/// appearing in `/api/study/recent`, as in the removal core. No new policy is
/// introduced: the server only mirrors the existing semantics.
#[tokio::test]
async fn removed_catalog_media_keeps_progress_but_leaves_recent() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    Database::open(database_path(&temp))
        .unwrap()
        .connection()
        .execute_batch(
            "INSERT INTO media_removal (library_id, media_id, removed_at)
             VALUES ('library-1', 'm1', 1760000000);",
        )
        .unwrap();
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let absent = app
        .clone()
        .oneshot(get_with_cookie("/api/study/progress?media_id=m1", &cookie))
        .await
        .unwrap();
    assert_eq!(absent.status(), StatusCode::OK);
    assert_eq!(json_body(absent).await["recorded"], false);

    let written = app
        .clone()
        .oneshot(post_json(
            "/api/study/position",
            &cookie,
            r#"{"media_id":"m1","position_seconds":42}"#,
        ))
        .await
        .unwrap();
    assert_eq!(written.status(), StatusCode::OK);
    let completed = app
        .clone()
        .oneshot(post_json(
            "/api/study/completed",
            &cookie,
            r#"{"media_id":"m1","completed":true}"#,
        ))
        .await
        .unwrap();
    assert_eq!(completed.status(), StatusCode::OK);

    let read = app
        .clone()
        .oneshot(get_with_cookie("/api/study/progress?media_id=m1", &cookie))
        .await
        .unwrap();
    let read = json_body(read).await;
    assert_eq!(read["recorded"], true);
    assert_eq!(read["position_seconds"], 42);
    assert_eq!(read["completed"], true);

    let recent = app
        .oneshot(get_with_cookie("/api/study/recent", &cookie))
        .await
        .unwrap();
    assert!(
        json_body(recent).await["items"]
            .as_array()
            .unwrap()
            .is_empty(),
        "uma mídia removida sai dos recentes sem apagar o progresso"
    );
}

#[tokio::test]
async fn study_summary_returns_today_and_the_week_for_the_authenticated_owner() {
    let temp = tempfile::tempdir().unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    seed(&temp, &["m1"], &[(ADMIN_ID, "m1", 10, false, now)]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let response = app
        .oneshot(get_with_cookie("/api/study/summary", &cookie))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_private_no_store(&response);
    let summary = json_body(response).await;

    assert_eq!(summary["today_active"], true);
    assert_eq!(summary["current_streak"], 1);
    assert_eq!(summary["longest_streak"], 1);
    assert_eq!(summary["week_active_days"], 1);
    assert_eq!(summary["completed_lessons"], 0);
    assert_eq!(summary["days"].as_array().unwrap().len(), 7);
    assert_eq!(summary["today"].as_str().unwrap().len(), 10);
}

#[tokio::test]
async fn focus_and_reward_endpoints_persist_idempotent_sessions_and_weekly_goal() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let payload = format!(
        r#"{{"id":"focus-http-1","kind":"focus","planned_seconds":300,"actual_seconds":300,"completed":true,"started_at":{},"ended_at":{}}}"#,
        now - 300,
        now
    );

    for _ in 0..2 {
        let response = app
            .clone()
            .oneshot(post_json("/api/focus/sessions", &cookie, &payload))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_private_no_store(&response);
    }
    let focus = app
        .clone()
        .oneshot(get_with_cookie("/api/focus/summary", &cookie))
        .await
        .unwrap();
    let focus = json_body(focus).await;
    assert_eq!(focus["total_sessions"], 1, "retry não duplica sessão");
    assert_eq!(focus["today_minutes"], 5);

    let list_res = app
        .clone()
        .oneshot(get_with_cookie("/api/focus/sessions", &cookie))
        .await
        .unwrap();
    assert_eq!(list_res.status(), StatusCode::OK);
    let list_json = json_body(list_res).await;
    let list_items = list_json["items"].as_array().unwrap();
    assert_eq!(list_items.len(), 1);
    assert_eq!(list_items[0]["id"], "focus-http-1");
    assert_eq!(list_items[0]["kind"], "focus");
    assert_eq!(list_items[0]["completed"], true);

    let rewards = app
        .clone()
        .oneshot(get_with_cookie("/api/rewards/summary", &cookie))
        .await
        .unwrap();
    let rewards = json_body(rewards).await;
    assert_eq!(rewards["xp"], 20);
    assert_eq!(rewards["weekly_goal"], 3);
    assert_eq!(rewards["missions"][1]["progress"], 1);
    assert_eq!(rewards["study"]["today_active"], true);
    assert_eq!(rewards["study"]["week_active_days"], 1);
    let persisted_db = Database::open(database_path(&temp)).unwrap();
    let persisted = persisted_db.connection();
    let (session_count, session_owner): (i64, String) = persisted
        .query_row(
            "SELECT COUNT(*), MIN(owner_id) FROM focus_session",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(session_count, 1, "retry persiste uma única sessão");
    assert_eq!(session_owner, ADMIN_ID, "dono vem da sessão autenticada");
    let (xp_count, xp_owner, xp_amount): (i64, String, i64) = persisted
        .query_row(
            "SELECT COUNT(*), MIN(owner_id), COALESCE(SUM(amount), 0) FROM xp_event WHERE source = 'focus'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!((xp_count, xp_owner.as_str(), xp_amount), (1, ADMIN_ID, 20));

    let saved = app
        .clone()
        .oneshot(
            Request::put("/api/rewards/weekly-goal")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"weekly_goal":5}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(saved.status(), StatusCode::OK);
    assert_eq!(json_body(saved).await["weekly_goal"], 5);
    let read = app
        .oneshot(get_with_cookie("/api/rewards/weekly-goal", &cookie))
        .await
        .unwrap();
    assert_eq!(json_body(read).await["weekly_goal"], 5);
}

#[tokio::test]
async fn focus_endpoint_rejects_invalid_and_conflicting_sessions() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &[], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let invalid = app
        .clone()
        .oneshot(post_json(
            "/api/focus/sessions",
            &cookie,
            r#"{"id":"bad","kind":"focus","planned_seconds":60,"actual_seconds":2,"completed":true,"started_at":10,"ended_at":12}"#,
        ))
        .await
        .unwrap();
    assert_eq!(invalid.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(json_body(invalid).await["error"], "invalid_focus_session");

    let conflict_a = r#"{"id":"same","kind":"short","planned_seconds":60,"actual_seconds":30,"completed":false,"started_at":10,"ended_at":40}"#;
    let conflict_b = r#"{"id":"same","kind":"short","planned_seconds":60,"actual_seconds":20,"completed":false,"started_at":10,"ended_at":30}"#;
    let first = app
        .clone()
        .oneshot(post_json("/api/focus/sessions", &cookie, conflict_a))
        .await
        .unwrap();
    assert_eq!(first.status(), StatusCode::OK);
    let conflict = app
        .oneshot(post_json("/api/focus/sessions", &cookie, conflict_b))
        .await
        .unwrap();
    assert_eq!(conflict.status(), StatusCode::CONFLICT);
    assert_eq!(json_body(conflict).await["error"], "focus_session_conflict");
}

#[tokio::test]
async fn mission_claim_requires_progress_and_same_origin() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let csrf = app
        .clone()
        .oneshot(
            Request::post("/api/rewards/missions/lesson/claim")
                .header("cookie", &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(csrf.status(), StatusCode::FORBIDDEN);

    let incomplete = app
        .clone()
        .oneshot(post_json(
            "/api/rewards/missions/lesson/claim",
            &cookie,
            "{}",
        ))
        .await
        .unwrap();
    assert_eq!(incomplete.status(), StatusCode::CONFLICT);
    assert_eq!(json_body(incomplete).await["error"], "mission_not_complete");

    let done = app
        .clone()
        .oneshot(post_json(
            "/api/study/completed",
            &cookie,
            r#"{"media_id":"m1","completed":true}"#,
        ))
        .await
        .unwrap();
    assert_eq!(done.status(), StatusCode::OK);
    let claim = app
        .clone()
        .oneshot(post_json(
            "/api/rewards/missions/lesson/claim",
            &cookie,
            "{}",
        ))
        .await
        .unwrap();
    assert_eq!(claim.status(), StatusCode::OK);
    assert_eq!(json_body(claim).await["claimed"], true);
    let rewards = app
        .oneshot(get_with_cookie("/api/rewards/summary", &cookie))
        .await
        .unwrap();
    let rewards = json_body(rewards).await;
    assert_eq!(rewards["xp"], 70, "40 XP da aula + 30 da missão");
    assert_eq!(rewards["missions"][0]["claimed"], true);
}

#[tokio::test]
async fn favorites_endpoints_persist_courses_and_lessons_for_authenticated_user() {
    let temp = tempfile::tempdir().unwrap();
    seed_user(&temp, READER_ID, READER, READER_PASSWORD);
    seed(&temp, &["m1"], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let admin_cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let reader_cookie = login(&app, READER, READER_PASSWORD).await;

    let initial = app
        .clone()
        .oneshot(get_with_cookie("/api/study/favorites", &admin_cookie))
        .await
        .unwrap();
    assert_eq!(initial.status(), StatusCode::OK);
    let initial_body = json_body(initial).await;
    assert_eq!(initial_body["course_ids"], serde_json::json!([]));
    assert_eq!(initial_body["media_ids"], serde_json::json!([]));

    let course_res = app
        .clone()
        .oneshot(post_json(
            "/api/study/favorites/course",
            &admin_cookie,
            r#"{"course_id":"Curso Rust","favorite":true}"#,
        ))
        .await
        .unwrap();
    assert_eq!(course_res.status(), StatusCode::OK);
    assert_eq!(json_body(course_res).await["favorite"], true);

    let lesson_res = app
        .clone()
        .oneshot(post_json(
            "/api/study/favorites/lesson",
            &admin_cookie,
            r#"{"media_id":"m1","favorite":true}"#,
        ))
        .await
        .unwrap();
    assert_eq!(lesson_res.status(), StatusCode::OK);
    assert_eq!(json_body(lesson_res).await["favorite"], true);

    let missing_lesson = app
        .clone()
        .oneshot(post_json(
            "/api/study/favorites/lesson",
            &admin_cookie,
            r#"{"media_id":"mid-inexistente","favorite":true}"#,
        ))
        .await
        .unwrap();
    assert_eq!(missing_lesson.status(), StatusCode::NOT_FOUND);
    assert_eq!(json_body(missing_lesson).await["error"], "media_not_found");

    let empty_course = app
        .clone()
        .oneshot(post_json(
            "/api/study/favorites/course",
            &admin_cookie,
            r#"{"course_id":"   ","favorite":true}"#,
        ))
        .await
        .unwrap();
    assert_eq!(empty_course.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        json_body(empty_course).await["error"],
        "invalid_favorite_target"
    );

    let after = app
        .clone()
        .oneshot(get_with_cookie("/api/study/favorites", &admin_cookie))
        .await
        .unwrap();
    let after_body = json_body(after).await;
    assert_eq!(after_body["course_ids"], serde_json::json!(["Curso Rust"]));
    assert_eq!(after_body["media_ids"], serde_json::json!(["m1"]));

    // Isolation between authenticated users
    let reader_favs = app
        .clone()
        .oneshot(get_with_cookie("/api/study/favorites", &reader_cookie))
        .await
        .unwrap();
    let reader_body = json_body(reader_favs).await;
    assert_eq!(reader_body["course_ids"], serde_json::json!([]));
    assert_eq!(reader_body["media_ids"], serde_json::json!([]));

    // Desfavoritar
    let unfav_course = app
        .clone()
        .oneshot(post_json(
            "/api/study/favorites/course",
            &admin_cookie,
            r#"{"course_id":"Curso Rust","favorite":false}"#,
        ))
        .await
        .unwrap();
    assert_eq!(unfav_course.status(), StatusCode::OK);
    assert_eq!(json_body(unfav_course).await["favorite"], false);

    let final_favs = app
        .oneshot(get_with_cookie("/api/study/favorites", &admin_cookie))
        .await
        .unwrap();
    let final_body = json_body(final_favs).await;
    assert_eq!(final_body["course_ids"], serde_json::json!([]));
    assert_eq!(final_body["media_ids"], serde_json::json!(["m1"]));
}

#[tokio::test]
async fn revoked_course_access_blocks_course_linked_study_reads_and_writes() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[(READER_ID, "m1", 17, false, 1)]);
    seed_user(&temp, READER_ID, READER, READER_PASSWORD);
    let mut db = Database::open(database_path(&temp)).unwrap();
    db.connection()
        .execute_batch(
            "INSERT INTO user_course_access (user_id, course_id) VALUES ('usr-reader', 'library-1');",
        )
        .unwrap();
    let note =
        learnvault_core::create_study_note(&db, READER_ID, "m1", 5, "synthetic note").unwrap();
    let card = learnvault_core::create_flashcard(
        &db,
        READER_ID,
        "m1",
        "synthetic front",
        "synthetic back",
        None,
    )
    .unwrap();
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, READER, READER_PASSWORD).await;
    learnvault_core::set_user_course_access(&mut db, READER_ID, Some(&["other-course".to_owned()]))
        .unwrap();

    for request in [
        get_with_cookie("/api/study/progress?media_id=m1", &cookie),
        get_with_cookie("/api/study/notes?media_id=m1", &cookie),
        get_with_cookie("/api/study/flashcards?media_id=m1", &cookie),
        post_json(
            "/api/study/position",
            &cookie,
            r#"{"media_id":"m1","position_seconds":21}"#,
        ),
        post_json(
            "/api/study/completed",
            &cookie,
            r#"{"media_id":"m1","completed":true}"#,
        ),
        post_json(
            "/api/study/notes",
            &cookie,
            r#"{"media_id":"m1","position_seconds":21,"content":"blocked"}"#,
        ),
        post_json(
            "/api/study/flashcards",
            &cookie,
            r#"{"media_id":"m1","front":"blocked","back":"blocked"}"#,
        ),
        put_json(
            &format!("/api/study/notes/{}", note.note_id),
            &cookie,
            r#"{"content":"blocked"}"#,
        ),
        delete_with_cookie(&format!("/api/study/notes/{}", note.note_id), &cookie),
        put_json(
            &format!("/api/study/flashcards/{}", card.card_id),
            &cookie,
            r#"{"front":"blocked","back":"blocked"}"#,
        ),
        delete_with_cookie(&format!("/api/study/flashcards/{}", card.card_id), &cookie),
        post_json(
            &format!("/api/study/flashcards/{}/review", card.card_id),
            &cookie,
            r#"{"rating":"good"}"#,
        ),
        post_json(
            "/api/study/favorites/lesson",
            &cookie,
            r#"{"media_id":"m1","favorite":true}"#,
        ),
        post_json(
            "/api/study/favorites/course",
            &cookie,
            r#"{"course_id":"library-1","favorite":true}"#,
        ),
    ] {
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    for (uri, key) in [
        ("/api/study/recent?limit=999", "items"),
        ("/api/study/state", "items"),
        ("/api/study/notes", "items"),
        ("/api/study/favorites", "course_ids"),
    ] {
        let response = app
            .clone()
            .oneshot(get_with_cookie(uri, &cookie))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(json_body(response).await[key].as_array().unwrap().len(), 0);
    }
    let favorites = app
        .clone()
        .oneshot(get_with_cookie("/api/study/favorites", &cookie))
        .await
        .unwrap();
    let favorites = json_body(favorites).await;
    assert!(favorites["media_ids"].as_array().unwrap().is_empty());

    assert_eq!(
        learnvault_core::study_progress(&db, READER_ID, "m1")
            .unwrap()
            .unwrap()
            .position_seconds,
        17
    );
    assert_eq!(
        learnvault_core::list_study_notes(&db, READER_ID, "m1")
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        learnvault_core::list_flashcards(&db, READER_ID, "m1")
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn playback_preferences_round_trip_per_owner_and_reject_invalid_values() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &["m1"], &[]);
    seed_user(&temp, READER_ID, READER, READER_PASSWORD);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());

    let admin_cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let defaults = json_body(
        app.clone()
            .oneshot(get_with_cookie("/api/player/preferences", &admin_cookie))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(defaults["video_speed"], 100);
    assert_eq!(defaults["audio_speed"], 100);
    assert_eq!(defaults["subtitle_language"], "");

    let response = app
        .clone()
        .oneshot(put_json(
            "/api/player/preferences",
            &admin_cookie,
            r#"{"video_speed":150,"audio_speed":125,"subtitle_language":"pt-BR"}"#,
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_private_no_store(&response);
    let saved = json_body(response).await;
    assert_eq!(saved["video_speed"], 150);
    assert_eq!(saved["audio_speed"], 125);
    assert_eq!(saved["subtitle_language"], "pt-BR");

    let reader_cookie = login(&app, READER, READER_PASSWORD).await;
    let reader = json_body(
        app.clone()
            .oneshot(get_with_cookie("/api/player/preferences", &reader_cookie))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(reader["video_speed"], 100, "preferences are per owner");

    let invalid = app
        .clone()
        .oneshot(put_json(
            "/api/player/preferences",
            &reader_cookie,
            r#"{"video_speed":900,"audio_speed":100,"subtitle_language":""}"#,
        ))
        .await
        .unwrap();
    assert_eq!(invalid.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn state_pages_past_the_recent_ceiling_and_rejects_a_bad_cursor() {
    let temp = tempfile::tempdir().unwrap();
    let ids: Vec<String> = (0..101).map(|n| format!("m{n:03}")).collect();
    let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
    let states: Vec<_> = refs
        .iter()
        .enumerate()
        .map(|(n, id)| {
            (
                ADMIN_ID,
                *id,
                5,
                n % 2 == 0,
                1_000 + i64::try_from(n).unwrap(),
            )
        })
        .collect();
    seed(&temp, &refs, &states);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    let recent = app
        .clone()
        .oneshot(get_with_cookie("/api/study/recent?limit=500", &cookie))
        .await
        .unwrap();
    assert_eq!(
        json_body(recent).await["items"].as_array().unwrap().len(),
        100
    );

    let first = app
        .clone()
        .oneshot(get_with_cookie("/api/study/state?limit=100", &cookie))
        .await
        .unwrap();
    assert_private_no_store(&first);
    let first = json_body(first).await;
    assert_eq!(first["items"].as_array().unwrap().len(), 100);
    let cursor = first["next_cursor"].as_str().unwrap().to_owned();

    let second = app
        .clone()
        .oneshot(get_with_cookie(
            &format!("/api/study/state?limit=100&cursor={cursor}"),
            &cookie,
        ))
        .await
        .unwrap();
    let second = json_body(second).await;
    assert_eq!(second["items"].as_array().unwrap().len(), 1);
    assert_eq!(second["items"][0]["media_id"], "m000");
    assert!(second["next_cursor"].is_null());

    let all = app
        .clone()
        .oneshot(get_with_cookie("/api/study/state", &cookie))
        .await
        .unwrap();
    assert_eq!(json_body(all).await["items"].as_array().unwrap().len(), 101);

    for uri in ["/api/study/state?cursor=nope", "/api/study/state?limit=abc"] {
        let response = app
            .clone()
            .oneshot(get_with_cookie(uri, &cookie))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{uri}");
    }
}

#[tokio::test]
async fn daily_focus_goal_and_focus_year_days_validate_and_aggregate() {
    let temp = tempfile::tempdir().unwrap();
    seed(&temp, &[], &[]);
    let app = build_router(AppState::initialize(config(&temp)).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    // Default daily focus goal is 50 minutes
    let initial = app
        .clone()
        .oneshot(get_with_cookie("/api/rewards/daily-focus-goal", &cookie))
        .await
        .unwrap();
    assert_eq!(initial.status(), StatusCode::OK);
    assert_eq!(json_body(initial).await["daily_focus_minutes"], 50);

    // Out-of-bounds daily focus goal (4 or 601) fails with 422
    for invalid in [4, 601] {
        let resp = app
            .clone()
            .oneshot(
                Request::put("/api/rewards/daily-focus-goal")
                    .header("origin", "http://localhost")
                    .header("cookie", &cookie)
                    .header("content-type", "application/json")
                    .body(Body::from(format!(
                        r#"{{"daily_focus_minutes":{invalid}}}"#
                    )))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }

    // Valid daily focus goal (90) persists and propagates into /api/rewards/summary
    let saved = app
        .clone()
        .oneshot(
            Request::put("/api/rewards/daily-focus-goal")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"daily_focus_minutes":90}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(saved.status(), StatusCode::OK);
    assert_eq!(json_body(saved).await["daily_focus_minutes"], 90);

    let rewards = app
        .clone()
        .oneshot(get_with_cookie("/api/rewards/summary", &cookie))
        .await
        .unwrap();
    let rewards_json = json_body(rewards).await;
    assert_eq!(rewards_json["daily_focus_minutes"], 90);
    let focus_mission = rewards_json["missions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == "focus-fifty")
        .unwrap();
    assert_eq!(focus_mission["target"], 90);

    // /api/focus/summary includes year_days array
    let focus = app
        .oneshot(get_with_cookie("/api/focus/summary", &cookie))
        .await
        .unwrap();
    assert_eq!(focus.status(), StatusCode::OK);
    let focus_json = json_body(focus).await;
    assert!(focus_json["year_days"].is_array());
}
