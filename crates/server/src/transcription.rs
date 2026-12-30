//! On-demand transcription of local lessons with FFmpeg and whisper.cpp.
//!
//! One job at a time, held in memory: a restart loses it. The course folder is only read,
//! through the confined opener, and no path or tool output ever reaches a client. The finished
//! cues live in the database; audio and intermediate files live in a private temporary
//! directory next to it and are removed however the job ends.

use std::{
    collections::HashMap,
    fs::File,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicU8, Ordering},
    },
    time::Duration,
};

use axum::{
    Json,
    body::Bytes,
    extract::{Path as AxumPath, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use learnvault_core::{
    AuthSession, Database, GeneratedSubtitle, MAX_SUBTITLE_BYTES, ParsedCue, TranscriptionSource,
};
use serde::{Deserialize, Serialize};
use tokio::{
    io::AsyncReadExt,
    process::Command,
    time::{Instant, sleep_until},
};
use tokio_util::sync::CancellationToken;

use crate::{
    AppState, TranscriptionConfig,
    auth::same_origin,
    catalog::{internal_error, private_no_store, service_unavailable},
    study::{csrf_failed, error_response, user_or_response},
};

/// Prefix of the job's temporary directory, also swept at startup.
pub(crate) const TEMP_PREFIX: &str = ".learnvault-transcribe-";

/// Accepted values of `whisper-cli -l`.
const LANGUAGES: &[&str] = &[
    "auto", "de", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "ru", "zh",
];

/// Decoded audio takes about 115 MB per hour, so this is a little over nine hours.
const MAX_WAV_BYTES: u64 = 1024 * 1024 * 1024;

/// Supervisor of the single transcription job.
#[derive(Clone, Debug, Default)]
pub(crate) struct Transcriptions {
    shutdown: CancellationToken,
    jobs: Arc<Mutex<Jobs>>,
}

#[derive(Debug, Default)]
struct Jobs {
    running: Option<Job>,
    /// Last failure of each lesson, until its next attempt.
    failures: HashMap<String, &'static str>,
}

#[derive(Clone, Debug)]
struct Job {
    media_id: String,
    course_id: String,
    lesson_title: String,
    user_id: String,
    language: String,
    percent: Arc<AtomicU8>,
    cancel: CancellationToken,
    done: CancellationToken,
}

/// Frees the slot when the job's task ends, even by panic.
struct Slot(Transcriptions, CancellationToken);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.lock().running = None;
        self.1.cancel();
    }
}

impl Transcriptions {
    fn lock(&self) -> MutexGuard<'_, Jobs> {
        self.jobs.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn running(&self) -> Option<Job> {
        self.lock().running.clone()
    }

    /// Takes the slot. Callers hold the database lock and have seen it free.
    fn occupy(&self, job: Job) -> Slot {
        let done = job.done.clone();
        let mut jobs = self.lock();
        jobs.failures.remove(&job.media_id);
        jobs.running = Some(job);
        Slot(self.clone(), done)
    }

    /// Cancels the running job and every job started from now on.
    pub(crate) fn cancel_all(&self) {
        self.shutdown.cancel();
    }

    /// Cancels and waits until the running job has reaped its process and removed its files.
    pub(crate) async fn stop(&self) {
        self.cancel_all();
        let done = self.running().map(|job| job.done);
        if let Some(done) = done {
            done.cancelled().await;
        }
    }
}

/// Keeps the feature off when FFmpeg cannot run.
pub(crate) async fn require_ffmpeg(
    config: Option<TranscriptionConfig>,
) -> Option<TranscriptionConfig> {
    let config = config?;
    let mut probe = Command::new(&config.ffmpeg_path);
    probe
        .arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    match tokio::time::timeout(Duration::from_secs(10), probe.status()).await {
        Ok(Ok(status)) if status.success() => Some(config),
        _ => {
            eprintln!("learnvault: transcription disabled: FFmpeg cannot run");
            None
        }
    }
}

