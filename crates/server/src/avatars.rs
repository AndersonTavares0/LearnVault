//! Custom user avatars: read, upload and removal by the authenticated owner.
//!
//! Each authenticated user can store a single avatar file, kept in the server's data
//! directory at `<data directory>/avatars/<user_id>.avatar`, without touching the (read-only)
//! course library. The format is strictly validated by magic bytes
//! (PNG, JPEG or WebP) and limited to 2 MiB ([`MAX_AVATAR_BYTES`]). No internal path is
//! exposed in the API.

use std::{
    fs::{self, OpenOptions},
    io::{Read as _, Write},
    path::{Path, PathBuf},
};

use axum::{
    Json,
    body::Body,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Serialize;
use tokio_stream::StreamExt as _;

use crate::{
    AppState, StateError,
    auth::same_origin,
    catalog::{
        authenticated_user, credentials_required, csrf_failed, internal_error, private_no_store,
        service_unavailable, status_private_no_store,
    },
    courses::replace_file,
    covers::{ImageType, detect_image_type, modified_seconds},
};

fn json_error(status: StatusCode, error: &'static str) -> Response {
    private_no_store((status, Json(serde_json::json!({ "error": error }))).into_response())
}

/// Maximum size accepted for a user's avatar (2 MiB).
pub(crate) const MAX_AVATAR_BYTES: usize = 2 * 1024 * 1024;

/// Name of the avatars directory inside the server's data folder.
pub(crate) const AVATARS_DIR_NAME: &str = "avatars";

/// Suffix of the avatar file inside the avatars directory.
const AVATAR_FILE_SUFFIX: &str = ".avatar";

/// Maximum length of the user identity accepted for safe paths.
const MAX_USER_ID_LEN: usize = 128;

/// Failure in the avatar persistence operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AvatarError {
    Rejected,
    WriteFailed,
    Unreadable,
}

#[derive(Serialize)]
pub(crate) struct AvatarResponse {
    pub(crate) version: i64,
}

/// Path of the avatars directory, next to the database.
pub(crate) fn avatars_dir(database_path: &Path) -> PathBuf {
    let parent = database_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    parent.join(AVATARS_DIR_NAME)
}

/// Validates whether the user identifier is safe as a file segment.
pub(crate) fn valid_user_id(user_id: &str) -> bool {
    if user_id.is_empty() || user_id.len() > MAX_USER_ID_LEN {
        return false;
    }
    user_id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn avatar_file(avatars_dir: &Path, user_id: &str) -> PathBuf {
    avatars_dir.join(format!("{user_id}{AVATAR_FILE_SUFFIX}"))
}

/// Writes the avatar atomically to disk and returns the resulting version (mtime in seconds).
pub(crate) fn store_avatar(
    avatars_dir: &Path,
    user_id: &str,
    bytes: &[u8],
) -> Result<i64, AvatarError> {
    if !valid_user_id(user_id)
        || bytes.len() > MAX_AVATAR_BYTES
        || detect_image_type(bytes).is_none()
    {
        return Err(AvatarError::Rejected);
    }
    fs::create_dir_all(avatars_dir).map_err(|_| AvatarError::WriteFailed)?;

    let destination = avatar_file(avatars_dir, user_id);
    static ATOMIC_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let counter = ATOMIC_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let temporary = avatars_dir.join(format!(".{user_id}.{}.{counter}.tmp", std::process::id()));

    let write_result = (|| -> std::io::Result<i64> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);

        replace_file(&temporary, &destination)?;
        let metadata = fs::symlink_metadata(&destination)?;
        modified_seconds(&metadata)
            .ok_or_else(|| std::io::Error::other("tempo de modificação inválido"))
    })();

    match write_result {
        Ok(version) => Ok(version),
        Err(_) => {
            let _ = fs::remove_file(&temporary);
            Err(AvatarError::WriteFailed)
        }
    }
}

/// Returns the avatar's mtime version if a valid file exists, without reading image bytes.
pub(crate) fn avatar_version(avatars_dir: &Path, user_id: &str) -> Option<i64> {
    if !valid_user_id(user_id) {
        return None;
    }
    let metadata = fs::symlink_metadata(avatar_file(avatars_dir, user_id)).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_AVATAR_BYTES as u64 {
        return None;
    }
    modified_seconds(&metadata)
}

