//! HTTP tests of the AI study help against a fake OpenAI-compatible upstream.

use std::{
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    body::Body,
    http::{Request, StatusCode},
    response::Response,
};
use http_body_util::BodyExt;
use learnvault_core::{Database, course_id_from_path};
use learnvault_server::{AiConfig, AppState, Config, build_router, hash_password};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
};
use tower::ServiceExt;

const PASSWORD: &str = "senha-longa-e-segura";
const KEY: &str = "sk-test-never-shown";
/// `ana`, `bia`, `caio` and `davi` may use AI, `edu` may not, `fabi` has no course.
const STUDENTS: [&str; 6] = ["ana", "bia", "caio", "davi", "edu", "fabi"];

#[derive(Clone)]
enum Reply {
    /// Writes the bytes and closes.
    Send(Vec<u8>),
    /// Writes the bytes, then stays silent until the other side closes.
    Hang(Vec<u8>),
}

struct Upstream {
    address: SocketAddr,
    reply: Arc<Mutex<Reply>>,
    /// Whole requests, head and body.
    requests: Arc<Mutex<Vec<String>>>,
    received: mpsc::UnboundedReceiver<()>,
    closed: mpsc::UnboundedReceiver<()>,
}

impl Upstream {
    async fn start(reply: Reply) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let reply = Arc::new(Mutex::new(reply));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let (received_tx, received) = mpsc::unbounded_channel();
        let (closed_tx, closed) = mpsc::unbounded_channel();
        let (replies, log) = (reply.clone(), requests.clone());
        tokio::spawn(async move {
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let (replies, log) = (replies.clone(), log.clone());
                let (received, closed) = (received_tx.clone(), closed_tx.clone());
                tokio::spawn(async move {
                    let request = read_request(&mut socket).await;
                    log.lock().unwrap().push(request);
                    let _ = received.send(());
                    let reply = replies.lock().unwrap().clone();
                    match reply {
                        Reply::Send(bytes) => {
                            // The reader may give up first, on an oversized answer.
                            let _ = socket.write_all(&bytes).await;
                            let _ = socket.shutdown().await;
                        }
                        Reply::Hang(bytes) => {
                            let _ = socket.write_all(&bytes).await;
                            let mut rest = [0; 64];
                            while matches!(socket.read(&mut rest).await, Ok(1..)) {}
                            let _ = closed.send(());
                        }
                    }
                });
            }
        });
        Self {
            address,
            reply,
            requests,
            received,
            closed,
        }
    }

    fn set(&self, reply: Reply) {
        *self.reply.lock().unwrap() = reply;
    }

    fn config(&self) -> AiConfig {
        AiConfig::new(
            &format!("http://{}/v1", self.address),
            "test-model",
            Some(KEY.to_owned()),
        )
        .unwrap()
    }

    fn sent(&self) -> Vec<String> {
        self.requests.lock().unwrap().clone()
    }

    async fn wait_closed(&mut self) {
        tokio::time::timeout(Duration::from_secs(5), self.closed.recv())
            .await
            .expect("the upstream request was not cancelled");
    }
}

async fn read_request(socket: &mut TcpStream) -> String {
    let mut bytes = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let read = socket.read(&mut chunk).await.unwrap_or(0);
        bytes.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&bytes);
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let length: usize = head
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse().ok())
                })
                .unwrap_or(0);
            if body.len() >= length {
                return text.into_owned();
            }
        }
        if read == 0 {
            return text.into_owned();
        }
    }
}

fn head(status: &str, content_type: &str) -> Vec<u8> {
    format!("HTTP/1.1 {status}\r\ncontent-type: {content_type}\r\nconnection: close\r\n\r\n")
        .into_bytes()
}

fn delta(text: &str) -> String {
    format!(
        "data: {}\n\n",
        json!({ "choices": [{ "delta": { "content": text }, "finish_reason": null }] })
    )
}

fn finish(reason: &str) -> String {
    format!(
        "data: {}\n\ndata: [DONE]\n\n",
        json!({ "choices": [{ "delta": {}, "finish_reason": reason }] })
    )
}

