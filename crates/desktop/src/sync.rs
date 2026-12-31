//! Offline queue and synchronization client of the desktop.
//!
//! Every syncable write stores in the local database and enters the outbox
//! (`sync_outbox`) in the same transaction, so a crash never leaves the local write
//! without its corresponding operation. The operation keeps the same `op_id` between
//! attempts: resending what the server already accepted is a duplicate and does not repeat
//! the effect.
//!
//! The client talks only to the configured server: `POST /api/login`,
//! `POST /api/logout`, `POST /api/sync/push` and `GET /api/sync/pull`. The session is the
//! `learnvault_session` cookie, stored in `sync.json` in the application data directory
//! with mode `0600` on Unix. The cookie is never serialized to the webview, never appears
//! in a log nor in an error message.
//!
//! The server URL is validated before any request: only `http`/`https`, with a host,
//! without embedded credentials, without query, without fragment and without path.
//! Redirects are disabled so the cookie never follows to another origin. Each request has
//! a timeout; transport errors and 5xx are retried with a growing, bounded delay, while 401
//! and 403 (`credentials_change_required`) fail immediately.
//!
//! A sync pushes the outbox in pages, only acknowledges after the server accepts, and then
//! pulls from the cursor until `has_more` is false. The cursor and the effects enter the
//! same commit (`apply_operations`), so an interrupted run resumes from the previous point
//! without duplicating or losing operations. Two runs never overlap: a `SyncFlight`
//! guarantees a single run.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Once;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use learnvault_core::{
    Database, MAX_SYNC_BATCH, OutboxTally, PushOutcome, RefusedOperations, RefusedReason,
    SYNC_PROTOCOL_VERSION, SyncBatch, SyncMedia, SyncOperation, SyncOperationInput, SyncPayload,
    SyncState,
};
use reqwest::Url;
use reqwest::blocking::Client;
use reqwest::header::{CONTENT_TYPE, COOKIE, ORIGIN, SET_COOKIE};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};

use crate::dto::SyncResultDto;
use crate::error::IpcError;
use crate::study::LOCAL_OWNER_ID;

/// Name of the configuration and session file inside the data directory.
pub const SYNC_FILE_NAME: &str = "sync.json";

/// Version of the sync file format.
const SYNC_FILE_VERSION: u32 = 1;

/// Budget of each HTTP request. Being offline cannot block the interface.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

/// Delay between transport/5xx attempts (the first attempt does not wait).
const RETRY_DELAYS_MS: [u64; 3] = [0, 250, 750];

/// Name of the server session cookie (`auth::COOKIE_NAME`).
const SESSION_COOKIE_NAME: &str = "learnvault_session";

/// Read page of the remote journal.
const PULL_LIMIT: usize = 200;

/// Stable sync failure, translated to a short code in the summary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncFailure {
    /// Server or session not configured yet.
    NotConfigured,
    /// The session expired (401); sign in again.
    Unauthorized,
    /// The server requires a credential change (403).
    CredentialsRequired,
    /// The server does not speak sync protocol 2; keep the queue and wait for an update.
    ServerOutdated,
    /// The server refused the request (other 4xx).
    Rejected,
    /// Transport failure, timeout or 5xx after the attempts.
    Unavailable,
    /// Local database failure.
    Local,
    /// The configured account or server changed while the run was in flight.
    Cancelled,
}

impl SyncFailure {
    /// Stable code consumed by the interface.
    pub fn code(self) -> &'static str {
        match self {
            Self::NotConfigured => "not_configured",
            Self::Unauthorized => "session_expired",
            Self::CredentialsRequired => "credentials_change_required",
            Self::ServerOutdated => "sync_server_outdated",
            Self::Rejected => "sync_rejected",
            Self::Cancelled => "sync_cancelled",
            Self::Unavailable | Self::Local => "sync_unavailable",
        }
    }
}

