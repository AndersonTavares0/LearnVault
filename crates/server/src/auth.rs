//! Authentication primitives of the server.

use crate::{
    AppState, StateError,
    catalog::{authenticated_user, credentials_required, internal_error, service_unavailable},
};
use argon2::{Algorithm, Argon2, Params, PasswordHash, PasswordHasher, PasswordVerifier, Version};
use axum::{
    Json,
    extract::{Extension, Path as AxumPath, State, connect_info::ConnectInfo},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    net::{IpAddr, SocketAddr},
    sync::OnceLock,
};
use thiserror::Error;
use tokio::time::Instant;

const ARGON_MEMORY_KIB: u32 = 64 * 1024;
const ARGON_ITERATIONS: u32 = 2;
const ARGON_LANES: u32 = 1;
const ARGON_OUTPUT_BYTES: usize = 32;
const SESSION_TOKEN_BYTES: usize = 32;
static TRUSTED_PROXY_IPS: OnceLock<Vec<IpAddr>> = OnceLock::new();

/// Internal errors of the authentication primitives.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum AuthError {
    /// The user name does not meet the product's limits.
    #[error("invalid username")]
    InvalidUsername,
    /// The initial password does not meet the product's limits.
    #[error("invalid password")]
    InvalidPassword,
    /// The Argon2id hashing failed.
    #[error("password hashing failed")]
    PasswordHashing,
    /// The cryptographically secure generation of the token failed.
    #[error("secure session token generation failed")]
    TokenGeneration,
}

/// Generates an Argon2id PHC hash compatible with the Go legacy data.
pub fn hash_password(password: &str) -> Result<String, AuthError> {
    validate_password(password)?;
    hash_password_unchecked(password)
}

pub(crate) fn hash_password_unchecked(password: &str) -> Result<String, AuthError> {
    let params = Params::new(
        ARGON_MEMORY_KIB,
        ARGON_ITERATIONS,
        ARGON_LANES,
        Some(ARGON_OUTPUT_BYTES),
    )
    .map_err(|_| AuthError::PasswordHashing)?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    argon
        .hash_password(password.as_bytes())
        .map(|hash| hash.to_string())
        .map_err(|_| AuthError::PasswordHashing)
}

/// Fixed Argon2id hash with the production parameters, computed once for unknown-user logins.
pub(crate) fn dummy_hash() -> &'static str {
    static HASH: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    HASH.get_or_init(|| {
        hash_password_unchecked("learnvault-dummy-password")
            .expect("fixed Argon2id parameters must hash dummy password")
    })
}

/// Verifies a password without telling a wrong password from an invalid persisted hash.
pub fn verify_password(password: &str, encoded_hash: &str) -> Result<bool, AuthError> {
    let Ok(parsed) = PasswordHash::new(encoded_hash) else {
        return Ok(false);
    };
    Ok(Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok())
}

/// Validates the public limit of the user name without revealing configuration data.
pub fn validate_username(username: &str) -> Result<(), AuthError> {
    let length = username.chars().count();
    if !(2..=64).contains(&length)
        || username.trim() != username
        || username.chars().any(char::is_control)
    {
        return Err(AuthError::InvalidUsername);
    }
    Ok(())
}

/// Validates the public limit of the initial or login password.
pub fn validate_password(password: &str) -> Result<(), AuthError> {
    let length = password.chars().count();
    if !(12..=1024).contains(&length) {
        return Err(AuthError::InvalidPassword);
    }
    Ok(())
}

/// Validates the public limit of the current password given when changing credentials.
///
/// Mirrors the Go service's check (`1..=1024` runes) so that an empty
/// password or one above the limit is refused before reaching Argon2.
pub fn validate_current_password(password: &str) -> Result<(), AuthError> {
    let length = password.chars().count();
    if !(1..=1024).contains(&length) {
        return Err(AuthError::InvalidPassword);
    }
    Ok(())
}

/// Generates an opaque session token, hexadecimal-encoded.
pub fn generate_session_token() -> Result<String, AuthError> {
    let mut token = [0u8; SESSION_TOKEN_BYTES];
    getrandom::fill(&mut token).map_err(|_| AuthError::TokenGeneration)?;
    Ok(hex_encode(&token))
}

/// Computes the SHA-256 hash that will be persisted, never the token in the clear.
pub fn hash_session_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    hex_encode(&digest)
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 0x0f) as usize] as char);
    }
    output
}

const COOKIE_NAME: &str = "learnvault_session";

#[derive(Debug, Deserialize)]
pub(crate) struct LoginRequest {
    username: String,
    password: String,
}

#[derive(Debug, Serialize)]
struct UserResponse {
    user_id: String,
    username: String,
    display_name: Option<String>,
    is_admin: bool,
    can_transcribe: bool,
    can_use_ai: bool,
    must_change_credentials: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    avatar_version: Option<Option<i64>>,
}

async fn user_avatar_version(state: &AppState, user_id: &str) -> Option<Option<i64>> {
    let blocking_task = state.try_acquire_blocking_task()?;
    let avatars = crate::avatars::avatars_dir(&state.config.database_path);
    let user_id = user_id.to_owned();
    tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        crate::avatars::avatar_version(&avatars, &user_id)
    })
    .await
    .ok()
}

#[derive(Debug, Deserialize)]
pub(crate) struct CredentialsRequest {
    /// Password currently in use, required to prevent a change by a stolen session.
    current_password: String,
    username: String,
    password: String,
}