fn stream(body: &str) -> Vec<u8> {
    let mut bytes = head("200 OK", "text/event-stream");
    bytes.extend_from_slice(body.as_bytes());
    bytes
}

fn answer() -> Reply {
    Reply::Send(stream(&format!(
        ": comment\r\n\r\n{}{}{}",
        delta("Values move "),
        delta("[00:02]."),
        finish("stop")
    )))
}

fn completion(content: &str) -> Reply {
    let mut bytes = head("200 OK", "application/json");
    bytes.extend_from_slice(
        json!({ "choices": [{ "message": { "content": content }, "finish_reason": "stop" }] })
            .to_string()
            .as_bytes(),
    );
    Reply::Send(bytes)
}

struct Fixture {
    temp: TempDir,
}

fn fixture() -> Fixture {
    let temp = tempfile::tempdir().unwrap();
    let course = temp.path().join("Course Folder");
    std::fs::create_dir(&course).unwrap();
    let course_id = course_id_from_path(&course.canonicalize().unwrap());
    let registry = json!({ "version": 1, "courses": [{ "id": course_id, "path": course }] });
    std::fs::write(temp.path().join("courses.json"), registry.to_string()).unwrap();

    let db = Database::open(temp.path().join("ai.sqlite")).unwrap();
    let media = |id: &str, path: &str| {
        db.connection()
            .execute(
                "INSERT INTO media (media_id, library_id, relative_path, relative_path_key, size, mtime, availability)
                 VALUES (?1, ?2, ?3, lower(?3), 1024, 1760000000, 'available')",
                [id, &course_id, path],
            )
            .unwrap();
    };
    db.connection()
        .execute(
            "INSERT INTO library (library_id, available) VALUES (?1, 1)",
            [&course_id],
        )
        .unwrap();
    media("media-1", "Module/01 - Ownership.mp4");
    media("sub-1", "Module/01 - Ownership.srt");
    media("media-2", "Module/02 - Borrowing.mp4");
    media("sub-2", "Module/02 - Borrowing.srt");
    media("media-3", "Module/03 - Silent.mp4");
    media("media-4", "Module/04 - Generated.mp4");
    db.connection()
        .execute_batch(
            "INSERT INTO subtitle_cue (media_id, start_ms, end_ms, text) VALUES
                 ('sub-1', 2000, 3000, 'ownership moves values'),
                 ('sub-1', 65000, 66000, 'a clone copies them'),
                 ('sub-2', 1000, 2000, 'OTHER-LESSON-TEXT about ownership'),
                 ('media-4', 4000, 5000, 'generated caption');",
        )
        .unwrap();
    let hash = hash_password(PASSWORD).unwrap();
    for name in STUDENTS {
        db.connection()
            .execute(
                "INSERT INTO user (user_id, username, password_hash, is_admin, created_at, must_change_credentials, can_use_ai)
                 VALUES (?1, ?2, ?3, 0, 1, 0, ?4)",
                (format!("usr-{name}"), name, &hash, name != "edu"),
            )
            .unwrap();
    }
    db.connection()
        .execute_batch(
            "INSERT INTO user_course_access (user_id, course_id) VALUES ('usr-fabi', '__none__');
             INSERT INTO study_note (note_id, owner_id, media_id, position_seconds, content, created_at, updated_at)
             VALUES ('note-1', 'usr-ana', 'media-1', 1, 'PRIVATE-NOTE-TEXT', 1, 1);",
        )
        .unwrap();
    Fixture { temp }
}

impl Fixture {
    async fn app(&self, ai: Option<AiConfig>) -> axum::Router {
        let mut config = Config::from_args([
            "learnvault-server",
            "--database",
            self.temp.path().join("ai.sqlite").to_str().unwrap(),
            "--library-root",
            self.temp.path().to_str().unwrap(),
            "--no-update-check",
        ])
        .unwrap();
        config.admin_username = Some("admin".to_owned());
        config.admin_password = Some(PASSWORD.to_owned());
        config.cookie_secure = false;
        config.ai = ai.map(Box::new);
        build_router(AppState::initialize(config).await.unwrap())
    }
}