/// Persisted configuration: server and session.
///
/// `Debug` is manual so the session never appears in diagnostics.
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct SyncSettings {
    /// File version, to discard an unknown format.
    pub version: u32,
    /// Server base URL, already normalized.
    pub server_url: String,
    /// Session cookie in `name=value` format; empty when there is no session.
    pub session: String,
}

impl std::fmt::Debug for SyncSettings {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SyncSettings")
            .field("server_url", &self.server_url)
            .field("signed_in", &self.signed_in())
            .finish_non_exhaustive()
    }
}

impl SyncSettings {
    /// Indicates a server has been chosen.
    pub fn configured(&self) -> bool {
        !self.server_url.trim().is_empty()
    }

    /// Indicates a session is stored.
    pub fn signed_in(&self) -> bool {
        !self.session.is_empty()
    }
}

/// Reads the configuration from the data directory; missing, corrupted or in an unknown
/// version counts as not configured.
pub fn load_settings(data_dir: &Path) -> SyncSettings {
    fs::read(data_dir.join(SYNC_FILE_NAME))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<SyncSettings>(&bytes).ok())
        .filter(|settings| settings.version == SYNC_FILE_VERSION)
        .unwrap_or_default()
}

/// Stores the configuration atomically and with mode `0600` on Unix.
///
/// A write failure does not change the previous file. On Windows there is no POSIX mode;
/// the file inherits the ACL of the application data directory.
pub fn store_settings(path: &Path, settings: &SyncSettings) -> Result<(), IpcError> {
    let mut stored = settings.clone();
    stored.version = SYNC_FILE_VERSION;
    let payload = serde_json::to_vec(&stored).map_err(|_| IpcError::sync_unavailable())?;

    let temporary = path.with_extension(format!("tmp.{}", std::process::id()));
    let _ = fs::remove_file(&temporary);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&temporary)
        .map_err(|_| IpcError::sync_unavailable())?;
    if file
        .write_all(&payload)
        .and_then(|()| file.sync_all())
        .is_err()
    {
        let _ = fs::remove_file(&temporary);
        return Err(IpcError::sync_unavailable());
    }
    drop(file);
    #[cfg(windows)]
    let _ = fs::remove_file(path);
    if fs::rename(&temporary, path).is_err() {
        let _ = fs::remove_file(&temporary);
        return Err(IpcError::sync_unavailable());
    }
    Ok(())
}

/// Validates and normalizes the server base URL.
///
/// Only `http`/`https`, with an explicit host, without embedded credentials, query,
/// fragment or path. Normalization removes the trailing slash to concatenate `/api/...`.
pub fn validate_server_url(raw: &str) -> Result<String, IpcError> {
    let mut url = Url::parse(raw.trim()).map_err(|_| IpcError::invalid_sync_server())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "" | "/")
    {
        return Err(IpcError::invalid_sync_server());
    }
    url.set_path("");
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

/// Authenticates on the server and returns the session cookie for the caller to store.
///
/// The password only exists in this call; the returned cookie is never logged.
pub fn login(server_url: &str, username: &str, password: &str) -> Result<String, IpcError> {
    let base = validate_server_url(server_url)?;
    let origin = origin_of(&base)?;
    let client = http_client().map_err(|_| IpcError::sync_unavailable())?;
    let body = serde_json::json!({ "username": username, "password": password }).to_string();
    let url = format!("{base}/api/login");
    let response = with_retry(|| {
        send(
            &client,
            reqwest::Method::POST,
            &url,
            &origin,
            None,
            Some(body.clone()),
        )
    })
    .map_err(|failure| match failure {
        SyncFailure::Unavailable => IpcError::sync_unavailable(),
        _ => IpcError::sync_login_failed(),
    })?;
    if !(200..=299).contains(&response.status) {
        return Err(if response.status == 401 || response.status == 403 {
            IpcError::sync_login_failed()
        } else {
            IpcError::sync_unavailable()
        });
    }
    response.session.ok_or_else(IpcError::sync_login_failed)
}