pub(crate) async fn credentials(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(request): Json<CredentialsRequest>,
) -> Response {
    let peer_addr = peer.map(|Extension(ConnectInfo(address))| address);
    if !same_origin_for_peer(peer_addr, &headers, trusted_proxy_ips()) {
        return csrf_failed();
    }
    let Some(token) = request_token(&headers) else {
        return private_no_store(StatusCode::UNAUTHORIZED.into_response());
    };
    let current_token_hash = hash_session_token(&token);
    let user = match state.session_user(current_token_hash.clone()).await {
        Ok(Some(user)) => user,
        Err(StateError::Capacity) => return private_no_store(service_unavailable()),
        Ok(None) | Err(_) => return private_no_store(StatusCode::UNAUTHORIZED.into_response()),
    };
    if validate_current_password(&request.current_password).is_err()
        || validate_username(&request.username).is_err()
        || validate_password(&request.password).is_err()
    {
        return private_no_store(
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorResponse {
                    error: "invalid_credentials_format",
                }),
            )
                .into_response(),
        );
    }
    let source = login_source(peer_addr, &headers, trusted_proxy_ips());
    let throttle_key = format!("{}\x00{source}", user.user_id);
    if !state.allow_credential_attempt(&throttle_key).await {
        return private_no_store(
            (
                StatusCode::TOO_MANY_REQUESTS,
                Json(ErrorResponse {
                    error: "try again later",
                }),
            )
                .into_response(),
        );
    }
    let current_password = request.current_password.clone();
    let current_hash = user.password_hash.clone();
    let Some(permit) = state.try_acquire_password_hash() else {
        return private_no_store(service_unavailable());
    };
    let current_valid = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        verify_password(&current_password, &current_hash).unwrap_or(false)
    })
    .await
    .unwrap_or(false);
    if !current_valid {
        return private_no_store(invalid_credentials());
    }
    let Some(permit) = state.try_acquire_password_hash() else {
        return private_no_store(service_unavailable());
    };
    let password = request.password;
    let Ok(hash) = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        hash_password(&password)
    })
    .await
    .unwrap_or(Err(AuthError::PasswordHashing)) else {
        return private_no_store(StatusCode::INTERNAL_SERVER_ERROR.into_response());
    };
    let Ok(new_token) = generate_session_token() else {
        return private_no_store(StatusCode::INTERNAL_SERVER_ERROR.into_response());
    };
    match state
        .update_credentials_and_session(
            current_token_hash,
            user.password_hash,
            request.username.clone(),
            hash,
            hash_session_token(&new_token),
        )
        .await
    {
        Ok(true) => {}
        Ok(false) => return private_no_store(invalid_credentials()),
        Err(StateError::Capacity) => return private_no_store(service_unavailable()),
        Err(_) => return private_no_store(StatusCode::INTERNAL_SERVER_ERROR.into_response()),
    }
    let avatar_version = user_avatar_version(&state, &user.user_id).await;
    let mut response = Json(UserResponse {
        user_id: user.user_id,
        username: request.username,
        display_name: user.display_name,
        is_admin: user.is_admin,
        can_transcribe: user.can_transcribe,
        can_use_ai: user.can_use_ai,
        must_change_credentials: false,
        avatar_version,
    })
    .into_response();
    let Some(cookie) = session_cookie(&state, &new_token, false) else {
        return private_no_store(StatusCode::INTERNAL_SERVER_ERROR.into_response());
    };
    response.headers_mut().insert("set-cookie", cookie);
    private_no_store(response)
}

#[derive(Debug, Serialize)]
struct ErrorResponse {
    error: &'static str,
}

fn invalid_credentials() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(ErrorResponse {
            error: "invalid credentials",
        }),
    )
        .into_response()
}

/// Answers a sign-in the server could not process. Its attempt is returned: no password was
/// refused, so the answer helps no guess.
async fn login_unavailable(state: &AppState, source: &str, reserved_at: Instant) -> Response {
    state.refund_login_attempt(source, reserved_at).await;
    no_store(service_unavailable())
}

pub(crate) async fn login(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(request): Json<LoginRequest>,
) -> Response {
    let peer_addr = peer.map(|Extension(ConnectInfo(address))| address);
    if !same_origin_for_peer(peer_addr, &headers, trusted_proxy_ips()) {
        return csrf_failed();
    }
    let source = login_source(peer_addr, &headers, trusted_proxy_ips());
    let reserved_at = Instant::now();
    if !state.allow_login_attempt_at(&source, reserved_at).await {
        return no_store(
            (
                StatusCode::TOO_MANY_REQUESTS,
                Json(ErrorResponse {
                    error: "try again later",
                }),
            )
                .into_response(),
        );
    }
    if validate_username(&request.username).is_err()
        || validate_current_password(&request.password).is_err()
    {
        return no_store(invalid_credentials());
    }
    let user = match state.user(request.username).await {
        Ok(user) => user,
        Err(_) => return login_unavailable(&state, &source, reserved_at).await,
    };
    let password = request.password;
    // An unknown user verifies against a dummy hash so both paths cost the same Argon2 time.
    let hash = user.as_ref().map_or_else(
        || dummy_hash().to_owned(),
        |user| user.password_hash.clone(),
    );
    let Some(blocking_task) = state.try_acquire_password_hash() else {
        return login_unavailable(&state, &source, reserved_at).await;
    };
    let valid = tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        verify_password(&password, &hash).unwrap_or(false)
    })
    .await
    .unwrap_or(false);
    let Some(user) = user.filter(|_| valid) else {
        return no_store(invalid_credentials());
    };
    let Ok(token) = generate_session_token() else {
        return no_store(StatusCode::INTERNAL_SERVER_ERROR.into_response());
    };
    match state
        .create_session(
            hash_session_token(&token),
            user.user_id.clone(),
            user.password_hash,
            // Stored for the "open sessions" list; capped so a client cannot bloat the row.
            headers
                .get(axum::http::header::USER_AGENT)
                .and_then(|value| value.to_str().ok())
                .map(|value| value.chars().take(256).collect()),
        )
        .await
    {
        Ok(true) => state.refund_login_attempt(&source, reserved_at).await,
        Ok(false) => return no_store(invalid_credentials()),
        Err(_) => return login_unavailable(&state, &source, reserved_at).await,
    }
    let avatar_version = user_avatar_version(&state, &user.user_id).await;
    let mut response = Json(UserResponse {
        user_id: user.user_id,
        username: user.username,
        display_name: user.display_name,
        is_admin: user.is_admin,
        can_transcribe: user.can_transcribe,
        can_use_ai: user.can_use_ai,
        must_change_credentials: user.must_change_credentials,
        avatar_version,
    })
    .into_response();
    let Some(cookie) = session_cookie(&state, &token, false) else {
        return no_store(StatusCode::INTERNAL_SERVER_ERROR.into_response());
    };
    response.headers_mut().insert("set-cookie", cookie);
    no_store(response)
}

