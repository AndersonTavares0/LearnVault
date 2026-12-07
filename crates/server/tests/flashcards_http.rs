//! HTTP tests of personal study cards with spaced repetition (Flashcards).
//!
//! Validates authentication, CSRF (same-origin), card creation, listing by due date,
//! editing, deletion, review with spaced scheduling (Again/Good) and strict isolation between users.

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use learnvault_core::Database;
use learnvault_server::{AppState, Config, build_router, hash_password};
use tempfile::TempDir;
use tower::ServiceExt;

const ADMIN: &str = "admin";
const ADMIN_PASSWORD: &str = "senha-admin-longa-e-segura";
const STUDENT: &str = "estudante";
const STUDENT_PASSWORD: &str = "senha-aluno-longa-e-segura";
const STUDENT_ID: &str = "usr-estudante-cards";

fn test_config(temp: &TempDir) -> Config {
    let mut config = Config::from_args([
        "learnvault-server",
        "--database",
        temp.path().join("flashcards.sqlite").to_str().unwrap(),
        "--library-root",
        temp.path().to_str().unwrap(),
    ])
    .unwrap();
    config.admin_username = Some(ADMIN.to_owned());
    config.admin_password = Some(ADMIN_PASSWORD.to_owned());
    config.cookie_secure = false;
    config
}

