use std::{
    collections::HashMap,
    fs::File,
    io::{Cursor, Read},
    path::{Component, Path, PathBuf},
    pin::Pin,
    sync::Mutex,
    time::{Duration, SystemTime},
};

use axum::{
    body::{Body, Bytes},
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use flate2::{Compression, write::GzEncoder};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio_util::io::StreamReader;

use crate::{AppState, stream::idle_timeout_stream};

/// Static files stay small so that a misconfigured web root does not exhaust
/// resources. After validating the metadata, the file is streamed without loading it into memory.
const MAX_SPA_FILE_SIZE: u64 = 16 * 1024 * 1024;
const SPA_STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(30);

/// Delivers SPA files without letting the request leave the configured root.
pub(crate) async fn serve(State(state): State<AppState>, uri: Uri, headers: HeaderMap) -> Response {
    let Some(root) = state.config.web_root.as_deref() else {
        return error_no_store(StatusCode::NOT_FOUND);
    };
    let path = uri.path().trim_start_matches('/');
    if path == "api" || path.starts_with("api/") {
        return error_no_store(StatusCode::NOT_FOUND);
    }

    let target = match requested_path(root, path) {
        Some(path) => path,
        None => return error_no_store(StatusCode::NOT_FOUND),
    };

    if target == root.join("200.html") {
        return serve_shell(&state)
            .await
            .unwrap_or_else(|error| match error {
                FileError::TooLarge => error_no_store(StatusCode::PAYLOAD_TOO_LARGE),
                FileError::Missing | FileError::Busy => {
                    error_no_store(StatusCode::SERVICE_UNAVAILABLE)
                }
            });
    }

    // Extensionless routes may depend on the fallback to the shell. Check its limit before
    // reserving capacity for a possible asset, so as not to mask an invalid configuration
    // (413) as operational saturation (503).
    if Path::new(path).extension().is_none() && state.spa_shell_is_too_large() {
        return error_no_store(StatusCode::PAYLOAD_TOO_LARGE);
    }

    match open_file(&state, root, &target, accepts_gzip(&headers)).await {
        Ok(response) => return response,
        Err(FileError::TooLarge) => return error_no_store(StatusCode::PAYLOAD_TOO_LARGE),
        Err(FileError::Busy) => return error_no_store(StatusCode::SERVICE_UNAVAILABLE),
        Err(FileError::Missing) => {}
    }
    if Path::new(path).extension().is_some() {
        return error_no_store(StatusCode::NOT_FOUND);
    }

    match serve_shell(&state).await {
        Ok(response) => response,
        Err(FileError::TooLarge) => error_no_store(StatusCode::PAYLOAD_TOO_LARGE),
        Err(FileError::Missing | FileError::Busy) => {
            error_no_store(StatusCode::SERVICE_UNAVAILABLE)
        }
    }
}

/// Static errors must never be stored by proxies: a stale 503 or 404
/// would prolong an unavailability that has already been resolved.
fn error_no_store(status: StatusCode) -> Response {
    let mut response = status.into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn serve_shell(state: &AppState) -> Result<Response, FileError> {
    if state.spa_shell_is_too_large() {
        return Err(FileError::TooLarge);
    }
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return Err(FileError::Busy);
    };
    let shell_state = state.clone();
    let bytes = tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        shell_state.current_spa_shell()
    })
    .await
    .map_err(|_| FileError::Busy)?
    .ok_or(FileError::Missing)?;
    let size = bytes.len() as u64;
    let Some(stream_permit) = state.try_acquire_spa_stream(true) else {
        return Err(FileError::Busy);
    };
    // The shell was already checked against the hash cache above. Recreating a reader from those
    // bytes keeps the reservation until the body is consumed, dropped or goes idle, without reopening the
    // path and without introducing a second TOCTOU window.
    let reader = StreamReader::new(tokio_stream::once(Ok::<_, std::io::Error>(
        Bytes::copy_from_slice(&bytes),
    )));
    let Some(web_root) = state.config.web_root.as_deref() else {
        // `serve` only calls this function with `web_root` configured; the absence here
        // indicates an inconsistent state, treated as a missing shell, without `panic`.
        return Err(FileError::Missing);
    };
    Ok(file_response(
        Body::from_stream(idle_timeout_stream(
            reader,
            stream_permit,
            SPA_STREAM_IDLE_TIMEOUT,
        )),
        web_root,
        Path::new("200.html"),
        true,
        size,
    ))
}

