//! LearnVault HTTP server.

#![forbid(unsafe_code)]

use std::io::Write;

mod ai;
mod auth;
mod auto_backup;
mod avatars;
mod backup;
mod backup_crypto;
mod catalog;
mod config;
mod courses;
mod covers;
mod failed_probes;
mod health;
mod indexing;
mod media;
mod ordering;
mod player;
mod reviews;
mod search;
mod secret;
mod smb;
mod source_dns;
mod source_roots;
mod sources;
mod spa;
mod state;
mod stream;
mod study;
mod sync;
mod transcode;
mod transcription;
mod update;
mod webdav;

pub use ai::AiConfig;
pub use auth::{
    AuthError, generate_session_token, hash_password, hash_session_token,
    validate_current_password, validate_password, validate_username, verify_password,
};
pub use backup::{execute_backup, execute_restore};
pub use config::{
    BackupOptions, Command, Config, ConfigError, RestoreOptions, TranscriptionConfig, parse_command,
};
pub use learnvault_core::{LegacyImportOptions, LegacyImportReport, import_go_database};
pub use state::{AppState, StateError};

use std::{future::Future, time::Duration};

use axum::{
    Router,
    extract::{DefaultBodyLimit, Request},
    http::{
        StatusCode,
        header::{CACHE_CONTROL, HeaderName, HeaderValue},
    },
    middleware::{Next, from_fn, from_fn_with_state, map_response},
    response::{IntoResponse, Response},
    routing::{get, post},
    serve::{ListenerExt, TapIo},
};
use tokio::net::{TcpListener, TcpStream};
use tower::ServiceBuilder;
use tower_http::{
    CompressionLevel,
    compression::{CompressionLayer, predicate::SizeAbove},
};

/// Version shown by builds that carry neither an injected version nor a real manifest version.
pub const DEV_VERSION: &str = "dev";

/// Picks the version identity: an injected release version wins; the workspace manifest's
/// placeholder `0.0.0` (source builds) is reported as `dev` instead of a misleading number.
const fn resolve_version(injected: Option<&'static str>, manifest: &'static str) -> &'static str {
    match injected {
        Some(version) if !version.is_empty() => version,
        _ if matches!(manifest.as_bytes(), b"0.0.0") => DEV_VERSION,
        _ => manifest,
    }
}

/// Version identity of the server: Release Please owns the release version;
/// the manifest's `0.0.0` must never be published, and packaged builds inject the version.
pub const VERSION: &str = resolve_version(
    option_env!("LEARNVAULT_BUILD_VERSION"),
    env!("CARGO_PKG_VERSION"),
);

/// Assembles the server's minimal public routes.
pub fn build_router(state: AppState) -> Router {
    let inline_script_hashes = state.inline_script_hashes.clone();
    let inline_style_hashes = state.inline_style_hashes.clone();
    // Opt-in per route, only for large JSON lists that neither echo the request nor carry a
    // credential (BREACH). Media, covers, backups, search and account routes stay as they are;
    // the SPA files have their own compress-once path in `spa`.
    let compressed = CompressionLayer::new()
        .quality(CompressionLevel::Fastest)
        .compress_when(SizeAbove::new(1024));
    Router::new()
        .route("/api/healthz", get(health::healthz))
        .route("/api/login", axum::routing::post(auth::login))
        .route("/api/me", get(auth::me))
        .route("/api/logout", axum::routing::post(auth::logout))
        .route(
            "/api/account/credentials",
            axum::routing::post(auth::credentials),
        )
        .route(
            "/api/account/profile",
            axum::routing::put(auth::update_profile),
        )
        .route("/api/account/sessions", get(auth::list_sessions))
        .route(
            "/api/account/sessions/{id}",
            axum::routing::delete(auth::revoke_session),
        )
        .route(
            "/api/admin/users",
            get(auth::list_users).post(auth::create_user),
        )
        .route(
            "/api/admin/users/{id}/courses",
            axum::routing::put(auth::set_user_courses),
        )
        .route(
            "/api/admin/users/{id}",
            axum::routing::patch(auth::update_user).delete(auth::delete_user),
        )
        .route(
            "/api/catalog",
            get(catalog::catalog).layer(compressed.clone()),
        )
        .route("/api/search", get(search::search))
        .route("/api/ai", get(ai::status))
        .route(
            "/api/ai/ask",
            post(ai::ask).layer(DefaultBodyLimit::max(ai::BODY_LIMIT)),
        )
        .route(
            "/api/ai/flashcards",
            post(ai::flashcards).layer(DefaultBodyLimit::max(ai::BODY_LIMIT)),
        )
        .route("/api/indexing", get(indexing::status))
        .route("/api/indexing/cancel", post(indexing::cancel))
        .route("/api/admin/catalog/rescan", post(catalog::rescan))
        .route("/api/admin/catalog/rescan/{id}", get(catalog::rescan_job))
        .route("/api/admin/courses", post(courses::import))
        .route(
            "/api/admin/courses/{id}",
            axum::routing::delete(courses::remove),
        )
        .route(
            "/api/admin/courses/{id}/cover",
            axum::routing::put(covers::put_cover).delete(covers::delete_cover),
        )
        .route(
            "/api/admin/courses/{id}/description",
            axum::routing::put(courses::set_description),
        )
        .route(
            "/api/admin/courses/{id}/title",
            axum::routing::put(courses::set_title),
        )
        .route(
            "/api/admin/courses/{id}/order",
            axum::routing::put(ordering::put_order)
                .delete(ordering::reset_order)
                .layer(DefaultBodyLimit::max(catalog::ORDER_BODY_LIMIT)),
        )
        .route("/api/courses/{id}/cover", get(covers::get_cover))
        .route("/api/admin/media/{id}/impact", get(media::impact))
        .route(
            "/api/admin/media/{id}",
            axum::routing::delete(media::remove_media),
        )
        .route(
            "/api/admin/media/{id}/transcription",
            axum::routing::delete(transcription::delete_track),
        )
        .route(
            "/api/media/{id}/transcription",
            get(transcription::status)
                .post(transcription::start)
                .delete(transcription::cancel),
        )
        .route(
            "/api/media/{id}/transcription.vtt",
            get(transcription::track),
        )
        .route("/api/media", get(media::media).head(media::media))
        .route(
            "/api/media/capabilities",
            get(transcode::media_capabilities),
        )
        .route(
            "/api/media/transcode",
            get(transcode::media_transcode).head(transcode::media_transcode),
        )
        .route("/api/study/recent", get(study::recent))
        .route(
            "/api/study/state",
            get(study::state).layer(compressed.clone()),
        )
        .route("/api/study/summary", get(study::summary))
        // The sync batch carries up to 200 operations with note text, so it
        // has a limit of its own, far above the default of the small routes.
        .route(
            "/api/sync/push",
            post(sync::push).layer(DefaultBodyLimit::max(4 * 1024 * 1024)),
        )
        .route("/api/sync/pull", get(sync::pull))
        .route("/api/sync/media", get(sync::media))
        .route("/api/study/progress", get(study::progress))
        .route("/api/study/position", post(study::record_position))
        .route("/api/study/completed", post(study::set_completed))
        .route("/api/study/favorites", get(study::list_favorites))
        .route(
            "/api/study/favorites/course",
            post(study::set_course_favorite),
        )
        .route(
            "/api/study/favorites/lesson",
            post(study::set_lesson_favorite),
        )
        .route("/api/study/capabilities", get(study::capabilities))
        .route(
            "/api/player/preferences",
            get(player::read).put(player::write),
        )
        .route(
            "/api/study/notes",
            get(study::list_notes)
                .layer(compressed.clone())
                .post(study::create_note)
                .layer(DefaultBodyLimit::max(STUDY_TEXT_BODY_LIMIT)),
        )
        .route(
            "/api/study/notes/{id}",
            axum::routing::put(study::update_note)
                .delete(study::delete_note)
                .layer(DefaultBodyLimit::max(STUDY_TEXT_BODY_LIMIT)),
        )
        .route(
            "/api/study/bookmarks",
            get(study::list_bookmarks)
                .post(study::create_bookmark)
                .layer(DefaultBodyLimit::max(STUDY_TEXT_BODY_LIMIT)),
        )
        .route(
            "/api/study/bookmarks/{id}",
            axum::routing::delete(study::delete_bookmark),
        )
        // Up to 200 rectangles plus the marked text and a note: well under 128 KiB.
        .route(
            "/api/study/pdf-annotations",
            get(study::list_pdf_annotations)
                .post(study::create_pdf_annotation)
                .layer(DefaultBodyLimit::max(128 * 1024)),
        )
        .route(
            "/api/study/pdf-annotations/{id}",
            axum::routing::put(study::update_pdf_annotation)
                .delete(study::delete_pdf_annotation)
                .layer(DefaultBodyLimit::max(128 * 1024)),
        )
        .route(
            "/api/study/flashcards",
            get(study::list_flashcards)
                .layer(compressed)
                .post(study::create_flashcard)
                .layer(DefaultBodyLimit::max(STUDY_TEXT_BODY_LIMIT)),
        )
        .route(
            "/api/study/flashcards/{id}",
            axum::routing::put(study::update_flashcard)
                .delete(study::delete_flashcard)
                .layer(DefaultBodyLimit::max(STUDY_TEXT_BODY_LIMIT)),
        )
        .route(
            "/api/study/flashcards/{id}/review",
            post(study::review_flashcard).layer(DefaultBodyLimit::max(16 * 1024)),
        )
        .route(
            "/api/study/flashcards/{id}/suspend",
            post(study::suspend_flashcard),
        )
        .route(
            "/api/study/flashcards/{id}/reset",
            post(study::reset_flashcard),
        )
        .route(
            "/api/study/flashcards/{id}/undo",
            post(study::undo_flashcard_review),
        )
        .route("/api/study/flashcards/{id}/reviews", get(reviews::history))
        .route("/api/study/flashcards/due", get(reviews::due_count))
        .route("/api/study/flashcards/stats", get(reviews::review_stats))
        .route(
            "/api/focus/sessions",
            get(study::list_focus_sessions).post(study::record_focus_session),
        )
        .route("/api/focus/summary", get(study::focus_summary))
        .route("/api/rewards/summary", get(study::reward_summary))
        .route(
            "/api/rewards/missions/{mission_id}/claim",
            post(study::claim_mission),
        )
        .route(
            "/api/rewards/weekly-goal",
            get(study::weekly_goal).put(study::set_weekly_goal),
        )
        .route(
            "/api/rewards/daily-focus-goal",
            get(study::daily_focus_goal).put(study::set_daily_focus_goal),
        )
        .route(
            "/api/user/avatar",
            get(avatars::get_avatar)
                .put(avatars::put_avatar)
                .delete(avatars::delete_avatar)
                .layer(DefaultBodyLimit::max(avatars::MAX_AVATAR_BYTES)),
        )
        .route(
            "/api/admin/sources",
            get(sources::list).post(sources::create),
        )
        .route(
            "/api/admin/sources/{id}",
            axum::routing::delete(sources::remove),
        )
        .route("/api/admin/sources/{id}/test", post(sources::test))
        .route("/api/admin/sources/{id}/scan", post(sources::scan))
        .route("/api/admin/sources/{id}/browse", get(source_roots::browse))
        .route(
            "/api/admin/sources/{id}/roots",
            get(source_roots::list).post(source_roots::create),
        )
        .route(
            "/api/admin/sources/{id}/roots/{root_id}",
            axum::routing::delete(source_roots::remove),
        )
        .route("/api/admin/backup", get(backup::download_backup))
        .route("/api/admin/backup/automatic", get(auto_backup::status))
        .route(
            "/api/admin/backup/encrypted",
            post(backup::download_encrypted_backup),
        )
        .route(
            "/api/admin/backup/restore",
            post(backup::restore_backup).layer(DefaultBodyLimit::max(
                usize::try_from(backup::MAX_RESTORE_BYTES).unwrap_or(usize::MAX),
            )),
        )
        .route("/api/update", get(update::update))
        .route("/api/update/history", get(update::update_history))
        .fallback(spa::serve)
        .layer(DefaultBodyLimit::max(8 * 1024))
        .layer(from_fn_with_state(
            state.clone(),
            auth::refuse_other_account,
        ))
        .layer(map_response(move |response| {
            security_headers(
                response,
                inline_script_hashes.clone(),
                inline_style_hashes.clone(),
            )
        }))
        .layer(from_fn(auth::strip_untrusted_forwarded_host))
        .layer(from_fn(api_cache_headers))
        .with_state(state)
}