fn seed_database(temp: &TempDir) {
    let db = Database::open(temp.path().join("flashcards.sqlite")).unwrap();
    db.connection()
        .execute_batch(
            "INSERT INTO library (library_id, available) VALUES ('lib-1', 1);
             INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
             VALUES ('media-1', 'lib-1', 'curso/aula1.mp4', 'curso/aula1.mp4', 1024, 1760000000, 'available');",
        )
        .unwrap();

    let student_hash = hash_password(STUDENT_PASSWORD).unwrap();
    db.connection()
        .execute_batch(&format!(
            "INSERT INTO user (user_id, username, password_hash, is_admin, created_at, must_change_credentials)
             VALUES ('{STUDENT_ID}', '{STUDENT}', '{student_hash}', 0, 1, 0);"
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
    assert_eq!(response.status(), StatusCode::OK);
    response
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned()
}

#[tokio::test]
async fn flashcards_endpoints_require_authentication() {
    let temp = TempDir::new().unwrap();
    let config = test_config(&temp);
    seed_database(&temp);
    let state = AppState::initialize(config).await.unwrap();
    let app = build_router(state);

    // Listing without a cookie
    let list = app
        .clone()
        .oneshot(
            Request::get("/api/study/flashcards?media_id=media-1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list.status(), StatusCode::UNAUTHORIZED);

    // Creation without a cookie
    let create = app
        .clone()
        .oneshot(
            Request::post("/api/study/flashcards")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"media_id":"media-1","front":"F","back":"V"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create.status(), StatusCode::UNAUTHORIZED);

    // Edit without a cookie
    let update = app
        .clone()
        .oneshot(
            Request::put("/api/study/flashcards/card-123")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"front":"F2","back":"V2"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(update.status(), StatusCode::UNAUTHORIZED);

    // Deletion without a cookie
    let delete = app
        .clone()
        .oneshot(
            Request::delete("/api/study/flashcards/card-123")
                .header("origin", "http://localhost")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(delete.status(), StatusCode::UNAUTHORIZED);

    // Review without a cookie
    let review = app
        .clone()
        .oneshot(
            Request::post("/api/study/flashcards/card-123/review")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"rating":"good"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(review.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn flashcards_mutations_require_csrf_same_origin() {
    let temp = TempDir::new().unwrap();
    let config = test_config(&temp);
    seed_database(&temp);
    let state = AppState::initialize(config).await.unwrap();
    let app = build_router(state);
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;

    // POST without an origin header
    let create = app
        .clone()
        .oneshot(
            Request::post("/api/study/flashcards")
                .header("cookie", &cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"media_id":"media-1","front":"F","back":"V"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create.status(), StatusCode::FORBIDDEN);

    // POST with a malicious origin
    let evil = app
        .clone()
        .oneshot(
            Request::post("/api/study/flashcards")
                .header("cookie", &cookie)
                .header("origin", "http://evil-tracker.com")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"media_id":"media-1","front":"F","back":"V"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(evil.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn flashcards_crud_and_review_flow() {
    let temp = TempDir::new().unwrap();
    let config = test_config(&temp);
    seed_database(&temp);
    let state = AppState::initialize(config).await.unwrap();
    let app = build_router(state);

    let admin_cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let student_cookie = login(&app, STUDENT, STUDENT_PASSWORD).await;

    // 1. Create a card for the learner
    let create_resp = app
        .clone()
        .oneshot(
            Request::post("/api/study/flashcards")
                .header("cookie", &student_cookie)
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"media_id":"media-1","front":"O que é TDD?","back":"Desenvolvimento orientado a testes (Red-Green-Refactor).","position_seconds":125}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_resp.status(), StatusCode::CREATED);
    let body = create_resp.into_body().collect().await.unwrap().to_bytes();
    let card: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let card_id = card["card_id"].as_str().unwrap().to_owned();
    assert_eq!(card["front"], "O que é TDD?");
    assert_eq!(card["interval_days"], 0);
    assert_eq!(card["position_seconds"], 125);

    // 2. List the learner's cards
    let list_resp = app
        .clone()
        .oneshot(
            Request::get("/api/study/flashcards?media_id=media-1")
                .header("cookie", &student_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_resp.status(), StatusCode::OK);
    let list_body = list_resp.into_body().collect().await.unwrap().to_bytes();
    let list_json: serde_json::Value = serde_json::from_slice(&list_body).unwrap();
    assert_eq!(list_json["items"].as_array().unwrap().len(), 1);
    assert_eq!(list_json["items"][0]["position_seconds"], 125);

    // 3. Isolation: Admin does not see the learner's cards
    let admin_list_resp = app
        .clone()
        .oneshot(
            Request::get("/api/study/flashcards?media_id=media-1")
                .header("cookie", &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let admin_body = admin_list_resp
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes();
    let admin_json: serde_json::Value = serde_json::from_slice(&admin_body).unwrap();
    assert_eq!(admin_json["items"].as_array().unwrap().len(), 0);

    // 4. Review the card (Good): the interval goes from 0 to 1 day
    let review_resp = app
        .clone()
        .oneshot(
            Request::post(format!("/api/study/flashcards/{card_id}/review"))
                .header("cookie", &student_cookie)
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"rating":"good"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(review_resp.status(), StatusCode::OK);
    let rev_body = review_resp.into_body().collect().await.unwrap().to_bytes();
    let rev_json: serde_json::Value = serde_json::from_slice(&rev_body).unwrap();
    assert_eq!(rev_json["interval_days"], 1);

    // 5. Review the card with 'again': the interval resets to 0
    let again_resp = app
        .clone()
        .oneshot(
            Request::post(format!("/api/study/flashcards/{card_id}/review"))
                .header("cookie", &student_cookie)
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"rating":"again"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(again_resp.status(), StatusCode::OK);
    let again_body = again_resp.into_body().collect().await.unwrap().to_bytes();
    let again_json: serde_json::Value = serde_json::from_slice(&again_body).unwrap();
    assert_eq!(again_json["interval_days"], 0);

    // 6. Update the card's text
    let update_resp = app
        .clone()
        .oneshot(
            Request::put(format!("/api/study/flashcards/{card_id}"))
                .header("cookie", &student_cookie)
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"front":"O que é TDD? (atualizado)","back":"Test-Driven Development."}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(update_resp.status(), StatusCode::OK);
    let up_body = update_resp.into_body().collect().await.unwrap().to_bytes();
    let up_json: serde_json::Value = serde_json::from_slice(&up_body).unwrap();
    assert_eq!(up_json["front"], "O que é TDD? (atualizado)");

    // 7. Delete the card
    let del_resp = app
        .clone()
        .oneshot(
            Request::delete(format!("/api/study/flashcards/{card_id}"))
                .header("cookie", &student_cookie)
                .header("origin", "http://localhost")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_resp.status(), StatusCode::NO_CONTENT);

    // Confirm the deletion in the listing
    let list_after = app
        .clone()
        .oneshot(
            Request::get("/api/study/flashcards?media_id=media-1")
                .header("cookie", &student_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let after_body = list_after.into_body().collect().await.unwrap().to_bytes();
    let after_json: serde_json::Value = serde_json::from_slice(&after_body).unwrap();
    assert_eq!(after_json["items"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn max_size_multibyte_cards_fit_and_oversized_bodies_get_a_json_413() {
    let temp = TempDir::new().unwrap();
    let config = test_config(&temp);
    seed_database(&temp);
    {
        let db = Database::open(temp.path().join("flashcards.sqlite")).unwrap();
        db.connection()
            .execute_batch(
                "INSERT OR IGNORE INTO library (library_id, available) VALUES ('library-1', 1);
                 INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
                 VALUES ('media-reg', 'library-1', 'curso/aula-reg.mp4', 'curso/aula-reg.mp4', 1024, 1760000000, 'available');",
            )
            .unwrap();
    }
    let app = build_router(AppState::initialize(config).await.unwrap());
    let cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let post = |body: String| {
        let app = app.clone();
        let cookie = cookie.clone();
        async move {
            app.oneshot(
                Request::post("/api/study/flashcards")
                    .header("origin", "http://localhost")
                    .header("content-type", "application/json")
                    .header("cookie", cookie)
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap()
        }
    };

    let side = "😀".repeat(4000);
    let ok = post(format!(
        r#"{{"media_id":"media-1","front":"{side}","back":"{side}"}}"#
    ))
    .await;
    assert_eq!(ok.status(), StatusCode::CREATED);

    let huge = "a".repeat(70 * 1024);
    let rejected = post(format!(
        r#"{{"media_id":"media-1","front":"{huge}","back":"x"}}"#
    ))
    .await;
    assert_eq!(rejected.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let body = rejected.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap()["error"],
        "payload_too_large"
    );
}

#[tokio::test]
async fn flashcard_suspend_reset_undo_and_period_stats_work_end_to_end() {
    let temp = TempDir::new().unwrap();
    let config = test_config(&temp);
    seed_database(&temp);
    {
        let db = Database::open(temp.path().join("flashcards.sqlite")).unwrap();
        db.connection()
            .execute_batch(
                "INSERT OR IGNORE INTO library (library_id, available) VALUES ('library-1', 1);
                 INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
                 VALUES ('media-reg', 'library-1', 'curso/aula-reg.mp4', 'curso/aula-reg.mp4', 1024, 1760000000, 'available');",
            )
            .unwrap();
    }
    let app = build_router(AppState::initialize(config).await.unwrap());
    let admin_cookie = login(&app, ADMIN, ADMIN_PASSWORD).await;
    let student_cookie = login(&app, STUDENT, STUDENT_PASSWORD).await;

    let created = app
        .clone()
        .oneshot(
            Request::post("/api/study/flashcards")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .header("cookie", &admin_cookie)
                .body(Body::from(
                    r#"{"media_id":"media-reg","front":"Q","back":"A"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);
    let created_json: serde_json::Value =
        serde_json::from_slice(&created.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let card_id = created_json["card_id"].as_str().unwrap().to_owned();
    assert_eq!(created_json["suspended"], false);
    assert_eq!(created_json["lapses"], 0);

    // Review "good" once, then "again" once -> lapses increments and interval becomes 1
    let review_good = app
        .clone()
        .oneshot(
            Request::post(format!("/api/study/flashcards/{card_id}/review"))
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .header("cookie", &admin_cookie)
                .body(Body::from(r#"{"rating":"good"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(review_good.status(), StatusCode::OK);
    let good_json: serde_json::Value =
        serde_json::from_slice(&review_good.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    let good_due = good_json["next_due"].as_i64().unwrap();
    let good_interval = good_json["interval_days"].as_i64().unwrap();
    assert!(good_interval >= 1);

    let review_again = app
        .clone()
        .oneshot(
            Request::post(format!("/api/study/flashcards/{card_id}/review"))
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .header("cookie", &admin_cookie)
                .body(Body::from(r#"{"rating":"again"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(review_again.status(), StatusCode::OK);
    let again_json: serde_json::Value =
        serde_json::from_slice(&review_again.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(again_json["lapses"], 1);

    // Stats report 2 reviews across today/week/month/year/total
    let stats_resp = app
        .clone()
        .oneshot(
            Request::get("/api/study/flashcards/stats")
                .header("cookie", &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stats_resp.status(), StatusCode::OK);
    let stats_json: serde_json::Value =
        serde_json::from_slice(&stats_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(stats_json["today"], 2);
    assert_eq!(stats_json["total"], 2);

    // Owner undo restores prior state (interval, next_due, lapses=0); other users get 404
    let other_undo = app
        .clone()
        .oneshot(
            Request::post(format!("/api/study/flashcards/{card_id}/undo"))
                .header("origin", "http://localhost")
                .header("cookie", &student_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(other_undo.status(), StatusCode::NOT_FOUND);

    let undo_resp = app
        .clone()
        .oneshot(
            Request::post(format!("/api/study/flashcards/{card_id}/undo"))
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(undo_resp.status(), StatusCode::OK);
    let undone: serde_json::Value =
        serde_json::from_slice(&undo_resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(undone["lapses"], 0);
    assert_eq!(undone["interval_days"], good_interval);
    assert_eq!(undone["next_due"], good_due);

    // Suspend removes card from due count even after reset makes it due now
    let reset_resp = app
        .clone()
        .oneshot(
            Request::post(format!("/api/study/flashcards/{card_id}/reset"))
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reset_resp.status(), StatusCode::OK);
    let reset_json: serde_json::Value =
        serde_json::from_slice(&reset_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(reset_json["interval_days"], 0);
    assert_eq!(reset_json["lapses"], 0);

    let due_before = app
        .clone()
        .oneshot(
            Request::get("/api/study/flashcards/due")
                .header("cookie", &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let due_before_json: serde_json::Value =
        serde_json::from_slice(&due_before.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(due_before_json["due"], 1);

    let suspend_resp = app
        .clone()
        .oneshot(
            Request::post(format!("/api/study/flashcards/{card_id}/suspend"))
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .header("cookie", &admin_cookie)
                .body(Body::from(r#"{"suspended":true}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(suspend_resp.status(), StatusCode::OK);
    let susp_json: serde_json::Value =
        serde_json::from_slice(&suspend_resp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(susp_json["suspended"], true);

    let due_after = app
        .oneshot(
            Request::get("/api/study/flashcards/due")
                .header("cookie", &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let due_after_json: serde_json::Value =
        serde_json::from_slice(&due_after.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(due_after_json["due"], 0);
}
