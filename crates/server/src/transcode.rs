//! On-demand transcoding and streaming for multiple video codecs and containers.
//!
//! It allows direct playback in the browser of formats that are normally not natively supported
//! by the `<video>` tag (such as MKV, HEVC without acceleration, AC3 audio, etc.) through
//! remuxing or re-encoding on demand using FFmpeg to Fragmented MP4 on a pipe.

use std::{
    io,
    path::PathBuf,
    pin::Pin,
    sync::OnceLock,
    task::{Context, Poll},
    time::Duration,
};

use axum::{
    body::Body,
    extract::{Json, RawQuery, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncWriteExt, ReadBuf};

use crate::{
    AppState, StateError,
    auth::{hash_session_token, request_token},
    catalog::service_unavailable,
    stream::idle_timeout_stream,
};

const TRANSCODE_STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const MEDIA_OPEN_TIMEOUT: Duration = Duration::from_secs(5);
const FFMPEG_INPUT_PROTOCOL_WHITELIST: &str = "pipe,crypto,data";

static FFMPEG_AVAILABLE: OnceLock<bool> = OnceLock::new();
static FFPROBE_AVAILABLE: OnceLock<bool> = OnceLock::new();

/// Returns the ffmpeg executable to be used.
pub(crate) fn ffmpeg_path() -> PathBuf {
    if let Ok(path) = std::env::var("FFMPEG_PATH") {
        PathBuf::from(path)
    } else {
        PathBuf::from("ffmpeg")
    }
}

/// Returns the ffprobe executable to be used, reusing `FFMPEG_PATH` directory when set.
pub(crate) fn ffprobe_path() -> PathBuf {
    if let Ok(path) = std::env::var("FFPROBE_PATH") {
        return PathBuf::from(path);
    }
    if let Ok(ffmpeg) = std::env::var("FFMPEG_PATH") {
        let path = PathBuf::from(&ffmpeg);
        let probe_name = if cfg!(windows) {
            "ffprobe.exe"
        } else {
            "ffprobe"
        };
        if path.parent().is_some_and(|p| !p.as_os_str().is_empty()) {
            return path.with_file_name(probe_name);
        }
    }
    PathBuf::from("ffprobe")
}

/// Checks whether FFmpeg is installed and reachable in the environment.
pub(crate) fn is_ffmpeg_available() -> bool {
    *FFMPEG_AVAILABLE.get_or_init(|| {
        let binary = ffmpeg_path();
        std::process::Command::new(binary)
            .arg("-version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    })
}

/// Checks whether ffprobe is installed and reachable in the environment.
pub(crate) fn is_ffprobe_available() -> bool {
    *FFPROBE_AVAILABLE.get_or_init(|| {
        let binary = ffprobe_path();
        std::process::Command::new(binary)
            .arg("-version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    })
}

const FFPROBE_TIMEOUT: Duration = Duration::from_secs(5);

/// Probes a confined media file's duration in seconds using `ffprobe` with `-protocol_whitelist file`.
///
/// Completely optional. `Ok(None)` means `ffprobe` read the file and found no valid finite positive
/// duration. `Err` means nothing was learned about the content: `ffprobe` is unavailable or timed
/// out, the extension is not allowed, or the file is a symlink, outside `course_root` or unreadable.
pub(crate) fn probe_media_duration(
    course_root: &std::path::Path,
    relative_path: &str,
) -> io::Result<Option<f64>> {
    if !is_ffprobe_available() || !learnvault_core::is_probable_av_extension(relative_path) {
        return Err(io::ErrorKind::Unsupported.into());
    }
    // Confine first: confirms regular file inside `course_root` with no symlinks/reparse points.
    let _confined = learnvault_core::media::open_confined_file(course_root, relative_path)
        .map_err(io::Error::other)?;
    let canonical_root = std::fs::canonicalize(course_root)?;
    let mut target = canonical_root.clone();
    for component in std::path::Path::new(relative_path).components() {
        match component {
            std::path::Component::Normal(part) => target.push(part),
            _ => return Err(io::ErrorKind::InvalidInput.into()),
        }
    }
    let meta = std::fs::symlink_metadata(&target)?;
    if learnvault_core::media::is_link_or_reparse_point(&meta) || !meta.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let canonical_target = std::fs::canonicalize(&target)?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err(io::ErrorKind::InvalidInput.into());
    }

    let mut child = std::process::Command::new(ffprobe_path())
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-show_error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            "-i",
        ])
        .arg(&canonical_target)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()?;

    let mut stdout = child.stdout.take().ok_or(io::ErrorKind::BrokenPipe)?;
    let (success, output) = std::thread::scope(|scope| {
        let reader = scope.spawn(move || {
            use std::io::Read;
            let mut buf = Vec::new();
            let _ = stdout.by_ref().take(1024).read_to_end(&mut buf);
            buf
        });
        let deadline = std::time::Instant::now() + FFPROBE_TIMEOUT;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) if std::time::Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
            }
        };
        let bytes = reader
            .join()
            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
        // Killed for taking too long, or lost: there is no verdict about the file.
        let status = status.ok_or(io::ErrorKind::TimedOut)?;
        Ok::<_, io::Error>((status.success(), bytes))
    })?;

    let duration = parse_probed_duration(success, &output)?;
    // A source that goes away while being read can also look like invalid data.
    if duration.is_none() && learnvault_core::probe_media_hash(course_root, relative_path).is_none()
    {
        return Err(io::ErrorKind::Other.into());
    }
    Ok(duration)
}

/// Reads the output of `ffprobe -show_error`. A failed run judges the content only when it
/// reports invalid data: I/O, permission and missing-file failures carry their errno instead.
fn parse_probed_duration(success: bool, output: &[u8]) -> io::Result<Option<f64>> {
    const AVERROR_INVALIDDATA: &str = "-1094995529";
    let text = String::from_utf8_lossy(output);
    if success {
        return Ok(text
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|seconds| seconds.is_finite() && *seconds > 0.0 && *seconds <= 864_000.0));
    }
    if text.lines().any(|line| line.trim() == AVERROR_INVALIDDATA) {
        Ok(None)
    } else {
        Err(io::ErrorKind::Other.into())
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct TranscodeQuery {
    /// Identity of the course.
    course: String,
    /// Relative path inside the course.
    path: String,
    /// Starting point for seek in seconds.
    #[serde(default)]
    start: Option<f64>,
    /// Force a full re-encode of the video stream to H.264.
    #[serde(default)]
    reencode: Option<bool>,
}

#[derive(Serialize)]
pub(crate) struct MediaCapabilitiesResponse {
    pub(crate) transcoding: bool,
    pub(crate) supported_codecs: Vec<&'static str>,
}

/// `GET /api/media/capabilities` — reports the server's playback and transcoding capabilities.
pub(crate) async fn media_capabilities(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let Some(token) = request_token(&headers) else {
        return error_private_no_store(StatusCode::UNAUTHORIZED);
    };
    match state.session_user(hash_session_token(&token)).await {
        Ok(Some(user)) if !user.must_change_credentials => {}
        Ok(Some(_)) => return error_credentials_required(),
        Err(StateError::Capacity) => return service_unavailable(),
        Ok(None) | Err(_) => return error_private_no_store(StatusCode::UNAUTHORIZED),
    }

    let response = MediaCapabilitiesResponse {
        transcoding: is_ffmpeg_available(),
        supported_codecs: vec![
            "h264", "hevc", "vp9", "av1", "aac", "ac3", "eac3", "mp3", "opus", "mkv", "mp4", "webm",
        ],
    };

    (
        StatusCode::OK,
        [
            (header::CACHE_CONTROL, "private, no-store"),
            (header::CONTENT_TYPE, "application/json"),
        ],
        Json(response),
    )
        .into_response()
}

/// Stream that wraps the process's stdout and the child process with `kill_on_drop(true)`
/// and a read deadline against hung child processes.
struct ProcessStdoutStream {
    stdout: tokio::process::ChildStdout,
    _child: tokio::process::Child,
    deadline: Option<Pin<Box<tokio::time::Sleep>>>,
    read_timeout: Duration,
}

impl AsyncRead for ProcessStdoutStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let timeout = self.read_timeout;
        if self.deadline.is_none() {
            self.deadline = Some(Box::pin(tokio::time::sleep(timeout)));
        }

        match Pin::new(&mut self.stdout).poll_read(cx, buf) {
            Poll::Ready(Ok(())) => {
                self.deadline = None;
                Poll::Ready(Ok(()))
            }
            Poll::Ready(Err(e)) => {
                self.deadline = None;
                Poll::Ready(Err(e))
            }
            Poll::Pending => {
                if let Some(deadline) = &mut self.deadline
                    && std::future::Future::poll(deadline.as_mut(), cx).is_ready()
                {
                    return Poll::Ready(Err(std::io::Error::new(
                        std::io::ErrorKind::TimedOut,
                        "ffmpeg transcode stream stalled",
                    )));
                }
                Poll::Pending
            }
        }
    }
}