fn requested_path(root: &Path, path: &str) -> Option<PathBuf> {
    // URI paths are percent encoded. Rejecting encoded paths prevents ambiguous filesystem
    // normalization while keeping the configured root as the sole authority.
    if path.contains('%') {
        return None;
    }
    let relative = Path::new(path);
    if relative
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return None;
    }
    Some(root.join(relative))
}

/// Opens and validates the file before streaming *the same handle*.
///
/// The configured web root (`--web-root`) is canonicalized at startup and must remain a trusted,
/// read-only deploy boundary. Each request rejects symlinks (and reparse
/// points on Windows) in the path,
/// then validates the open handle. This prevents obvious escapes through links and does not reopen the path after
/// validation. Safe, portable Rust APIs do not offer atomic containment against a hostile process
/// replacing directories concurrently; therefore, the deploy must not grant untrusted write access
/// to the web root.
async fn open_file(
    state: &AppState,
    root: &Path,
    target: &Path,
    accepts_gzip: bool,
) -> Result<Response, FileError> {
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return Err(FileError::Busy);
    };
    let root = root.to_owned();
    let open_root = root.clone();
    let target = target.to_owned();
    let cache = state.spa_gzip.clone();
    let (opened, compressible, gzip) = tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        let mut opened = open_checked_file(&open_root, &target)?;
        let compressible = is_immutable_asset(&open_root, &opened.path)
            && matches!(
                opened
                    .path
                    .extension()
                    .and_then(|extension| extension.to_str()),
                Some("js" | "mjs" | "css" | "svg" | "json")
            );
        let gzip = if compressible && accepts_gzip {
            gzip_once(&cache, &mut opened)?
        } else {
            None
        };
        Ok((opened, compressible, gzip))
    })
    .await
    .map_err(|_| FileError::Busy)??;
    // Only reserve a stream after confirming that the file exists. Extensionless SPA routes
    // first check for a possible asset and then fall back to the shell; consuming the
    // asset reservation in that check would make slow assets block the fallback.
    let Some(stream_permit) = state.try_acquire_spa_stream(false) else {
        return Err(FileError::Busy);
    };

    let compressed = gzip.is_some();
    let (reader, size): (Pin<Box<dyn AsyncRead + Send>>, u64) = match gzip {
        Some(bytes) => {
            let size = bytes.len() as u64;
            (Box::pin(Cursor::new(bytes)), size)
        }
        None => (
            Box::pin(tokio::fs::File::from_std(opened.file).take(opened.size)),
            opened.size,
        ),
    };
    let stream = idle_timeout_stream(reader, stream_permit, SPA_STREAM_IDLE_TIMEOUT);
    let mut response = file_response(Body::from_stream(stream), &root, &opened.path, false, size);
    if compressible {
        response
            .headers_mut()
            .insert(header::VARY, HeaderValue::from_static("accept-encoding"));
    }
    if compressed {
        response
            .headers_mut()
            .insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    }
    Ok(response)
}

/// Size and modification time of a file, so an asset caught halfway through a copy is not kept.
type FileStamp = (u64, Option<SystemTime>);

/// Compressed assets by path. `None` means that a request is compressing that version right now.
pub(crate) type GzipCache = Mutex<HashMap<PathBuf, (FileStamp, Option<Bytes>)>>;

/// Compressed bytes of an immutable asset, produced once per version of the file. While one
/// request compresses, the others get `None` and send the plain file instead of repeating the
/// work or waiting in a blocking slot.
fn gzip_once(cache: &GzipCache, opened: &mut OpenedFile) -> Result<Option<Bytes>, FileError> {
    let stamp = (opened.size, opened.modified);
    {
        let mut cache = cache.lock().unwrap_or_else(|error| error.into_inner());
        if let Some((cached, bytes)) = cache.get(&opened.path)
            && *cached == stamp
        {
            return Ok(bytes.clone());
        }
        cache.insert(opened.path.clone(), (stamp, None));
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
    let compressed = std::io::copy(&mut (&mut opened.file).take(opened.size), &mut encoder)
        .and_then(|_| encoder.finish());
    let mut cache = cache.lock().unwrap_or_else(|error| error.into_inner());
    let Ok(bytes) = compressed.map(Bytes::from) else {
        cache.remove(&opened.path);
        return Err(FileError::Missing);
    };
    cache.insert(opened.path.clone(), (stamp, Some(bytes.clone())));
    Ok(Some(bytes))
}

/// True when `Accept-Encoding` lists `gzip` without refusing it (`q=0`).
fn accepts_gzip(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|coding| {
            let (name, weight) = coding.split_once(';').unwrap_or((coding, "q=1"));
            name.trim().eq_ignore_ascii_case("gzip")
                && weight
                    .trim()
                    .strip_prefix("q=")
                    .and_then(|weight| weight.parse::<f32>().ok())
                    .is_some_and(|weight| weight > 0.0)
        })
}