/// A source scan walks a remote tree and has its own 600 s limit; the request limit must not cut it short.
const SOURCE_SCAN_REQUEST_TIMEOUT: Duration = Duration::from_secs(610);
/// Full database backup generation runs synchronously; allow larger databases without timing out at 30 s.
const BACKUP_REQUEST_TIMEOUT: Duration = Duration::from_secs(300);

fn with_request_limits(router: Router, timeout: Duration) -> Router {
    router.layer(
        ServiceBuilder::new()
            .layer(from_fn(api_cache_headers))
            .layer(from_fn(move |request: Request, next: Next| async move {
                let path = request.uri().path();
                let is_scan = (path.starts_with("/api/admin/sources/") && path.ends_with("/scan"))
                    || path == "/api/admin/catalog/rescan";
                let limit = if is_scan {
                    timeout.max(SOURCE_SCAN_REQUEST_TIMEOUT)
                } else if path.starts_with("/api/ai/") {
                    // Bounds the wait for an answer; a streamed body is timed by the AI module.
                    timeout.max(ai::REQUEST_TIMEOUT)
                } else if path.starts_with("/api/admin/backup") {
                    timeout.max(BACKUP_REQUEST_TIMEOUT)
                } else {
                    timeout
                };
                match tokio::time::timeout(limit, next.run(request)).await {
                    Ok(response) => response,
                    Err(_) => (StatusCode::REQUEST_TIMEOUT, "request timeout").into_response(),
                }
            })),
    )
}

/// 10000 note characters or two 4000-character card sides, at 4 bytes each, plus JSON overhead.
const STUDY_TEXT_BODY_LIMIT: usize = 64 * 1024;

/// Guarantees that no `/api` response can be stored, including the
/// rejections produced before the handler (`Json` and `DefaultBodyLimit`) and the
/// responses of healthz or of unknown routes. A handler that already chose
/// a stricter policy (`private, no-store`) is preserved.
async fn api_cache_headers(request: Request, next: Next) -> Response {
    let is_api = request.uri().path() == "/api" || request.uri().path().starts_with("/api/");
    let mut response = next.run(request).await;
    let is_json = response
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .split(';')
                .next()
                .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"))
        });
    if is_api && response.status() == StatusCode::PAYLOAD_TOO_LARGE && !is_json {
        // The body-limit rejection is plain text; the API speaks JSON errors.
        response = (
            StatusCode::PAYLOAD_TOO_LARGE,
            axum::Json(serde_json::json!({ "error": "payload_too_large" })),
        )
            .into_response();
    }
    if is_api && !response.headers().contains_key(CACHE_CONTROL) {
        response
            .headers_mut()
            .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    response
}

async fn security_headers(
    mut response: Response,
    inline_script_hashes: std::sync::Arc<[String]>,
    inline_style_hashes: std::sync::Arc<[String]>,
) -> Response {
    let headers = response.headers_mut();
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers.insert("x-frame-options", HeaderValue::from_static("DENY"));
    headers.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    let mut csp = "default-src 'self'; script-src 'self'".to_owned();
    for hash in inline_script_hashes.iter() {
        csp.push_str(" '");
        csp.push_str(hash);
        csp.push('\'');
    }
    csp.push_str("; style-src 'self' 'unsafe-hashes'");
    for hash in inline_style_hashes.iter() {
        csp.push_str(" '");
        csp.push_str(hash);
        csp.push('\'');
    }
    csp.push_str(
        "; img-src 'self' data: blob:; media-src 'self' data: blob:; frame-ancestors 'none'",
    );
    // The hashes are base64 by construction, so the conversion is infallible in
    // practice; even so, prefer answering without CSP to hanging the worker.
    if let Ok(csp) = csp.parse() {
        headers.insert(HeaderName::from_static("content-security-policy"), csp);
    }
    response
}