/// Forced single-file demuxer of each transcribable extension, so FFmpeg never probes content.
fn demuxer(relative_path: &str) -> Option<&'static str> {
    let extension = relative_path.rsplit_once('.')?.1.to_ascii_lowercase();
    match extension.as_str() {
        "mp4" | "m4v" | "mov" | "m4a" => Some("mov"),
        "mkv" | "webm" | "weba" => Some("matroska"),
        "ogg" | "oga" | "ogv" | "opus" => Some("ogg"),
        "wmv" | "wma" => Some("asf"),
        "avi" => Some("avi"),
        "ts" => Some("mpegts"),
        "flv" => Some("flv"),
        "mp3" => Some("mp3"),
        "wav" => Some("wav"),
        "flac" => Some("flac"),
        "aac" => Some("aac"),
        _ => None,
    }
}

/// What one lesson looks like to one account.
struct Lesson {
    course_id: String,
    /// Root of the course folder; `None` for remote courses, which are not transcribed.
    root: Option<PathBuf>,
    source: Option<TranscriptionSource>,
    track: Option<GeneratedSubtitle>,
}

/// `None` when the media does not exist or its course is not granted to the account.
fn inspect(
    db: &mut Database,
    user: &AuthSession,
    media_id: &str,
    courses: &[(String, PathBuf)],
) -> learnvault_core::Result<Option<Lesson>> {
    let Some(course_id) = learnvault_core::find_media_library_id(db, media_id)? else {
        return Ok(None);
    };
    if !learnvault_core::can_user_access_course(db, &user.user_id, user.is_admin, &course_id)? {
        return Ok(None);
    }
    let root = courses
        .iter()
        .find(|(id, _)| *id == course_id)
        .map(|(_, root)| root.clone());
    let (source, track) = if root.is_some() {
        (
            learnvault_core::transcription_source(db, media_id)?
                .filter(|source| demuxer(&source.relative_path).is_some()),
            learnvault_core::available_generated_subtitle(db, media_id)?,
        )
    } else {
        (None, None)
    };
    Ok(Some(Lesson {
        course_id,
        root,
        source,
        track,
    }))
}

/// Whether a `.vtt`/`.srt` with cues belongs to the lesson.
fn has_sidecar(db: &Database, course_id: &str, media_id: &str) -> learnvault_core::Result<bool> {
    for (subtitle_id, owner) in learnvault_core::subtitle_lesson_owners(db, course_id)? {
        if owner.media_id == media_id
            && subtitle_id != media_id
            && learnvault_core::has_subtitle_cues(db, &subtitle_id)?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn local_courses(state: &AppState) -> Vec<(String, PathBuf)> {
    state
        .courses_snapshot()
        .into_iter()
        .map(|course| (course.id, course.root.as_path().to_path_buf()))
        .collect()
}

async fn with_database<T: Send + 'static>(
    state: &AppState,
    work: impl FnOnce(&mut Database) -> learnvault_core::Result<T> + Send + 'static,
) -> Result<T, Box<Response>> {
    if !state.has_blocking_capacity() {
        return Err(Box::new(service_unavailable()));
    }
    let mut database = state.database.clone().lock_owned().await;
    let Some(permit) = state.try_acquire_blocking_task() else {
        return Err(Box::new(service_unavailable()));
    };
    match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        work(&mut database)
    })
    .await
    {
        Ok(Ok(value)) => Ok(value),
        _ => Err(Box::new(internal_error("internal_error"))),
    }
}

fn not_found(code: &'static str) -> Response {
    error_response(StatusCode::NOT_FOUND, code)
}

#[derive(Serialize)]
struct Status {
    /// The server can transcribe and this account is allowed to ask.
    available: bool,
    /// A start request for this lesson would be accepted when no other job is running.
    can_generate: bool,
    languages: &'static [&'static str],
    track: Option<Track>,
    job: Option<JobStatus>,
    last_error: Option<&'static str>,
}

#[derive(Serialize)]
struct Track {
    language: String,
    created_at: i64,
    url: String,
}

impl Track {
    fn new(media_id: &str, track: GeneratedSubtitle) -> Self {
        Self {
            language: track.language,
            created_at: track.created_at,
            url: format!("/api/media/{media_id}/transcription.vtt"),
        }
    }
}

#[derive(Serialize)]
struct JobStatus {
    percent: u8,
    language: String,
    can_cancel: bool,
}

impl JobStatus {
    fn new(job: &Job, can_cancel: bool) -> Self {
        Self {
            percent: job.percent.load(Ordering::Relaxed),
            language: job.language.clone(),
            can_cancel,
        }
    }
}