/// Reads a user's avatar from disk, returning bytes, detected type and mtime.
pub(crate) fn read_avatar(
    avatars_dir: &Path,
    user_id: &str,
) -> Result<Option<(Vec<u8>, ImageType, i64)>, AvatarError> {
    if !valid_user_id(user_id) {
        return Ok(None);
    }
    let path = avatar_file(avatars_dir, user_id);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(AvatarError::Unreadable),
    };
    if !metadata.is_file() {
        return Ok(None);
    }
    if metadata.len() > MAX_AVATAR_BYTES as u64 {
        return Err(AvatarError::Unreadable);
    }
    let mtime = modified_seconds(&metadata).ok_or(AvatarError::Unreadable)?;
    let file = fs::File::open(&path).map_err(|_| AvatarError::Unreadable)?;
    let mut bytes = Vec::with_capacity((metadata.len() as usize).min(MAX_AVATAR_BYTES));
    file.take(MAX_AVATAR_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| AvatarError::Unreadable)?;
    if bytes.len() > MAX_AVATAR_BYTES {
        return Err(AvatarError::Unreadable);
    }
    let Some(image_type) = detect_image_type(&bytes) else {
        return Err(AvatarError::Unreadable);
    };
    Ok(Some((bytes, image_type, mtime)))
}

/// Removes a user's avatar from disk. Returns whether the file existed.
pub(crate) fn remove_avatar(avatars_dir: &Path, user_id: &str) -> Result<bool, AvatarError> {
    if !valid_user_id(user_id) {
        return Ok(false);
    }
    let path = avatar_file(avatars_dir, user_id);
    match fs::remove_file(&path) {
        Ok(()) => Ok(true),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(AvatarError::WriteFailed),
    }
}

enum AvatarBodyError {
    TooLarge,
    Unreadable,
}

async fn read_avatar_body(body: Body) -> Result<Vec<u8>, AvatarBodyError> {
    let mut stream = body.into_data_stream();
    let mut bytes = Vec::new();

    while let Some(chunk_result) = stream.next().await {
        let chunk = chunk_result.map_err(|_| AvatarBodyError::Unreadable)?;
        if bytes.len().saturating_add(chunk.len()) > MAX_AVATAR_BYTES {
            return Err(AvatarBodyError::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn avatar_etag(user_id: &str, version: i64) -> String {
    format!("\"{user_id}-{version}\"")
}

fn avatar_response(
    user_id: &str,
    bytes: Vec<u8>,
    image_type: ImageType,
    version: i64,
    headers: &HeaderMap,
) -> Response {
    let etag_value = avatar_etag(user_id, version);
    let matches_etag = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|raw| {
            raw.split(',')
                .any(|tag| tag.trim().trim_start_matches("W/") == etag_value)
        });
    let mut response = if matches_etag {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let mut response = Body::from(bytes).into_response();
        *response.status_mut() = StatusCode::OK;
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static(image_type.content_type()),
        );
        response
    };
    let response_headers = response.headers_mut();
    response_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-cache"),
    );
    if let Ok(etag) = HeaderValue::from_str(&etag_value) {
        response_headers.insert(header::ETAG, etag);
    }
    response
}

/// `GET /api/user/avatar` — serves the signed-in user's avatar image.
pub(crate) async fn get_avatar(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let user = match authenticated_user(&state, &headers).await {
        Ok(Some(user)) if !user.must_change_credentials => user,
        Ok(Some(_)) => return credentials_required(),
        Err(StateError::Capacity) => return service_unavailable(),
        Ok(None) | Err(_) => return status_private_no_store(StatusCode::UNAUTHORIZED),
    };

    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return service_unavailable();
    };
    let avatars = avatars_dir(&state.config.database_path);
    let user_id = user.user_id.clone();

    let outcome = tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        read_avatar(&avatars, &user_id)
    })
    .await;

    match outcome {
        Ok(Ok(Some((bytes, image_type, version)))) => {
            avatar_response(&user.user_id, bytes, image_type, version, &headers)
        }
        Ok(Ok(None)) => json_error(StatusCode::NOT_FOUND, "avatar_not_found"),
        Ok(Err(_)) | Err(_) => internal_error("avatar_read_failed"),
    }
}

