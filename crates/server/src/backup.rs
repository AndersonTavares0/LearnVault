//! Backup and restore operations of LearnVault's SQLite database.

use std::{
    path::PathBuf,
    pin::Pin,
    task::{Context, Poll},
};

use axum::{
    Json,
    body::Body,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use tokio::io::{AsyncRead, ReadBuf};

use crate::{
    AppState, StateError,
    auth::same_origin,
    backup_crypto::{self, MAX_PLAINTEXT_BYTES, MIN_PASSPHRASE_CHARS},
    catalog::{
        authenticated_user, credentials_required, csrf_failed, internal_error, private_no_store,
        service_unavailable, status_private_no_store, take_over_indexing,
    },
    config::{BackupOptions, RestoreOptions},
    study::user_or_response,
};

/// Keeps a rollback copy when opening the database would migrate it. A failed copy is reported
/// without a path and does not stop the caller.
pub(crate) fn copy_before_migration(database_path: &std::path::Path) {
    if learnvault_core::migration_backup::backup_before_migration(database_path).is_err() {
        eprintln!("learnvault: pre-migration database backup unavailable");
    }
}

/// Runs the creation of a consistent database backup via the CLI.
pub fn execute_backup(options: &BackupOptions) -> Result<PathBuf, learnvault_core::Error> {
    copy_before_migration(&options.database_path);
    let db = learnvault_core::Database::open(&options.database_path)?;
    db.backup_to(&options.output_path)?;
    Ok(options.output_path.clone())
}

/// Restores the database from a backup via the CLI.
pub fn execute_restore(options: &RestoreOptions) -> Result<(), learnvault_core::Error> {
    learnvault_core::Database::restore_from(&options.backup_path, &options.database_path)
}

/// Temporary directory deleted when the response ends, even if the client gives up.
struct CleanupFile {
    file: tokio::fs::File,
    _temp_dir: learnvault_core::PrivateTempDir,
}

impl AsyncRead for CleanupFile {
    fn poll_read(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
        buffer: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.file).poll_read(context, buffer)
    }
}

fn unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn data_dir(database_path: &std::path::Path) -> PathBuf {
    database_path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(std::path::Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Exports a consistent snapshot into a private `0700` directory. The export runs on its own
/// connection while holding the shared `restore_lock` and a `blocking_task` permit.
async fn export_to_temp(
    state: &AppState,
) -> Result<(learnvault_core::PrivateTempDir, PathBuf), Box<Response>> {
    let Ok(restore_guard) = state.restore_lock.clone().try_read_owned() else {
        return Err(Box::new(service_unavailable()));
    };
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return Err(Box::new(service_unavailable()));
    };
    let dir = learnvault_core::private_staging_dir(
        &data_dir(&state.config.database_path),
        ".learnvault-backup-",
    )
    .map_err(|_| Box::new(internal_error("backup unavailable")))?;
    let destination = dir.path().join("snapshot.sqlite");
    let database_path = state.config.database_path.clone();
    let target = destination.clone();
    let exported = tokio::task::spawn_blocking(move || {
        let _restore_guard = restore_guard;
        let _blocking_task = blocking_task;
        let db = learnvault_core::Database::open(&database_path)?;
        db.backup_to(&target)
    })
    .await;
    if matches!(exported, Ok(Ok(()))) {
        Ok((dir, destination))
    } else {
        Err(Box::new(internal_error("backup unavailable")))
    }
}

/// Authenticated (administrator) HTTP handler to download the database's transactional backup.
pub(crate) async fn download_backup(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let user = match user_or_response(&state, &headers).await {
        Ok(user) => user,
        Err(failure) => return failure.into_response(),
    };
    if !user.is_admin {
        return (StatusCode::FORBIDDEN, "admin required").into_response();
    }
    let Some(_backup_op) = state.try_acquire_backup_op() else {
        return service_unavailable();
    };

    let (temp_dir, backup_temp_file) = match export_to_temp(&state).await {
        Ok(result) => result,
        Err(response) => return *response,
    };

    let file = match tokio::fs::File::open(&backup_temp_file).await {
        Ok(file) => file,
        Err(_) => return internal_error("backup unavailable"),
    };

    let timestamp = unix_secs();
    let filename = format!("learnvault-backup-{timestamp}.sqlite");

    let stream = tokio_util::io::ReaderStream::new(CleanupFile {
        file,
        _temp_dir: temp_dir,
    });
    let mut response = (StatusCode::OK, Body::from_stream(stream)).into_response();
    let headers_mut = response.headers_mut();
    headers_mut.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/x-sqlite3"),
    );
    headers_mut.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    if let Ok(disposition) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\""))
    {
        headers_mut.insert(header::CONTENT_DISPOSITION, disposition);
    }

    response
}