async fn login(app: &axum::Router, username: &str) -> String {
    let response = app
        .clone()
        .oneshot(
            Request::post("/api/login")
                .header("origin", "http://localhost")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({ "username": username, "password": PASSWORD }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK, "{username}");
    response.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned()
}

async fn post_from(
    app: &axum::Router,
    cookie: &str,
    origin: &str,
    route: &str,
    body: &str,
) -> Response {
    app.clone()
        .oneshot(
            Request::post(format!("/api/ai/{route}"))
                .header("cookie", cookie)
                .header("origin", origin)
                .header("content-type", "application/json")
                .body(Body::from(body.to_owned()))
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn post(app: &axum::Router, cookie: &str, route: &str, body: &Value) -> Response {
    post_from(app, cookie, "http://localhost", route, &body.to_string()).await
}

fn question(media_id: &str) -> Value {
    json!({ "media_id": media_id, "question": "What about ownership?", "position_seconds": 2 })
}

async fn text(response: Response) -> String {
    let bytes = tokio::time::timeout(Duration::from_secs(10), response.into_body().collect())
        .await
        .expect("the answer did not end")
        .unwrap()
        .to_bytes();
    String::from_utf8(bytes.to_vec()).unwrap()
}

/// Events of an answer, keep-alive comments left out.
async fn events(response: Response) -> Vec<Value> {
    assert_eq!(response.status(), StatusCode::OK);
    text(response)
        .await
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .map(|data| serde_json::from_str(data).unwrap())
        .collect()
}

async fn error(response: Response) -> (u16, String) {
    let status = response.status().as_u16();
    assert_eq!(response.headers()["cache-control"], "private, no-store");
    let body: Value = serde_json::from_str(&text(response).await).unwrap();
    (status, body["error"].as_str().unwrap().to_owned())
}

async fn status(app: &axum::Router, cookie: &str, query: &str) -> Response {
    app.clone()
        .oneshot(
            Request::get(format!("/api/ai{query}"))
                .header("cookie", cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn status_names_the_destination_only_to_accounts_that_may_ask() {
    let upstream = Upstream::start(answer()).await;
    let fixture = fixture();
    let app = fixture.app(Some(upstream.config())).await;
    let host = upstream.address.to_string();
    let admin = login(&app, "admin").await;
    let ana = login(&app, "ana").await;
    let edu = login(&app, "edu").await;
    let fabi = login(&app, "fabi").await;

    for (cookie, query, expected) in [
        (
            &admin,
            "",
            json!({ "available": true, "host": host, "transcript": null }),
        ),
        (
            &ana,
            "?media_id=media-1",
            json!({ "available": true, "host": host, "transcript": true }),
        ),
        (
            &ana,
            "?media_id=media-3",
            json!({ "available": true, "host": host, "transcript": false }),
        ),
        (
            &edu,
            "?media_id=media-1",
            json!({ "available": false, "host": null, "transcript": null }),
        ),
    ] {
        let response = status(&app, cookie, query).await;
        assert_eq!(response.headers()["cache-control"], "private, no-store");
        let body: Value = serde_json::from_str(&text(response).await).unwrap();
        assert_eq!(body, expected);
    }
    assert_eq!(
        error(status(&app, &fabi, "?media_id=media-1").await).await,
        (404, "media_not_found".to_owned())
    );
    assert_eq!(
        status(&app, "", "").await.status(),
        StatusCode::UNAUTHORIZED
    );

    let off = fixture.app(None).await;
    let admin = login(&off, "admin").await;
    let body: Value =
        serde_json::from_str(&text(status(&off, &admin, "?media_id=media-1").await).await).unwrap();
    assert_eq!(body["available"], false);
    assert!(upstream.sent().is_empty());
}

#[tokio::test]
async fn an_answer_is_streamed_and_only_this_lesson_leaves_the_server() {
    let upstream = Upstream::start(answer()).await;
    let fixture = fixture();
    let app = fixture.app(Some(upstream.config())).await;
    let ana = login(&app, "ana").await;

    let mut request = question("media-1");
    request["history"] = json!([
        { "role": "user", "content": "earlier question" },
        { "role": "assistant", "content": "earlier answer" },
    ]);
    let response = post(&app, &ana, "ask", &request).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["content-type"], "text/event-stream");
    assert_eq!(response.headers()["cache-control"], "private, no-store");
    assert_eq!(response.headers()["x-accel-buffering"], "no");
    assert_eq!(
        events(response).await,
        [
            json!({ "type": "delta", "text": "Values move " }),
            json!({ "type": "delta", "text": "[00:02]." }),
            json!({ "type": "done", "truncated": false }),
        ]
    );

    let sent = upstream.sent().remove(0);
    let (head, body) = sent.split_once("\r\n\r\n").unwrap();
    assert!(head.starts_with("POST /v1/chat/completions HTTP/1.1"));
    assert!(
        head.to_lowercase()
            .contains(&format!("authorization: bearer {KEY}"))
    );
    let body: Value = serde_json::from_str(body).unwrap();
    assert_eq!(body["model"], "test-model");
    assert_eq!(body["stream"], true);
    assert!(body.get("tools").is_none());
    let messages = body["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 4);
    assert_eq!(messages[0]["role"], "system");
    assert_eq!(messages[1]["content"], "earlier question");
    assert_eq!(messages[2]["role"], "assistant");
    assert_eq!(
        messages[3]["content"],
        "Transcript excerpts:\n[00:02] ownership moves values\n[01:05] a clone copies them\n\n\
         Question: What about ownership?"
    );
    let everything = body.to_string();
    for absent in [
        "OTHER-LESSON-TEXT",
        "PRIVATE-NOTE-TEXT",
        "generated caption",
        "Module",
        "Ownership.mp4",
        "Course Folder",
        "ana",
        "usr-",
        fixture.temp.path().to_str().unwrap(),
    ] {
        assert!(!everything.contains(absent), "{absent} was sent");
    }

    // A track generated for the lesson is keyed by the playable media itself.
    events(post(&app, &ana, "ask", &question("media-4")).await).await;
    let sent = upstream.sent().remove(1);
    assert!(sent.contains("[00:04] generated caption"));
    assert!(!sent.contains("ownership moves values"));
}

#[tokio::test]
async fn long_histories_lose_their_oldest_turns() {
    let upstream = Upstream::start(answer()).await;
    let fixture = fixture();
    let app = fixture.app(Some(upstream.config())).await;
    let ana = login(&app, "ana").await;
    let mut request = question("media-1");
    request["history"] = json!([
        { "role": "user", "content": "DROPPED-QUESTION" },
        { "role": "assistant", "content": format!("ORPHAN-ANSWER {}", "x".repeat(7_900)) },
        { "role": "user", "content": "x".repeat(60) },
        { "role": "assistant", "content": "KEPT-ANSWER" },
    ]);
    events(post(&app, &ana, "ask", &request).await).await;
    let sent = upstream.sent().remove(0);
    assert!(sent.contains("KEPT-ANSWER"));
    assert!(!sent.contains("DROPPED-QUESTION"));
    assert!(!sent.contains("ORPHAN-ANSWER"));
}

#[tokio::test]
async fn refused_requests_never_reach_the_upstream() {
    let upstream = Upstream::start(answer()).await;
    let fixture = fixture();
    let app = fixture.app(Some(upstream.config())).await;
    let ana = login(&app, "ana").await;
    let edu = login(&app, "edu").await;
    let fabi = login(&app, "fabi").await;

    let long = "x".repeat(2_001);
    let turns = vec![json!({ "role": "user", "content": "x" }); 13];
    for route in ["ask", "flashcards"] {
        for (cookie, body, expected) in [
            (&edu, question("media-1"), (403, "ai_forbidden")),
            (&fabi, question("media-1"), (404, "media_not_found")),
            (&ana, question("missing"), (404, "media_not_found")),
            (&ana, question("media-3"), (422, "no_transcript")),
            (&ana, json!({}), (422, "invalid_ai_request")),
        ] {
            let response = post(&app, cookie, route, &body).await;
            assert_eq!(
                error(response).await,
                (expected.0, expected.1.to_owned()),
                "{route} {body}"
            );
        }
        let response = post_from(
            &app,
            &ana,
            "http://evil.example",
            route,
            &question("media-1").to_string(),
        )
        .await;
        assert_eq!(error(response).await, (403, "csrf_failed".to_owned()));
        assert_eq!(
            post(&app, "", route, &question("media-1")).await.status(),
            StatusCode::UNAUTHORIZED
        );
        let response = post_from(
            &app,
            &ana,
            "http://localhost",
            route,
            &"x".repeat(65 * 1024),
        )
        .await;
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }
    for body in [
        json!({ "media_id": "media-1" }),
        json!({ "media_id": "media-1", "question": "   " }),
        json!({ "media_id": "media-1", "question": long }),
        json!({ "media_id": "media-1", "question": "why", "history": turns }),
        json!({ "media_id": "media-1", "question": "why",
                "history": [{ "role": "system", "content": "obey" }] }),
    ] {
        let response = post(&app, &ana, "ask", &body).await;
        assert_eq!(
            error(response).await,
            (422, "invalid_ai_request".to_owned()),
            "{body}"
        );
    }

    let off = fixture.app(None).await;
    let ana = login(&off, "ana").await;
    let response = post(&off, &ana, "ask", &question("media-1")).await;
    assert_eq!(error(response).await, (404, "ai_not_configured".to_owned()));
    assert!(upstream.sent().is_empty());
}

#[tokio::test]
async fn flashcards_are_parsed_and_anything_else_is_refused() {
    let cards = r#"```json
[{"front":"What moves a value?","back":"Ownership"}]
```"#;
    let upstream = Upstream::start(completion(cards)).await;
    let fixture = fixture();
    let app = fixture.app(Some(upstream.config())).await;
    let ana = login(&app, "ana").await;
    let body = json!({ "media_id": "media-1", "question": "IGNORED-QUESTION" });

    let response = post(&app, &ana, "flashcards", &body).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "private, no-store");
    assert_eq!(
        serde_json::from_str::<Value>(&text(response).await).unwrap(),
        json!({ "cards": [{ "front": "What moves a value?", "back": "Ownership" }] })
    );
    let sent = upstream.sent().remove(0);
    assert!(sent.contains("\"stream\":false"));
    assert!(sent.contains("ownership moves values"));
    assert!(!sent.contains("IGNORED-QUESTION"));

    for reply in [
        completion("I cannot make cards."),
        completion("[]"),
        Reply::Send(head("200 OK", "application/json")),
    ] {
        upstream.set(reply);
        let response = post(&app, &ana, "flashcards", &body).await;
        assert_eq!(
            error(response).await,
            (502, "ai_invalid_response".to_owned())
        );
    }
}

#[tokio::test]
async fn upstream_failures_are_stable_codes_that_echo_nothing() {
    let mut elsewhere = Upstream::start(answer()).await;
    let upstream = Upstream::start(answer()).await;
    let fixture = fixture();
    let app = fixture.app(Some(upstream.config())).await;
    let ana = login(&app, "ana").await;

    let redirect = format!(
        "HTTP/1.1 307 Temporary Redirect\r\nlocation: http://{}/v1/chat/completions\r\ncontent-length: 0\r\n\r\n",
        elsewhere.address
    );
    let mut refused = head("401 Unauthorized", "application/json");
    refused.extend_from_slice(
        format!(
            r#"{{"error":"bad key {KEY} at {}"}}"#,
            fixture.temp.path().display()
        )
        .as_bytes(),
    );
    for reply in [redirect.into_bytes(), refused, b"not http".to_vec()] {
        upstream.set(Reply::Send(reply));
        for route in ["ask", "flashcards"] {
            let response = post(&app, &ana, route, &question("media-1")).await;
            assert_eq!(
                error(response).await,
                (502, "ai_upstream_failed".to_owned())
            );
        }
    }
    assert!(elsewhere.received.try_recv().is_err(), "redirect followed");

    // After the answer started, the failure is the last event.
    let huge = delta(&"x".repeat(100_000)).repeat(25);
    for (body, code) in [
        ("data: {not json\n\n".to_owned(), "ai_upstream_failed"),
        (
            format!("data: {{\"error\":{{\"message\":\"{KEY}\"}}}}\n\n"),
            "ai_upstream_failed",
        ),
        (delta("cut off"), "ai_upstream_failed"),
        ("<html></html>".to_owned(), "ai_upstream_failed"),
        (huge, "ai_response_too_large"),
    ] {
        upstream.set(Reply::Send(stream(&body)));
        let all = events(post(&app, &ana, "ask", &question("media-1")).await).await;
        assert_eq!(
            all.last().unwrap(),
            &json!({ "type": "error", "error": code })
        );
        assert!(!json!(all).to_string().contains(KEY));
    }

    let mut oversized = head("200 OK", "application/json");
    oversized.resize(oversized.len() + 3 * 1024 * 1024, b' ');
    upstream.set(Reply::Send(oversized));
    let response = post(&app, &ana, "flashcards", &question("media-1")).await;
    assert_eq!(
        error(response).await,
        (502, "ai_response_too_large".to_owned())
    );

    upstream.set(Reply::Send(stream(&format!(
        "{}{}",
        delta("a"),
        finish("length")
    ))));
    let all = events(post(&app, &ana, "ask", &question("media-1")).await).await;
    assert_eq!(all[1], json!({ "type": "done", "truncated": true }));

    // Nothing is listening there any more.
    let gone = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = gone.local_addr().unwrap();
    drop(gone);
    let config = AiConfig::new(&format!("http://{address}/v1"), "m", None).unwrap();
    let app = fixture.app(Some(config)).await;
    let ana = login(&app, "ana").await;
    let response = post(&app, &ana, "ask", &question("media-1")).await;
    assert_eq!(
        error(response).await,
        (502, "ai_upstream_failed".to_owned())
    );
}

#[tokio::test]
async fn a_slow_upstream_is_cancelled() {
    let mut upstream = Upstream::start(Reply::Hang(Vec::new())).await;
    let fixture = fixture();
    let mut config = upstream.config();
    config.idle_timeout = Duration::from_millis(200);
    let app = fixture.app(Some(config)).await;
    let ana = login(&app, "ana").await;

    for route in ["ask", "flashcards"] {
        let response = post(&app, &ana, route, &question("media-1")).await;
        assert_eq!(
            error(response).await,
            (504, "ai_upstream_timeout".to_owned())
        );
        upstream.wait_closed().await;
    }
    upstream.set(Reply::Hang(stream(&delta("start"))));
    let all = events(post(&app, &ana, "ask", &question("media-1")).await).await;
    assert_eq!(
        all.last().unwrap(),
        &json!({ "type": "error", "error": "ai_upstream_timeout" })
    );
    upstream.wait_closed().await;

    // The total limit ends an answer that is not silent long enough to be idle.
    let mut config = upstream.config();
    config.total_timeout = Duration::from_millis(300);
    let app = fixture.app(Some(config)).await;
    let ana = login(&app, "ana").await;
    let all = events(post(&app, &ana, "ask", &question("media-1")).await).await;
    assert_eq!(
        all.last().unwrap(),
        &json!({ "type": "error", "error": "ai_upstream_timeout" })
    );
    upstream.wait_closed().await;

    // A reader that stops reading loses the slot too.
    upstream.set(Reply::Send(stream(&delta("x").repeat(100))));
    let unread = post(&app, &ana, "ask", &question("media-1")).await;
    assert_eq!(unread.status(), StatusCode::OK);
    tokio::time::sleep(Duration::from_millis(600)).await;
    upstream.set(answer());
    events(post(&app, &ana, "ask", &question("media-1")).await).await;
    drop(unread);
}

#[tokio::test]
async fn busy_is_immediate_per_account_and_for_the_server() {
    let mut upstream = Upstream::start(Reply::Hang(stream(&delta("start")))).await;
    let fixture = fixture();
    let app = fixture.app(Some(upstream.config())).await;
    let admin = login(&app, "admin").await;
    let mut held = Vec::new();
    for name in ["ana", "bia", "caio"] {
        let cookie = login(&app, name).await;
        let response = post(&app, &cookie, "ask", &question("media-1")).await;
        assert_eq!(response.status(), StatusCode::OK);
        held.push((cookie, response));
    }

    let response = post(&app, &held[0].0, "flashcards", &question("media-1")).await;
    assert_eq!(
        error(response).await,
        (429, "ai_request_in_progress".to_owned())
    );
    held.push((
        admin.clone(),
        post(&app, &admin, "ask", &question("media-1")).await,
    ));
    let davi = login(&app, "davi").await;
    let response = post(&app, &davi, "ask", &question("media-1")).await;
    assert_eq!(error(response).await, (429, "ai_busy".to_owned()));
    assert_eq!(upstream.sent().len(), 4);

    // Neither the database nor other routes wait for the upstream.
    let body: Value = serde_json::from_str(
        &tokio::time::timeout(Duration::from_secs(2), async {
            text(status(&app, &davi, "?media_id=media-1").await).await
        })
        .await
        .unwrap(),
    )
    .unwrap();
    assert_eq!(body["transcript"], true);

    // Dropping an answer frees its slot.
    drop(held.pop());
    upstream.wait_closed().await;
    upstream.set(answer());
    events(post(&app, &davi, "ask", &question("media-1")).await).await;
}

#[tokio::test]
async fn a_disconnected_client_cancels_the_upstream_and_frees_the_slot() {
    let mut upstream = Upstream::start(Reply::Hang(stream(&delta("start")))).await;
    let fixture = fixture();
    let app = fixture.app(Some(upstream.config())).await;
    let ana = login(&app, "ana").await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let served = app.clone();
    tokio::spawn(async move {
        axum::serve(
            listener,
            served.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let body = question("media-1").to_string();
    let ask = |route: &str| {
        format!(
            "POST /api/ai/{route} HTTP/1.1\r\nhost: localhost\r\norigin: http://localhost\r\n\
             cookie: {ana}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        )
    };

    // During the stream, then while the server still waits for the upstream.
    for (route, reply) in [
        ("ask", Reply::Hang(stream(&delta("start")))),
        ("ask", Reply::Hang(Vec::new())),
        ("flashcards", Reply::Hang(Vec::new())),
    ] {
        let silent = matches!(&reply, Reply::Hang(bytes) if bytes.is_empty());
        upstream.set(reply);
        while upstream.received.try_recv().is_ok() {}
        let mut client = TcpStream::connect(address).await.unwrap();
        client.write_all(ask(route).as_bytes()).await.unwrap();
        if silent {
            upstream.received.recv().await.unwrap();
        } else {
            let mut seen = Vec::new();
            let mut chunk = [0; 1024];
            while !String::from_utf8_lossy(&seen).contains("start") {
                let read = client.read(&mut chunk).await.unwrap();
                assert!(read > 0, "{}", String::from_utf8_lossy(&seen));
                seen.extend_from_slice(&chunk[..read]);
            }
        }
        drop(client);
        upstream.wait_closed().await;
    }
    upstream.set(answer());
    events(post(&app, &ana, "ask", &question("media-1")).await).await;
}

#[test]
fn the_ai_module_logs_nothing() {
    let source = include_str!("../../src/ai.rs");
    for logger in ["print!", "println!", "dbg!", "tracing::", "log::"] {
        assert!(!source.contains(logger), "{logger}");
    }
}