/// `PUT /api/user/avatar` — uploads and updates the signed-in user's avatar.
pub(crate) async fn put_avatar(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let user = match authenticated_user(&state, &headers).await {
        Ok(Some(user)) if !user.must_change_credentials => user,
        Ok(Some(_)) => return credentials_required(),
        Err(StateError::Capacity) => return service_unavailable(),
        Ok(None) | Err(_) => return status_private_no_store(StatusCode::UNAUTHORIZED),
    };
    if !same_origin(&headers) {
        return csrf_failed();
    }
    if !state.has_blocking_capacity() {
        return service_unavailable();
    }

    if headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .is_some_and(|length| length > MAX_AVATAR_BYTES as u64)
    {
        return json_error(StatusCode::PAYLOAD_TOO_LARGE, "avatar_too_large");
    }

    let bytes = match read_avatar_body(body).await {
        Ok(bytes) => bytes,
        Err(AvatarBodyError::TooLarge) => {
            return json_error(StatusCode::PAYLOAD_TOO_LARGE, "avatar_too_large");
        }
        Err(AvatarBodyError::Unreadable) => {
            return json_error(StatusCode::BAD_REQUEST, "avatar_unreadable");
        }
    };

    if detect_image_type(&bytes).is_none() {
        return json_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_avatar_type",
        );
    }

    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return service_unavailable();
    };
    let avatars = avatars_dir(&state.config.database_path);
    let user_id = user.user_id;

    let outcome = tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        store_avatar(&avatars, &user_id, &bytes)
    })
    .await;

    match outcome {
        Ok(Ok(version)) => private_no_store(Json(AvatarResponse { version }).into_response()),
        Ok(Err(AvatarError::Rejected)) => json_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_avatar_type",
        ),
        Ok(Err(_)) | Err(_) => internal_error("avatar_write_failed"),
    }
}

