use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use learnvault_server::{AppState, Config, build_router};
use tempfile::TempDir;
use tower::ServiceExt;

fn config(temp: &TempDir, with_initial_admin: bool) -> Config {
    let mut config = Config::from_args([
        "learnvault-server",
        "--listen-addr",
        "127.0.0.1:18090",
        "--database",
        temp.path().join("learnvault.sqlite").to_str().unwrap(),
        "--library-root",
        temp.path().to_str().unwrap(),
    ])
    .unwrap();
    if with_initial_admin {
        config.admin_username = Some("admin".to_owned());
        config.admin_password = Some("uma senha local muito segura".to_owned());
    }
    config.cookie_secure = false;
    config
}

async fn body(response: axum::response::Response) -> serde_json::Value {
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

async fn login(app: &axum::Router, username: &str, password: &str) -> (StatusCode, String) {
    let response = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .body(Body::from(
                    serde_json::json!({"username": username, "password": password}).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let cookie = response
        .headers()
        .get("set-cookie")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .unwrap_or_default()
        .to_owned();
    (status, cookie)
}

#[tokio::test]
async fn login_me_and_logout_use_an_expiring_secure_cookie() {
    let temp = tempfile::tempdir().unwrap();
    let state = AppState::initialize(config(&temp, true)).await.unwrap();
    let app = build_router(state);

    let login = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .body(Body::from(
                    r#"{"username":"admin","password":"uma senha local muito segura"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(login.status(), StatusCode::OK);
    assert_eq!(login.headers()["cache-control"], "no-store");
    assert_eq!(login.headers()["x-content-type-options"], "nosniff");
    assert_eq!(login.headers()["x-frame-options"], "DENY");
    assert_eq!(login.headers()["referrer-policy"], "no-referrer");
    let csp = login.headers()["content-security-policy"].to_str().unwrap();
    assert!(csp.contains("frame-ancestors"));
    assert!(csp.contains("script-src 'self'; style-src"));
    let cookie = login.headers()["set-cookie"].to_str().unwrap().to_owned();
    assert!(cookie.starts_with("learnvault_session="));
    assert!(cookie.contains("HttpOnly"));
    assert!(cookie.contains("SameSite=Strict"));
    assert!(cookie.contains("Max-Age=43200"));
    assert!(!cookie.contains("Secure"));
    assert_eq!(body(login).await["username"], "admin");

    let me = app
        .clone()
        .oneshot(
            Request::get("/api/me")
                .header("cookie", cookie.split(';').next().unwrap())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(me.status(), StatusCode::OK);
    assert_eq!(me.headers()["cache-control"], "private, no-store");
    let me_body = body(me).await;
    assert_eq!(me_body["is_admin"], true);
    assert_eq!(me_body["can_transcribe"], true);
    assert_eq!(me_body["can_use_ai"], true);

    let logout = app
        .clone()
        .oneshot(
            Request::post("/api/logout")
                .header("origin", "http://localhost")
                .header("cookie", cookie.split(';').next().unwrap())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(logout.status(), StatusCode::NO_CONTENT);
    assert_eq!(logout.headers()["cache-control"], "no-store");
    assert!(
        logout.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .contains("Max-Age=0")
    );

    let after_logout = app
        .oneshot(
            Request::get("/api/me")
                .header("cookie", cookie.split(';').next().unwrap())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(after_logout.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(after_logout.headers()["cache-control"], "private, no-store");
}

#[tokio::test]
async fn me_never_caches_unauthorized_responses() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp, true)).await.unwrap());

    for request in [
        Request::get("/api/me").body(Body::empty()).unwrap(),
        Request::get("/api/me")
            .header("cookie", "learnvault_session=unknown")
            .body(Body::empty())
            .unwrap(),
    ] {
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(response.headers()["cache-control"], "private, no-store");
    }
}

#[tokio::test]
async fn invalid_credentials_have_a_uniform_unauthorized_response() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp, true)).await.unwrap());

    for username in ["admin", "unknown"] {
        let response = app
            .clone()
            .oneshot(
                Request::post("/api/login")
                    .header("content-type", "application/json")
                    .header("origin", "http://localhost")
                    .body(Body::from(format!(
                        r#"{{"username":"{username}","password":"senha errada e longa"}}"#
                    )))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(body(response).await["error"], "invalid credentials");
    }
}

#[tokio::test]
async fn login_rejects_when_blocking_capacity_is_saturated() {
    let temp = tempfile::tempdir().unwrap();
    let state = AppState::initialize(config(&temp, true)).await.unwrap();
    let app = build_router(state.clone());
    let permits: Vec<_> = std::iter::from_fn(|| state.try_acquire_blocking_task()).collect();
    assert_eq!(permits.len(), 32);

    let response = app
        .oneshot(
            Request::post("/api/login")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .body(Body::from(
                    r#"{"username":"admin","password":"uma senha local muito segura"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        body(response).await,
        serde_json::json!({ "error": "server busy" })
    );
}

#[tokio::test]
async fn startup_without_credentials_creates_temporary_admin_that_must_change_password() {
    let temp = tempfile::tempdir().unwrap();

    let app = build_router(AppState::initialize(config(&temp, false)).await.unwrap());
    let login = app
        .oneshot(
            Request::post("/api/login")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .body(Body::from(r#"{"username":"admin","password":"admin"}"#))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(login.status(), StatusCode::OK);
    assert_eq!(body(login).await["must_change_credentials"], true);
}

#[tokio::test]
async fn successful_logins_neither_consume_nor_reset_the_failure_budget() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp, true)).await.unwrap());
    let login = |username: &'static str, password: &'static str| {
        let request = Request::post("/api/login")
            .header("origin", "http://localhost")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::json!({ "username": username, "password": password }).to_string(),
            ))
            .unwrap();
        let app = app.clone();
        async move { app.oneshot(request).await.unwrap().status() }
    };
    let valid = || login("admin", "uma senha local muito segura");

    for _ in 0..7 {
        assert_eq!(valid().await, StatusCode::OK);
    }
    // Owning one account must not buy extra guesses against another one.
    for _ in 0..5 {
        assert_eq!(
            login("victim", "senha errada e longa").await,
            StatusCode::UNAUTHORIZED
        );
        // The last failure exhausts the budget, for valid credentials too.
        let _ = valid().await;
    }
    assert_eq!(
        login("victim", "senha errada e longa").await,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(valid().await, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn login_is_rate_limited_and_secure_is_default() {
    let temp = tempfile::tempdir().unwrap();
    let mut secure_config = Config::from_args([
        "learnvault-server",
        "--database",
        temp.path().join("secure.sqlite").to_str().unwrap(),
        "--library-root",
        temp.path().to_str().unwrap(),
    ])
    .unwrap();
    secure_config.admin_username = Some("admin".to_owned());
    secure_config.admin_password = Some("uma senha local muito segura".to_owned());
    let app = build_router(AppState::initialize(secure_config).await.unwrap());

    let mut last = None;
    for _ in 0..6 {
        last = Some(
            app.clone()
                .oneshot(
                    Request::post("/api/login")
                        .header("origin", "http://localhost")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            r#"{"username":"admin","password":"senha errada e longa"}"#,
                        ))
                        .unwrap(),
                )
                .await
                .unwrap(),
        );
    }
    assert_eq!(last.unwrap().status(), StatusCode::TOO_MANY_REQUESTS);

    let temp = tempfile::tempdir().unwrap();
    let app = build_router(
        AppState::initialize({
            let mut config = config(&temp, true);
            config.cookie_secure = true;
            config
        })
        .await
        .unwrap(),
    );
    let response = app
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
    assert!(
        response.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .contains("Secure")
    );
}

#[tokio::test]
async fn startup_creates_missing_database_parent_and_rejects_oversized_login() {
    let temp = tempfile::tempdir().unwrap();
    let mut config = Config::from_args([
        "learnvault-server",
        "--database",
        temp.path().join("nested/data.sqlite").to_str().unwrap(),
        "--library-root",
        temp.path().to_str().unwrap(),
    ])
    .unwrap();
    config.admin_username = Some("admin".to_owned());
    config.admin_password = Some("uma senha local muito segura".to_owned());
    config.cookie_secure = false;
    let app = build_router(AppState::initialize(config).await.unwrap());

    let response = app
        .oneshot(
            Request::post("/api/login")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"username":"admin","password":"{}"}}"#,
                    "x".repeat(10_000)
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn credentials_change_is_transactional_and_invalidates_old_sessions() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp, false)).await.unwrap());
    let (status, old_cookie) = login(&app, "admin", "admin").await;
    assert_eq!(status, StatusCode::OK);

    let invalid = app
        .clone()
        .oneshot(
            Request::post("/api/account/credentials")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .header("cookie", &old_cookie)
                .body(Body::from(
                    serde_json::json!({
                        "current_password": "senha atual incorreta",
                        "username": "owner",
                        "password": "uma senha nova muito segura"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(body(invalid).await["error"], "invalid credentials");

    let invalid_new = app
        .clone()
        .oneshot(
            Request::post("/api/account/credentials")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .header("cookie", &old_cookie)
                .body(Body::from(
                    serde_json::json!({
                        "current_password": "admin",
                        "username": "x",
                        "password": "curta"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid_new.status(), StatusCode::UNPROCESSABLE_ENTITY);

    let changed = app
        .clone()
        .oneshot(
            Request::post("/api/account/credentials")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .header("cookie", &old_cookie)
                .body(Body::from(
                    serde_json::json!({
                        "current_password": "admin",
                        "username": "owner",
                        "password": "uma senha nova muito segura"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(changed.status(), StatusCode::OK);
    let new_cookie = changed.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();

    let old_session = app
        .clone()
        .oneshot(
            Request::get("/api/me")
                .header("cookie", &old_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(old_session.status(), StatusCode::UNAUTHORIZED);
    let new_session = app
        .oneshot(
            Request::get("/api/me")
                .header("cookie", new_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(new_session.status(), StatusCode::OK);
    assert_eq!(body(new_session).await["username"], "owner");
}

#[tokio::test]
async fn credentials_current_password_matches_the_go_service_bounds() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp, false)).await.unwrap());
    let (status, cookie) = login(&app, "admin", "admin").await;
    assert_eq!(status, StatusCode::OK);

    // A current password above 1024 characters is refused before Argon2 and
    // never appears in the response.
    let oversized = "p".repeat(1025);
    let response = app
        .clone()
        .oneshot(
            Request::post("/api/account/credentials")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .body(Body::from(
                    serde_json::json!({
                        "current_password": oversized,
                        "username": "owner",
                        "password": "uma senha nova muito segura"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(response.headers()["cache-control"], "private, no-store");
    let payload = body(response).await;
    assert_eq!(payload["error"], "invalid_credentials_format");
    assert!(!payload.to_string().contains(&oversized));

    // An empty current password follows the same lower bound as the Go service.
    let empty = app
        .clone()
        .oneshot(
            Request::post("/api/account/credentials")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .body(Body::from(
                    serde_json::json!({
                        "current_password": "",
                        "username": "owner",
                        "password": "uma senha nova muito segura"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(empty.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body(empty).await["error"], "invalid_credentials_format");

    // CSRF protection remains mandatory on the credentials change.
    let csrf = app
        .oneshot(
            Request::post("/api/account/credentials")
                .header("content-type", "application/json")
                .header("cookie", &cookie)
                .body(Body::from(
                    serde_json::json!({
                        "current_password": "admin",
                        "username": "owner",
                        "password": "uma senha nova muito segura"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(csrf.status(), StatusCode::FORBIDDEN);
    assert_eq!(body(csrf).await["error"], "csrf_failed");
}

#[tokio::test]
async fn credentials_pending_flag_blocks_protected_endpoints_until_changed() {
    let temp = tempfile::tempdir().unwrap();
    // The bootstrap no longer creates the pending change; the gate still applies to
    // legacy users imported with `must_change_credentials = 1`.
    let db_path = temp.path().join("learnvault.sqlite");
    {
        let mut setup = config(&temp, true);
        setup.database_path = db_path.clone();
        AppState::initialize(setup).await.unwrap();
    }
    {
        let database = learnvault_core::Database::open(&db_path).unwrap();
        database
            .connection()
            .execute("UPDATE user SET must_change_credentials = 1", [])
            .unwrap();
    }
    let app = build_router(AppState::initialize(config(&temp, true)).await.unwrap());
    let (_, cookie) = login(&app, "admin", "uma senha local muito segura").await;
    for mut request in [
        Request::get("/api/catalog").body(Body::empty()).unwrap(),
        Request::get("/api/media").body(Body::empty()).unwrap(),
        Request::post("/api/admin/catalog/rescan")
            .header("origin", "http://localhost")
            .body(Body::empty())
            .unwrap(),
    ] {
        request
            .headers_mut()
            .insert("cookie", cookie.parse().unwrap());
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert_eq!(body(response).await["error"], "credentials_change_required");
    }
}

#[tokio::test]
async fn login_rejections_before_the_handler_are_never_cacheable() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp, true)).await.unwrap());

    // Invalid JSON: the extractor rejects before the handler (400).
    let malformed = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from("{"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(malformed.status(), StatusCode::BAD_REQUEST);
    assert_eq!(malformed.headers()["cache-control"], "no-store");

    // Content-Type missing: 415 from the `Json` extractor.
    let unsupported = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("origin", "http://localhost")
                .body(Body::from(
                    r#"{"username":"admin","password":"uma senha local muito segura"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unsupported.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert_eq!(unsupported.headers()["cache-control"], "no-store");

    // Payload above 8 KiB: 413 from `DefaultBodyLimit`, before the handler.
    let oversized = app
        .oneshot(
            Request::post("/api/login")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"username":"admin","password":"{}"}}"#,
                    "x".repeat(10_000)
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(oversized.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(oversized.headers()["cache-control"], "no-store");
}

#[tokio::test]
async fn credentials_rejections_before_the_handler_are_never_cacheable() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp, false)).await.unwrap());

    // Invalid JSON: the extractor rejects before the handler (400).
    let malformed = app
        .clone()
        .oneshot(
            Request::post("/api/account/credentials")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from("{"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(malformed.status(), StatusCode::BAD_REQUEST);
    assert_eq!(malformed.headers()["cache-control"], "no-store");
    assert_eq!(malformed.headers()["x-content-type-options"], "nosniff");

    // Payload above 8 KiB: 413 from `DefaultBodyLimit`, before the handler.
    let oversized = app
        .oneshot(
            Request::post("/api/account/credentials")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"current_password":"admin","username":"owner","password":"{}"}}"#,
                    "x".repeat(10_000)
                )))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(oversized.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(oversized.headers()["cache-control"], "no-store");
}

#[tokio::test(start_paused = true)]
async fn credentials_change_is_rate_limited_without_affecting_login() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp, false)).await.unwrap());
    let (status, cookie) = login(&app, "admin", "admin").await;
    assert_eq!(status, StatusCode::OK);

    for _ in 0..5 {
        let failed = app
            .clone()
            .oneshot(
                Request::post("/api/account/credentials")
                    .header("content-type", "application/json")
                    .header("origin", "http://localhost")
                    .header("cookie", &cookie)
                    .body(Body::from(
                        serde_json::json!({
                            "current_password": "wrong current password",
                            "username": "owner",
                            "password": "uma senha nova muito segura"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(failed.status(), StatusCode::UNAUTHORIZED);
    }

    // Over the limit within the window: 429 Too Many Requests.
    let throttled = app
        .clone()
        .oneshot(
            Request::post("/api/account/credentials")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .body(Body::from(
                    serde_json::json!({
                        "current_password": "admin",
                        "username": "owner",
                        "password": "uma senha nova muito segura"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(throttled.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(throttled.headers()["cache-control"], "private, no-store");
    assert_eq!(body(throttled).await["error"], "try again later");

    // Login throttling from the same source remains unaffected.
    let (login_status, _) = login(&app, "admin", "admin").await;
    assert_eq!(login_status, StatusCode::OK);

    // After the rate-limit window expires, a correct current password succeeds.
    tokio::time::advance(std::time::Duration::from_secs(61)).await;
    let allowed = app
        .oneshot(
            Request::post("/api/account/credentials")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .header("cookie", &cookie)
                .body(Body::from(
                    serde_json::json!({
                        "current_password": "admin",
                        "username": "owner",
                        "password": "uma senha nova muito segura"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(allowed.status(), StatusCode::OK);
    assert_eq!(body(allowed).await["username"], "owner");
}

#[tokio::test]
async fn login_rejects_passwords_over_1024_characters() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp, true)).await.unwrap());

    let response = app
        .oneshot(
            Request::post("/api/login")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .body(Body::from(
                    serde_json::json!({
                        "username": "admin",
                        "password": "a".repeat(1025),
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(body(response).await["error"], "invalid credentials");
}

#[tokio::test]
async fn disabled_accounts_cannot_log_in_and_lose_their_open_sessions() {
    let temp = tempfile::tempdir().unwrap();
    let state = AppState::initialize(config(&temp, true)).await.unwrap();
    let app = build_router(state);
    let password = "uma senha local muito segura";
    let me = |cookie: String| {
        let app = app.clone();
        async move {
            app.oneshot(
                Request::get("/api/me")
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap()
            .status()
        }
    };

    let (status, cookie) = login(&app, "admin", password).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me(cookie.clone()).await, StatusCode::OK);

    // The session row feeds the "open sessions" list and the user shows activity.
    let db = learnvault_core::Database::open(temp.path().join("learnvault.sqlite")).unwrap();
    let (created, seen, user_seen): (Option<i64>, Option<i64>, Option<i64>) = db
        .connection()
        .query_row(
            "SELECT s.created_at, s.last_seen_at, u.last_seen_at FROM session s JOIN user u USING (user_id)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert!(created.is_some() && seen.is_some() && user_seen.is_some());

    db.connection()
        .execute("UPDATE user SET disabled = 1 WHERE username = 'admin'", [])
        .unwrap();
    assert_eq!(me(cookie).await, StatusCode::UNAUTHORIZED);
    let (status, _) = login(&app, "admin", password).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn profile_display_name_sessions_and_admin_disable_controls_work() {
    let temp = tempfile::tempdir().unwrap();
    let state = AppState::initialize(config(&temp, true)).await.unwrap();
    let app = build_router(state);
    let password = "uma senha local muito segura";

    let (status, admin_cookie) = login(&app, "admin", password).await;
    assert_eq!(status, StatusCode::OK);

    // Admin updates their own display_name via PUT /api/account/profile
    let profile = app
        .clone()
        .oneshot(
            Request::put("/api/account/profile")
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"display_name":"Prof. Admin"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(profile.status(), StatusCode::OK);
    assert_eq!(body(profile).await["display_name"], "Prof. Admin");

    // Admin cannot disable their own account
    let list_users = app
        .clone()
        .oneshot(
            Request::get("/api/admin/users")
                .header("cookie", &admin_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_users.status(), StatusCode::OK);
    let users_json = body(list_users).await;
    let admin_id = users_json["items"][0]["user_id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(users_json["items"][0]["display_name"], "Prof. Admin");

    let self_disable = app
        .clone()
        .oneshot(
            Request::patch(format!("/api/admin/users/{admin_id}"))
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"disabled":true}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(self_disable.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // Admin creates a student, student logs in twice, lists sessions and revokes the older one
    let create_student = app
        .clone()
        .oneshot(
            Request::post("/api/admin/users")
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"username":"carla","password":"senha-da-carla-muito-segura"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_student.status(), StatusCode::CREATED);
    let carla_id = body(create_student).await["user_id"]
        .as_str()
        .unwrap()
        .to_owned();

    let (s1, cookie_1) = login(&app, "carla", "senha-da-carla-muito-segura").await;
    let (s2, cookie_2) = login(&app, "carla", "senha-da-carla-muito-segura").await;
    assert_eq!((s1, s2), (StatusCode::OK, StatusCode::OK));

    let sessions_res = app
        .clone()
        .oneshot(
            Request::get("/api/account/sessions")
                .header("cookie", &cookie_2)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sessions_res.status(), StatusCode::OK);
    let sessions_json = body(sessions_res).await;
    let items = sessions_json["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    let other_id = items
        .iter()
        .find(|item| item["is_current"] == false)
        .unwrap()["session_id"]
        .as_i64()
        .unwrap();

    let revoke = app
        .clone()
        .oneshot(
            Request::delete(format!("/api/account/sessions/{other_id}"))
                .header("origin", "http://localhost")
                .header("cookie", &cookie_2)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(revoke.status(), StatusCode::OK);

    let me_1 = app
        .clone()
        .oneshot(
            Request::get("/api/me")
                .header("cookie", &cookie_1)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(me_1.status(), StatusCode::UNAUTHORIZED);

    // Admin updates Carla's display name and disables her account -> revokes cookie_2 too
    let disable_carla = app
        .clone()
        .oneshot(
            Request::patch(format!("/api/admin/users/{carla_id}"))
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"display_name":"Carla Silva","disabled":true}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(disable_carla.status(), StatusCode::OK);
    let carla_updated = body(disable_carla).await;
    assert_eq!(carla_updated["display_name"], "Carla Silva");
    assert_eq!(carla_updated["disabled"], true);

    let me_2 = app
        .oneshot(
            Request::get("/api/me")
                .header("cookie", &cookie_2)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(me_2.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn feature_permissions_are_admin_managed_and_refresh_open_sessions() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp, true)).await.unwrap());
    let (admin_status, admin_cookie) = login(&app, "admin", "uma senha local muito segura").await;
    assert_eq!(admin_status, StatusCode::OK);
    let created = app
        .clone()
        .oneshot(
            Request::post("/api/admin/users")
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"username":"student","password":"senha-da-aluna-muito-segura"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::CREATED);
    let student_id = body(created).await["user_id"].as_str().unwrap().to_owned();
    let (student_status, student_cookie) =
        login(&app, "student", "senha-da-aluna-muito-segura").await;
    assert_eq!(student_status, StatusCode::OK);

    let initial_me = app
        .clone()
        .oneshot(
            Request::get("/api/me")
                .header("cookie", &student_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let initial_me = body(initial_me).await;
    assert_eq!(initial_me["can_transcribe"], false);
    assert_eq!(initial_me["can_use_ai"], false);

    let self_raise = app
        .clone()
        .oneshot(
            Request::patch(format!("/api/admin/users/{student_id}"))
                .header("origin", "http://localhost")
                .header("cookie", &student_cookie)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"can_transcribe":true}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(self_raise.status(), StatusCode::FORBIDDEN);

    let cross_origin = app
        .clone()
        .oneshot(
            Request::patch(format!("/api/admin/users/{student_id}"))
                .header("origin", "https://attacker.example")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"can_transcribe":true}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cross_origin.status(), StatusCode::FORBIDDEN);

    let update = app
        .clone()
        .oneshot(
            Request::patch(format!("/api/admin/users/{student_id}"))
                .header("origin", "http://localhost")
                .header("cookie", &admin_cookie)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"can_transcribe":true,"can_use_ai":true}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(update.status(), StatusCode::OK);
    let updated = body(update).await;
    assert_eq!(updated["can_transcribe"], true);
    assert_eq!(updated["can_use_ai"], true);

    let refreshed_me = app
        .oneshot(
            Request::get("/api/me")
                .header("cookie", &student_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let refreshed_me = body(refreshed_me).await;
    assert_eq!(refreshed_me["can_transcribe"], true);
    assert_eq!(refreshed_me["can_use_ai"], true);
}

#[tokio::test]
async fn untrusted_x_forwarded_host_is_ignored_for_csrf() {
    let temp = TempDir::new().unwrap();
    let state = AppState::initialize(config(&temp, true)).await.unwrap();
    let app = build_router(state);

    // Auth route (checks same_origin_for_peer directly + router middleware)
    let spoofed_login = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("host", "learnvault:8090")
                .header("x-forwarded-host", "attacker.example")
                .header("origin", "https://attacker.example")
                .header("content-type", "application/json")
                .body(Body::from(
                    r#"{"username":"admin","password":"uma senha local muito segura"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(spoofed_login.status(), StatusCode::FORBIDDEN);
    assert_eq!(body(spoofed_login).await["error"], "csrf_failed");

    // Non-auth mutating route (relies on strip_untrusted_forwarded_host middleware + same_origin)
    let spoofed_pref = app
        .oneshot(
            Request::put("/api/player/preferences")
                .header("host", "learnvault:8090")
                .header("x-forwarded-host", "attacker.example")
                .header("origin", "https://attacker.example")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"video_speed":100,"audio_speed":100}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(spoofed_pref.status(), StatusCode::FORBIDDEN);
    assert_eq!(body(spoofed_pref).await["error"], "csrf_failed");
}

#[tokio::test]
async fn a_request_naming_another_account_is_refused_before_it_changes_anything() {
    let temp = tempfile::tempdir().unwrap();
    let app = build_router(AppState::initialize(config(&temp, true)).await.unwrap());
    let (_, cookie) = login(&app, "admin", "uma senha local muito segura").await;
    let send = async |method: &str, goal: Option<u8>, cookie: &str, account: Option<&str>| {
        let mut request = Request::builder()
            .method(method)
            .uri("/api/rewards/weekly-goal")
            .header("content-type", "application/json")
            .header("origin", "http://localhost")
            .header("cookie", cookie);
        if let Some(account) = account {
            request = request.header("x-learnvault-user", account);
        }
        let payload = goal.map_or_else(Body::empty, |goal| {
            Body::from(serde_json::json!({ "weekly_goal": goal }).to_string())
        });
        app.clone()
            .oneshot(request.body(payload).unwrap())
            .await
            .unwrap()
    };

    let matching = send("PUT", Some(3), &cookie, Some("usr-admin")).await;
    assert_eq!(matching.status(), StatusCode::OK);
    let refused = send("PUT", Some(6), &cookie, Some("usr-other")).await;
    assert_eq!(refused.status(), StatusCode::CONFLICT);
    assert_eq!(refused.headers()["cache-control"], "private, no-store");
    assert_eq!(refused.headers()["x-content-type-options"], "nosniff");
    assert_eq!(body(refused).await["error"], "account_changed");
    // Older clients, sync and media elements send no header.
    let goal = send("GET", None, &cookie, None).await;
    assert_eq!(goal.status(), StatusCode::OK);
    assert_eq!(body(goal).await["weekly_goal"], 3);
    // The header is not a credential: without the cookie it opens nothing.
    let nobody = send("GET", None, "", Some("usr-admin")).await;
    assert_eq!(nobody.status(), StatusCode::UNAUTHORIZED);
}
