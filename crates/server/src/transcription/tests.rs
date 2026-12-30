use super::{demuxer, detected_language, progress};

#[test]
fn every_playable_extension_has_a_forced_demuxer() {
    for extension in [
        "mp4", "m4v", "mov", "webm", "mkv", "ts", "ogv", "avi", "wmv", "flv", "mp3", "wav", "ogg",
        "oga", "m4a", "flac", "aac", "opus", "weba", "wma",
    ] {
        let path = format!("lesson.{}", extension.to_uppercase());
        assert!(learnvault_core::is_probable_av_extension(&path));
        assert!(demuxer(&path).is_some(), "{extension}");
    }
    for path in ["list.m3u8", "concat.txt", "notes.pdf", "lesson"] {
        assert_eq!(demuxer(path), None);
    }
}

#[test]
fn a_dropped_reservation_frees_the_slot() {
    let jobs = super::Transcriptions::default();
    let job = super::Job {
        media_id: "media".to_owned(),
        course_id: "course".to_owned(),
        lesson_title: "Lesson".to_owned(),
        user_id: "user".to_owned(),
        language: "auto".to_owned(),
        percent: Default::default(),
        cancel: Default::default(),
        done: Default::default(),
    };
    let done = job.done.clone();
    let slot = jobs.occupy(job);
    assert!(jobs.running().is_some());
    drop(slot);
    assert!(jobs.running().is_none());
    assert!(done.is_cancelled());
}

#[test]
fn whisper_stderr_lines_are_parsed() {
    assert_eq!(
        progress("whisper_print_progress_callback: progress =  45%"),
        Some(45)
    );
    assert_eq!(progress("progress = many%"), None);
    assert_eq!(
        detected_language("whisper_full_with_state: auto-detected language: pt (p = 0.9)"),
        Some("pt".to_owned())
    );
    assert_eq!(detected_language("auto-detected language: ../x"), None);
}

/// The jobs run real child processes, so these use shell scripts standing in for the tools.
#[cfg(unix)]
mod jobs {
    use std::{
        fs,
        io::Write as _,
        path::{Path, PathBuf},
        process::{Command, Stdio},
        time::Duration,
    };

    use axum::{
        Router,
        body::Body,
        http::{Method, Request, StatusCode, header},
    };
    use http_body_util::BodyExt as _;
    use learnvault_core::CourseRoot;
    use serde_json::{Value, json};
    use tempfile::TempDir;
    use tower::ServiceExt as _;

    use crate::{
        AppState, Config, TranscriptionConfig, build_router, courses::RegisteredCourse,
        transcription::TEMP_PREFIX,
    };

    const PASSWORD: &str = "uma senha local muito segura";

    /// Writes an executable from a child process, so no thread of this test binary ever holds a
    /// write handle that a concurrent `fork` could inherit (`ETXTBSY`).
    fn script(path: &Path, body: &str) {
        let mut child = Command::new("sh")
            .args(["-c", "cat > \"$1\" && chmod +x \"$1\"", "sh"])
            .arg(path)
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(format!("#!/bin/sh\n{body}").as_bytes())
            .unwrap();
        assert!(child.wait().unwrap().success());
    }

    const FAKE_FFMPEG: &str = r#"[ "$1" = "-version" ] && exit 0
for last; do :; done
cat > "$last"
"#;

    /// Behaviour comes from the `mode` file beside the model.
    const FAKE_WHISPER: &str = r#"printf '%s\n' "$@" > "$(dirname "$2")/whisper.args"
dir=$(dirname "$2")
echo $$ > "$dir/whisper.pid"
while [ $# -gt 0 ]; do [ "$1" = "-of" ] && out=$2; shift; done
echo "whisper_full_with_state: auto-detected language: pt (p = 0.97)" >&2
echo "whisper_print_progress_callback: progress =  45%" >&2
case $(cat "$dir/mode") in
  hang) exec sleep 60 ;;
  wait) while [ ! -e "$dir/go" ]; do sleep 0.02; done ;;
  fail) echo "boom /private/model.bin" >&2; exit 3 ;;
  silent) printf 'WEBVTT\n\n' > "$out.vtt"; exit 0 ;;