struct OpenedFile {
    file: File,
    path: PathBuf,
    size: u64,
    modified: Option<SystemTime>,
}

enum FileError {
    Missing,
    TooLarge,
    Busy,
}

fn open_checked_file(root: &Path, target: &Path) -> Result<OpenedFile, FileError> {
    reject_linked_components(root, target)?;
    let resolved = target.canonicalize().map_err(|_| FileError::Missing)?;
    if !resolved.starts_with(root) || is_link(&resolved)? {
        return Err(FileError::Missing);
    }

    let file = File::open(&resolved).map_err(|_| FileError::Missing)?;
    let metadata = file.metadata().map_err(|_| FileError::Missing)?;
    if !metadata.is_file() {
        return Err(FileError::Missing);
    }
    if metadata.len() > MAX_SPA_FILE_SIZE {
        return Err(FileError::TooLarge);
    }
    Ok(OpenedFile {
        file,
        path: resolved,
        size: metadata.len(),
        modified: metadata.modified().ok(),
    })
}

fn reject_linked_components(root: &Path, target: &Path) -> Result<(), FileError> {
    let relative = target.strip_prefix(root).map_err(|_| FileError::Missing)?;
    let mut current = root.to_owned();
    for component in relative.components() {
        let Component::Normal(component) = component else {
            return Err(FileError::Missing);
        };
        current.push(component);
        if is_link(&current)? {
            return Err(FileError::Missing);
        }
    }
    Ok(())
}

fn is_link(path: &Path) -> Result<bool, FileError> {
    let metadata = std::fs::symlink_metadata(path).map_err(|_| FileError::Missing)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        Ok(metadata.file_type().is_symlink()
            || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0)
    }
    #[cfg(not(windows))]
    {
        Ok(metadata.file_type().is_symlink())
    }
}

fn file_response(body: Body, root: &Path, path: &Path, shell: bool, size: u64) -> Response {
    let mut response = Response::new(body);
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_LENGTH, header::HeaderValue::from(size));
    headers.insert(header::CONTENT_TYPE, mime(path));
    headers.insert(
        header::CACHE_CONTROL,
        if shell {
            header::HeaderValue::from_static("no-cache")
        } else if is_immutable_asset(root, path) {
            header::HeaderValue::from_static("public, max-age=31536000, immutable")
        } else {
            header::HeaderValue::from_static("no-cache")
        },
    );
    response
}

fn is_immutable_asset(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root)
        .is_ok_and(|relative| relative.starts_with(Path::new("_app").join("immutable")))
}

fn mime(path: &Path) -> header::HeaderValue {
    let value = match path.extension().and_then(|extension| extension.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("css") => "text/css",
        Some("js" | "mjs") => "text/javascript",
        Some("json" | "map") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    };
    header::HeaderValue::from_static(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_asset_is_compressed_by_one_request_at_a_time_and_again_when_it_changes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let asset = root.join("app.js");
        let cache = GzipCache::default();
        let request = || {
            let mut opened = open_checked_file(&root, &asset).ok().unwrap();
            gzip_once(&cache, &mut opened).ok().unwrap()
        };
        let unzip = |bytes: Bytes| {
            let mut plain = String::new();
            flate2::read::GzDecoder::new(&bytes[..])
                .read_to_string(&mut plain)
                .unwrap();
            plain
        };

        std::fs::write(&asset, "partial").unwrap();
        assert_eq!(unzip(request().unwrap()), "partial");

        // The copy finished: the version kept from the partial file no longer applies.
        std::fs::write(&asset, "partial and the rest").unwrap();
        assert_eq!(unzip(request().unwrap()), "partial and the rest");

        // Another request is compressing this version: the plain file is sent meanwhile.
        for (_, bytes) in cache.lock().unwrap().values_mut() {
            *bytes = None;
        }
        assert!(request().is_none());
    }
}