/// `GET /api/media/transcode` — delivers on-demand transcoded or remuxed video streaming as fMP4.
pub(crate) async fn media_transcode(
    State(state): State<AppState>,
    raw_query: RawQuery,
    headers: HeaderMap,
    method: Method,
) -> Response {
    let Some(token) = request_token(&headers) else {
        return error_private_no_store(StatusCode::UNAUTHORIZED);
    };
    let user = match state.session_user(hash_session_token(&token)).await {
        Ok(Some(user)) if !user.must_change_credentials => user,
        Ok(Some(_)) => return error_credentials_required(),
        Err(StateError::Capacity) => return service_unavailable(),
        Ok(None) | Err(_) => return error_private_no_store(StatusCode::UNAUTHORIZED),
    };

    let query = match raw_query.0.as_deref() {
        Some(raw) => match serde_urlencoded::from_str::<TranscodeQuery>(raw) {
            Ok(query) => query,
            Err(_) => return error_private_no_store(StatusCode::BAD_REQUEST),
        },
        None => return error_private_no_store(StatusCode::BAD_REQUEST),
    };

    let Some(course) = state
        .courses_snapshot()
        .into_iter()
        .find(|c| c.id == query.course)
    else {
        return error_private_no_store(StatusCode::NOT_FOUND);
    };
    let root = course.root;
    let path = query.path;
    let lookup_path = path.clone();
    let library_id = course.id.clone();

    if !state.has_blocking_capacity() {
        return service_unavailable();
    }

    let reference = {
        let database = state.database.clone().lock_owned().await;
        let Some(blocking_task) = state.try_acquire_blocking_task() else {
            return service_unavailable();
        };
        tokio::task::spawn_blocking(move || {
            let _blocking_task = blocking_task;
            if !learnvault_core::can_user_access_course(
                &database,
                &user.user_id,
                user.is_admin,
                &library_id,
            )? {
                return Ok(None);
            }
            let Some(reference) =
                learnvault_core::find_media_by_path(&database, &library_id, &lookup_path)?
            else {
                return Ok(None);
            };
            learnvault_core::validate_media_reference(&database, &reference)?;
            Ok(Some(reference))
        })
        .await
    };

    let reference = match reference {
        Ok(Ok(Some(reference))) => reference,
        Ok(Ok(None)) => return error_private_no_store(StatusCode::NOT_FOUND),
        Ok(Err(error)) => return media_error_response(&error),
        Err(_) => return service_unavailable(),
    };

    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return service_unavailable();
    };

    let open_root = root.clone();
    let open_reference = reference.clone();
    let opened = match tokio::time::timeout(
        MEDIA_OPEN_TIMEOUT,
        tokio::task::spawn_blocking(move || {
            let _blocking_task = blocking_task;
            let opened = learnvault_core::open_media_file(&open_reference, open_root.as_path())?;
            Ok::<_, learnvault_core::Error>(opened)
        }),
    )
    .await
    {
        Ok(Ok(Ok(opened))) => opened,
        Ok(Ok(Err(error))) => return media_error_response(&error),
        Ok(Err(_join_err)) => return service_unavailable(),
        Err(_timeout_err) => return error_private_no_store(StatusCode::INTERNAL_SERVER_ERROR),
    };

    if is_hls_playlist(&opened.name) {
        return error_private_no_store(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }

    if opened.kind != learnvault_core::MediaKind::Media {
        return error_private_no_store(StatusCode::NOT_FOUND);
    }

    if method == Method::HEAD {
        let mut response = Response::new(Body::empty());
        *response.status_mut() = StatusCode::OK;
        let headers = response.headers_mut();
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        );
        headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("none"));
        return response;
    }

    // Report unavailable FFmpeg only after validating the course item and media kind so
    // non-media assets (e.g. PDFs) still return 404 when FFmpeg is absent.
    if !is_ffmpeg_available() {
        return (
            StatusCode::NOT_IMPLEMENTED,
            [
                (header::CACHE_CONTROL, "private, no-store"),
                (header::CONTENT_TYPE, "application/json"),
            ],
            Json(serde_json::json!({
                "error": "transcoding_unavailable",
                "message": "FFmpeg is not available on the server for on-demand transcoding"
            })),
        )
            .into_response();
    }

    let Some(stream_permit) = state.try_acquire_transcode() else {
        return service_unavailable();
    };

    let start = query.start.unwrap_or(0.0);
    let start = if start.is_finite() && start > 0.0 {
        start
    } else {
        0.0
    };

    let mut cmd = tokio::process::Command::new(ffmpeg_path());
    cmd.args(transcode_args(start, query.reencode.unwrap_or(false)));

    cmd.stdin(std::process::Stdio::piped());
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::null());
    cmd.kill_on_drop(true);

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(_) => return error_private_no_store(StatusCode::INTERNAL_SERVER_ERROR),
    };

    let Some(mut child_stdin) = child.stdin.take() else {
        return error_private_no_store(StatusCode::INTERNAL_SERVER_ERROR);
    };
    let input_file = tokio::fs::File::from_std(opened.file);
    tokio::spawn(async move {
        let mut input_file = input_file;
        let _ = tokio::io::copy(&mut input_file, &mut child_stdin).await;
        let _ = child_stdin.shutdown().await;
    });

    let stdout = match child.stdout.take() {
        Some(stdout) => stdout,
        None => return error_private_no_store(StatusCode::INTERNAL_SERVER_ERROR),
    };

    let process_stream = ProcessStdoutStream {
        stdout,
        _child: child,
        deadline: None,
        read_timeout: TRANSCODE_STREAM_IDLE_TIMEOUT,
    };

    let stream = idle_timeout_stream(process_stream, stream_permit, TRANSCODE_STREAM_IDLE_TIMEOUT);

    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = StatusCode::OK;
    let response_headers = response.headers_mut();
    response_headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
    response_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    response_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("none"));
    response
}