fn trusted_proxy_ips() -> &'static [IpAddr] {
    TRUSTED_PROXY_IPS
        .get_or_init(|| {
            std::env::var("TRUSTED_PROXY_IPS")
                .unwrap_or_default()
                .split(',')
                .filter_map(|value| value.trim().parse().ok())
                .collect()
        })
        .as_slice()
}

fn is_trusted_proxy(peer: Option<SocketAddr>, trusted_proxies: &[IpAddr]) -> bool {
    peer.is_some_and(|peer| trusted_proxies.contains(&peer.ip()))
}

/// Strips `X-Forwarded-Host` when the TCP peer is not in `TRUSTED_PROXY_IPS`.
///
/// Ensures every handler calling `same_origin(&headers)` only ever honors a
/// forwarded host supplied by an explicitly trusted reverse proxy.
pub(crate) async fn strip_untrusted_forwarded_host(
    mut request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|ConnectInfo(address)| *address);
    if !is_trusted_proxy(peer, trusted_proxy_ips()) {
        request.headers_mut().remove("x-forwarded-host");
    }
    next.run(request).await
}

/// Refuses a request whose `X-LearnVault-User` is not the account the session cookie opens.
///
/// The tabs of a browser share one cookie, so a page of one account can carry the session of the
/// next one. The header is optional and only ever refuses: it grants nothing by itself.
pub(crate) async fn refuse_other_account(
    State(state): State<AppState>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if let Some(expected) = request.headers().get("x-learnvault-user") {
        match authenticated_user(&state, request.headers()).await {
            Ok(Some(user)) if user.user_id.as_bytes() != expected.as_bytes() => {
                return private_no_store(
                    (
                        StatusCode::CONFLICT,
                        Json(ErrorResponse {
                            error: "account_changed",
                        }),
                    )
                        .into_response(),
                );
            }
            Err(_) => return private_no_store(service_unavailable()),
            // Without a session the handler answers `401`, as it does without the header.
            Ok(_) => {}
        }
    }
    next.run(request).await
}

fn login_source(
    peer: Option<SocketAddr>,
    headers: &HeaderMap,
    trusted_proxies: &[IpAddr],
) -> String {
    let Some(peer) = peer else {
        return "unbound-test-client".to_owned();
    };
    if trusted_proxies.contains(&peer.ip())
        && let Some(client_ip) = forwarded_client_ip(headers, trusted_proxies)
    {
        return client_ip.to_string();
    }
    peer.ip().to_string()
}

/// Resolves a client address from the canonical forwarding header. Trusted proxy hops
/// are skipped from the right so a shared upstream proxy does not become every client's key.
fn forwarded_client_ip(headers: &HeaderMap, trusted_proxies: &[IpAddr]) -> Option<IpAddr> {
    headers
        .get_all("x-forwarded-for")
        .iter()
        .rev()
        .find_map(|value| {
            value
                .to_str()
                .ok()?
                .split(',')
                .rev()
                .filter_map(parse_ip)
                .find(|address| !trusted_proxies.contains(address))
        })
}

fn parse_ip(value: &str) -> Option<IpAddr> {
    value.trim().trim_matches(['[', ']']).parse().ok()
}

#[cfg(test)]
mod dummy_hash_tests {
    use super::{dummy_hash, verify_password};

    #[test]
    fn the_dummy_hash_is_a_real_argon2id_hash_so_unknown_users_pay_the_verify_cost() {
        let hash = dummy_hash();
        assert!(hash.starts_with("$argon2id$"));
        assert!(verify_password("learnvault-dummy-password", hash).unwrap());
        assert!(!verify_password("anything-else", hash).unwrap());
    }
}

#[cfg(test)]
mod login_rate_limit_tests {
    use super::login_source;
    use axum::http::{HeaderMap, HeaderValue};
    use std::net::{IpAddr, SocketAddr};

    #[test]
    fn client_ip_headers_are_used_only_from_explicitly_trusted_proxies() {
        let peer: SocketAddr = "192.0.2.1:8090".parse().unwrap();
        let client: IpAddr = "203.0.113.9".parse().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("x-real-ip", HeaderValue::from_static("198.51.100.7"));
        headers.insert("x-forwarded-for", HeaderValue::from_static("203.0.113.9"));

        assert_eq!(login_source(Some(peer), &headers, &[]), "192.0.2.1");
        assert_eq!(
            login_source(Some(peer), &headers, &[peer.ip()]),
            client.to_string()
        );
    }

    #[test]
    fn proxy_that_strips_forwarded_headers_uses_the_socket_peer() {
        let peer: SocketAddr = "192.0.2.1:8090".parse().unwrap();
        let headers = HeaderMap::new();

        assert_eq!(
            login_source(Some(peer), &headers, &[peer.ip()]),
            "192.0.2.1"
        );
    }

    #[test]
    fn sanitized_forwarded_for_is_canonical_even_if_real_ip_is_present() {
        let peer: SocketAddr = "192.0.2.1:8090".parse().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("x-real-ip", HeaderValue::from_static("203.0.113.250"));
        headers.insert("x-forwarded-for", HeaderValue::from_static("198.51.100.7"));

        assert_eq!(
            login_source(Some(peer), &headers, &[peer.ip()]),
            "198.51.100.7"
        );
    }

    #[test]
    fn multi_hop_forwarded_for_skips_trusted_proxies_from_the_right() {
        let peer: SocketAddr = "192.0.2.1:8090".parse().unwrap();
        let trusted_upstream: IpAddr = "192.0.2.2".parse().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.7, 192.0.2.2"),
        );