/// Ends the session on the server. A network failure is ignored: the caller deletes the
/// local copy anyway.
pub fn logout(server_url: &str, session: &str) {
    let (Ok(base), Ok(origin), Ok(client)) = (
        validate_server_url(server_url),
        origin_of(server_url),
        http_client(),
    ) else {
        return;
    };
    let _ = send(
        &client,
        reqwest::Method::POST,
        &format!("{base}/api/logout"),
        &origin,
        Some(session),
        None,
    );
}

/// Runs a complete sync: verifies server protocol 2, pairs local and remote media locally,
/// pushes mapped outbox operations with per-operation acknowledgment, and pulls from the cursor
/// (resetting to 0 when new pairs appear or a server restore is detected) without holding the
/// SQLite lock across network requests.
pub fn run(
    database: &std::sync::Mutex<Database>,
    server_url: &str,
    session: &str,
) -> Result<SyncResultDto, SyncFailure> {
    run_checked(database, server_url, session, &Default::default(), || true)
}

/// Like [`run`], but aborts before local writes once `current` reports the account/server
/// changed. The check runs under the database lock, matching how account changes invalidate
/// an in-flight run.
pub(crate) fn run_checked(
    database: &std::sync::Mutex<Database>,
    server_url: &str,
    session: &str,
    refused: &std::sync::Mutex<RefusedOperations>,
    current: impl Fn() -> bool,
) -> Result<SyncResultDto, SyncFailure> {
    if server_url.trim().is_empty() || session.is_empty() {
        return Err(SyncFailure::NotConfigured);
    }
    if !current() {
        return Err(SyncFailure::Cancelled);
    }
    let base = validate_server_url(server_url).map_err(|_| SyncFailure::NotConfigured)?;
    let origin = origin_of(&base).map_err(|_| SyncFailure::NotConfigured)?;
    let client = http_client()?;

    let remote_media = fetch_remote_media(&client, &base, &origin, session)?;
    let (state, local_to_remote, remote_to_local, new_pairs_added) = {
        let db = database.lock().map_err(|_| SyncFailure::Local)?;
        if !current() {
            return Err(SyncFailure::Cancelled);
        }
        let state =
            learnvault_core::sync_state(&db, LOCAL_OWNER_ID).map_err(|_| SyncFailure::Local)?;
        let local_media =
            learnvault_core::list_local_sync_media(&db).map_err(|_| SyncFailure::Local)?;
        let stored_pairs =
            learnvault_core::load_sync_media_pairs(&db).map_err(|_| SyncFailure::Local)?;
        let pairs = learnvault_core::match_media(&local_media, &remote_media, &stored_pairs);
        let new_pairs_added = pairs.iter().any(|pair| !stored_pairs.contains(pair));
        learnvault_core::store_sync_media_pairs(&db, &pairs).map_err(|_| SyncFailure::Local)?;
        let mut local_to_remote = BTreeMap::new();
        let mut remote_to_local = BTreeMap::new();
        for pair in pairs {
            local_to_remote.insert(pair.local_media_id.clone(), pair.remote_media_id.clone());
            remote_to_local.insert(pair.remote_media_id, pair.local_media_id);
        }
        (state, local_to_remote, remote_to_local, new_pairs_added)
    };

    let mut pushed = 0_usize;
    let mut push_cursor = 0_usize;
    loop {
        let (send_batch, page_len) = {
            let db = database.lock().map_err(|_| SyncFailure::Local)?;
            if !current() {
                return Err(SyncFailure::Cancelled);
            }
            let operations = learnvault_core::pending_operations(
                &db,
                LOCAL_OWNER_ID,
                push_cursor.saturating_add(MAX_SYNC_BATCH),
            )
            .map_err(|_| SyncFailure::Local)?;
            if operations.len() <= push_cursor {
                break;
            }
            let page = &operations[push_cursor..];
            let mut send_batch = Vec::with_capacity(page.len());
            let mut refused = refused.lock().map_err(|_| SyncFailure::Local)?;
            for operation in page {
                if let Some(translated) = translate_operation_input(operation, &local_to_remote) {
                    // A lost connection after a match must leave this operation waiting.
                    if refused.get(&operation.op_id) == Some(&RefusedReason::Unmatched) {
                        refused.remove(&operation.op_id);
                    }
                    send_batch.push(translated);
                } else {
                    refused.insert(operation.op_id.clone(), RefusedReason::Unmatched);
                }
            }
            (send_batch, page.len())
        };
        push_cursor += page_len;
        if !send_batch.is_empty() {
            let outcome = push(
                &client,
                &base,
                &origin,
                session,
                &state.device_id,
                &send_batch,
            )?;
            if outcome.protocol < SYNC_PROTOCOL_VERSION {
                return Err(SyncFailure::ServerOutdated);
            }
            {
                let db = database.lock().map_err(|_| SyncFailure::Local)?;
                if !current() {
                    return Err(SyncFailure::Cancelled);
                }
                let mut refused = refused.lock().map_err(|_| SyncFailure::Local)?;
                let removed = learnvault_core::record_push_results(
                    &db,
                    LOCAL_OWNER_ID,
                    &outcome.results,
                    &mut refused,
                )
                .map_err(|_| SyncFailure::Local)?;
                // Account for removed rows in our offset.
                push_cursor = push_cursor.saturating_sub(removed);
            }
            pushed += outcome.applied + outcome.duplicated;
        }
        if page_len < MAX_SYNC_BATCH {
            break;
        }
    }

    let mut cursor = if new_pairs_added {
        0
    } else {
        state.pull_cursor
    };
    let mut checked_restore = false;
    let mut pulled = 0_usize;
    loop {
        let batch = pull(&client, &base, &origin, session, &state.device_id, cursor)?;
        if !current() {
            return Err(SyncFailure::Cancelled);
        }
        if batch.protocol < SYNC_PROTOCOL_VERSION {
            return Err(SyncFailure::ServerOutdated);
        }
        if !checked_restore {
            checked_restore = true;
            if let Some(server_cursor) = batch.server_cursor
                && server_cursor < state.pull_cursor
            {
                // Server was restored from an older backup; persist the cursor reset so
                // subsequent syncs do not stay pinned at the pre-restore high-water mark.
                {
                    let db = database.lock().map_err(|_| SyncFailure::Local)?;
                    if !current() {
                        return Err(SyncFailure::Cancelled);
                    }
                    learnvault_core::reset_pull_cursor(&db, LOCAL_OWNER_ID)
                        .map_err(|_| SyncFailure::Local)?;
                }
                if cursor > 0 {
                    cursor = 0;
                    continue;
                }
            }
        }
        let translated_items: Vec<SyncOperation> = batch
            .items
            .iter()
            .filter_map(|item| translate_operation(item, &remote_to_local))
            .collect();
        {
            let db = database.lock().map_err(|_| SyncFailure::Local)?;
            if !current() {
                return Err(SyncFailure::Cancelled);
            }
            learnvault_core::apply_operations(&db, LOCAL_OWNER_ID, &translated_items, batch.cursor)
                .map_err(|_| SyncFailure::Local)?;
        }
        pulled += translated_items.len();
        let advanced = batch.cursor > cursor;
        cursor = batch.cursor;
        // A server that repeats the same page cannot trap the client in a loop.
        if !batch.has_more || !advanced {
            break;
        }
    }

    let pending = {
        let db = database.lock().map_err(|_| SyncFailure::Local)?;
        if !current() {
            return Err(SyncFailure::Cancelled);
        }
        let refused = refused.lock().map_err(|_| SyncFailure::Local)?;
        learnvault_core::outbox_tally(&db, LOCAL_OWNER_ID, &refused)
            .map_err(|_| SyncFailure::Local)?
            .pending
    };
    Ok(SyncResultDto {
        pushed,
        pulled,
        pending,
        error: None,
    })
}