fn error_credentials_required() -> Response {
    (
        StatusCode::FORBIDDEN,
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(serde_json::json!({"error": "credentials_change_required"})),
    )
        .into_response()
}

fn media_error_response(error: &learnvault_core::Error) -> Response {
    error_private_no_store(media_error_status(error))
}

fn error_private_no_store(status: StatusCode) -> Response {
    (
        status,
        [(header::CACHE_CONTROL, "private, no-store")],
        Body::empty(),
    )
        .into_response()
}

fn is_hls_playlist(name: &str) -> bool {
    PathBuf::from(name)
        .extension()
        .is_some_and(|extension| extension.to_string_lossy().eq_ignore_ascii_case("m3u8"))
}

fn media_error_status(error: &learnvault_core::Error) -> StatusCode {
    use learnvault_core::Error;

    match error {
        Error::MediaNotFound { .. }
        | Error::MediaUnavailable { .. }
        | Error::MediaMissingOnDisk { .. }
        | Error::MediaRemoved { .. } => StatusCode::NOT_FOUND,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

/// FFmpeg arguments for the on-demand transcoding mode.
///
/// `-ss` comes before `-i` so that the seek is an input seek: with `pipe:0` FFmpeg discards
/// packets up to the resume point instead of decoding and re-encoding the whole file
/// from the start. The timestamp jitter is the same: audio and video keep coming out
/// as Fragmented MP4 starting at zero.
fn transcode_args(start: f64, reencode: bool) -> Vec<String> {
    let mut args: Vec<String> = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-protocol_whitelist",
        FFMPEG_INPUT_PROTOCOL_WHITELIST,
    ]
    .iter()
    .map(|argument| (*argument).to_owned())
    .collect();
    if start > 0.0 {
        args.push("-ss".to_owned());
        args.push(format!("{start:.3}"));
    }
    args.push("-i".to_owned());
    args.push("pipe:0".to_owned());
    if reencode {
        args.extend(
            [
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a",
                "192k",
            ]
            .iter()
            .map(|argument| (*argument).to_owned()),
        );
    } else {
        // Smart mode: copies the video stream directly (zero CPU) and ensures AAC audio (browser-compatible)
        args.extend(
            ["-c:v", "copy", "-c:a", "aac", "-b:a", "192k"]
                .iter()
                .map(|argument| (*argument).to_owned()),
        );
    }
    if reencode {
        // Flush a fragment every 250 ms instead of waiting for the next encoder keyframe.
        args.extend(["-frag_duration".to_owned(), "250000".to_owned()]);
    }
    args.extend(
        [
            "-movflags",
            "frag_keyframe+empty_moov+default_base_moof",
            "-f",
            "mp4",
            "pipe:1",
        ]
        .iter()
        .map(|argument| (*argument).to_owned()),
    );
    args
}

#[cfg(test)]
mod tests {
    use super::FFMPEG_INPUT_PROTOCOL_WHITELIST;

    #[test]
    fn only_invalid_data_is_a_verdict_about_a_file_ffprobe_failed_on() {
        let parse = super::parse_probed_duration;
        assert_eq!(parse(true, b"6.000000\n").unwrap(), Some(6.0));
        assert_eq!(parse(true, b"N/A\n").unwrap(), None);
        let invalid = b"-1094995529\nInvalid data found when processing input\n";
        assert_eq!(parse(false, invalid).unwrap(), None);
        for transient in [
            "-5\nInput/output error\n",
            "-13\nPermission denied\n",
            "-2\nNo such file or directory\n",
            "",
        ] {
            assert!(parse(false, transient.as_bytes()).is_err(), "{transient:?}");
        }
    }

    #[test]
    fn hls_playlists_are_not_sent_to_ffmpeg() {
        assert!(super::is_hls_playlist("lesson.m3u8"));
        assert!(super::is_hls_playlist("lesson.M3U8"));
        assert!(!super::is_hls_playlist("lesson.mp4"));
    }

    #[test]
    fn seeks_before_the_input_pipe_and_skips_the_seek_at_zero() {
        let args = super::transcode_args(95.5, false);
        let seek = args.iter().position(|argument| argument == "-ss").unwrap();
        let input = args.iter().position(|argument| argument == "-i").unwrap();
        assert!(seek < input, "a busca precisa ser de entrada: {args:?}");
        assert_eq!(args[seek + 1], "95.500");
        assert!(super::transcode_args(0.0, true).iter().all(|a| a != "-ss"));
    }

    #[test]
    fn limits_fragment_duration_only_when_reencoding() {
        let args = super::transcode_args(0.0, true);
        assert!(
            args.windows(2)
                .any(|pair| pair[0] == "-frag_duration" && pair[1] == "250000")
        );
        assert!(
            super::transcode_args(0.0, false)
                .iter()
                .all(|arg| arg != "-frag_duration")
        );
    }

    #[test]
    fn ffmpeg_input_protocols_cannot_open_local_files() {
        assert!(
            FFMPEG_INPUT_PROTOCOL_WHITELIST
                .split(',')
                .any(|p| p == "pipe")
        );
        assert!(
            !FFMPEG_INPUT_PROTOCOL_WHITELIST
                .split(',')
                .any(|protocol| protocol == "file")
        );
    }
}