        assert_eq!(
            login_source(Some(peer), &headers, &[peer.ip(), trusted_upstream]),
            "198.51.100.7"
        );
    }

    #[test]
    fn forwarded_for_uses_the_hop_appended_by_the_trusted_proxy() {
        let peer: SocketAddr = "192.0.2.1:8090".parse().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("203.0.113.9, 198.51.100.7, 198.51.100.8"),
        );

        assert_eq!(
            login_source(Some(peer), &headers, &[peer.ip()]),
            "198.51.100.8"
        );
        assert_eq!(login_source(Some(peer), &headers, &[]), "192.0.2.1");
    }

    #[test]
    fn forwarded_for_accepts_bracketed_and_unknown_values() {
        let peer: SocketAddr = "192.0.2.1:8090".parse().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", HeaderValue::from_static("[2001:db8::7]"));
        assert_eq!(
            login_source(Some(peer), &headers, &[peer.ip()]),
            "2001:db8::7"
        );

        let mut unknown = HeaderMap::new();
        unknown.insert("x-forwarded-for", HeaderValue::from_static("unknown"));
        assert_eq!(
            login_source(Some(peer), &unknown, &[peer.ip()]),
            "192.0.2.1"
        );
    }
}

pub(crate) async fn me(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Some(token) = request_token(&headers) else {
        return private_no_store(StatusCode::UNAUTHORIZED.into_response());
    };
    let user = match state.session_user(hash_session_token(&token)).await {
        Ok(Some(user)) => user,
        Err(StateError::Capacity) => return private_no_store(service_unavailable()),
        Ok(None) | Err(_) => return private_no_store(StatusCode::UNAUTHORIZED.into_response()),
    };
    let avatar_version = user_avatar_version(&state, &user.user_id).await;
    let response = Json(UserResponse {
        user_id: user.user_id,
        username: user.username,
        display_name: user.display_name,
        is_admin: user.is_admin,
        can_transcribe: user.can_transcribe,
        can_use_ai: user.can_use_ai,
        must_change_credentials: user.must_change_credentials,
        avatar_version,
    })
    .into_response();
    private_no_store(response)
}

pub(crate) async fn logout(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
) -> Response {
    let peer_addr = peer.map(|Extension(ConnectInfo(address))| address);
    if !same_origin_for_peer(peer_addr, &headers, trusted_proxy_ips()) {
        return csrf_failed();
    }
    // Any failure leaves the session valid, so it must never look like a sign-out.
    if let Some(token) = request_token(&headers) {
        match state.delete_session(hash_session_token(&token)).await {
            Ok(()) => {}
            Err(StateError::Capacity) => return no_store(service_unavailable()),
            Err(_) => return no_store(internal_error("logout unavailable")),
        }
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    let Some(cookie) = session_cookie(&state, "", true) else {
        return no_store(StatusCode::INTERNAL_SERVER_ERROR.into_response());
    };
    response.headers_mut().insert("set-cookie", cookie);
    no_store(response)
}

#[derive(Debug, Serialize)]
pub(crate) struct LocalUserResponse {
    user_id: String,
    username: String,
    display_name: Option<String>,
    is_admin: bool,
    created_at: i64,
    last_seen_at: Option<i64>,
    disabled: bool,
    can_transcribe: bool,
    can_use_ai: bool,
    allowed_course_ids: Option<Vec<String>>,
}

impl From<learnvault_core::LocalUserSummary> for LocalUserResponse {
    fn from(summary: learnvault_core::LocalUserSummary) -> Self {
        Self {
            user_id: summary.user_id,
            username: summary.username,
            display_name: summary.display_name,
            is_admin: summary.is_admin,
            created_at: summary.created_at,
            last_seen_at: summary.last_seen_at,
            disabled: summary.disabled,
            can_transcribe: summary.can_transcribe,
            can_use_ai: summary.can_use_ai,
            allowed_course_ids: summary.allowed_course_ids,
        }
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct UpdateProfileRequest {
    display_name: Option<String>,
}

#[derive(Debug, Serialize)]
struct SessionResponse {
    session_id: i64,
    created_at: Option<i64>,
    last_seen_at: Option<i64>,
    expires_at: i64,
    user_agent: Option<String>,
    is_current: bool,
}

impl From<learnvault_core::SessionSummary> for SessionResponse {
    fn from(session: learnvault_core::SessionSummary) -> Self {
        Self {
            session_id: session.session_id,
            created_at: session.created_at,
            last_seen_at: session.last_seen_at,
            expires_at: session.expires_at,
            user_agent: session.user_agent,
            is_current: session.is_current,
        }
    }
}

#[derive(Debug, Serialize)]
struct SessionsResponse {
    items: Vec<SessionResponse>,
}

#[derive(Debug, Serialize)]
struct RevokeSessionResponse {
    revoked: bool,
}

fn deserialize_double_option<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    serde::Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize)]
pub(crate) struct UpdateUserAdminRequest {
    #[serde(default, deserialize_with = "deserialize_double_option")]
    display_name: Option<Option<String>>,
    disabled: Option<bool>,
    can_transcribe: Option<bool>,
    can_use_ai: Option<bool>,
}

#[derive(Debug, Serialize)]
pub(crate) struct AdminUsersResponse {
    items: Vec<LocalUserResponse>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct CreateUserRequest {
    username: String,
    password: String,
    #[serde(default)]
    allowed_course_ids: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct UpdateUserCoursesRequest {
    allowed_course_ids: Option<Vec<String>>,
}

#[derive(Debug, Serialize)]
pub(crate) struct UpdateUserCoursesResponse {
    user_id: String,
    allowed_course_ids: Option<Vec<String>>,
}

#[derive(Debug, Serialize)]
pub(crate) struct DeleteUserResponse {
    deleted: bool,
}

fn generate_user_id() -> Result<String, AuthError> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| AuthError::TokenGeneration)?;
    Ok(format!("usr-{}", hex_encode(&bytes)))
}

async fn require_admin_session(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<learnvault_core::AuthSession, Box<Response>> {
    let user = match authenticated_user(state, headers).await {
        Ok(Some(user)) => user,
        Err(StateError::Capacity) => {
            return Err(Box::new(private_no_store(service_unavailable())));
        }
        Ok(None) | Err(_) => {
            return Err(Box::new(private_no_store(
                StatusCode::UNAUTHORIZED.into_response(),
            )));
        }
    };
    if !user.is_admin {
        return Err(Box::new(private_no_store(
            StatusCode::FORBIDDEN.into_response(),
        )));
    }
    if user.must_change_credentials {
        return Err(Box::new(credentials_required()));
    }
    Ok(user)
}

async fn require_admin(state: &AppState, headers: &HeaderMap) -> Option<Response> {
    require_admin_session(state, headers)
        .await
        .err()
        .map(|response| *response)
}

pub(crate) async fn list_users(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Some(response) = require_admin(&state, &headers).await {
        return response;
    }
    if !state.has_blocking_capacity() {
        return private_no_store(service_unavailable());
    }
    let database = state.database.clone().lock_owned().await;
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return private_no_store(service_unavailable());
    };
    match tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        learnvault_core::list_users(&database)
    })
    .await
    {
        Ok(Ok(items)) => private_no_store(
            Json(AdminUsersResponse {
                items: items.into_iter().map(Into::into).collect(),
            })
            .into_response(),
        ),
        Ok(Err(_)) | Err(_) => internal_error("users_unavailable"),
    }
}