fn error_json(status: StatusCode, error: &'static str) -> Response {
    private_no_store((status, Json(serde_json::json!({ "error": error }))).into_response())
}

/// Admin + same-origin + no pending credential change; the shared gate of both handlers.
async fn admin_gate(state: &AppState, headers: &HeaderMap) -> Result<(), Box<Response>> {
    let user = match authenticated_user(state, headers).await {
        Ok(Some(user)) => user,
        Err(StateError::Capacity) => return Err(Box::new(service_unavailable())),
        Ok(None) | Err(_) => {
            return Err(Box::new(status_private_no_store(StatusCode::UNAUTHORIZED)));
        }
    };
    if !same_origin(headers) {
        return Err(Box::new(csrf_failed()));
    }
    if !user.is_admin {
        return Err(Box::new(status_private_no_store(StatusCode::FORBIDDEN)));
    }
    if user.must_change_credentials {
        return Err(Box::new(credentials_required()));
    }
    Ok(())
}

#[derive(Deserialize)]
struct EncryptRequest {
    passphrase: String,
}

/// `POST /api/admin/backup/encrypted`: a backup sealed with a passphrase (`.lvbackup`).
pub(crate) async fn download_encrypted_backup(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    if let Err(response) = admin_gate(&state, &headers).await {
        return *response;
    }
    let Ok(request) = serde_json::from_slice::<EncryptRequest>(&body) else {
        return error_json(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if request.passphrase.chars().count() < MIN_PASSPHRASE_CHARS {
        return error_json(StatusCode::BAD_REQUEST, "passphrase_too_short");
    }
    let Some(_backup_op) = state.try_acquire_backup_op() else {
        return service_unavailable();
    };
    let (temp_dir, snapshot) = match export_to_temp(&state).await {
        Ok(result) => result,
        Err(response) => return *response,
    };
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return service_unavailable();
    };
    let sealed = tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        let _temp_dir = temp_dir;
        let size = std::fs::metadata(&snapshot)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .len();
        if size > MAX_PLAINTEXT_BYTES {
            return Err(StatusCode::PAYLOAD_TOO_LARGE);
        }
        let size_usize = usize::try_from(size).map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
        backup_crypto::encrypt_file(&request.passphrase, &snapshot, size_usize)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
    })
    .await;
    match sealed {
        Ok(Ok(bytes)) => {
            let mut response = (StatusCode::OK, Body::from(bytes)).into_response();
            let headers = response.headers_mut();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            );
            if let Ok(value) = HeaderValue::from_str(&format!(
                "attachment; filename=\"learnvault-backup-{}.lvbackup\"",
                unix_secs()
            )) {
                headers.insert(header::CONTENT_DISPOSITION, value);
            }
            private_no_store(response)
        }
        Ok(Err(StatusCode::PAYLOAD_TOO_LARGE)) => {
            error_json(StatusCode::PAYLOAD_TOO_LARGE, "backup_too_large")
        }
        _ => internal_error("backup unavailable"),
    }
}

/// Largest upload accepted by the restore endpoint.
pub(crate) const MAX_RESTORE_BYTES: u64 =
    MAX_PLAINTEXT_BYTES + backup_crypto::OVERHEAD_BYTES as u64;