/// Local state of the owner: device and already applied cursor.
pub fn state(database: &Database) -> Result<SyncState, IpcError> {
    learnvault_core::sync_state(database, LOCAL_OWNER_ID).map_err(|_| IpcError::sync_unavailable())
}

/// Rewinds the stored pull cursor to zero.
///
/// Called when the synced account or server changes: the cursor belongs to the previous
/// owner's journal, so reusing it could skip the new account's older operations. Replaying
/// operations is safe because each effect carries its own version and tombstones.
pub fn reset_cursor(database: &Database) -> Result<(), IpcError> {
    learnvault_core::reset_pull_cursor(database, LOCAL_OWNER_ID)
        .map_err(|_| IpcError::sync_unavailable())
}

/// Stable identity of this device.
pub(crate) fn device(database: &Database) -> Result<String, IpcError> {
    state(database).map(|state| state.device_id)
}

/// Outbox operations not confirmed yet, from the oldest to the newest.
pub fn pending(database: &Database, limit: usize) -> Result<Vec<SyncOperationInput>, IpcError> {
    learnvault_core::pending_operations(database, LOCAL_OWNER_ID, limit)
        .map_err(|_| IpcError::sync_unavailable())
}

/// Number of operations still pending.
pub fn pending_count(database: &Database) -> Result<i64, IpcError> {
    learnvault_core::pending_count(database, LOCAL_OWNER_ID)
        .map_err(|_| IpcError::sync_unavailable())
}