/// `GET /api/media/{id}/transcription`
pub(crate) async fn status(
    State(state): State<AppState>,
    AxumPath(media_id): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    let user = match user_or_response(&state, &headers).await {
        Ok(user) => user,
        Err(failure) => return failure.into_response(),
    };
    let available = state.config.transcription.is_some() && (user.is_admin || user.can_transcribe);
    let courses = local_courses(&state);
    let jobs = state.transcriptions.clone();
    let status = with_database(&state, move |db| {
        let Some(lesson) = inspect(db, &user, &media_id, &courses)? else {
            return Ok(Err(not_found("media_not_found")));
        };
        let (job, last_error) = {
            let jobs = jobs.lock();
            (
                jobs.running
                    .as_ref()
                    .filter(|job| job.media_id == media_id)
                    .map(|job| JobStatus::new(job, user.is_admin || job.user_id == user.user_id)),
                jobs.failures.get(&media_id).copied(),
            )
        };
        // The sidecar lookup walks the course catalog, so progress polls skip it.
        let can_generate = available
            && job.is_none()
            && lesson.source.is_some()
            && (lesson.track.is_none() || user.is_admin)
            && !has_sidecar(db, &lesson.course_id, &media_id)?;
        Ok(Ok(Status {
            available,
            can_generate,
            languages: LANGUAGES,
            track: lesson.track.map(|track| Track::new(&media_id, track)),
            job,
            last_error,
        }))
    })
    .await;
    match status {
        Ok(Ok(status)) => private_no_store(Json(status).into_response()),
        Ok(Err(response)) => response,
        Err(response) => *response,
    }
}

#[derive(Deserialize)]
struct StartRequest {
    language: Option<String>,
}

#[derive(Serialize)]
struct BusyBody {
    error: &'static str,
    running: Option<Running>,
}

#[derive(Serialize)]
struct Running {
    media_id: String,
    course_id: String,
    lesson_title: String,
    percent: u8,
}