pub(crate) async fn create_user(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(request): Json<CreateUserRequest>,
) -> Response {
    let peer_addr = peer.map(|Extension(ConnectInfo(address))| address);
    if !same_origin_for_peer(peer_addr, &headers, trusted_proxy_ips()) {
        return csrf_failed();
    }
    if let Some(response) = require_admin(&state, &headers).await {
        return response;
    }
    if validate_username(&request.username).is_err()
        || validate_password(&request.password).is_err()
    {
        return private_no_store(
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorResponse {
                    error: "invalid_credentials_format",
                }),
            )
                .into_response(),
        );
    }
    if !state.has_blocking_capacity() {
        return private_no_store(service_unavailable());
    }
    let Ok(user_id) = generate_user_id() else {
        return internal_error("user_create_failed");
    };
    let password = request.password;
    let Some(permit) = state.try_acquire_password_hash() else {
        return private_no_store(service_unavailable());
    };
    let Ok(password_hash) = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        hash_password(&password)
    })
    .await
    .unwrap_or(Err(AuthError::PasswordHashing)) else {
        return internal_error("user_create_failed");
    };

    let mut database = state.database.clone().lock_owned().await;
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return private_no_store(service_unavailable());
    };
    let username = request.username;
    let allowed_course_ids = request.allowed_course_ids;
    let created_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    match tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        learnvault_core::create_user(
            &mut database,
            &user_id,
            &username,
            &password_hash,
            created_at,
            allowed_course_ids.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(created)) => private_no_store(
            (StatusCode::CREATED, Json(LocalUserResponse::from(created))).into_response(),
        ),
        Ok(Err(learnvault_core::Error::UsernameTaken)) => private_no_store(
            (
                StatusCode::CONFLICT,
                Json(ErrorResponse {
                    error: "username_taken",
                }),
            )
                .into_response(),
        ),
        Ok(Err(_)) | Err(_) => internal_error("user_create_failed"),
    }
}

pub(crate) async fn set_user_courses(
    State(state): State<AppState>,
    AxumPath(user_id): AxumPath<String>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(request): Json<UpdateUserCoursesRequest>,
) -> Response {
    let peer_addr = peer.map(|Extension(ConnectInfo(address))| address);
    if !same_origin_for_peer(peer_addr, &headers, trusted_proxy_ips()) {
        return csrf_failed();
    }
    if let Some(response) = require_admin(&state, &headers).await {
        return response;
    }
    if !state.has_blocking_capacity() {
        return private_no_store(service_unavailable());
    }
    let mut database = state.database.clone().lock_owned().await;
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return private_no_store(service_unavailable());
    };
    let target_user_id = user_id.clone();
    let allowed_course_ids = request.allowed_course_ids;
    match tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        learnvault_core::set_user_course_access(
            &mut database,
            &target_user_id,
            allowed_course_ids.as_deref(),
        )
    })
    .await
    {
        Ok(Ok(allowed)) => private_no_store(
            Json(UpdateUserCoursesResponse {
                user_id,
                allowed_course_ids: allowed,
            })
            .into_response(),
        ),
        Ok(Err(learnvault_core::Error::UserNotFound)) => {
            private_no_store(StatusCode::NOT_FOUND.into_response())
        }
        Ok(Err(learnvault_core::Error::CannotModifyAdminUser)) => {
            private_no_store(StatusCode::FORBIDDEN.into_response())
        }
        Ok(Err(_)) | Err(_) => internal_error("user_courses_update_failed"),
    }
}

pub(crate) async fn delete_user(
    State(state): State<AppState>,
    AxumPath(user_id): AxumPath<String>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
) -> Response {
    let peer_addr = peer.map(|Extension(ConnectInfo(address))| address);
    if !same_origin_for_peer(peer_addr, &headers, trusted_proxy_ips()) {
        return csrf_failed();
    }
    if let Some(response) = require_admin(&state, &headers).await {
        return response;
    }
    if !state.has_blocking_capacity() {
        return private_no_store(service_unavailable());
    }
    let mut database = state.database.clone().lock_owned().await;
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return private_no_store(service_unavailable());
    };
    match tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        learnvault_core::delete_user(&mut database, &user_id)
    })
    .await
    {
        Ok(Ok(deleted)) => private_no_store(Json(DeleteUserResponse { deleted }).into_response()),
        Ok(Err(learnvault_core::Error::CannotModifyAdminUser)) => {
            private_no_store(StatusCode::FORBIDDEN.into_response())
        }
        Ok(Err(_)) | Err(_) => internal_error("user_delete_failed"),
    }
}