/// `DELETE /api/user/avatar` — removes the signed-in user's avatar.
pub(crate) async fn delete_avatar(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let user = match authenticated_user(&state, &headers).await {
        Ok(Some(user)) if !user.must_change_credentials => user,
        Ok(Some(_)) => return credentials_required(),
        Err(StateError::Capacity) => return service_unavailable(),
        Ok(None) | Err(_) => return status_private_no_store(StatusCode::UNAUTHORIZED),
    };
    if !same_origin(&headers) {
        return csrf_failed();
    }
    if !state.has_blocking_capacity() {
        return service_unavailable();
    }

    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return service_unavailable();
    };
    let avatars = avatars_dir(&state.config.database_path);
    let user_id = user.user_id;

    let outcome = tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        remove_avatar(&avatars, &user_id)
    })
    .await;

    match outcome {
        Ok(Ok(_)) => status_private_no_store(StatusCode::NO_CONTENT),
        Ok(Err(_)) | Err(_) => internal_error("avatar_write_failed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_png() -> Vec<u8> {
        let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        bytes.extend_from_slice(&[0; 16]);
        bytes
    }

    fn sample_webp() -> Vec<u8> {
        let mut bytes = b"RIFF".to_vec();
        bytes.extend_from_slice(&[4, 0, 0, 0]);
        bytes.extend_from_slice(b"WEBP");
        bytes
    }

    #[test]
    fn user_id_validation_prevents_escape_and_invalid_characters() {
        assert!(valid_user_id("user-1"));
        assert!(valid_user_id("user_abc-123"));
        assert!(valid_user_id("018f26a1-0000-7000-8000-000000000001"));
        assert!(!valid_user_id(""));
        assert!(!valid_user_id(".."));
        assert!(!valid_user_id("../user"));
        assert!(!valid_user_id("user/1"));
        assert!(!valid_user_id("user\\1"));
        assert!(!valid_user_id("user\0"));
        assert!(!valid_user_id(&"a".repeat(129)));
    }

    #[test]
    fn avatar_lifecycle_and_atomic_persistence() {
        let temp = tempfile::tempdir().unwrap();
        let avatars = avatars_dir(&temp.path().join("learnvault.sqlite"));

        // Inicialmente ausente
        assert_eq!(read_avatar(&avatars, "user-1").unwrap(), None);
        assert_eq!(avatar_version(&avatars, "user-1"), None);

        // Successful write
        let png = sample_png();
        let v1 = store_avatar(&avatars, "user-1", &png).unwrap();
        assert!(v1 > 0);
        assert_eq!(avatar_version(&avatars, "user-1"), Some(v1));

        let (loaded, img_type, v_read) = read_avatar(&avatars, "user-1").unwrap().unwrap();
        assert_eq!(loaded, png);
        assert_eq!(img_type, ImageType::Png);
        assert_eq!(v_read, v1);

        // Update with WebP
        let webp = sample_webp();
        store_avatar(&avatars, "user-1", &webp).unwrap();
        let (loaded2, img_type2, _) = read_avatar(&avatars, "user-1").unwrap().unwrap();
        assert_eq!(loaded2, webp);
        assert_eq!(img_type2, ImageType::Webp);

        // Removal
        assert!(remove_avatar(&avatars, "user-1").unwrap());
        assert!(
            !remove_avatar(&avatars, "user-1").unwrap(),
            "segunda remoção idempotente"
        );
        assert_eq!(read_avatar(&avatars, "user-1").unwrap(), None);
    }

    #[test]
    fn avatar_rejects_corrupted_or_oversized_payload() {
        let temp = tempfile::tempdir().unwrap();
        let avatars = avatars_dir(&temp.path().join("learnvault.sqlite"));

        assert_eq!(
            store_avatar(&avatars, "user-1", b"not-image"),
            Err(AvatarError::Rejected)
        );
        let oversized = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        let mut big = oversized;
        big.resize(MAX_AVATAR_BYTES + 1, 0);
        assert_eq!(
            store_avatar(&avatars, "user-1", &big),
            Err(AvatarError::Rejected)
        );

        // An oversized file already on disk must be refused by read_avatar.
        fs::create_dir_all(&avatars).unwrap();
        fs::write(avatar_file(&avatars, "user-oversized"), &big).unwrap();
        assert_eq!(
            read_avatar(&avatars, "user-oversized"),
            Err(AvatarError::Unreadable)
        );
    }

    #[test]
    fn avatar_response_revalidates_and_scopes_etag_to_user() {
        let png = sample_png();
        let headers = HeaderMap::new();
        let ok = avatar_response("user-a", png.clone(), ImageType::Png, 42, &headers);
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(
            ok.headers().get(header::CACHE_CONTROL).unwrap(),
            "private, no-cache"
        );
        let etag_a = ok.headers().get(header::ETAG).unwrap().clone();
        assert_eq!(etag_a, "\"user-a-42\"");

        // Same user with matching ETag receives 304 with private, no-cache.
        let mut same_user = HeaderMap::new();
        same_user.insert(header::IF_NONE_MATCH, etag_a.clone());
        let not_modified = avatar_response("user-a", png.clone(), ImageType::Png, 42, &same_user);
        assert_eq!(not_modified.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(
            not_modified.headers().get(header::CACHE_CONTROL).unwrap(),
            "private, no-cache"
        );
        assert_eq!(not_modified.headers().get(header::ETAG).unwrap(), &etag_a);

        // Another user with the same mtime version must never get 304 for user-a's ETag.
        let other_user = avatar_response("user-b", png.clone(), ImageType::Png, 42, &same_user);
        assert_eq!(other_user.status(), StatusCode::OK);
        assert_eq!(
            other_user.headers().get(header::ETAG).unwrap(),
            "\"user-b-42\""
        );

        // Legacy bare timestamp ETag must not satisfy the scoped check either.
        let mut bare_etag = HeaderMap::new();
        bare_etag.insert(header::IF_NONE_MATCH, HeaderValue::from_static("\"42\""));
        assert_eq!(
            avatar_response("user-b", png, ImageType::Png, 42, &bare_etag).status(),
            StatusCode::OK
        );
    }
}