/// Streams the request body into `path` (created `0600` `O_EXCL`), refusing anything above `limit`.
async fn spool_body_with_limit(
    body: Body,
    path: &std::path::Path,
    limit: u64,
) -> Result<(), Box<Response>> {
    use tokio::io::AsyncWriteExt as _;
    use tokio_stream::StreamExt as _;
    let unreadable = || Box::new(error_json(StatusCode::BAD_REQUEST, "backup_unreadable"));
    let mut options = tokio::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options
        .open(path)
        .await
        .map_err(|_| Box::new(internal_error("restore unavailable")))?;
    let mut stream = body.into_data_stream();
    let mut total = 0_u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| unreadable())?;
        total += chunk.len() as u64;
        if total > limit {
            return Err(Box::new(error_json(
                StatusCode::PAYLOAD_TOO_LARGE,
                "backup_too_large",
            )));
        }
        file.write_all(&chunk)
            .await
            .map_err(|_| Box::new(internal_error("restore unavailable")))?;
    }
    file.flush()
        .await
        .map_err(|_| Box::new(internal_error("restore unavailable")))
}

fn read_prefix(file: &mut std::fs::File, buf: &mut [u8]) -> std::io::Result<usize> {
    use std::io::Read as _;
    let mut filled = 0;
    while filled < buf.len() {
        match file.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        }
    }
    Ok(filled)
}

fn write_private_file(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.flush()
}

fn restore_error_code(error: &learnvault_core::Error) -> (StatusCode, &'static str) {
    use learnvault_core::Error as E;
    match error {
        E::BackupIntegrityFailed(_) | E::Database(_) | E::OpenDatabase { .. } => {
            (StatusCode::BAD_REQUEST, "backup_integrity_failed")
        }
        E::SchemaTooNew { .. } => (StatusCode::BAD_REQUEST, "backup_schema_too_new"),
        E::RestoreInvalidSchema => (StatusCode::BAD_REQUEST, "backup_not_learnvault"),
        E::LegacyGoDatabase => (StatusCode::BAD_REQUEST, "backup_legacy"),
        _ => (StatusCode::INTERNAL_SERVER_ERROR, "restore_failed"),
    }
}

/// Puts the safety copy that the failed restore just made back in place atomically and reopens it.
fn roll_back_restore(
    database_path: &std::path::Path,
    before: &std::collections::BTreeSet<String>,
) -> Option<learnvault_core::Database> {
    let copy = rollback_copies(database_path)
        .difference(before)
        .next()
        .cloned()?;
    let dir = database_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    // restore_from would make a second safety copy, so stage atomically via private_staging_file.
    for suffix in ["-wal", "-shm"] {
        let mut sidecar = database_path.as_os_str().to_owned();
        sidecar.push(suffix);
        let _ = std::fs::remove_file(sidecar);
    }
    let (_staging_dir, mut staging_file) =
        learnvault_core::private_staging_file(database_path).ok()?;
    let mut source = std::fs::File::open(dir.join(&copy)).ok()?;
    std::io::copy(&mut source, staging_file.as_file_mut()).ok()?;
    staging_file.as_file().sync_all().ok()?;
    staging_file.persist(database_path).ok()?;
    // Only the raw copy of a damaged database has a WAL of its own.
    let copied_wal = dir.join(format!("{copy}-wal"));
    if copied_wal.exists() {
        let mut wal = database_path.as_os_str().to_owned();
        wal.push("-wal");
        let wal_path = std::path::PathBuf::from(wal);
        let (_wal_staging_dir, mut wal_staging_file) =
            learnvault_core::private_staging_file(&wal_path).ok()?;
        let mut wal_source = std::fs::File::open(copied_wal).ok()?;
        std::io::copy(&mut wal_source, wal_staging_file.as_file_mut()).ok()?;
        wal_staging_file.as_file().sync_all().ok()?;
        wal_staging_file.persist(&wal_path).ok()?;
    }
    learnvault_core::Database::open(database_path).ok()
}

fn rollback_copies(database: &std::path::Path) -> std::collections::BTreeSet<String> {
    let prefix = format!(
        "{}.rollback.",
        database
            .file_stem()
            .map(|stem| stem.to_string_lossy().into_owned())
            .unwrap_or_default()
    );
    let dir = database
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(&prefix) && name.ends_with(".bak"))
        .collect()
}