pub(crate) async fn update_profile(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(request): Json<UpdateProfileRequest>,
) -> Response {
    let peer_addr = peer.map(|Extension(ConnectInfo(address))| address);
    if !same_origin_for_peer(peer_addr, &headers, trusted_proxy_ips()) {
        return csrf_failed();
    }
    let user = match authenticated_user(&state, &headers).await {
        Ok(Some(user)) => user,
        Err(StateError::Capacity) => return private_no_store(service_unavailable()),
        Ok(None) | Err(_) => return private_no_store(StatusCode::UNAUTHORIZED.into_response()),
    };
    if user.must_change_credentials {
        return credentials_required();
    }
    if !state.has_blocking_capacity() {
        return private_no_store(service_unavailable());
    }
    let database = state.database.clone().lock_owned().await;
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return private_no_store(service_unavailable());
    };
    let user_id = user.user_id.clone();
    let display_name = request.display_name;
    match tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        learnvault_core::update_user_display_name(&database, &user_id, display_name.as_deref())
    })
    .await
    {
        Ok(Ok(saved_name)) => {
            let avatar_version = user_avatar_version(&state, &user.user_id).await;
            private_no_store(
                Json(UserResponse {
                    user_id: user.user_id,
                    username: user.username,
                    display_name: saved_name,
                    is_admin: user.is_admin,
                    can_transcribe: user.can_transcribe,
                    can_use_ai: user.can_use_ai,
                    must_change_credentials: user.must_change_credentials,
                    avatar_version,
                })
                .into_response(),
            )
        }
        Ok(Err(learnvault_core::Error::InvalidDisplayName)) => private_no_store(
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorResponse {
                    error: "invalid_display_name",
                }),
            )
                .into_response(),
        ),
        Ok(Err(learnvault_core::Error::UserNotFound)) => {
            private_no_store(StatusCode::UNAUTHORIZED.into_response())
        }
        Ok(Err(_)) | Err(_) => internal_error("profile_update_failed"),
    }
}

pub(crate) async fn list_sessions(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Some(token) = request_token(&headers) else {
        return private_no_store(StatusCode::UNAUTHORIZED.into_response());
    };
    let current_token_hash = hash_session_token(&token);
    let user = match state.session_user(current_token_hash.clone()).await {
        Ok(Some(user)) => user,
        Err(StateError::Capacity) => return private_no_store(service_unavailable()),
        Ok(None) | Err(_) => return private_no_store(StatusCode::UNAUTHORIZED.into_response()),
    };
    if user.must_change_credentials {
        return credentials_required();
    }
    if !state.has_blocking_capacity() {
        return private_no_store(service_unavailable());
    }
    let database = state.database.clone().lock_owned().await;
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return private_no_store(service_unavailable());
    };
    let user_id = user.user_id;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    match tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        learnvault_core::list_user_sessions(&database, &user_id, &current_token_hash, now)
    })
    .await
    {
        Ok(Ok(items)) => private_no_store(
            Json(SessionsResponse {
                items: items.into_iter().map(Into::into).collect(),
            })
            .into_response(),
        ),
        Ok(Err(_)) | Err(_) => internal_error("sessions_unavailable"),
    }
}

pub(crate) async fn revoke_session(
    State(state): State<AppState>,
    AxumPath(session_id): AxumPath<i64>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
) -> Response {
    let peer_addr = peer.map(|Extension(ConnectInfo(address))| address);
    if !same_origin_for_peer(peer_addr, &headers, trusted_proxy_ips()) {
        return csrf_failed();
    }
    let user = match authenticated_user(&state, &headers).await {
        Ok(Some(user)) => user,
        Err(StateError::Capacity) => return private_no_store(service_unavailable()),
        Ok(None) | Err(_) => return private_no_store(StatusCode::UNAUTHORIZED.into_response()),
    };
    if user.must_change_credentials {
        return credentials_required();
    }
    if !state.has_blocking_capacity() {
        return private_no_store(service_unavailable());
    }
    let database = state.database.clone().lock_owned().await;
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return private_no_store(service_unavailable());
    };
    let user_id = user.user_id;
    match tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        learnvault_core::revoke_user_session(&database, &user_id, session_id)
    })
    .await
    {
        Ok(Ok(true)) => {
            private_no_store(Json(RevokeSessionResponse { revoked: true }).into_response())
        }
        Ok(Ok(false)) => private_no_store(StatusCode::NOT_FOUND.into_response()),
        Ok(Err(_)) | Err(_) => internal_error("session_revoke_failed"),
    }
}

pub(crate) async fn update_user(
    State(state): State<AppState>,
    AxumPath(target_user_id): AxumPath<String>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    Json(request): Json<UpdateUserAdminRequest>,
) -> Response {
    let peer_addr = peer.map(|Extension(ConnectInfo(address))| address);
    if !same_origin_for_peer(peer_addr, &headers, trusted_proxy_ips()) {
        return csrf_failed();
    }
    let admin = match require_admin_session(&state, &headers).await {
        Ok(admin) => admin,
        Err(response) => return *response,
    };
    if !state.has_blocking_capacity() {
        return private_no_store(service_unavailable());
    }
    let mut database = state.database.clone().lock_owned().await;
    let Some(blocking_task) = state.try_acquire_blocking_task() else {
        return private_no_store(service_unavailable());
    };
    let acting_admin_id = admin.user_id;
    let display_name = request.display_name;
    let disabled = request.disabled;
    let can_transcribe = request.can_transcribe;
    let can_use_ai = request.can_use_ai;
    match tokio::task::spawn_blocking(move || {
        let _blocking_task = blocking_task;
        let name_ref = display_name.as_ref().map(|opt| opt.as_deref());
        learnvault_core::update_user_admin(
            &mut database,
            &acting_admin_id,
            &target_user_id,
            name_ref,
            disabled,
            can_transcribe,
            can_use_ai,
        )
    })
    .await
    {
        Ok(Ok(updated)) => private_no_store(Json(LocalUserResponse::from(updated)).into_response()),
        Ok(Err(learnvault_core::Error::UserNotFound)) => {
            private_no_store(StatusCode::NOT_FOUND.into_response())
        }
        Ok(Err(learnvault_core::Error::CannotDisableSelf)) => private_no_store(
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorResponse {
                    error: "cannot_disable_self",
                }),
            )
                .into_response(),
        ),
        Ok(Err(learnvault_core::Error::CannotModifyAdminUser)) => {
            private_no_store(StatusCode::FORBIDDEN.into_response())
        }
        Ok(Err(learnvault_core::Error::InvalidDisplayName)) => private_no_store(
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(ErrorResponse {
                    error: "invalid_display_name",
                }),
            )
                .into_response(),
        ),
        Ok(Err(_)) | Err(_) => internal_error("user_update_failed"),
    }
}

fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    response
}

fn private_no_store(mut response: Response) -> Response {
    response.headers_mut().insert(
        "cache-control",
        HeaderValue::from_static("private, no-store"),
    );
    response
}

pub(crate) fn request_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get("cookie")?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|part| {
            let (name, value) = part.trim().split_once('=')?;
            (name == COOKIE_NAME && !value.is_empty()).then(|| value.to_owned())
        })
}

fn session_cookie(state: &AppState, token: &str, clear: bool) -> Option<HeaderValue> {
    let mut value = format!(
        "{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={}",
        if clear { 0 } else { 43_200 }
    );
    if state.config.cookie_secure {
        value.push_str("; Secure");
    }
    // The token is hexadecimal by construction, so the conversion is infallible in
    // practice; even so, never `panic` on a response path.
    HeaderValue::from_str(&value).ok()
}

fn forwarded_host(headers: &HeaderMap) -> Option<&str> {
    let raw = headers
        .get("x-forwarded-host")
        .and_then(|value| value.to_str().ok())?;
    let host = raw.split(',').next()?.trim();
    if host.is_empty()
        || host.chars().any(|ch| {
            ch.is_control() || ch.is_whitespace() || matches!(ch, '/' | '\\' | '@' | '?' | '#')
        })
    {
        return None;
    }
    Some(host)
}

/// Checks that `Origin` (or `Referer`) matches `Host`, or `X-Forwarded-Host`
/// when `strip_untrusted_forwarded_host` has already verified the proxy peer.
///
/// Handlers that extract `ConnectInfo<SocketAddr>` should prefer
/// [`same_origin_for_peer`] directly.
pub(crate) fn same_origin(headers: &HeaderMap) -> bool {
    same_origin_inner(headers, true)
}

pub(crate) fn same_origin_for_peer(
    peer: Option<SocketAddr>,
    headers: &HeaderMap,
    trusted_proxies: &[IpAddr],
) -> bool {
    same_origin_inner(headers, is_trusted_proxy(peer, trusted_proxies))
}

fn same_origin_inner(headers: &HeaderMap, trust_forwarded_host: bool) -> bool {
    let host = headers
        .get("host")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("localhost");
    let candidate = headers
        .get("origin")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
        .or_else(|| {
            let referer = headers
                .get("referer")
                .and_then(|value| value.to_str().ok())?;
            let (scheme, remainder) = if let Some(value) = referer.strip_prefix("http://") {
                ("http://", value)
            } else {
                ("https://", referer.strip_prefix("https://")?)
            };
            Some(format!("{scheme}{}", remainder.split('/').next()?))
        });
    let Some(candidate) = candidate else {
        return false;
    };
    if candidate == format!("http://{host}") || candidate == format!("https://{host}") {
        return true;
    }
    trust_forwarded_host
        && forwarded_host(headers).is_some_and(|fwd| {
            candidate == format!("http://{fwd}") || candidate == format!("https://{fwd}")
        })
}

fn csrf_failed() -> Response {
    no_store(
        (
            StatusCode::FORBIDDEN,
            Json(ErrorResponse {
                error: "csrf_failed",
            }),
        )
            .into_response(),
    )
}

#[cfg(test)]
mod tests {
    use argon2::{Argon2, PasswordHash, password_hash::PasswordVerifier};

    use super::{
        generate_session_token, hash_password, hash_session_token, validate_current_password,
        validate_password, validate_username, verify_password,
    };

    #[test]
    fn password_hash_uses_the_legacy_compatible_argon2id_parameters() {
        let encoded = hash_password("uma senha local muito segura").unwrap();
        let parsed = PasswordHash::new(&encoded).unwrap();

        assert_eq!(parsed.algorithm.as_str(), "argon2id");
        assert_eq!(parsed.params.get_decimal("m").unwrap(), 65_536);
        assert_eq!(parsed.params.get_decimal("t").unwrap(), 2);
        assert_eq!(parsed.params.get_decimal("p").unwrap(), 1);
        // `Salt` now stores the decoded bytes; 16 bytes is the recommended salt
        // size and the same one produced by argon2 0.5.
        assert_eq!(parsed.salt.unwrap().as_ref().len(), 16);
        assert_eq!(parsed.hash.unwrap().as_bytes().len(), 32);
        assert!(
            Argon2::default()
                .verify_password("uma senha local muito segura".as_bytes(), &parsed)
                .is_ok()
        );
    }

    #[test]
    fn password_verification_is_boolean_and_does_not_leak_hash_details() {
        let encoded = hash_password("uma senha local muito segura").unwrap();

        assert!(verify_password("uma senha local muito segura", &encoded).unwrap());
        assert!(!verify_password("senha errada", &encoded).unwrap());
        assert!(!verify_password("qualquer senha", "formato inválido").unwrap());
    }

    #[test]
    fn credentials_have_explicit_bounds() {
        assert!(validate_username("ab").is_ok());
        assert!(validate_username(&"a".repeat(64)).is_ok());
        assert!(validate_username("a").is_err());
        assert!(validate_username(&"a".repeat(65)).is_err());
        assert!(validate_password(&"a".repeat(12)).is_ok());
        assert!(validate_password(&"a".repeat(1024)).is_ok());
        assert!(validate_password(&"a".repeat(11)).is_err());
        assert!(validate_password(&"a".repeat(1025)).is_err());
    }

    #[test]
    fn current_password_matches_the_go_service_bounds() {
        assert!(validate_current_password("a").is_ok());
        assert!(validate_current_password(&"a".repeat(1024)).is_ok());
        assert!(validate_current_password("").is_err());
        assert!(validate_current_password(&"a".repeat(1025)).is_err());
    }