/// `POST /api/media/{id}/transcription`
pub(crate) async fn start(
    State(state): State<AppState>,
    AxumPath(media_id): AxumPath<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let user = match user_or_response(&state, &headers).await {
        Ok(user) => user,
        Err(failure) => return failure.into_response(),
    };
    if !same_origin(&headers) {
        return csrf_failed();
    }
    let Ok(request) = serde_json::from_slice::<StartRequest>(&body) else {
        return error_response(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let language = request.language.unwrap_or_else(|| "auto".to_owned());
    let config = state.config.transcription.clone();
    let courses = local_courses(&state);
    let jobs = state.transcriptions.clone();
    let id = media_id.clone();
    // The checks and the reservation share one database lock, which a finishing job also needs
    // to publish: no track can appear between them.
    let reserved = with_database(&state, move |db| {
        let Some(lesson) = inspect(db, &user, &id, &courses)? else {
            return Ok(Err(not_found("media_not_found")));
        };
        let reject = |status, code| Ok(Err(error_response(status, code)));
        let Some(config) = config else {
            return reject(StatusCode::NOT_IMPLEMENTED, "transcription_unavailable");
        };
        if !(user.is_admin || user.can_transcribe) {
            return reject(StatusCode::FORBIDDEN, "transcription_not_permitted");
        }
        if !LANGUAGES.contains(&language.as_str()) {
            return reject(StatusCode::UNPROCESSABLE_ENTITY, "invalid_language");
        }
        let (Some(source), Some(root)) = (lesson.source, lesson.root) else {
            return reject(StatusCode::UNPROCESSABLE_ENTITY, "unsupported_media");
        };
        if has_sidecar(db, &lesson.course_id, &id)? {
            return reject(StatusCode::CONFLICT, "subtitle_exists");
        }
        if lesson.track.is_some() && !user.is_admin {
            return reject(StatusCode::CONFLICT, "track_exists");
        }
        if let Some(job) = jobs.running() {
            let visible = learnvault_core::can_user_access_course(
                db,
                &user.user_id,
                user.is_admin,
                &job.course_id,
            )?;
            let body = BusyBody {
                error: "transcription_busy",
                running: visible.then(|| Running {
                    percent: job.percent.load(Ordering::Relaxed),
                    media_id: job.media_id,
                    course_id: job.course_id,
                    lesson_title: job.lesson_title,
                }),
            };
            return Ok(Err(private_no_store(
                (StatusCode::CONFLICT, Json(body)).into_response(),
            )));
        }
        let job = Job {
            media_id: id.clone(),
            course_id: lesson.course_id,
            lesson_title: crate::search::lesson_title(&source.relative_path),
            user_id: user.user_id,
            language,
            percent: Arc::default(),
            cancel: jobs.shutdown.child_token(),
            done: CancellationToken::new(),
        };
        // The guard travels with the result: if the client is gone and nobody takes it, the
        // drop frees the slot.
        let slot = jobs.occupy(job.clone());
        Ok(Ok((job, config, source, root, lesson.track, slot)))
    })
    .await;
    let (job, config, source, root, track, slot) = match reserved {
        Ok(Ok(reserved)) => reserved,
        Ok(Err(response)) => return response,
        Err(response) => return *response,
    };
    let accepted = Status {
        available: true,
        can_generate: false,
        languages: LANGUAGES,
        track: track.map(|track| Track::new(&media_id, track)),
        job: Some(JobStatus::new(&job, true)),
        last_error: None,
    };
    tokio::spawn(run(state.clone(), config, job, source, root, slot));
    private_no_store((StatusCode::ACCEPTED, Json(accepted)).into_response())
}

/// `DELETE /api/media/{id}/transcription`: cancels the job; its starter or an administrator.
pub(crate) async fn cancel(
    State(state): State<AppState>,
    AxumPath(media_id): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    let user = match user_or_response(&state, &headers).await {
        Ok(user) => user,
        Err(failure) => return failure.into_response(),
    };
    if !same_origin(&headers) {
        return csrf_failed();
    }
    let courses = local_courses(&state);
    let requester = user.clone();
    let id = media_id.clone();
    match with_database(&state, move |db| inspect(db, &requester, &id, &courses)).await {
        Ok(Some(_)) => {}
        Ok(None) => return not_found("media_not_found"),
        Err(response) => return *response,
    }
    let Some(job) = state
        .transcriptions
        .running()
        .filter(|job| job.media_id == media_id)
    else {
        return not_found("no_job");
    };
    if !user.is_admin && job.user_id != user.user_id {
        return error_response(StatusCode::FORBIDDEN, "transcription_not_permitted");
    }
    job.cancel.cancel();
    job.done.cancelled().await;
    private_no_store(StatusCode::NO_CONTENT.into_response())
}

/// `GET /api/media/{id}/transcription.vtt`: the finished track, under course access rules.
pub(crate) async fn track(
    State(state): State<AppState>,
    AxumPath(media_id): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    let user = match user_or_response(&state, &headers).await {
        Ok(user) => user,
        Err(failure) => return failure.into_response(),
    };
    let courses = local_courses(&state);
    let cues = with_database(&state, move |db| {
        match inspect(db, &user, &media_id, &courses)? {
            Some(Lesson { track: Some(_), .. }) => {
                learnvault_core::generated_subtitle_cues(db, &media_id).map(Some)
            }
            _ => Ok(None),
        }
    })
    .await;
    match cues {
        Ok(Some(cues)) => {
            let mut response = learnvault_core::render_webvtt(&cues).into_response();
            response.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/vtt; charset=utf-8"),
            );
            private_no_store(response)
        }
        Ok(None) => not_found("track_not_found"),
        Err(response) => *response,
    }
}

/// `DELETE /api/admin/media/{id}/transcription`: deletes a finished track.
pub(crate) async fn delete_track(
    State(state): State<AppState>,
    AxumPath(media_id): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    let user = match user_or_response(&state, &headers).await {
        Ok(user) => user,
        Err(failure) => return failure.into_response(),
    };
    if !same_origin(&headers) {
        return csrf_failed();
    }
    if !user.is_admin {
        return error_response(StatusCode::FORBIDDEN, "transcription_not_permitted");
    }
    match with_database(&state, move |db| {
        learnvault_core::delete_generated_subtitle(db, &media_id)
    })
    .await
    {
        Ok(true) => private_no_store(StatusCode::NO_CONTENT.into_response()),
        Ok(false) => not_found("track_not_found"),
        Err(response) => *response,
    }
}

/// Why a job ended without a track.
enum Stop {
    Cancelled,
    /// Stable code for clients and a bounded reason for the log.
    Failed(&'static str, String),
}

fn failed(code: &'static str) -> impl Fn(std::io::Error) -> Stop {
    move |error| Stop::Failed(code, error.kind().to_string())
}

async fn run(
    state: AppState,
    config: TranscriptionConfig,
    job: Job,
    source: TranscriptionSource,
    root: PathBuf,
    slot: Slot,
) {
    if let Err(Stop::Failed(code, reason)) = transcribe(&state, &config, &job, source, root).await {
        eprintln!("learnvault: transcription failed ({code}): {reason}");
        state
            .transcriptions
            .lock()
            .failures
            .insert(job.media_id, code);
    }
    drop(slot);
}

async fn transcribe(
    state: &AppState,
    config: &TranscriptionConfig,
    job: &Job,
    source: TranscriptionSource,
    root: PathBuf,
) -> Result<(), Stop> {
    let deadline = Instant::now() + config.timeout;
    let data_dir = state
        .config
        .database_path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    // Absolute, so that FFmpeg can never read a `name:` prefix of it as a protocol.
    let data_dir = std::path::absolute(data_dir).map_err(failed("internal_error"))?;
    let temp = learnvault_core::private_staging_dir(&data_dir, TEMP_PREFIX)
        .map_err(|error| Stop::Failed("internal_error", error.to_string()))?;
    let audio = temp.path().join("audio.wav");

    let (input, before) = open_source(&root, &source.relative_path).await?;
    if i64::try_from(before.0).ok() != Some(source.size) {
        return Err(Stop::Failed(
            "source_changed",
            "size differs from scan".to_owned(),
        ));
    }
    let Some(demuxer) = demuxer(&source.relative_path) else {
        return Err(Stop::Failed("internal_error", "no demuxer".to_owned()));
    };
    let mut ffmpeg = Command::new(&config.ffmpeg_path);
    ffmpeg
        .args(["-nostdin", "-hide_banner", "-loglevel", "error"])
        // The video arrives as an already-opened, confined, seekable handle on stdin.
        .args(["-protocol_whitelist", "fd", "-f", demuxer])
        .args(["-fd", "0", "-i", "fd:"])
        .args(["-map", "0:a:0", "-vn", "-sn", "-dn"])
        .args(["-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav"])
        .args(["-fs", &MAX_WAV_BYTES.to_string()])
        .arg(&audio)
        .stdin(input);
    run_child(
        ffmpeg,
        &job.cancel,
        deadline,
        "audio_extraction_failed",
        |_| {},
    )
    .await?;
    let audio_size = tokio::fs::metadata(&audio)
        .await
        .map_err(failed("audio_extraction_failed"))?
        .len();
    if audio_size >= MAX_WAV_BYTES {
        return Err(Stop::Failed(
            "audio_too_large",
            "decoded audio limit".to_owned(),
        ));
    }

    let output = temp.path().join("track");
    let mut whisper = Command::new(&config.whisper_cli_path);
    whisper
        .arg("-m")
        .arg(&config.model_path)
        .arg("-f")
        .arg(&audio)
        .args(["-l", &job.language, "-t", &config.threads.to_string()])
        .arg("-ovtt")
        .arg("-of")
        .arg(&output)
        .arg("-pp")
        .stdin(Stdio::null());
    let mut detected = None;
    run_child(
        whisper,
        &job.cancel,
        deadline,
        "transcription_failed",
        |line| {
            if let Some(percent) = progress(line) {
                job.percent.store(percent, Ordering::Relaxed);
            }
            if let Some(language) = detected_language(line) {
                detected = Some(language);
            }
        },
    )
    .await?;

    let cues = read_cues(&output.with_extension("vtt")).await?;
    let (_, after) = open_source(&root, &source.relative_path).await?;
    if before != after {
        return Err(Stop::Failed(
            "source_changed",
            "changed during job".to_owned(),
        ));
    }
    let language = if job.language == "auto" {
        detected.unwrap_or_else(|| "auto".to_owned())
    } else {
        job.language.clone()
    };
    let mut database = state.database.clone().lock_owned().await;
    if job.cancel.is_cancelled() {
        return Err(Stop::Cancelled);
    }
    let published = tokio::task::spawn_blocking(move || {
        learnvault_core::publish_generated_subtitle(&mut database, &source, &language, &cues)
    })
    .await;
    match published {
        Ok(Ok(true)) => Ok(()),
        Ok(Ok(false)) => Err(Stop::Failed(
            "source_changed",
            "catalog changed during job".to_owned(),
        )),
        Ok(Err(error)) => Err(Stop::Failed("internal_error", error.to_string())),
        Err(error) => Err(Stop::Failed("internal_error", error.to_string())),
    }
}

/// Opens the lesson inside its course and returns its size and modification time.
async fn open_source(
    root: &Path,
    relative_path: &str,
) -> Result<(File, (u64, std::time::SystemTime)), Stop> {
    let root = root.to_path_buf();
    let relative_path = relative_path.to_owned();
    let opened = tokio::task::spawn_blocking(move || {
        let file = learnvault_core::media::open_confined_file(&root, &relative_path).ok()?;
        let metadata = file.metadata().ok()?;
        Some((file, (metadata.len(), metadata.modified().ok()?)))
    })
    .await;
    opened
        .ok()
        .flatten()
        .ok_or_else(|| Stop::Failed("source_changed", "source cannot be opened".to_owned()))
}

/// Runs one tool without a shell, feeding each line of its standard error to `on_line`.
/// The process is killed and reaped on cancellation and at the deadline.
async fn run_child(
    mut command: Command,
    cancel: &CancellationToken,
    deadline: Instant,
    code: &'static str,
    mut on_line: impl FnMut(&str),
) -> Result<(), Stop> {
    if cancel.is_cancelled() {
        return Err(Stop::Cancelled);
    }
    let mut child = command
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(failed(code))?;
    let Some(mut stderr) = child.stderr.take() else {
        return Err(Stop::Failed(code, "no stderr".to_owned()));
    };
    let mut last = String::new();
    let finished = async {
        let mut chunk = [0_u8; 1024];
        let mut line = Vec::new();
        while let Ok(read @ 1..) = stderr.read(&mut chunk).await {
            for &byte in &chunk[..read] {
                if byte != b'\n' && byte != b'\r' {
                    // Longer lines are cut; progress lines are short.
                    if line.len() < 256 {
                        line.push(byte);
                    }
                } else if !line.is_empty() {
                    last = String::from_utf8_lossy(&line).into_owned();
                    on_line(&last);
                    line.clear();
                }
            }
        }
        child.wait().await
    };
    let outcome = tokio::select! {
        biased;
        () = cancel.cancelled() => Err(Stop::Cancelled),
        () = sleep_until(deadline) => Err(Stop::Failed("timed_out", "job time limit".to_owned())),
        status = finished => Ok(status),
    };
    match outcome {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(status)) => Err(Stop::Failed(code, format!("{status}: {last}"))),
        Ok(Err(error)) => Err(failed(code)(error)),
        Err(stop) => {
            let _ = child.kill().await;
            Err(stop)
        }
    }
}

/// `whisper_print_progress_callback: progress =  45%`
fn progress(line: &str) -> Option<u8> {
    let (_, value) = line.split_once("progress =")?;
    let percent: u8 = value.trim().strip_suffix('%')?.parse().ok()?;
    Some(percent.min(100))
}

/// `whisper_full_with_state: auto-detected language: pt (p = 0.97)`
fn detected_language(line: &str) -> Option<String> {
    let (_, value) = line.split_once("auto-detected language:")?;
    let code = value.split_whitespace().next()?;
    ((2..=3).contains(&code.len()) && code.bytes().all(|byte| byte.is_ascii_lowercase()))
        .then(|| code.to_owned())
}

async fn read_cues(path: &Path) -> Result<Vec<ParsedCue>, Stop> {
    let file = tokio::fs::File::open(path)
        .await
        .map_err(failed("transcription_failed"))?;
    let mut bytes = Vec::new();
    file.take(MAX_SUBTITLE_BYTES + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(failed("transcription_failed"))?;
    if bytes.len() as u64 > MAX_SUBTITLE_BYTES {
        return Err(Stop::Failed(
            "output_too_large",
            "track size limit".to_owned(),
        ));
    }
    // whisper.cpp writes speech as it is, so a `<` in it is not markup.
    let text = String::from_utf8_lossy(&bytes)
        .replace('&', "&amp;")
        .replace('<', "&lt;");
    let cues = learnvault_core::parse_subtitle_cues("vtt", &text);
    if cues.is_empty() {
        return Err(Stop::Failed("no_speech", "no cues".to_owned()));
    }
    Ok(cues)
}

#[cfg(test)]
mod tests;