/// `POST /api/admin/backup/restore`: raw backup body (`.sqlite` or `.lvbackup`), with the
/// passphrase percent-encoded in `X-Backup-Passphrase` for `.lvbackup` files.
pub(crate) async fn restore_backup(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    if let Err(response) = admin_gate(&state, &headers).await {
        return *response;
    }
    let passphrase = match headers.get("x-backup-passphrase") {
        None => None,
        Some(value) => match value.to_str().ok().and_then(|text| {
            percent_encoding::percent_decode_str(text)
                .decode_utf8()
                .ok()
        }) {
            Some(text) => Some(text.into_owned()),
            None => return error_json(StatusCode::BAD_REQUEST, "invalid_request"),
        },
    };
    if headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .is_some_and(|length| length > MAX_RESTORE_BYTES)
    {
        return error_json(StatusCode::PAYLOAD_TOO_LARGE, "backup_too_large");
    }
    let Some(_backup_op) = state.try_acquire_backup_op() else {
        return service_unavailable();
    };
    let Ok(restore_dir) = learnvault_core::private_staging_dir(
        &data_dir(&state.config.database_path),
        ".learnvault-restore-",
    ) else {
        return internal_error("restore unavailable");
    };
    let upload = restore_dir.path().join("upload.tmp");
    let plain = restore_dir.path().join("plain.sqlite");

    // Spool the network body BEFORE acquiring a blocking_task permit so slow uploads
    // cannot starve /api/healthz or /api/me.
    if let Err(response) = spool_body_with_limit(body, &upload, MAX_RESTORE_BYTES).await {
        return *response;
    }

    // Decrypt (CPU and memory heavy) before taking any lock, so a wrong passphrase never stalls the server.
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return service_unavailable();
    };
    let source = upload.clone();
    let target = plain.clone();
    let prepared =
        tokio::task::spawn_blocking(move || -> Result<(), (StatusCode, &'static str)> {
            let _blocking_task = blocking_task;
            let mut head = [0_u8; 16];
            let read = std::fs::File::open(&source)
                .and_then(|mut file| read_prefix(&mut file, &mut head))
                .map_err(|_| (StatusCode::BAD_REQUEST, "backup_unreadable"))?;
            if head[..read].starts_with(backup_crypto::MAGIC) {
                let failed = (StatusCode::BAD_REQUEST, "backup_decrypt_failed");
                let passphrase = passphrase.ok_or(failed)?;
                let file = std::fs::read(&source).map_err(|_| failed)?;
                let plain_bytes = backup_crypto::decrypt(&passphrase, file).map_err(|_| failed)?;
                if plain_bytes.len() as u64 > MAX_PLAINTEXT_BYTES {
                    return Err((StatusCode::PAYLOAD_TOO_LARGE, "backup_too_large"));
                }
                write_private_file(&target, &plain_bytes)
                    .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "restore_failed"))?;
            } else {
                let size = std::fs::metadata(&source)
                    .map_err(|_| (StatusCode::BAD_REQUEST, "backup_unreadable"))?
                    .len();
                if size > MAX_PLAINTEXT_BYTES {
                    return Err((StatusCode::PAYLOAD_TOO_LARGE, "backup_too_large"));
                }
                std::fs::rename(&source, &target)
                    .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "restore_failed"))?;
            }
            let mut sqlite_head = [0_u8; 16];
            let sqlite_read = std::fs::File::open(&target)
                .and_then(|mut file| read_prefix(&mut file, &mut sqlite_head))
                .map_err(|_| (StatusCode::BAD_REQUEST, "backup_not_learnvault"))?;
            if sqlite_read != 16 || &sqlite_head != b"SQLite format 3\0" {
                return Err((StatusCode::BAD_REQUEST, "backup_not_learnvault"));
            }
            Ok(())
        })
        .await;
    match prepared {
        Ok(Ok(())) => {}
        Ok(Err((status, code))) => return error_json(status, code),
        Err(_) => return internal_error("restore unavailable"),
    }

    // A scan writing while the file is replaced would be lost. Automatic indexing finishes its
    // current write and stops first (nothing else is held while waiting, and it runs again after
    // the restore); any other scan refuses the restore.
    let Some(scan_guard) = take_over_indexing(&state).await else {
        return status_private_no_store(StatusCode::CONFLICT);
    };
    let restore_guard = state.restore_lock.clone().write_owned().await;
    let mut database = state.database.clone().lock_owned().await;
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return service_unavailable();
    };
    let database_path = state.config.database_path.clone();
    let is_loopback = state.config.listen_addr.ip().is_loopback();
    // Everything from here runs in one blocking task that owns the guards, so a client that
    // disconnects or times out cannot leave the database half swapped.
    let outcome = tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        let _scan_guard = scan_guard;
        let _restore_guard = restore_guard;
        let _restore_dir = restore_dir;
        let before = rollback_copies(&database_path);
        // Releasing the live connection lets SQLite checkpoint the WAL and unlock the file.
        let placeholder = learnvault_core::Database::open_in_memory()
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "restore_failed"))?;
        drop(std::mem::replace(&mut *database, placeholder));
        let restored = learnvault_core::Database::restore_from(&plain, &database_path);
        // Reopen in every case: on failure that is the untouched current database.
        let reopened = learnvault_core::Database::open(&database_path);
        let rollback_with = |database: &mut learnvault_core::Database,
                           status: StatusCode,
                           code: &'static str|
         -> (StatusCode, &'static str) {
            match roll_back_restore(&database_path, &before) {
                Some(previous) => {
                    *database = previous;
                    (status, code)
                }
                None => {
                    eprintln!(
                        "learnvault: ERROR rollback failed; the server is running on an empty in-memory database. Restart it and restore the .rollback.*.bak file next to the database"
                    );
                    (StatusCode::INTERNAL_SERVER_ERROR, "restore_failed")
                }
            }
        };
        let fresh = match (&restored, reopened) {
            (_, Ok(fresh)) => fresh,
            (Ok(()), Err(error)) => {
                eprintln!(
                    "learnvault: restored database could not be reopened ({error}); rolling back to the safety copy"
                );
                return Err(rollback_with(
                    &mut database,
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "restore_failed_rolled_back",
                ));
            }
            (Err(error), Err(_)) => {
                let (status, code) = restore_error_code(error);
                return Err(rollback_with(&mut database, status, code));
            }
        };
        if let Err(error) = restored {
            *database = fresh;
            return Err(restore_error_code(&error));
        }
        match learnvault_core::has_admin(&fresh) {
            Ok(true) => {}
            Ok(false) => {
                drop(fresh);
                return Err(rollback_with(
                    &mut database,
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "no_admin_user",
                ));
            }
            Err(_) => {
                drop(fresh);
                return Err(rollback_with(
                    &mut database,
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "restore_failed",
                ));
            }
        }
        if !is_loopback {
            match learnvault_core::find_user_by_username(&fresh, "admin") {
                Ok(Some(admin))
                    if admin.must_change_credentials
                        || crate::auth::verify_password("admin", &admin.password_hash)
                            .unwrap_or(false) =>
                {
                    drop(fresh);
                    return Err(rollback_with(
                        &mut database,
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "invalid_backup_database",
                    ));
                }
                Ok(_) => {}
                Err(_) => {
                    drop(fresh);
                    return Err(rollback_with(
                        &mut database,
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "restore_failed",
                    ));
                }
            }
        }
        if fresh.connection().execute("DELETE FROM session", []).is_err() {
            drop(fresh);
            return Err(rollback_with(
                &mut database,
                StatusCode::INTERNAL_SERVER_ERROR,
                "restore_failed",
            ));
        }
        let remaining_sessions: i64 = fresh
            .connection()
            .query_row("SELECT COUNT(*) FROM session", [], |row| row.get(0))
            .unwrap_or(1);
        if remaining_sessions != 0 {
            drop(fresh);
            return Err(rollback_with(
                &mut database,
                StatusCode::INTERNAL_SERVER_ERROR,
                "restore_failed",
            ));
        }
        *database = fresh;
        Ok(rollback_copies(&database_path)
            .difference(&before)
            .next()
            .cloned())
    })
    .await;
    match outcome {
        Ok(Ok(safety_copy)) => private_no_store(
            Json(serde_json::json!({ "restored": true, "safety_copy": safety_copy }))
                .into_response(),
        ),
        Ok(Err((status, code))) => error_json(status, code),
        Err(_) => internal_error("restore unavailable"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roll_back_restore_puts_the_safety_copy_back() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("learnvault.sqlite");
        let marker = |db: &learnvault_core::Database| {
            db.connection()
                .execute(
                    "INSERT INTO library (library_id, available) VALUES ('old', 1)",
                    [],
                )
                .unwrap();
        };
        marker(&learnvault_core::Database::open(&live).unwrap());
        let other = dir.path().join("other.sqlite");
        drop(learnvault_core::Database::open(&other).unwrap());
        let before = rollback_copies(&live);
        // A successful restore leaves the previous data in a safety copy.
        learnvault_core::Database::restore_from(&other, &live).unwrap();
        let db = roll_back_restore(&live, &before).expect("rolled back");
        let found: i64 = db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM library WHERE library_id = 'old'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(found, 1);
        assert!(roll_back_restore(&live, &rollback_copies(&live)).is_none());
    }

    #[test]
    fn roll_back_restore_stages_and_restores_copied_wal() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("learnvault.sqlite");
        drop(learnvault_core::Database::open(&live).unwrap());

        let before = rollback_copies(&live);
        let rollback_name = "learnvault.rollback.20261226T000000Z.bak";
        let rollback_db = dir.path().join(rollback_name);
        let rollback_wal = dir.path().join(format!("{rollback_name}-wal"));
        let wal_bytes = b"synthetic-wal-contents";
        std::fs::copy(&live, &rollback_db).unwrap();
        std::fs::write(&rollback_wal, wal_bytes).unwrap();

        let reopened = roll_back_restore(&live, &before);
        let live_wal = dir.path().join("learnvault.sqlite-wal");
        assert_eq!(std::fs::read(&live_wal).unwrap(), wal_bytes);
        // The synthetic WAL isn't a valid SQLite WAL header, so reopen may return None,
        // but the file must have been staged and persisted atomically without leftovers.
        drop(reopened);
        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".learnvault-staging-")
            })
            .collect();
        assert!(leftovers.is_empty());
    }

    #[tokio::test]
    async fn spool_body_with_limit_enforces_exact_boundary() {
        let dir = tempfile::tempdir().unwrap();
        let ok_path = dir.path().join("exact.bin");
        spool_body_with_limit(Body::from(vec![b'a'; 66]), &ok_path, 66)
            .await
            .unwrap();
        assert_eq!(std::fs::metadata(&ok_path).unwrap().len(), 66);

        let over_path = dir.path().join("over.bin");
        let err = spool_body_with_limit(Body::from(vec![b'a'; 67]), &over_path, 66)
            .await
            .unwrap_err();
        assert_eq!(err.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(
            MAX_RESTORE_BYTES,
            MAX_PLAINTEXT_BYTES + backup_crypto::OVERHEAD_BYTES as u64
        );
    }

    #[test]
    fn data_dir_falls_back_to_dot_for_bare_database_filename() {
        assert_eq!(
            data_dir(std::path::Path::new("learnvault.sqlite")),
            PathBuf::from(".")
        );
    }

    #[tokio::test]
    async fn restore_lock_blocks_healthz_and_export_with_503() {
        let dir = tempfile::tempdir().unwrap();
        let mut cfg = crate::Config::from_args([
            "learnvault-server",
            "--database",
            dir.path().join("learnvault.sqlite").to_str().unwrap(),
        ])
        .unwrap();
        cfg.admin_username = Some("admin".to_owned());
        cfg.admin_password = Some("uma senha local muito segura".to_owned());
        let state = AppState::initialize(cfg).await.unwrap();
        assert!(state.database_ready().await);

        let write_guard = state.restore_lock.clone().write_owned().await;
        assert!(!state.database_ready().await);
        let export = export_to_temp(&state).await.unwrap_err();
        assert_eq!(export.status(), StatusCode::SERVICE_UNAVAILABLE);
        drop(write_guard);

        assert!(state.database_ready().await);
        assert!(export_to_temp(&state).await.is_ok());
    }
}