esac
printf 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n synthetic <transcript> phrase\n\n' > "$out.vtt"
"#;

    struct App {
        temp: TempDir,
        state: AppState,
        router: Router,
        admin: String,
    }

    fn config(temp: &Path) -> Config {
        let data = temp.join("data");
        let mut config = Config::from_args([
            "learnvault-server",
            "--database",
            data.join("learnvault.sqlite").to_str().unwrap(),
            "--no-update-check",
        ])
        .unwrap();
        config.admin_username = Some("admin".to_owned());
        config.admin_password = Some(PASSWORD.to_owned());
        config.cookie_secure = false;
        config.transcription = Some(TranscriptionConfig {
            ffmpeg_path: temp.join("ffmpeg"),
            whisper_cli_path: temp.join("whisper-cli"),
            model_path: temp.join("model.bin"),
            threads: 2,
            timeout: Duration::from_secs(30),
        });
        config
    }

    /// Two local courses: `course-a` with two lessons and `course-b` with one.
    async fn app_with(adjust: impl FnOnce(&Path, &mut Config)) -> App {
        let temp = tempfile::tempdir().unwrap();
        script(&temp.path().join("ffmpeg"), FAKE_FFMPEG);
        script(&temp.path().join("whisper-cli"), FAKE_WHISPER);
        fs::write(temp.path().join("model.bin"), b"model").unwrap();
        fs::write(temp.path().join("mode"), "ok").unwrap();
        for (course, file) in [
            ("course-a", "01 One.mp4"),
            ("course-a", "02 Two.mp4"),
            ("course-b", "01 Other.mp4"),
        ] {
            fs::create_dir_all(temp.path().join(course)).unwrap();
            fs::write(
                temp.path().join(course).join(file),
                format!("synthetic {course} {file}"),
            )
            .unwrap();
        }
        let mut config = config(temp.path());
        adjust(temp.path(), &mut config);
        let state = AppState::initialize(config).await.unwrap();
        for id in ["course-a", "course-b"] {
            state.courses.write().unwrap().push(RegisteredCourse {
                id: id.to_owned(),
                title: id.to_owned(),
                root: CourseRoot::resolve(&temp.path().join(id)).unwrap(),
            });
        }
        let router = build_router(state.clone());
        let admin = login(&router, "admin").await;
        let app = App {
            temp,
            state,
            router,
            admin,
        };
        app.rescan().await;
        app
    }

    async fn app() -> App {
        app_with(|_, _| {}).await
    }

    async fn login(router: &Router, username: &str) -> String {
        let response = router
            .clone()
            .oneshot(
                Request::post("/api/login")
                    .header("origin", "http://localhost")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({"username": username, "password": PASSWORD}).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        response.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned()
    }

    impl App {
        async fn rescan(&self) {
            let mut database = self.state.database.clone().lock_owned().await;
            for id in ["course-a", "course-b"] {
                learnvault_core::rescan(&mut database, id, &self.temp.path().join(id)).unwrap();
            }
        }

        async fn media(&self, course: &str, path: &str) -> String {
            let database = self.state.database.lock().await;
            database
                .connection()
                .query_row(
                    "SELECT media_id FROM media WHERE library_id = ?1 AND relative_path = ?2",
                    [course, path],
                    |row| row.get(0),
                )
                .unwrap()
        }

        fn mode(&self, mode: &str) {
            fs::write(self.temp.path().join("mode"), mode).unwrap();
        }

        async fn send(
            &self,
            method: Method,
            uri: &str,
            cookie: &str,
            origin: Option<&str>,
            body: &str,
        ) -> (StatusCode, header::HeaderMap, String) {
            let mut request = Request::builder()
                .method(method)
                .uri(uri)
                .header("cookie", cookie)
                .header("content-type", "application/json");
            if let Some(origin) = origin {
                request = request.header("origin", origin);
            }
            let response = self
                .router
                .clone()
                .oneshot(request.body(Body::from(body.to_owned())).unwrap())
                .await
                .unwrap();
            let (parts, body) = response.into_parts();
            let bytes = body.collect().await.unwrap().to_bytes();
            (
                parts.status,
                parts.headers,
                String::from_utf8_lossy(&bytes).into_owned(),
            )
        }

        async fn call(
            &self,
            method: Method,
            uri: &str,
            cookie: &str,
            body: &str,
        ) -> (StatusCode, Value) {
            let (status, _, body) = self
                .send(method, uri, cookie, Some("http://localhost"), body)
                .await;
            (status, serde_json::from_str(&body).unwrap_or(Value::Null))
        }

        async fn status(&self, media: &str, cookie: &str) -> (StatusCode, Value) {
            self.call(Method::GET, &route(media), cookie, "").await
        }

        async fn start(&self, media: &str, cookie: &str) -> (StatusCode, Value) {
            self.call(Method::POST, &route(media), cookie, "{}").await
        }

        /// Status of the lesson once no job of it is running.
        async fn finished(&self, media: &str) -> Value {
            self.until(media, |status| status["job"].is_null()).await
        }

        async fn until(&self, media: &str, done: impl Fn(&Value) -> bool) -> Value {
            tokio::time::timeout(Duration::from_secs(20), async {
                loop {
                    let (_, status) = self.status(media, &self.admin).await;
                    if done(&status) {
                        return status;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap()
        }

        async fn generate(&self, media: &str) -> Value {
            let (status, body) = self.start(media, &self.admin).await;
            assert_eq!(status, StatusCode::ACCEPTED, "{body}");
            self.finished(media).await
        }

        /// A second account, returned with its cookie.
        async fn user(&self, name: &str, courses: Value, can_transcribe: bool) -> String {
            let (status, user) = self
                .call(
                    Method::POST,
                    "/api/admin/users",
                    &self.admin,
                    &json!({"username": name, "password": PASSWORD, "allowed_course_ids": courses})
                        .to_string(),
                )
                .await;
            assert!(status.is_success(), "{status} {user}");
            let database = self.state.database.lock().await;
            database
                .connection()
                .execute(
                    "UPDATE user SET can_transcribe = ?2, must_change_credentials = 0 WHERE username = ?1",
                    (name, can_transcribe),
                )
                .unwrap();
            drop(database);
            login(&self.router, name).await
        }

        fn whisper_pid(&self) -> String {
            fs::read_to_string(self.temp.path().join("whisper.pid"))
                .unwrap()
                .trim()
                .to_owned()
        }

        fn temp_dirs(&self) -> Vec<PathBuf> {
            fs::read_dir(self.temp.path().join("data"))
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| {
                    path.file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with(TEMP_PREFIX)
                })
                .collect()
        }
    }

    fn route(media: &str) -> String {
        format!("/api/media/{media}/transcription")
    }

    /// `kill -0` still succeeds on a zombie, so this also proves the child was reaped.
    fn process_exists(pid: &str) -> bool {
        Command::new("kill")
            .args(["-0", pid])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
    }

    #[tokio::test]
    async fn a_finished_job_publishes_a_track_that_is_served_and_searchable() {
        let app = app().await;
        let media = app.media("course-a", "01 One.mp4").await;
        let (status, before) = app.status(&media, &app.admin).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(before["available"], true);
        assert_eq!(before["can_generate"], true);
        assert_eq!(before["track"], Value::Null);
        assert_eq!(before["languages"][0], "auto");

        let after = app.generate(&media).await;
        assert_eq!(after["last_error"], Value::Null);
        assert_eq!(after["track"]["language"], "pt");
        assert_eq!(
            after["track"]["url"],
            format!("/api/media/{media}/transcription.vtt")
        );
        assert_eq!(after["can_generate"], true, "an admin can regenerate");
        assert!(app.temp_dirs().is_empty());

        let args = fs::read_to_string(app.temp.path().join("whisper.args")).unwrap();
        let args: Vec<&str> = args.lines().collect();
        for pair in [["-l", "auto"], ["-t", "2"]] {
            assert!(args.windows(2).any(|window| window == pair), "{args:?}");
        }
        assert!(args.contains(&"-ovtt") && args.contains(&"-pp"));

        let (status, headers, vtt) = app
            .send(
                Method::GET,
                &format!("{}.vtt", route(&media)),
                &app.admin,
                None,
                "",
            )
            .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers[header::CONTENT_TYPE], "text/vtt; charset=utf-8");
        assert_eq!(headers[header::CACHE_CONTROL], "private, no-store");
        assert_eq!(
            vtt,
            "WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nsynthetic &lt;transcript&gt; phrase\n"
        );

        let (_, found) = app
            .call(Method::GET, "/api/search?q=synthetic", &app.admin, "")
            .await;
        assert_eq!(found["subtitles"][0]["media_id"], media.as_str());
        assert_eq!(found["subtitles"][0]["start_ms"], 1000);

        // AI study help reads the same cues as the lesson's transcript.
        let database = app.state.database.lock().await;
        let transcript = learnvault_core::lesson_transcript(&database, &media, "")
            .unwrap()
            .unwrap();
        assert_eq!(transcript.cues.len(), 1);
    }

    #[tokio::test]
    async fn one_job_at_a_time_reports_progress_and_cancel_reaps_the_child() {
        let app = app().await;
        let one = app.media("course-a", "01 One.mp4").await;
        let other = app.media("course-b", "01 Other.mp4").await;
        let starter = app.user("starter", Value::Null, true).await;
        let outsider = app.user("outsider", json!(["course-b"]), true).await;
        app.mode("hang");

        let (status, body) = app.start(&one, &starter).await;
        assert_eq!(status, StatusCode::ACCEPTED, "{body}");
        assert_eq!(body["job"]["can_cancel"], true);
        let running = app
            .until(&one, |status| status["job"]["percent"] == 45)
            .await;
        assert_eq!(running["can_generate"], false);

        let (status, busy) = app.start(&other, &app.admin).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(busy["error"], "transcription_busy");
        assert_eq!(busy["running"]["media_id"], one.as_str());
        assert_eq!(busy["running"]["course_id"], "course-a");
        assert_eq!(busy["running"]["lesson_title"], "One");
        assert_eq!(busy["running"]["percent"], 45);
        let (_, generic) = app.start(&other, &outsider).await;
        assert_eq!(
            generic,
            json!({"error": "transcription_busy", "running": null})
        );

        let someone = app.user("someone", Value::Null, true).await;
        let (status, body) = app.call(Method::DELETE, &route(&one), &someone, "").await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
        let (status, _) = app.call(Method::DELETE, &route(&one), &outsider, "").await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        let pid = app.whisper_pid();
        assert!(process_exists(&pid));
        let (status, _) = app.call(Method::DELETE, &route(&one), &starter, "").await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert!(!process_exists(&pid));
        assert!(app.temp_dirs().is_empty());
        let (_, after) = app.status(&one, &app.admin).await;
        assert_eq!(after["job"], Value::Null);
        assert_eq!(after["track"], Value::Null);
        assert_eq!(after["last_error"], Value::Null);
        let (status, body) = app.call(Method::DELETE, &route(&one), &app.admin, "").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["error"], "no_job");
    }

    #[tokio::test]
    async fn a_failed_regeneration_keeps_the_previous_track_and_hides_tool_output() {
        let app = app().await;
        let media = app.media("course-a", "01 One.mp4").await;
        let first = app.generate(&media).await;

        for (mode, code) in [("fail", "transcription_failed"), ("silent", "no_speech")] {
            app.mode(mode);
            let after = app.generate(&media).await;
            assert_eq!(after["last_error"], code);
            assert_eq!(after["track"], first["track"]);
            assert!(!after.to_string().contains("private"));
            assert!(app.temp_dirs().is_empty());
        }
    }

    #[tokio::test]
    async fn a_job_over_its_time_limit_is_killed() {
        let app = app_with(|_, config| {
            config.transcription.as_mut().unwrap().timeout = Duration::from_millis(500);
        })
        .await;
        let media = app.media("course-a", "01 One.mp4").await;
        app.mode("hang");
        let after = app.generate(&media).await;
        assert_eq!(after["last_error"], "timed_out");
        assert!(!process_exists(&app.whisper_pid()));
        assert!(app.temp_dirs().is_empty());
    }

    #[tokio::test]
    async fn shutdown_reaps_the_child_and_startup_sweeps_leftovers() {
        let app = app().await;
        let media = app.media("course-a", "01 One.mp4").await;
        app.mode("hang");
        assert_eq!(app.start(&media, &app.admin).await.0, StatusCode::ACCEPTED);
        app.until(&media, |status| status["job"]["percent"] == 45)
            .await;
        app.state.transcriptions.stop().await;
        assert!(!process_exists(&app.whisper_pid()));
        assert!(app.temp_dirs().is_empty());

        let leftover = app.temp.path().join("data").join(format!("{TEMP_PREFIX}x"));
        fs::create_dir(&leftover).unwrap();
        fs::write(leftover.join("audio.wav"), b"stale").unwrap();
        AppState::initialize(config(app.temp.path())).await.unwrap();
        assert!(!leftover.exists());
    }

    #[tokio::test]
    async fn missing_and_changed_sources_never_publish_and_hide_or_drop_the_track() {
        let app = app().await;
        let media = app.media("course-a", "01 One.mp4").await;
        let file = app.temp.path().join("course-a/01 One.mp4");
        let original = fs::read(&file).unwrap();

        // Changed while the job runs.
        app.mode("wait");
        assert_eq!(app.start(&media, &app.admin).await.0, StatusCode::ACCEPTED);
        app.until(&media, |status| status["job"]["percent"] == 45)
            .await;
        fs::write(&file, b"replaced while the job was running").unwrap();
        fs::write(app.temp.path().join("go"), b"").unwrap();
        let after = app.finished(&media).await;
        assert_eq!(after["last_error"], "source_changed");
        assert_eq!(after["track"], Value::Null);

        // Gone from disk before the next scan.
        fs::remove_file(&file).unwrap();
        app.mode("ok");
        assert_eq!(app.generate(&media).await["last_error"], "source_changed");

        fs::write(&file, &original).unwrap();
        app.rescan().await;
        assert!(app.generate(&media).await["track"].is_object());

        // Missing: hidden until the file returns.
        fs::remove_file(&file).unwrap();
        app.rescan().await;
        let (_, hidden) = app.status(&media, &app.admin).await;
        assert_eq!(hidden["track"], Value::Null);
        assert_eq!(hidden["can_generate"], false);
        let (status, body) = app.start(&media, &app.admin).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(body["error"], "unsupported_media");
        let vtt = format!("{}.vtt", route(&media));
        let (status, body) = app.call(Method::GET, &vtt, &app.admin, "").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(body["error"], "track_not_found");
        fs::write(&file, &original).unwrap();
        app.rescan().await;
        assert!(app.status(&media, &app.admin).await.1["track"].is_object());

        // Changed content: deleted.
        fs::write(&file, b"a completely different recording").unwrap();
        app.rescan().await;
        assert_eq!(app.status(&media, &app.admin).await.1["track"], Value::Null);
        assert_eq!(
            app.call(Method::GET, &vtt, &app.admin, "").await.0,
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn permissions_course_access_and_request_validation() {
        let app = app().await;
        let one = app.media("course-a", "01 One.mp4").await;
        let two = app.media("course-a", "02 Two.mp4").await;
        let other = app.media("course-b", "01 Other.mp4").await;
        let viewer = app.user("viewer", json!(["course-a"]), false).await;
        let starter = app.user("starter", json!(["course-a"]), true).await;
        let error = |(status, body): (StatusCode, Value)| {
            (status, body["error"].as_str().unwrap_or("").to_owned())
        };

        let (_, seen) = app.status(&one, &viewer).await;
        assert_eq!(seen["available"], false);
        assert_eq!(seen["can_generate"], false);
        assert_eq!(
            error(app.start(&one, &viewer).await),
            (
                StatusCode::FORBIDDEN,
                "transcription_not_permitted".to_owned()
            )
        );
        for cookie in [&viewer, &starter] {
            assert_eq!(app.status(&other, cookie).await.0, StatusCode::NOT_FOUND);
            assert_eq!(app.start(&other, cookie).await.0, StatusCode::NOT_FOUND);
        }
        assert_eq!(
            app.status("unknown", &app.admin).await.0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(app.status(&one, "").await.0, StatusCode::UNAUTHORIZED);

        for (body, status, code) in [
            ("", StatusCode::BAD_REQUEST, "invalid_request"),
            (
                r#"{"language":"xx"}"#,
                StatusCode::UNPROCESSABLE_ENTITY,
                "invalid_language",
            ),
            (
                r#"{"language":"-otxt"}"#,
                StatusCode::UNPROCESSABLE_ENTITY,
                "invalid_language",
            ),
        ] {
            assert_eq!(
                error(app.call(Method::POST, &route(&one), &starter, body).await),
                (status, code.to_owned())
            );
        }

        for origin in [None, Some("https://evil.example")] {
            for (method, uri) in [
                (Method::POST, route(&one)),
                (Method::DELETE, route(&one)),
                (
                    Method::DELETE,
                    format!("/api/admin/media/{one}/transcription"),
                ),
            ] {
                let (status, _, body) = app.send(method, &uri, &app.admin, origin, "{}").await;
                assert_eq!(status, StatusCode::FORBIDDEN);
                assert!(body.contains("csrf_failed"), "{body}");
            }
        }

        let (status, body) = app
            .call(Method::POST, &route(&one), &starter, r#"{"language":"en"}"#)
            .await;
        assert_eq!(status, StatusCode::ACCEPTED, "{body}");
        let done = app.finished(&one).await;
        assert_eq!(done["track"]["language"], "en");
        let (_, again) = app.status(&one, &starter).await;
        assert_eq!(again["can_generate"], false);
        assert_eq!(
            error(app.start(&one, &starter).await),
            (StatusCode::CONFLICT, "track_exists".to_owned())
        );

        let vtt = format!("{}.vtt", route(&one));
        let blind = app.user("blind", json!(["course-b"]), true).await;
        assert_eq!(
            app.call(Method::GET, &vtt, &blind, "").await.0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            app.call(Method::GET, &vtt, &viewer, "").await.0,
            StatusCode::OK
        );

        let delete = format!("/api/admin/media/{one}/transcription");
        assert_eq!(
            app.call(Method::DELETE, &delete, &starter, "").await.0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            app.call(Method::DELETE, &delete, &app.admin, "").await.0,
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            error(app.call(Method::DELETE, &delete, &app.admin, "").await),
            (StatusCode::NOT_FOUND, "track_not_found".to_owned())
        );

        // A sidecar added later is the lesson's subtitle: nothing new is offered, and the
        // generated track stays selectable.
        app.generate(&two).await;
        fs::write(
            app.temp.path().join("course-a/02 Two.vtt"),
            "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nhand made\n",
        )
        .unwrap();
        app.rescan().await;
        let (_, with_sidecar) = app.status(&two, &app.admin).await;
        assert_eq!(with_sidecar["can_generate"], false);
        assert!(with_sidecar["track"].is_object());
        assert_eq!(
            error(app.start(&two, &app.admin).await),
            (StatusCode::CONFLICT, "subtitle_exists".to_owned())
        );
        assert_eq!(app.status(&one, &app.admin).await.1["can_generate"], true);
    }

    #[tokio::test]
    async fn the_feature_stays_off_without_configuration_or_ffmpeg() {
        for app in [
            app_with(|_, config| config.transcription = None).await,
            app_with(|temp, config| {
                config.transcription.as_mut().unwrap().ffmpeg_path = temp.join("absent");
            })
            .await,
        ] {
            let media = app.media("course-a", "01 One.mp4").await;
            let (_, status) = app.status(&media, &app.admin).await;
            assert_eq!(status["available"], false);
            assert_eq!(status["can_generate"], false);
            let (status, body) = app.start(&media, &app.admin).await;
            assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
            assert_eq!(body["error"], "transcription_unavailable");
        }
    }

    /// Real FFmpeg, fake Whisper: the index of a default MP4 is at its end, so this only works
    /// because the handle on stdin is seekable.
    #[tokio::test]
    async fn real_ffmpeg_extracts_16_khz_mono_from_an_mp4_with_a_trailing_index() {
        if !Command::new("ffmpeg")
            .arg("-version")
            .stdout(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
        {
            return;
        }
        let app = app_with(|temp, config| {
            config.transcription.as_mut().unwrap().ffmpeg_path = PathBuf::from("ffmpeg");
            script(
                &temp.join("whisper-cli"),
                r#"dir=$(dirname "$2"); wav=$4
while [ $# -gt 0 ]; do [ "$1" = "-of" ] && out=$2; shift; done
cp "$wav" "$dir/seen.wav"
printf 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nok\n' > "$out.vtt"
"#,
            );
        })
        .await;
        let file = app.temp.path().join("course-a/01 One.mp4");
        let made = Command::new("ffmpeg")
            .args(["-nostdin", "-loglevel", "error", "-y"])
            .args(["-f", "lavfi", "-i", "color=c=blue:s=64x64:d=2"])
            .args(["-f", "lavfi", "-i", "sine=frequency=440:duration=2"])
            .args(["-c:v", "mpeg4", "-c:a", "aac", "-shortest"])
            .arg(&file)
            .status()
            .unwrap();
        assert!(made.success());
        let bytes = fs::read(&file).unwrap();
        let position = |atom: &[u8]| bytes.windows(4).position(|window| window == atom).unwrap();
        assert!(position(b"moov") > position(b"mdat"));
        app.rescan().await;
        let media = app.media("course-a", "01 One.mp4").await;

        let after = app.generate(&media).await;
        assert_eq!(after["last_error"], Value::Null);
        let wav = fs::read(app.temp.path().join("seen.wav")).unwrap();
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(u16::from_le_bytes([wav[22], wav[23]]), 1, "mono");
        assert_eq!(
            u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]),
            16_000
        );
        assert!(wav.len() > 2 * 16_000 * 2 * 9 / 10);
        assert_eq!(fs::read(&file).unwrap(), bytes, "the lesson is only read");
    }
}