/// Outbox counts, with the refused operations apart.
pub fn tally(database: &Database, refused: &RefusedOperations) -> Result<OutboxTally, IpcError> {
    learnvault_core::outbox_tally(database, LOCAL_OWNER_ID, refused)
        .map_err(|_| IpcError::sync_unavailable())
}

/// Discards the refused operations; `false` when they are not the confirmed ones.
pub fn discard_refused(
    database: &Database,
    refused: &mut RefusedOperations,
    token: u64,
) -> Result<bool, IpcError> {
    learnvault_core::discard_refused(database, LOCAL_OWNER_ID, refused, token)
        .map_err(|_| IpcError::sync_unavailable())
}

/// Removes from the outbox the operations the server already accepted.
pub fn acknowledge(database: &Database, op_ids: &[String]) -> Result<usize, IpcError> {
    learnvault_core::acknowledge_operations(database, LOCAL_OWNER_ID, op_ids)
        .map_err(|_| IpcError::sync_unavailable())
}

/// Applies the received operations and stores the cursor in the same transaction.
pub fn apply(
    database: &Database,
    operations: &[SyncOperation],
    cursor: i64,
) -> Result<usize, IpcError> {
    learnvault_core::apply_operations(database, LOCAL_OWNER_ID, operations, cursor)
        .map_err(|_| IpcError::sync_unavailable())
}

/// Guarantees a single run: the second call returns `None` while the first lives.
#[derive(Debug, Default)]
pub struct SyncFlight {
    running: AtomicBool,
}

impl SyncFlight {
    /// Marks a run as in progress.
    pub fn try_begin(&self) -> Option<SyncGuard<'_>> {
        self.running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| SyncGuard(&self.running))
    }

    /// Indicates whether a run is in progress.
    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }
}

/// Run in progress; releases the `SyncFlight` when dropped.
pub struct SyncGuard<'a>(&'a AtomicBool);

impl Drop for SyncGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

struct HttpResponse {
    status: u16,
    body: String,
    session: Option<String>,
}