/// Public errors of the server's lifecycle.
#[derive(Debug, thiserror::Error)]
pub enum ServeError {
    /// The HTTP listener could not be created.
    #[error("could not bind HTTP listener")]
    Bind(#[source] std::io::Error),
    /// The HTTP server ended with an error.
    #[error("HTTP server failed")]
    Serve(#[source] std::io::Error),
    /// Authentication could not be initialized safely.
    #[error("server startup failed: {0}")]
    Startup(String),
}

/// A response goes out in several small writes. With Nagle's algorithm each one can wait about
/// 40 ms for the browser's delayed acknowledgement, on nearly every media Range request.
fn without_nagle(listener: TcpListener) -> TapIo<TcpListener, fn(&mut TcpStream)> {
    listener.tap_io(|stream| {
        // Only latency depends on it, so a failure is not worth refusing the connection.
        let _ = stream.set_nodelay(true);
    })
}

/// Starts the server and waits for the shutdown future supplied by the process.
pub async fn serve<F>(config: Config, shutdown: F) -> Result<(), ServeError>
where
    F: Future<Output = ()> + Send + 'static,
{
    let ephemeral_listener = config.listen_addr.port() == 0;
    let listener = TcpListener::bind(config.listen_addr)
        .await
        .map_err(ServeError::Bind)?;
    let state = AppState::initialize(config)
        .await
        .map_err(|error| ServeError::Startup(error.to_string()))?;
    // Automatic indexing: file-system events with periodic reconciliation.
    // The desktop does not open this loop; it keeps using the explicit rescan.
    state.indexer.start(state.clone());
    state.start_source_refresh_default();
    state.start_auto_backup();
    let transcriptions = state.transcriptions.clone();
    let stopping = transcriptions.clone();
    let shutdown = async move {
        shutdown.await;
        stopping.cancel_all();
    };
    let app = with_request_limits(build_router(state), Duration::from_secs(30));
    // Stable machine-readable handoff for process-level smoke tests. It is emitted only for
    // an explicitly ephemeral listener, after the OS assigned the address and the application
    // is ready to serve requests; normal fixed-port launches keep their existing output.
    if ephemeral_listener {
        let local_addr = listener.local_addr().map_err(ServeError::Bind)?;
        println!("LEARNVAULT_READY {local_addr}");
        let _ = std::io::stdout().flush();
    }

    let served = axum::serve(
        without_nagle(listener),
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown)
    .await;
    transcriptions.stop().await;
    served.map_err(ServeError::Serve)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::{fs, time::Duration};

    use axum::{
        body::Body,
        http::{Request, StatusCode},
        routing::get,
    };
    use http_body_util::BodyExt;
    use tempfile::TempDir;
    use tokio::sync::oneshot;
    use tower::ServiceExt;

    use super::{
        AppState, Command, Config, DEV_VERSION, VERSION, build_router, parse_command,
        resolve_version, serve, with_request_limits,
    };

    async fn media_app() -> (axum::Router, tempfile::TempDir, AppState) {
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join("lesson.mp4"), b"0123456789").unwrap();
        fs::write(temp.path().join("slow.mp4"), vec![b'x'; 16 * 1024]).unwrap();
        let mut config = config_fixture(&temp);
        config.database_path = temp.path().join("media.sqlite");
        let state = AppState::initialize(config).await.unwrap();
        let outcome = learnvault_core::scan(temp.path()).unwrap();
        {
            let mut database = state.database.try_lock().unwrap();
            learnvault_core::apply_scan(
                &mut database,
                "library-1",
                &outcome,
                learnvault_core::KeyMode::for_host(),
            )
            .unwrap();
        }
        (build_router(state.clone()), temp, state)
    }

    async fn media_cookie(app: &axum::Router) -> String {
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
        response.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned()
    }

    fn config_fixture(temp: &TempDir) -> Config {
        let mut config = Config::from_args([
            "learnvault-server",
            "--listen-addr",
            "127.0.0.1:18090",
            "--database",
            temp.path().join("learnvault.sqlite").to_str().unwrap(),
            "--library-root",
            temp.path().to_str().unwrap(),
            // No route test may reach the network: the update check
            // is off by default in the fixtures.
            "--no-update-check",
        ])
        .expect("configuração de teste válida");
        config.admin_username = Some("admin".to_owned());
        config.admin_password = Some("uma senha local muito segura".to_owned());
        config.cookie_secure = false;
        config
    }

    #[test]
    fn version_identity_prefers_injection_and_hides_the_manifest_placeholder() {
        assert!(!VERSION.is_empty());
        assert_ne!(VERSION, "0.0.0");
        assert_eq!(resolve_version(Some("1.2.3"), "0.0.0"), "1.2.3");
        assert_eq!(resolve_version(Some(""), "0.0.0"), DEV_VERSION);
        assert_eq!(resolve_version(None, "0.0.0"), DEV_VERSION);
        assert_eq!(resolve_version(None, "0.9.5"), "0.9.5");
    }

    #[tokio::test]
    async fn source_operations_and_restore_take_over_only_automatic_indexing() {
        let temp = tempfile::tempdir().unwrap();
        let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
        let app = build_router(state.clone());
        let backup = temp.path().join("backup.sqlite");
        state.database.lock().await.backup_to(&backup).unwrap();
        let backup = fs::read(backup).unwrap();
        // An unreadable credential answers right after the lock, without any network.
        state
            .sources
            .write()
            .unwrap()
            .push(crate::sources::RemoteSource::synthetic(
                "https://example.test/dav/",
                true,
            ));

        // The restore goes last: it ends every session.
        let cookie = media_cookie(&app).await;
        for (method, path, body, expected) in [
            ("POST", "/api/admin/sources/src-test/scan", Vec::new(), 400),
            ("DELETE", "/api/admin/sources/src-test", Vec::new(), 200),
            ("POST", "/api/admin/backup/restore", backup, 200),
        ] {
            let send = || {
                app.clone().oneshot(
                    Request::builder()
                        .method(method)
                        .uri(path)
                        .header("origin", "http://localhost")
                        .header("cookie", &cookie)
                        .body(Body::from(body.clone()))
                        .unwrap(),
                )
            };

            let manual = state.rescan_lock.clone().lock_owned().await;
            state.indexer.start_manual(1).await;
            assert_eq!(
                send().await.unwrap().status(),
                StatusCode::CONFLICT,
                "{path}"
            );

            state.indexer.fake_automatic_run().await;
            let request = tokio::spawn(send());
            tokio::time::timeout(Duration::from_secs(10), async {
                while !state.indexer.cancel_requested() {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .expect("the request asks the automatic run to stop");
            assert!(!request.is_finished(), "{path} waits for the run");
            drop(manual);
            let response = request.await.unwrap().unwrap();
            assert_eq!(response.status().as_u16(), expected, "{path}");
            tokio::time::timeout(Duration::from_secs(1), state.indexer.woken())
                .await
                .expect("the interrupted run is due again");
        }
    }

    #[tokio::test]
    async fn a_busy_lock_delays_the_background_refresh_by_minutes_not_an_hour() {
        let temp = tempfile::tempdir().unwrap();
        let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        state
            .sources
            .write()
            .unwrap()
            .push(crate::sources::RemoteSource::synthetic(&url, false));
        let busy = state.rescan_lock.clone().lock_owned().await;

        tokio::time::pause();
        state.start_source_refresh(Duration::from_secs(1), Duration::from_secs(3600));
        tokio::time::sleep(Duration::from_secs(10)).await;
        drop(busy);
        tokio::time::sleep(Duration::from_secs(120)).await;
        tokio::time::resume();

        tokio::time::timeout(Duration::from_secs(10), listener.accept())
            .await
            .expect("the source is read soon after the lock is free")
            .unwrap();
    }

    #[tokio::test]
    async fn rescan_returns_conflict_while_the_local_lock_is_held() {
        let temp = tempfile::tempdir().unwrap();
        let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
        let app = build_router(state.clone());
        let cookie = media_cookie(&app).await;
        let _local_lock = state.rescan_lock.lock_owned().await;

        let response = app
            .oneshot(
                Request::post("/api/admin/catalog/rescan")
                    .header("origin", "http://localhost")
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(
            response
                .headers()
                .get("cache-control")
                .and_then(|value| value.to_str().ok()),
            Some("private, no-store")
        );
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()["error"],
            "rescan_in_progress"
        );
    }

    #[tokio::test]
    async fn async_rescan_accepts_before_the_worker_gate_is_released() {
        let temp = tempfile::tempdir().unwrap();
        let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
        let gate = std::sync::Arc::new(tokio::sync::Notify::new());
        state.manual_rescan_jobs.lock().await.test_worker_gate = Some(gate.clone());
        let app = build_router(state);
        let cookie = media_cookie(&app).await;
        let response = app
            .clone()
            .oneshot(
                Request::post("/api/admin/catalog/rescan")
                    .header("origin", "http://localhost")
                    .header("cookie", &cookie)
                    .header("prefer", "respond-async")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        let payload: serde_json::Value =
            serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let route = format!(
            "/api/admin/catalog/rescan/{}",
            payload["id"].as_str().unwrap()
        );
        let pending = app
            .clone()
            .oneshot(
                Request::get(&route)
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let pending: serde_json::Value =
            serde_json::from_slice(&pending.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(pending["complete"], false);

        let busy = app
            .clone()
            .oneshot(
                Request::post("/api/admin/catalog/rescan")
                    .header("origin", "http://localhost")
                    .header("cookie", &cookie)
                    .header("prefer", "respond-async")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(busy.status(), StatusCode::CONFLICT);
        let busy: serde_json::Value =
            serde_json::from_slice(&busy.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(busy["error"], "rescan_in_progress");

        gate.notify_one();
        let result = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let response = app
                    .clone()
                    .oneshot(
                        Request::get(&route)
                            .header("cookie", &cookie)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let body: serde_json::Value = serde_json::from_slice(
                    &response.into_body().collect().await.unwrap().to_bytes(),
                )
                .unwrap();
                if body["complete"] == true {
                    break body;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("worker should finish after releasing the test gate");
        assert_eq!(result["error"], "no_courses_registered");
    }

    #[tokio::test]
    async fn update_endpoint_requires_authentication() {
        let temp = tempfile::tempdir().unwrap();
        let app = build_router(AppState::new(config_fixture(&temp)));

        let response = app
            .oneshot(Request::get("/api/update").body(Body::empty()).unwrap())
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            response
                .headers()
                .get("cache-control")
                .and_then(|value| value.to_str().ok()),
            Some("private, no-store")
        );
    }

    #[tokio::test]
    async fn update_endpoint_reports_the_check_as_disabled_without_network() {
        let temp = tempfile::tempdir().unwrap();
        let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
        let app = build_router(state);
        let cookie = media_cookie(&app).await;

        let response = app
            .oneshot(
                Request::get("/api/update")
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["content-type"], "application/json");
        assert_eq!(
            response
                .headers()
                .get("cache-control")
                .and_then(|value| value.to_str().ok()),
            Some("private, no-store")
        );
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["current"], VERSION);
        assert_eq!(json["enabled"], false);
        assert_eq!(json["available"], false);
        assert_eq!(json["latest"], serde_json::Value::Null);
        assert_eq!(json["releasedAt"], serde_json::Value::Null);
        assert_eq!(json["url"], serde_json::Value::Null);
        assert_eq!(json["checkedAt"], serde_json::Value::Null);
        assert_eq!(json["error"], serde_json::Value::Null);
    }

    #[tokio::test(start_paused = true)]
    async fn update_endpoint_ignores_force_for_non_admins_and_allows_admins_to_refetch() {
        use std::sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        };

        let temp = tempfile::tempdir().unwrap();
        let mut state = AppState::initialize(config_fixture(&temp)).await.unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        let results = Arc::new(tokio::sync::Mutex::new(vec![
            Ok(crate::update::ReleaseInfo {
                tag_name: "v9.9.9".to_owned(),
                published_at: Some("2026-10-17T12:00:00Z".to_owned()),
                draft: false,
                prerelease: false,
                changelog: None,
            }),
            Ok(crate::update::ReleaseInfo {
                tag_name: "v9.9.10".to_owned(),
                published_at: Some("2026-10-18T12:00:00Z".to_owned()),
                draft: false,
                prerelease: false,
                changelog: None,
            }),
        ]));
        let fetcher: crate::update::Fetcher = {
            let calls = calls.clone();
            let results = results.clone();
            Arc::new(move || {
                let calls = calls.clone();
                let results = results.clone();
                Box::pin(async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                    results.lock().await.remove(0)
                })
            })
        };
        state.update = crate::update::UpdateChecker::new(true, fetcher);
        let app = build_router(state);

        let admin_cookie = media_cookie(&app).await;
        let create_reader = app
            .clone()
            .oneshot(
                Request::post("/api/admin/users")
                    .header("origin", "http://localhost")
                    .header("cookie", &admin_cookie)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"username":"reader","password":"reader-local-password-123"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_reader.status(), StatusCode::CREATED);

        let reader_login = app
            .clone()
            .oneshot(
                Request::post("/api/login")
                    .header("origin", "http://localhost")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"username":"reader","password":"reader-local-password-123"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(reader_login.status(), StatusCode::OK);
        let reader_cookie = reader_login.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();

        // First non-admin request populates the cache (1 fetch).
        let first = app
            .clone()
            .oneshot(
                Request::get("/api/update?force=1")
                    .header("cookie", &reader_cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(first.status(), StatusCode::OK);
        let first_body = first.into_body().collect().await.unwrap().to_bytes();
        let first_json: serde_json::Value = serde_json::from_slice(&first_body).unwrap();
        assert_eq!(first_json["latest"], "9.9.9");
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Advance time so a genuine force would not coalesce with the first call.
        tokio::time::advance(Duration::from_millis(1)).await;

        // Second non-admin request with ?force=1 must ignore force and serve the cached snapshot.
        let second = app
            .clone()
            .oneshot(
                Request::get("/api/update?force=1")
                    .header("cookie", &reader_cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(second.status(), StatusCode::OK);
        let second_body = second.into_body().collect().await.unwrap().to_bytes();
        let second_json: serde_json::Value = serde_json::from_slice(&second_body).unwrap();
        assert_eq!(second_json["latest"], "9.9.9");
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Admin request with ?force=1 bypasses the cache interval and refetches.
        tokio::time::advance(Duration::from_millis(1)).await;
        let admin_forced = app
            .oneshot(
                Request::get("/api/update?force=1")
                    .header("cookie", &admin_cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(admin_forced.status(), StatusCode::OK);
        let admin_body = admin_forced.into_body().collect().await.unwrap().to_bytes();
        let admin_json: serde_json::Value = serde_json::from_slice(&admin_body).unwrap();
        assert_eq!(admin_json["latest"], "9.9.10");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn update_history_endpoint_reads_entries_and_requires_auth() {
        let temp = tempfile::tempdir().unwrap();
        let unauth_app = build_router(AppState::new(config_fixture(&temp)));
        let unauth_res = unauth_app
            .oneshot(
                Request::get("/api/update/history")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth_res.status(), StatusCode::UNAUTHORIZED);

        // Writes simulated history
        let history_file = temp.path().join("update-history.json");
        std::fs::write(
            &history_file,
            r#"[{"timestamp":"2026-10-31T20:00:00Z","status":"success","from":"0.7.0","to":"0.8.0","message":"Atualizado com sucesso"}]"#,
        )
        .unwrap();

        let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
        let app = build_router(state);
        let cookie = media_cookie(&app).await;

        let response = app
            .oneshot(
                Request::get("/api/update/history")
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let items = json["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["status"], "success");
        assert_eq!(items[0]["from"], "0.7.0");
        assert_eq!(items[0]["to"], "0.8.0");
    }

    #[tokio::test]
    async fn healthz_is_public_and_returns_status_and_version() {
        let temp = tempfile::tempdir().unwrap();
        let app = build_router(AppState::initialize(config_fixture(&temp)).await.unwrap());

        let response = app
            .oneshot(Request::get("/api/healthz").body(Body::empty()).unwrap())
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["content-type"], "application/json");
        assert_eq!(response.headers()["cache-control"], "no-store");
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["status"], "ok");
        assert_eq!(json["version"], VERSION);
    }

    #[tokio::test]
    async fn healthz_stays_ready_while_database_lock_is_held() {
        let temp = tempfile::tempdir().unwrap();
        let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
        let app = build_router(state.clone());
        let _database = state.database.clone().lock_owned().await;

        let response = app
            .oneshot(Request::get("/api/healthz").body(Body::empty()).unwrap())
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "no-store");
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["status"], "ok");
    }

    #[tokio::test]
    async fn healthz_stays_ready_during_an_uncommitted_file_write() {
        let temp = tempfile::tempdir().unwrap();
        let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
        let app = build_router(state.clone());
        let database = state.database.clone().lock_owned().await;
        database
            .connection()
            .execute_batch(
                "BEGIN IMMEDIATE;
                 INSERT INTO library (library_id, available) VALUES ('healthz-writer', 1);",
            )
            .unwrap();

        let response = app
            .oneshot(Request::get("/api/healthz").body(Body::empty()).unwrap())
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "no-store");
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["status"], "ok");
        database.connection().execute_batch("ROLLBACK;").unwrap();
    }

    #[tokio::test]
    async fn healthz_reports_unavailable_when_database_check_capacity_is_busy() {
        let temp = tempfile::tempdir().unwrap();
        let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
        let app = build_router(state.clone());
        let _permits: Vec<_> = std::iter::from_fn(|| state.try_acquire_blocking_task()).collect();

        let response = app
            .oneshot(Request::get("/api/healthz").body(Body::empty()).unwrap())
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.headers()["cache-control"], "no-store");
    }

    #[tokio::test]
    async fn healthz_reports_unavailable_when_database_file_is_missing_or_corrupt() {
        for corrupt in [false, true] {
            let temp = tempfile::tempdir().unwrap();
            let config = config_fixture(&temp);
            if corrupt {
                fs::write(&config.database_path, b"not a SQLite database").unwrap();
            }
            let app = build_router(AppState::new(config));

            let response = app
                .oneshot(Request::get("/api/healthz").body(Body::empty()).unwrap())
                .await
                .unwrap();

            assert_eq!(
                response.status(),
                StatusCode::SERVICE_UNAVAILABLE,
                "corrupt={corrupt}"
            );
            let body = response.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(json, serde_json::json!({"status": "unavailable"}));
        }
    }

    #[tokio::test]
    async fn healthz_rejects_missing_old_newer_and_incompatible_schemas() {
        for (name, setup) in [
            ("missing", "PRAGMA user_version = 0"),
            ("older", "PRAGMA user_version = 3"),
            ("newer", "PRAGMA user_version = 99"),
            (
                "missing required column",
                "ALTER TABLE user RENAME COLUMN must_change_credentials TO changed",
            ),
            ("missing required table", "DROP TABLE session"),
            (
                "schema mismatch",
                "DROP TABLE library; CREATE TABLE library (library_id TEXT PRIMARY KEY, available INTEGER NOT NULL)",
            ),
        ] {
            let temp = tempfile::tempdir().unwrap();
            let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
            {
                let database = state.database.lock().await;
                database.connection().execute_batch(setup).unwrap();
            }
            let app = build_router(state);

            let response = app
                .oneshot(Request::get("/api/healthz").body(Body::empty()).unwrap())
                .await
                .unwrap();

            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE, "{name}");
            assert_eq!(response.headers()["cache-control"], "no-store", "{name}");
            let body = response.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(json, serde_json::json!({"status": "unavailable"}), "{name}");
        }
    }

    #[tokio::test]
    async fn healthz_rejects_adversarial_schema_definitions() {
        let cases = [
            (
                "comment spoof",
                "DROP TABLE library; CREATE TABLE library (library_id TEXT PRIMARY KEY NOT NULL, available INTEGER NOT NULL /* CHECK (available IN (0, 1)) */)",
            ),
            (
                "case-altered check literal",
                "DROP TABLE media; CREATE TABLE media (media_id TEXT PRIMARY KEY NOT NULL, library_id TEXT NOT NULL REFERENCES library (library_id) ON DELETE NO ACTION, relative_path TEXT NOT NULL, relative_path_key TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL, availability TEXT NOT NULL CHECK (availability IN ('AVAILABLE', 'missing')), UNIQUE (library_id, relative_path_key))",
            ),
            (
                "wrong foreign key action",
                "DROP TABLE media; CREATE TABLE media (media_id TEXT PRIMARY KEY NOT NULL, library_id TEXT NOT NULL REFERENCES library (library_id) ON DELETE CASCADE, relative_path TEXT NOT NULL, relative_path_key TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL, availability TEXT NOT NULL CHECK (availability IN ('available', 'missing')), UNIQUE (library_id, relative_path_key))",
            ),
            (
                "wrong username unique columns",
                "DROP TABLE user; CREATE TABLE user (user_id TEXT PRIMARY KEY NOT NULL, username TEXT NOT NULL, password_hash TEXT NOT NULL UNIQUE, is_admin INTEGER NOT NULL CHECK (is_admin IN (0, 1)), created_at INTEGER NOT NULL, must_change_credentials INTEGER NOT NULL DEFAULT 0 CHECK (must_change_credentials IN (0, 1)))",
            ),
            (
                "wrong session index columns",
                "DROP INDEX session_expires_at_idx; CREATE INDEX session_expires_at_idx ON session (user_id)",
            ),
            (
                "wrong primary key order",
                "DROP TABLE study_state; CREATE TABLE study_state (owner_id TEXT NOT NULL, media_id TEXT NOT NULL REFERENCES media (media_id) ON DELETE NO ACTION, position_seconds INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL CHECK (completed IN (0, 1)), updated_at INTEGER NOT NULL, PRIMARY KEY (media_id, owner_id))",
            ),
            (
                "generated column",
                "ALTER TABLE user ADD COLUMN generated TEXT GENERATED ALWAYS AS (username) VIRTUAL",
            ),
            (
                "without rowid",
                "DROP TABLE library; CREATE TABLE library (library_id TEXT PRIMARY KEY NOT NULL, available INTEGER NOT NULL CHECK (available IN (0, 1))) WITHOUT ROWID",
            ),
            (
                "strict table",
                "DROP TABLE library; CREATE TABLE library (library_id TEXT PRIMARY KEY NOT NULL, available INTEGER NOT NULL CHECK (available IN (0, 1))) STRICT",
            ),
        ];
        for (name, setup) in cases {
            let temp = tempfile::tempdir().unwrap();
            let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
            {
                let database = state.database.lock().await;
                database.connection().execute_batch(setup).unwrap();
            }
            let response = build_router(state)
                .oneshot(Request::get("/api/healthz").body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE, "{name}");
            assert_eq!(response.headers()["cache-control"], "no-store", "{name}");
        }
    }

    #[tokio::test]
    async fn healthz_rejects_schema_sql_over_byte_bound() {
        let temp = tempfile::tempdir().unwrap();
        let state = AppState::initialize(config_fixture(&temp)).await.unwrap();
        let comment = "é".repeat(40_000);
        let setup = format!(
            "DROP TABLE library; CREATE TABLE library (library_id TEXT PRIMARY KEY NOT NULL, available INTEGER NOT NULL CHECK (available IN (0, 1)) /*{comment}*/)",
        );
        {
            let database = state.database.lock().await;
            database.connection().execute_batch(&setup).unwrap();
        }

        let response = build_router(state)
            .oneshot(Request::get("/api/healthz").body(Body::empty()).unwrap())
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.headers()["cache-control"], "no-store");
    }

    #[tokio::test]
    async fn a_source_scan_outlives_the_general_request_limit() {
        let temp = tempfile::tempdir().unwrap();
        let slow = || async {
            tokio::time::sleep(Duration::from_millis(60)).await;
            "done"
        };
        let router = build_router(AppState::new(config_fixture(&temp)))
            .route("/api/admin/sources/s1/scan", get(slow))
            .route("/api/ai/slow-answer", get(slow))
            .route("/api/other", get(slow));
        let limited = with_request_limits(router, Duration::from_millis(10));
        let scan = limited
            .clone()
            .oneshot(
                Request::get("/api/admin/sources/s1/scan")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(scan.status(), StatusCode::OK);
        let answer = limited
            .clone()
            .oneshot(
                Request::get("/api/ai/slow-answer")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(answer.status(), StatusCode::OK);
        let other = limited
            .oneshot(Request::get("/api/other").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(other.status(), StatusCode::REQUEST_TIMEOUT);
    }

    #[tokio::test]
    async fn api_timeout_rejection_gets_no_store_cache_header() {
        let temp = tempfile::tempdir().unwrap();
        let router = build_router(AppState::new(config_fixture(&temp))).route(
            "/api/slow",
            get(|| async { std::future::pending::<()>().await }),
        );
        let response = with_request_limits(router, Duration::from_millis(1))
            .oneshot(Request::get("/api/slow").body(Body::empty()).unwrap())
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::REQUEST_TIMEOUT);
        assert_eq!(response.headers()["cache-control"], "no-store");
    }

    #[tokio::test]
    async fn media_authenticates_before_validating_a_missing_query() {
        let temp = tempfile::tempdir().unwrap();
        let app = build_router(AppState::new(config_fixture(&temp)));
        let response = app
            .oneshot(Request::get("/api/media").body(Body::empty()).unwrap())
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            response
                .headers()
                .get("cache-control")
                .and_then(|value| value.to_str().ok()),
            Some("private, no-store")
        );
    }

    #[test]
    fn invalid_listen_address_is_rejected_before_startup() {
        let error = Config::from_args([
            "learnvault-server",
            "--listen-addr",
            "not-an-address",
            "--database",
            "data/learnvault.sqlite",
            "--library-root",
            ".",
        ])
        .unwrap_err();

        assert!(error.to_string().contains("listen address"));
        assert!(!error.to_string().contains("not-an-address"));
    }

    #[test]
    fn invalid_library_root_is_rejected_without_exposing_the_path() {
        let secret_path = PathBuf::from("C:/private/course-library");
        let error = Config::from_args([
            "learnvault-server",
            "--database",
            "data/learnvault.sqlite",
            "--library-root",
            secret_path.to_str().unwrap(),
        ])
        .unwrap_err();

        assert!(error.to_string().contains("library root"));
        assert!(!error.to_string().contains("private"));
    }

    #[test]
    fn version_flag_is_parsed_without_starting_the_server() {
        assert_eq!(
            parse_command(["learnvault-server", "--version"]).unwrap(),
            Command::Version
        );
    }

    #[test]
    fn unknown_arguments_are_rejected_safely() {
        let error = parse_command(["learnvault-server", "--secret", "value"]).unwrap_err();

        assert!(error.to_string().contains("unknown argument"));
        assert!(!error.to_string().contains("value"));
    }

    #[tokio::test]
    async fn accepted_connections_do_not_wait_for_delayed_acknowledgements() {
        use axum::serve::Listener as _;
        use tokio::net::{TcpListener, TcpStream};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let mut listener = super::without_nagle(listener);

        let _client = TcpStream::connect(address).await.unwrap();
        let (stream, _) = listener.accept().await;

        assert!(stream.nodelay().unwrap());
    }

    #[tokio::test]
    async fn server_stops_after_the_shutdown_signal() {
        let temp = tempfile::tempdir().unwrap();
        let mut config = config_fixture(&temp);
        config.listen_addr = "127.0.0.1:0".parse().unwrap();
        let (sender, receiver) = oneshot::channel();

        let task = tokio::spawn(serve(config, async {
            let _ = receiver.await;
        }));
        sender.send(()).unwrap();

        assert!(task.await.unwrap().is_ok());
    }

    #[tokio::test]
    async fn media_requires_authentication_and_supports_get_head_and_ranges() {
        let (app, _temp, _state) = media_app().await;
        let unauthenticated = app
            .clone()
            .oneshot(
                Request::get("/api/media?course=library-1&path=lesson.mp4")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauthenticated.status(), StatusCode::UNAUTHORIZED);

        let cookie = media_cookie(&app).await;
        let full = app
            .clone()
            .oneshot(
                Request::get("/api/media?course=library-1&path=lesson.mp4")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(full.status(), StatusCode::OK);
        assert_eq!(full.headers()["content-type"], "video/mp4");
        assert_eq!(full.headers()["accept-ranges"], "bytes");
        assert_eq!(
            full.into_body().collect().await.unwrap().to_bytes(),
            "0123456789"
        );

        let head = app
            .clone()
            .oneshot(
                Request::head("/api/media?course=library-1&path=lesson.mp4")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(head.status(), StatusCode::OK);
        assert_eq!(head.headers()["content-length"], "10");
        assert!(
            head.into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .is_empty()
        );

        let partial = app
            .clone()
            .oneshot(
                Request::get("/api/media?course=library-1&path=lesson.mp4")
                    .header("cookie", &cookie)
                    .header("range", "bytes=2-5")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(partial.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(partial.headers()["content-range"], "bytes 2-5/10");
        assert_eq!(
            partial.into_body().collect().await.unwrap().to_bytes(),
            "2345"
        );
    }

    #[tokio::test]
    async fn media_resolves_the_course_requested_when_relative_paths_collide() {
        let temp = tempfile::tempdir().unwrap();
        let configured_root = temp.path().join("configured");
        let other_root = temp.path().join("other");
        fs::create_dir_all(&configured_root).unwrap();
        fs::create_dir_all(&other_root).unwrap();
        fs::write(configured_root.join("lesson.mp4"), b"configured").unwrap();
        fs::write(other_root.join("lesson.mp4"), b"other").unwrap();

        let mut config = Config::from_args([
            "learnvault-server",
            "--database",
            temp.path().join("media.sqlite").to_str().unwrap(),
            "--library-root",
            configured_root.to_str().unwrap(),
        ])
        .unwrap();
        config.admin_username = Some("admin".to_owned());
        config.admin_password = Some("uma senha local muito segura".to_owned());
        config.cookie_secure = false;
        let state = AppState::initialize(config).await.unwrap();
        // The second course enters the registry as the interface would do it; the two folders have the
        // same relative path and the `course` parameter decides which media is served.
        let other_id = learnvault_core::course_id_from_path(&other_root.canonicalize().unwrap());
        state
            .courses
            .write()
            .unwrap()
            .push(super::courses::RegisteredCourse {
                id: other_id.clone(),
                title: "Other".to_owned(),
                root: learnvault_core::CourseRoot::resolve(&other_root).unwrap(),
            });
        {
            let mut database = state.database.try_lock().unwrap();
            learnvault_core::apply_scan(
                &mut database,
                &other_id,
                &learnvault_core::scan(&other_root).unwrap(),
                learnvault_core::KeyMode::for_host(),
            )
            .unwrap();
            learnvault_core::apply_scan(
                &mut database,
                "library-1",
                &learnvault_core::scan(&configured_root).unwrap(),
                learnvault_core::KeyMode::for_host(),
            )
            .unwrap();
        }
        let app = build_router(state);
        let cookie = media_cookie(&app).await;
        let response = app
            .clone()
            .oneshot(
                Request::get("/api/media?course=library-1&path=lesson.mp4")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.into_body().collect().await.unwrap().to_bytes(),
            "configured"
        );

        let other = app
            .oneshot(
                Request::get(format!("/api/media?course={other_id}&path=lesson.mp4"))
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(other.status(), StatusCode::OK);
        assert_eq!(
            other.into_body().collect().await.unwrap().to_bytes(),
            "other"
        );
    }

    #[tokio::test]
    async fn media_rejects_unsatisfiable_ranges_and_path_traversal() {
        let (app, _temp, _state) = media_app().await;
        let cookie = media_cookie(&app).await;
        let range = app
            .clone()
            .oneshot(
                Request::get("/api/media?course=library-1&path=lesson.mp4")
                    .header("cookie", &cookie)
                    .header("range", "bytes=99-")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(range.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(range.headers()["content-range"], "bytes */10");
        assert_eq!(
            range
                .headers()
                .get("cache-control")
                .and_then(|value| value.to_str().ok()),
            Some("private, no-store")
        );

        let traversal = app
            .oneshot(
                Request::get("/api/media?course=library-1&path=../lesson.mp4")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(traversal.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            traversal
                .headers()
                .get("cache-control")
                .and_then(|value| value.to_str().ok()),
            Some("private, no-store")
        );
    }

    #[tokio::test]
    async fn media_reports_a_corrupt_stored_size_as_a_sanitized_internal_error() {
        let (app, _temp, state) = media_app().await;
        let cookie = media_cookie(&app).await;
        // A negative size is catalog corruption: the resolution must fail
        // loudly (500) instead of treating the row as an empty file.
        state
            .database
            .try_lock()
            .unwrap()
            .connection()
            .execute("UPDATE media SET size = -1", [])
            .unwrap();

        let response = app
            .oneshot(
                Request::get("/api/media?course=library-1&path=lesson.mp4")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            response
                .headers()
                .get("cache-control")
                .and_then(|value| value.to_str().ok()),
            Some("private, no-store")
        );
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert!(body.is_empty(), "erros sanitizados não expõem detalhes");
    }

    #[tokio::test]
    async fn media_rejects_requests_when_blocking_capacity_is_saturated() {
        let (app, _temp, state) = media_app().await;
        let cookie = media_cookie(&app).await;
        let _permits: Vec<_> = std::iter::from_fn(|| state.try_acquire_blocking_task()).collect();

        let response = app
            .oneshot(
                Request::get("/api/media?course=library-1&path=lesson.mp4")
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()["error"],
            "server busy"
        );
    }

    #[tokio::test]
    async fn login_answers_busy_while_every_password_hash_slot_is_taken() {
        let (app, _temp, state) = media_app().await;
        let login = || {
            app.clone().oneshot(
                Request::post("/api/login")
                    .header("origin", "http://localhost")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"username":"admin","password":"uma senha local muito segura"}"#,
                    ))
                    .unwrap(),
            )
        };
        let slots: Vec<_> = std::iter::from_fn(|| state.try_acquire_password_hash()).collect();

        let busy = login().await.unwrap();
        assert_eq!(busy.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(busy.headers()["cache-control"], "no-store");
        assert!(!busy.headers().contains_key("set-cookie"));
        let body = busy.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], br#"{"error":"server busy"}"#);

        drop(slots);
        assert_eq!(login().await.unwrap().status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn logout_does_not_claim_success_while_the_session_survives() {
        let (app, _temp, state) = media_app().await;
        let cookie = media_cookie(&app).await;
        let send = |request: axum::http::request::Builder| {
            app.clone().oneshot(
                request
                    .header("origin", "http://localhost")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
        };
        let sql = |sql: &str| {
            let database = state.database.try_lock().unwrap();
            database.connection().execute_batch(sql).unwrap();
        };
        sql("CREATE TRIGGER keep BEFORE DELETE ON session
             BEGIN SELECT RAISE(ABORT, 'keep'); END");

        let failed = send(Request::post("/api/logout")).await.unwrap();
        assert_eq!(failed.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert!(!failed.headers().contains_key("set-cookie"));
        let me = send(Request::get("/api/me")).await.unwrap();
        assert_eq!(me.status(), StatusCode::OK);

        sql("DROP TRIGGER keep");
        let done = send(Request::post("/api/logout")).await.unwrap();
        assert_eq!(done.status(), StatusCode::NO_CONTENT);
        let me = send(Request::get("/api/me")).await.unwrap();
        assert_eq!(me.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn media_stream_capacity_is_held_until_response_bodies_are_dropped() {
        let (app, _temp, _state) = media_app().await;
        let cookie = media_cookie(&app).await;
        let mut slow_responses = Vec::new();

        for _ in 0..16 {
            let response = app
                .clone()
                .oneshot(
                    Request::get("/api/media?course=library-1&path=slow.mp4")
                        .header("cookie", &cookie)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            slow_responses.push(response);
        }

        let saturated = app
            .clone()
            .oneshot(
                Request::get("/api/media?course=library-1&path=slow.mp4")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(saturated.status(), StatusCode::SERVICE_UNAVAILABLE);

        drop(slow_responses);
        let recovered = app
            .oneshot(
                Request::get("/api/media?course=library-1&path=slow.mp4")
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(recovered.status(), StatusCode::OK);
    }

    #[tokio::test(start_paused = true)]
    async fn idle_media_streams_release_capacity_without_reading_the_body() {
        let (app, _temp, _state) = media_app().await;
        let cookie = media_cookie(&app).await;
        let mut idle_responses = Vec::new();

        for _ in 0..16 {
            let response = app
                .clone()
                .oneshot(
                    Request::get("/api/media?course=library-1&path=slow.mp4")
                        .header("cookie", &cookie)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            idle_responses.push(response);
        }

        let saturated = app
            .clone()
            .oneshot(
                Request::get("/api/media?course=library-1&path=slow.mp4")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(saturated.status(), StatusCode::SERVICE_UNAVAILABLE);

        // Advances in 1s steps so that the producers are scheduled and queue
        // the first chunk before the 30s deadline; a single yield + advance(30s)
        // is racy under load (the producers may expire without ever writing).
        for _ in 0..30 {
            tokio::task::yield_now().await;
            tokio::time::advance(Duration::from_secs(1)).await;
        }
        tokio::task::yield_now().await;

        let recovered = app
            .oneshot(
                Request::get("/api/media?course=library-1&path=slow.mp4")
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(recovered.status(), StatusCode::OK);

        let mut timed_out = idle_responses.pop().unwrap();
        // The first chunk already read is always delivered (the send takes priority over the
        // expired deadline). On taking it out, the consumer frees space and the producer can
        // queue the next chunk before observing the end of the file — expected
        // behaviour: the deadline measures transport idleness, it does not discard data already read.
        // That is why we drain until the end instead of requiring a single frame.
        assert!(timed_out.body_mut().frame().await.unwrap().is_ok());
        while let Some(frame) = timed_out.body_mut().frame().await {
            assert!(
                frame.is_ok(),
                "idle stream delivered an error frame: {frame:?}"
            );
        }
        drop(idle_responses);
    }

    #[tokio::test]
    async fn media_unreadable_or_missing_file_does_not_block_healthz_or_catalog() {
        let (app, temp, _state) = media_app().await;
        let cookie = media_cookie(&app).await;

        // 1. Deletes the physical file on disk after the scan to simulate a vanished or unreadable file
        fs::remove_file(temp.path().join("lesson.mp4")).unwrap();

        // 2. A request for the media must return a per-file error (404 Not Found), never 503
        let media_resp = app
            .clone()
            .oneshot(
                Request::get("/api/media?course=library-1&path=lesson.mp4")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(media_resp.status(), StatusCode::NOT_FOUND);

        // 3. /api/healthz must keep answering 200 OK without being affected
        let health_resp = app
            .clone()
            .oneshot(Request::get("/api/healthz").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(health_resp.status(), StatusCode::OK);

        // 4. /api/catalog must keep answering 200 OK without being blocked
        let catalog_resp = app
            .clone()
            .oneshot(
                Request::get("/api/catalog")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(catalog_resp.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn media_in_flight_stream_does_not_lock_database_for_healthz_and_catalog() {
        let (app, _temp, state) = media_app().await;
        let cookie = media_cookie(&app).await;

        // Starts media streaming
        let media_resp = app
            .clone()
            .oneshot(
                Request::get("/api/media?course=library-1&path=slow.mp4")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(media_resp.status(), StatusCode::OK);

        // While the stream is active (body still held), the database mutex MUST
        // be immediately available (not blocked by file I/O):
        assert!(
            state.database.try_lock().is_ok(),
            "database lock must not be held during media opening or streaming"
        );

        // /api/healthz responde 200 OK imediatamente:
        let health_resp = app
            .clone()
            .oneshot(Request::get("/api/healthz").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(health_resp.status(), StatusCode::OK);

        // /api/catalog responde 200 OK imediatamente:
        let catalog_resp = app
            .clone()
            .oneshot(
                Request::get("/api/catalog")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(catalog_resp.status(), StatusCode::OK);

        drop(media_resp);
    }

    #[tokio::test]
    async fn media_capabilities_and_transcode_endpoints_require_authentication() {
        let (app, temp, state) = media_app().await;
        fs::write(temp.path().join("notes.pdf"), b"%PDF-1.4").unwrap();
        {
            let mut database = state.database.try_lock().unwrap();
            learnvault_core::apply_scan(
                &mut database,
                "library-1",
                &learnvault_core::scan(temp.path()).unwrap(),
                learnvault_core::KeyMode::for_host(),
            )
            .unwrap();
        }

        let unauth_caps = app
            .clone()
            .oneshot(
                Request::get("/api/media/capabilities")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth_caps.status(), StatusCode::UNAUTHORIZED);

        let unauth_transcode = app
            .clone()
            .oneshot(
                Request::get("/api/media/transcode?course=library-1&path=lesson.mp4")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth_transcode.status(), StatusCode::UNAUTHORIZED);

        let cookie = media_cookie(&app).await;
        let caps = app
            .clone()
            .oneshot(
                Request::get("/api/media/capabilities")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(caps.status(), StatusCode::OK);
        assert_eq!(caps.headers()["content-type"], "application/json");

        let head_transcode = app
            .clone()
            .oneshot(
                Request::head("/api/media/transcode?course=library-1&path=lesson.mp4")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(head_transcode.status(), StatusCode::OK);
        assert_eq!(head_transcode.headers()["content-type"], "video/mp4");
        assert_eq!(head_transcode.headers()["accept-ranges"], "none");

        let material_transcode = app
            .oneshot(
                Request::get("/api/media/transcode?course=library-1&path=notes.pdf")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(material_transcode.status(), StatusCode::NOT_FOUND);
    }

    fn png_cover() -> Vec<u8> {
        vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0]
    }

    fn jpeg_cover() -> Vec<u8> {
        vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, b'J', b'F', b'I', b'F', 0]
    }

    fn webp_cover() -> Vec<u8> {
        let mut bytes = b"RIFF".to_vec();
        bytes.extend_from_slice(&[0x20, 0, 0, 0]);
        bytes.extend_from_slice(b"WEBP");
        bytes.push(0);
        bytes
    }

    #[tokio::test]
    async fn cover_endpoints_require_authentication() {
        let (app, _temp, _state) = media_app().await;
        for request in [
            Request::put("/api/admin/courses/library-1/cover")
                .header("origin", "http://localhost")
                .body(Body::from(png_cover()))
                .unwrap(),
            Request::get("/api/courses/library-1/cover")
                .body(Body::empty())
                .unwrap(),
            Request::delete("/api/admin/courses/library-1/cover")
                .header("origin", "http://localhost")
                .body(Body::empty())
                .unwrap(),
        ] {
            let response = app.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
    }

    #[tokio::test]
    async fn cover_upload_is_stored_served_in_the_catalog_and_removed() {
        let (app, _temp, _state) = media_app().await;
        let cookie = media_cookie(&app).await;

        let put = app
            .clone()
            .oneshot(
                Request::put("/api/admin/courses/library-1/cover")
                    .header("origin", "http://localhost")
                    .header("cookie", &cookie)
                    .header("content-type", "image/png")
                    .body(Body::from(png_cover()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put.status(), StatusCode::OK);
        assert_eq!(put.headers()["cache-control"], "private, no-store");
        let put_json: serde_json::Value =
            serde_json::from_slice(&put.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(
            put_json["cover_version"].is_i64(),
            "a resposta expõe a versão da capa: {put_json}"
        );

        let get = app
            .clone()
            .oneshot(
                Request::get("/api/courses/library-1/cover")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get.status(), StatusCode::OK);
        assert_eq!(get.headers()["content-type"], "image/png");
        assert_eq!(get.headers()["cache-control"], "private, no-store");
        assert_eq!(
            get.into_body().collect().await.unwrap().to_bytes().to_vec(),
            png_cover()
        );

        // The catalog exposes the cover version for the SPA to compose the `?v=` URL.
        let catalog: serde_json::Value = serde_json::from_slice(
            &app.clone()
                .oneshot(
                    Request::get("/api/catalog")
                        .header("cookie", &cookie)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap()
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes(),
        )
        .unwrap();
        let node = catalog["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["course_id"] == "library-1")
            .unwrap();
        assert!(node["cover_version"].is_i64(), "{node}");

        let delete = app
            .clone()
            .oneshot(
                Request::delete("/api/admin/courses/library-1/cover")
                    .header("origin", "http://localhost")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(delete.status(), StatusCode::OK);
        let delete_json: serde_json::Value =
            serde_json::from_slice(&delete.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(delete_json["removed"], true);

        let missing = app
            .clone()
            .oneshot(
                Request::get("/api/courses/library-1/cover")
                    .header("cookie", &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);

        let delete_again = app
            .oneshot(
                Request::delete("/api/admin/courses/library-1/cover")
                    .header("origin", "http://localhost")
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(delete_again.status(), StatusCode::OK);
        let json: serde_json::Value =
            serde_json::from_slice(&delete_again.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(json["removed"], false);
    }

    #[tokio::test]
    async fn cover_upload_serves_the_detected_content_type() {
        let (app, _temp, _state) = media_app().await;
        let cookie = media_cookie(&app).await;

        for (bytes, expected) in [(jpeg_cover(), "image/jpeg"), (webp_cover(), "image/webp")] {
            let put = app
                .clone()
                .oneshot(
                    Request::put("/api/admin/courses/library-1/cover")
                        .header("origin", "http://localhost")
                        .header("cookie", &cookie)
                        .body(Body::from(bytes))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(put.status(), StatusCode::OK);
            let get = app
                .clone()
                .oneshot(
                    Request::get("/api/courses/library-1/cover")
                        .header("cookie", &cookie)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(get.status(), StatusCode::OK);
            assert_eq!(get.headers()["content-type"], expected);
        }
    }

    #[tokio::test]
    async fn cover_upload_rejects_unsupported_and_oversized_payloads() {
        let (app, _temp, _state) = media_app().await;
        let cookie = media_cookie(&app).await;

        let unsupported = app
            .clone()
            .oneshot(
                Request::put("/api/admin/courses/library-1/cover")
                    .header("origin", "http://localhost")
                    .header("cookie", &cookie)
                    .body(Body::from(b"not an image".to_vec()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unsupported.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);

        let oversized = app
            .clone()
            .oneshot(
                Request::put("/api/admin/courses/library-1/cover")
                    .header("origin", "http://localhost")
                    .header("cookie", &cookie)
                    .body(Body::from(vec![b'x'; crate::covers::MAX_COVER_BYTES + 1]))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(oversized.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // Neither of the two attempts can have written a cover.
        let get = app
            .oneshot(
                Request::get("/api/courses/library-1/cover")
                    .header("cookie", cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn cover_mutations_require_same_origin_and_a_known_course() {
        let (app, _temp, _state) = media_app().await;
        let cookie = media_cookie(&app).await;

        let no_origin = app
            .clone()
            .oneshot(
                Request::put("/api/admin/courses/library-1/cover")
                    .header("cookie", &cookie)
                    .body(Body::from(png_cover()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(no_origin.status(), StatusCode::FORBIDDEN);

        // `unknown-course` does not exist; `%2e%2e` and `a%2fb` decode to unsafe
        // segments and are refused as if the course were unknown, revealing nothing.
        for id in ["unknown-course", "%2e%2e", "a%2fb"] {
            let put = app
                .clone()
                .oneshot(
                    Request::put(format!("/api/admin/courses/{id}/cover"))
                        .header("origin", "http://localhost")
                        .header("cookie", &cookie)
                        .body(Body::from(png_cover()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(put.status(), StatusCode::NOT_FOUND, "put {id}");

            let get = app
                .clone()
                .oneshot(
                    Request::get(format!("/api/courses/{id}/cover"))
                        .header("cookie", &cookie)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(get.status(), StatusCode::NOT_FOUND, "get {id}");

            let delete = app
                .clone()
                .oneshot(
                    Request::delete(format!("/api/admin/courses/{id}/cover"))
                        .header("origin", "http://localhost")
                        .header("cookie", &cookie)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(delete.status(), StatusCode::NOT_FOUND, "delete {id}");
        }
    }

    #[tokio::test]
    async fn cover_upload_rejects_when_blocking_capacity_is_saturated() {
        let (app, _temp, state) = media_app().await;
        let cookie = media_cookie(&app).await;
        let _permits: Vec<_> = std::iter::from_fn(|| state.try_acquire_blocking_task()).collect();

        let response = app
            .oneshot(
                Request::put("/api/admin/courses/library-1/cover")
                    .header("origin", "http://localhost")
                    .header("cookie", cookie)
                    .body(Body::from(png_cover()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    /// Session of an ordinary (non-administrator) user, created straight in the database: there is no
    /// API path to create a reader, and the test's goal is the cover's authorization.
    async fn reader_cookie(state: &AppState) -> String {
        let token = "token-de-leitor-para-testes-de-capa";
        let mut database = state.database.lock().await;
        database
            .connection()
            .execute(
                "INSERT INTO user (user_id, username, password_hash, is_admin, created_at, must_change_credentials)
                 VALUES ('usr-reader', 'reader', 'phc-placeholder', 0, 0, 0)",
                [],
            )
            .unwrap();
        learnvault_core::create_session(
            &mut database,
            &super::hash_session_token(token),
            "usr-reader",
            i64::MAX,
        )
        .unwrap();
        drop(database);
        // Same name as the server's session cookie (`auth::COOKIE_NAME`).
        format!("learnvault_session={token}")
    }

    #[tokio::test]
    async fn cover_reads_are_authenticated_and_mutations_are_admin_only() {
        let (app, _temp, state) = media_app().await;
        let reader = reader_cookie(&state).await;

        let put = app
            .clone()
            .oneshot(
                Request::put("/api/admin/courses/library-1/cover")
                    .header("origin", "http://localhost")
                    .header("cookie", &reader)
                    .body(Body::from(png_cover()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            put.headers()
                .get("cache-control")
                .and_then(|value| value.to_str().ok()),
            Some("private, no-store")
        );

        let delete = app
            .clone()
            .oneshot(
                Request::delete("/api/admin/courses/library-1/cover")
                    .header("origin", "http://localhost")
                    .header("cookie", &reader)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(delete.status(), StatusCode::FORBIDDEN);

        // Reading is allowed for any authenticated user; without a cover, it is 404.
        let get = app
            .oneshot(
                Request::get("/api/courses/library-1/cover")
                    .header("cookie", reader)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get.status(), StatusCode::NOT_FOUND);

        // The reader could not write anything.
        assert!(
            super::covers::cover_version(
                &super::covers::covers_dir(&state.config.database_path),
                "library-1",
            )
            .is_none()
        );
    }

    #[tokio::test]
    async fn cover_upload_requires_settled_credentials() {
        let (app, _temp, state) = media_app().await;
        {
            let database = state.database.lock().await;
            database
                .connection()
                .execute("UPDATE user SET must_change_credentials = 1", [])
                .unwrap();
        }
        let cookie = media_cookie(&app).await;

        let response = app
            .oneshot(
                Request::put("/api/admin/courses/library-1/cover")
                    .header("origin", "http://localhost")
                    .header("cookie", cookie)
                    .body(Body::from(png_cover()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()["error"],
            "credentials_change_required"
        );
    }
}