    #[test]
    fn session_tokens_are_random_and_only_their_hash_is_persisted() {
        let first = generate_session_token().unwrap();
        let second = generate_session_token().unwrap();

        assert_ne!(first, second);
        assert_eq!(first.len(), 64);
        assert_eq!(second.len(), 64);
        assert_ne!(first, hash_session_token(&first));
        assert_eq!(hash_session_token(&first), hash_session_token(&first));
    }

    #[test]
    fn same_origin_honors_valid_x_forwarded_host_only_from_trusted_proxy_and_rejects_malformed() {
        use axum::http::{HeaderMap, HeaderValue};
        use std::net::{IpAddr, SocketAddr};

        let trusted_peer: SocketAddr = "192.0.2.10:44321".parse().unwrap();
        let untrusted_peer: SocketAddr = "198.51.100.77:51234".parse().unwrap();
        let trusted_proxies: [IpAddr; 1] = [trusted_peer.ip()];

        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("learnvault:8090"));
        headers.insert(
            "x-forwarded-host",
            HeaderValue::from_static("vault.example.com"),
        );
        headers.insert(
            "origin",
            HeaderValue::from_static("https://vault.example.com"),
        );
        // Trusted proxy peer is honored.
        assert!(super::same_origin_for_peer(
            Some(trusted_peer),
            &headers,
            &trusted_proxies,
        ));
        // Untrusted peer, empty allowlist, or missing peer must ignore X-Forwarded-Host.
        assert!(!super::same_origin_for_peer(
            Some(untrusted_peer),
            &headers,
            &trusted_proxies,
        ));
        assert!(!super::same_origin_for_peer(
            Some(trusted_peer),
            &headers,
            &[],
        ));
        assert!(!super::same_origin_for_peer(
            None,
            &headers,
            &trusted_proxies,
        ));

        // Direct Host match still succeeds even from an untrusted peer with a spoofed X-Forwarded-Host.
        let mut direct_host = headers.clone();
        direct_host.insert("origin", HeaderValue::from_static("http://learnvault:8090"));
        assert!(super::same_origin_for_peer(
            Some(untrusted_peer),
            &direct_host,
            &[],
        ));

        // Malformed X-Forwarded-Host is still rejected even from a trusted proxy.
        let mut bad = HeaderMap::new();
        bad.insert("host", HeaderValue::from_static("learnvault:8090"));
        bad.insert(
            "x-forwarded-host",
            HeaderValue::from_static("evil.com@good.com"),
        );
        bad.insert(
            "origin",
            HeaderValue::from_static("https://evil.com@good.com"),
        );
        assert!(!super::same_origin_for_peer(
            Some(trusted_peer),
            &bad,
            &trusted_proxies,
        ));
    }

    #[tokio::test]
    async fn a_failing_database_is_neither_a_sign_out_nor_a_wrong_password() {
        use crate::{AppState, Config, build_router};
        use axum::{
            body::Body,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;

        const PASSWORD: &str = "uma senha local muito segura";
        let temp = tempfile::tempdir().unwrap();
        let database = temp.path().join("learnvault.sqlite");
        let mut config = Config::from_args([
            "learnvault-server",
            "--database",
            database.to_str().unwrap(),
        ])
        .unwrap();
        config.admin_username = Some("admin".to_owned());
        config.admin_password = Some(PASSWORD.to_owned());
        let state = AppState::initialize(config).await.unwrap();
        let app = build_router(state.clone());
        let login = async |password: &str| {
            let request = Request::post("/api/login")
                .header("content-type", "application/json")
                .header("origin", "http://localhost")
                .body(Body::from(
                    serde_json::json!({ "username": "admin", "password": password }).to_string(),
                ))
                .unwrap();
            app.clone().oneshot(request).await.unwrap()
        };
        let get = async |path: &str, cookie: &str| {
            let request = Request::get(path).header("cookie", cookie);
            app.clone()
                .oneshot(request.body(Body::empty()).unwrap())
                .await
                .unwrap()
                .status()
        };
        let run = async |sql: &str| {
            let database = state.database.lock().await;
            database.connection().execute_batch(sql).unwrap();
        };
        let cookie = login(PASSWORD).await.headers()["set-cookie"].clone();
        let cookie = cookie.to_str().unwrap();

        run("ALTER TABLE user RENAME TO user_away").await;
        assert_eq!(
            get("/api/me", cookie).await,
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            get("/api/study/notes", cookie).await,
            StatusCode::SERVICE_UNAVAILABLE
        );
        // More than the five attempts of a window: none of them counts.
        for _ in 0..7 {
            assert_eq!(
                login(PASSWORD).await.status(),
                StatusCode::SERVICE_UNAVAILABLE
            );
        }
        run("ALTER TABLE user_away RENAME TO user").await;
        assert_eq!(get("/api/me", cookie).await, StatusCode::OK);

        let hashes: Vec<_> = std::iter::from_fn(|| state.try_acquire_password_hash()).collect();
        for _ in 0..7 {
            assert_eq!(
                login("a wrong guess").await.status(),
                StatusCode::SERVICE_UNAVAILABLE
            );
        }
        drop(hashes);
        // The guesses the server does check are limited as before.
        for _ in 0..5 {
            assert_eq!(
                login("a wrong guess").await.status(),
                StatusCode::UNAUTHORIZED
            );
        }
        assert_eq!(
            login(PASSWORD).await.status(),
            StatusCode::TOO_MANY_REQUESTS
        );
    }

    #[test]
    fn user_response_omits_unknown_avatar_version_and_keeps_null() {
        let base = |avatar_version| super::UserResponse {
            user_id: "u1".to_owned(),
            username: "ana".to_owned(),
            display_name: None,
            is_admin: false,
            can_transcribe: false,
            can_use_ai: false,
            must_change_credentials: false,
            avatar_version,
        };
        let omitted = serde_json::to_value(base(None)).unwrap();
        assert!(omitted.get("avatar_version").is_none());

        let missing = serde_json::to_value(base(Some(None))).unwrap();
        assert_eq!(
            missing.get("avatar_version"),
            Some(&serde_json::Value::Null)
        );

        let present = serde_json::to_value(base(Some(Some(42)))).unwrap();
        assert_eq!(present.get("avatar_version"), Some(&serde_json::json!(42)));
    }
}