fn http_client() -> Result<Client, SyncFailure> {
    static PROVIDER: Once = Once::new();
    PROVIDER.call_once(|| {
        // Keep `ring` to avoid `aws-lc-rs` (CMake) and OpenSSL build dependencies.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
    Client::builder()
        .timeout(REQUEST_TIMEOUT)
        // Without redirects: the session cookie never follows to another origin.
        .redirect(Policy::none())
        .build()
        .map_err(|_| SyncFailure::Unavailable)
}

fn origin_of(server_url: &str) -> Result<String, IpcError> {
    let url = Url::parse(server_url).map_err(|_| IpcError::invalid_sync_server())?;
    Ok(url.origin().ascii_serialization())
}

fn send(
    client: &Client,
    method: reqwest::Method,
    url: &str,
    origin: &str,
    session: Option<&str>,
    body: Option<String>,
) -> Result<HttpResponse, SyncFailure> {
    let mut request = client.request(method, url).header(ORIGIN, origin);
    if let Some(body) = body {
        request = request.header(CONTENT_TYPE, "application/json").body(body);
    }
    if let Some(session) = session {
        request = request.header(COOKIE, session);
    }
    let response = request.send().map_err(|_| SyncFailure::Unavailable)?;
    let status = response.status().as_u16();
    let session = response
        .headers()
        .get_all(SET_COOKIE)
        .iter()
        .find_map(session_cookie);
    let body = response.text().map_err(|_| SyncFailure::Unavailable)?;
    Ok(HttpResponse {
        status,
        body,
        session,
    })
}

/// Extracts only the `learnvault_session=...` pair from a `Set-Cookie`.
fn session_cookie(value: &reqwest::header::HeaderValue) -> Option<String> {
    let value = value.to_str().ok()?;
    let pair = value.split(';').next()?.trim();
    let (name, token) = pair.split_once('=')?;
    (name == SESSION_COOKIE_NAME && !token.is_empty()).then(|| pair.to_owned())
}

fn with_retry(
    mut attempt: impl FnMut() -> Result<HttpResponse, SyncFailure>,
) -> Result<HttpResponse, SyncFailure> {
    let mut last = SyncFailure::Unavailable;
    for delay in RETRY_DELAYS_MS {
        if delay > 0 {
            std::thread::sleep(Duration::from_millis(delay));
        }
        match attempt() {
            Ok(response) if response.status >= 500 => last = SyncFailure::Unavailable,
            Ok(response) => return Ok(response),
            Err(failure) => last = failure,
        }
    }
    Err(last)
}

fn ensure_success(response: &HttpResponse) -> Result<(), SyncFailure> {
    match response.status {
        200..=299 => Ok(()),
        401 => Err(SyncFailure::Unauthorized),
        403 if response.body.contains("credentials_change_required") => {
            Err(SyncFailure::CredentialsRequired)
        }
        400..=499 => Err(SyncFailure::Rejected),
        _ => Err(SyncFailure::Unavailable),
    }
}

fn fetch_remote_media(
    client: &Client,
    base: &str,
    origin: &str,
    session: &str,
) -> Result<Vec<SyncMedia>, SyncFailure> {
    #[derive(Deserialize)]
    struct ResponseBody {
        #[serde(default)]
        protocol: u32,
        #[serde(default)]
        items: Vec<SyncMedia>,
    }
    let url = format!("{base}/api/sync/media");
    let response = with_retry(|| {
        send(
            client,
            reqwest::Method::GET,
            &url,
            origin,
            Some(session),
            None,
        )
    })?;
    if response.status == 404 {
        return Err(SyncFailure::ServerOutdated);
    }
    ensure_success(&response)?;
    let parsed: ResponseBody =
        serde_json::from_str(&response.body).map_err(|_| SyncFailure::Rejected)?;
    if parsed.protocol < SYNC_PROTOCOL_VERSION {
        return Err(SyncFailure::ServerOutdated);
    }
    Ok(parsed.items)
}

fn translate_payload(payload: &SyncPayload, map: &BTreeMap<String, String>) -> Option<SyncPayload> {
    let mapped = |id: &str| map.get(id).cloned();
    Some(match payload {
        SyncPayload::Progress {
            media_id,
            position_seconds,
            completed,
            elsewhere,
        } => SyncPayload::Progress {
            media_id: mapped(media_id)?,
            position_seconds: *position_seconds,
            completed: *completed,
            elsewhere: *elsewhere,
        },
        SyncPayload::Note {
            note_id,
            media_id,
            position_seconds,
            content,
            created_at,
            updated_at,
        } => SyncPayload::Note {
            note_id: note_id.clone(),
            media_id: mapped(media_id)?,
            position_seconds: *position_seconds,
            content: content.clone(),
            created_at: *created_at,
            updated_at: *updated_at,
        },
        SyncPayload::Bookmark {
            bookmark_id,
            media_id,
            position_seconds,
            label,
            created_at,
        } => SyncPayload::Bookmark {
            bookmark_id: bookmark_id.clone(),
            media_id: mapped(media_id)?,
            position_seconds: *position_seconds,
            label: label.clone(),
            created_at: *created_at,
        },
        SyncPayload::FlashcardCreated {
            card_id,
            media_id,
            position_seconds,
            front,
            back,
            created_at,
            interval_days,
            next_due,
            updated_at,
            text_updated_at,
        } => SyncPayload::FlashcardCreated {
            card_id: card_id.clone(),
            media_id: mapped(media_id)?,
            position_seconds: *position_seconds,
            front: front.clone(),
            back: back.clone(),
            created_at: *created_at,
            interval_days: *interval_days,
            next_due: *next_due,
            updated_at: *updated_at,
            text_updated_at: *text_updated_at,
        },
        other => other.clone(),
    })
}

fn translate_operation_input(
    operation: &SyncOperationInput,
    map: &BTreeMap<String, String>,
) -> Option<SyncOperationInput> {
    Some(SyncOperationInput {
        op_id: operation.op_id.clone(),
        client_at: operation.client_at,
        payload: translate_payload(&operation.payload, map)?,
    })
}

fn translate_operation(
    operation: &SyncOperation,
    map: &BTreeMap<String, String>,
) -> Option<SyncOperation> {
    Some(SyncOperation {
        seq: operation.seq,
        op_id: operation.op_id.clone(),
        device_id: operation.device_id.clone(),
        client_at: operation.client_at,
        payload: translate_payload(&operation.payload, map)?,
    })
}

fn push(
    client: &Client,
    base: &str,
    origin: &str,
    session: &str,
    device_id: &str,
    operations: &[SyncOperationInput],
) -> Result<PushOutcome, SyncFailure> {
    #[derive(Serialize)]
    struct Body<'a> {
        protocol: u32,
        device_id: &'a str,
        operations: &'a [SyncOperationInput],
    }
    let body = serde_json::to_string(&Body {
        protocol: SYNC_PROTOCOL_VERSION,
        device_id,
        operations,
    })
    .map_err(|_| SyncFailure::Rejected)?;
    let url = format!("{base}/api/sync/push");
    let response = with_retry(|| {
        send(
            client,
            reqwest::Method::POST,
            &url,
            origin,
            Some(session),
            Some(body.clone()),
        )
    })?;
    ensure_success(&response)?;
    serde_json::from_str(&response.body).map_err(|_| SyncFailure::Rejected)
}

fn pull(
    client: &Client,
    base: &str,
    origin: &str,
    session: &str,
    device_id: &str,
    cursor: i64,
) -> Result<SyncBatch, SyncFailure> {
    let mut url =
        Url::parse(&format!("{base}/api/sync/pull")).map_err(|_| SyncFailure::Rejected)?;
    url.query_pairs_mut()
        .append_pair("device", device_id)
        .append_pair("cursor", &cursor.to_string())
        .append_pair("limit", &PULL_LIMIT.to_string());
    let response = with_retry(|| {
        send(
            client,
            reqwest::Method::GET,
            url.as_str(),
            origin,
            Some(session),
            None,
        )
    })?;
    ensure_success(&response)?;
    serde_json::from_str(&response.body).map_err(|_| SyncFailure::Rejected)
}

/// Path of the configuration file inside the data directory.
pub fn settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join(SYNC_FILE_NAME)
}
