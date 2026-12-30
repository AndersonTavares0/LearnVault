//! Typed persistence of users and sessions for authentication adapters.
//!
//! This module knows nothing of hashing, cookies, HTTP or authentication policies. The server
//! supplies the password hash, the token hash and the instants already computed; the core only
//! reads and writes the records in the existing tables of the V1 schema.

use rusqlite::{OptionalExtension, TransactionBehavior};

use crate::{Database, Error, Result};

pub(crate) const NO_COURSE_ACCESS_SENTINEL: &str = "__none__";

/// Maximum Unicode scalar characters permitted in a user's display name.
pub const MAX_DISPLAY_NAME_CHARS: usize = 80;

/// Summary of a local user for administration and course permissions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalUserSummary {
    /// Stable identifier of the user.
    pub user_id: String,
    /// Persisted user name.
    pub username: String,
    /// Optional friendly display name shown instead of `username`.
    pub display_name: Option<String>,
    /// Tells whether the user is an administrator.
    pub is_admin: bool,
    /// Unix seconds of the account's creation.
    pub created_at: i64,
    /// Unix seconds of the account's most recent activity, if recorded.
    pub last_seen_at: Option<i64>,
    /// Tells whether the account has been disabled by an administrator.
    pub disabled: bool,
    /// Whether the account may transcribe media; administrators always can.
    pub can_transcribe: bool,
    /// Whether the account may use AI features; administrators always can.
    pub can_use_ai: bool,
    /// `None` when the user has unrestricted access to every course;
    /// `Some(ids)` when access is restricted to only the listed `course_id`s.
    pub allowed_course_ids: Option<Vec<String>>,
}

/// Persisted user needed for authentication.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthUser {
    /// Stable identifier of the user.
    pub user_id: String,
    /// User name normalized by the schema (`COLLATE NOCASE`).
    pub username: String,
    /// Optional friendly display name shown in greetings and profiles.
    pub display_name: Option<String>,
    /// PHC hash of the password, without the plain-text password.
    pub password_hash: String,
    /// Tells whether the user may perform administrative actions.
    pub is_admin: bool,
    /// Effective transcription permission; administrators always have it.
    pub can_transcribe: bool,
    /// Effective AI permission; administrators always have it.
    pub can_use_ai: bool,
    /// Tells whether the user must change the temporary credentials.
    pub must_change_credentials: bool,
}

/// Identity derived from a valid session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthSession {
    /// Identifier of the authenticated user.
    pub user_id: String,
    /// Name of the authenticated user.
    pub username: String,
    /// Optional friendly display name shown in greetings and profiles.
    pub display_name: Option<String>,
    /// PHC hash of the persisted password, used only to validate the initial change.
    pub password_hash: String,
    /// Tells whether the authenticated user is an administrator.
    pub is_admin: bool,
    /// Effective transcription permission for the authenticated account.
    pub can_transcribe: bool,
    /// Effective AI permission for the authenticated account.
    pub can_use_ai: bool,
    /// Tells whether the session is limited to changing the temporary credentials.
    pub must_change_credentials: bool,
    /// Expiry instant of the session in Unix seconds.
    pub expires_at: i64,
}

/// Active session metadata exposed to the account owner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionSummary {
    /// Opaque numeric session row identifier (`session.rowid`).
    pub session_id: i64,
    /// Unix seconds when the session was created.
    pub created_at: Option<i64>,
    /// Unix seconds when the session was last seen active.
    pub last_seen_at: Option<i64>,
    /// Unix seconds when the session expires.
    pub expires_at: i64,
    /// Sanitized `User-Agent` captured at login, if any.
    pub user_agent: Option<String>,
    /// Tells whether this entry corresponds to the caller's active session.
    pub is_current: bool,
}

/// Creates the first administrator, without replacing an existing administrator.
///
/// The check and the insert use the same immediate transaction so that two processes that
/// start the server at the same time do not create concurrent administrators.
pub fn bootstrap_admin(
    db: &mut Database,
    user_id: &str,
    username: &str,
    password_hash: &str,
    created_at: i64,
) -> Result<bool> {
    bootstrap_admin_with_change_required(db, user_id, username, password_hash, created_at, true)
}

/// Creates the initial administrator, allowing a temporary credential to be told apart from a configured one.
pub fn bootstrap_admin_with_change_required(
    db: &mut Database,
    user_id: &str,
    username: &str,
    password_hash: &str,
    created_at: i64,
    must_change_credentials: bool,
) -> Result<bool> {
    let tx = db
        .conn
        .transaction_with_behavior(TransactionBehavior::Immediate)?;
    let has_admin: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM user WHERE is_admin = 1)",
        [],
        |row| row.get(0),
    )?;

    if has_admin {
        tx.commit()?;
        return Ok(false);
    }

    tx.execute(
        "INSERT INTO user (user_id, username, password_hash, is_admin, created_at, must_change_credentials)
          VALUES (?1, ?2, ?3, 1, ?4, ?5)",
        rusqlite::params![user_id, username, password_hash, created_at, must_change_credentials as i64],
    )?;
    tx.commit()?;
    Ok(true)
}

/// Looks a user up by name, without telling the caller whether the user or the password is the one that is absent.
pub fn find_user_by_username(db: &Database, username: &str) -> Result<Option<AuthUser>> {
    Ok(db
        .connection()
        .query_row(
            "SELECT user_id, username, password_hash, is_admin, must_change_credentials, display_name, can_transcribe, can_use_ai
               FROM user
              WHERE username = ?1",
            [username],
            |row| {
                Ok(AuthUser {
                    user_id: row.get(0)?,
                    username: row.get(1)?,
                    password_hash: row.get(2)?,
                    is_admin: row.get::<_, i64>(3)? != 0,
                    must_change_credentials: row.get::<_, i64>(4)? != 0,
                    display_name: row.get(5)?,
                    can_transcribe: row.get::<_, i64>(6)? != 0 || row.get::<_, i64>(3)? != 0,
                    can_use_ai: row.get::<_, i64>(7)? != 0 || row.get::<_, i64>(3)? != 0,
                })
            },
        )
        .optional()?)
}

/// Tells whether the database already has at least one administrator.
pub fn has_admin(db: &Database) -> Result<bool> {
    Ok(db.connection().query_row(
        "SELECT EXISTS (SELECT 1 FROM user WHERE is_admin = 1)",
        [],
        |row| row.get(0),
    )?)
}

/// Stores the hash of a session token until the given expiry instant.
pub fn create_session(
    db: &mut Database,
    token_hash: &str,
    user_id: &str,
    expires_at: i64,
) -> Result<()> {
    db.connection().execute(
        "INSERT INTO session (token_hash, user_id, expires_at, created_at) VALUES (?1, ?2, ?3, strftime('%s', 'now'))",
        rusqlite::params![token_hash, user_id, expires_at],
    )?;
    Ok(())
}

/// Creates a session only while the password hash verified by the caller is current and the
/// account is not disabled. `now` and `user_agent` feed the "open sessions" list.
pub fn create_session_for_verified_password(
    db: &Database,
    token_hash: &str,
    user_id: &str,
    verified_password_hash: &str,
    expires_at: i64,
    now: i64,
    user_agent: Option<&str>,
) -> Result<bool> {
    let count = db.connection().execute(
        "INSERT INTO session (token_hash, user_id, expires_at, created_at, last_seen_at, user_agent)
         SELECT ?1, user_id, ?4, ?5, ?5, ?6 FROM user
          WHERE user_id = ?2 AND password_hash = ?3 AND disabled = 0",
        rusqlite::params![
            token_hash,
            user_id,
            verified_password_hash,
            expires_at,
            now,
            user_agent
        ],
    )?;
    if count == 1 {
        db.connection().execute(
            "UPDATE user SET last_seen_at = ?2 WHERE user_id = ?1",
            rusqlite::params![user_id, now],
        )?;
    }
    Ok(count == 1)
}

/// Returns the identity associated with a session that is still valid.
pub fn session_user(db: &Database, token_hash: &str, now: i64) -> Result<Option<AuthSession>> {
    Ok(db
        .connection()
        .query_row(
            "SELECT s.user_id, u.username, u.password_hash, u.is_admin, u.must_change_credentials, u.display_name, s.expires_at, u.can_transcribe, u.can_use_ai
               FROM session s
               JOIN user u ON u.user_id = s.user_id
              WHERE s.token_hash = ?1
                AND s.expires_at > ?2
                AND u.disabled = 0",
            rusqlite::params![token_hash, now],
            |row| {
                Ok(AuthSession {
                    user_id: row.get(0)?,
                    username: row.get(1)?,
                    password_hash: row.get(2)?,
                    is_admin: row.get::<_, i64>(3)? != 0,
                    must_change_credentials: row.get::<_, i64>(4)? != 0,
                    display_name: row.get(5)?,
                    expires_at: row.get(6)?,
                    can_transcribe: row.get::<_, i64>(7)? != 0 || row.get::<_, i64>(3)? != 0,
                    can_use_ai: row.get::<_, i64>(8)? != 0 || row.get::<_, i64>(3)? != 0,
                })
            },
        )
        .optional()?)
}

/// Minimum spacing between two `last_seen_at` writes for the same session.
pub const LAST_SEEN_INTERVAL_SECONDS: i64 = 60;

/// Records activity of an authenticated request on the session and its user, at most once per
/// [`LAST_SEEN_INTERVAL_SECONDS`] per session, so a busy client costs one write a minute.
/// Returns whether a write happened.
pub fn record_session_activity(db: &Database, token_hash: &str, now: i64) -> Result<bool> {
    let conn = db.connection();
    let touched = conn.execute(
        "UPDATE session SET last_seen_at = ?2
          WHERE token_hash = ?1 AND (last_seen_at IS NULL OR last_seen_at <= ?2 - ?3)",
        rusqlite::params![token_hash, now, LAST_SEEN_INTERVAL_SECONDS],
    )?;
    if touched == 0 {
        return Ok(false);
    }
    conn.execute(
        "UPDATE user SET last_seen_at = ?2
          WHERE user_id = (SELECT user_id FROM session WHERE token_hash = ?1)",
        rusqlite::params![token_hash, now],
    )?;
    Ok(true)
}

/// Renews the deadline of an existing session.
pub fn touch_session(db: &Database, token_hash: &str, expires_at: i64) -> Result<usize> {
    Ok(db.connection().execute(
        "UPDATE session SET expires_at = ?2 WHERE token_hash = ?1",
        rusqlite::params![token_hash, expires_at],
    )?)
}

/// Removes expired sessions, keeping the table limited to active logins.
pub fn prune_expired_sessions(db: &Database, now: i64) -> Result<usize> {
    Ok(db
        .connection()
        .execute("DELETE FROM session WHERE expires_at <= ?1", [now])?)
}

/// Updates credentials and replaces the session only if the verified session and
/// password hash are still current. Returns false if either changed or expired.
pub fn update_credentials_and_session(
    db: &mut Database,
    (current_token_hash, verified_password_hash): (&str, &str),
    username: &str,
    password_hash: &str,
    token_hash: &str,
    now: i64,
    expires_at: i64,
) -> Result<bool> {
    let tx = db
        .conn
        .transaction_with_behavior(TransactionBehavior::Immediate)?;
    let user_id: Option<String> = tx
        .query_row(
            "UPDATE user SET username = ?1, password_hash = ?2, must_change_credentials = 0
             WHERE password_hash = ?3 AND user_id = (
                 SELECT user_id FROM session WHERE token_hash = ?4 AND expires_at > ?5
             )
             RETURNING user_id",
            rusqlite::params![
                username,
                password_hash,
                verified_password_hash,
                current_token_hash,
                now
            ],
            |row| row.get(0),
        )
        .optional()?;
    let Some(user_id) = user_id else {
        return Ok(false);
    };
    tx.execute("DELETE FROM session WHERE user_id = ?1", [&user_id])?;
    tx.execute(
        "INSERT INTO session (token_hash, user_id, expires_at, created_at, last_seen_at)
         VALUES (?1, ?2, ?3, ?4, ?4)",
        rusqlite::params![token_hash, user_id, expires_at, now],
    )?;
    tx.commit()?;
    Ok(true)
}

/// Updates the credentials and invalidates the user's existing sessions.
pub fn update_credentials(
    db: &mut Database,
    user_id: &str,
    username: &str,
    password_hash: &str,
) -> Result<()> {
    let tx = db
        .conn
        .transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute("UPDATE user SET username = ?1, password_hash = ?2, must_change_credentials = 0 WHERE user_id = ?3", rusqlite::params![username, password_hash, user_id])?;
    tx.execute("DELETE FROM session WHERE user_id = ?1", [user_id])?;
    tx.commit()?;
    Ok(())
}

/// Invalidates a session by the persisted hash of its token.
pub fn delete_session(db: &mut Database, token_hash: &str) -> Result<()> {
    db.connection()
        .execute("DELETE FROM session WHERE token_hash = ?1", [token_hash])?;
    Ok(())
}

/// Lists the explicit course permissions for a user.
///
/// Returns `Ok(None)` when the user has unrestricted access to every course, or
/// `Ok(Some(ids))` when access is restricted to the listed courses.
pub fn list_user_course_access(db: &Database, user_id: &str) -> Result<Option<Vec<String>>> {
    let mut stmt = db.connection().prepare(
        "SELECT course_id FROM user_course_access WHERE user_id = ?1 ORDER BY course_id ASC",
    )?;
    let rows: Vec<String> = stmt
        .query_map([user_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.is_empty() {
        return Ok(None);
    }
    let filtered = rows
        .into_iter()
        .filter(|id| id != NO_COURSE_ACCESS_SENTINEL)
        .collect();
    Ok(Some(filtered))
}

/// Checks whether the user is allowed to access a specific course.
///
/// Administrators and users with no explicit restriction in `user_course_access` can access
/// any course; users with an active restriction only access the courses granted.
pub fn can_user_access_course(
    db: &Database,
    user_id: &str,
    is_admin: bool,
    course_id: &str,
) -> Result<bool> {
    if is_admin {
        return Ok(true);
    }
    match list_user_course_access(db, user_id)? {
        None => Ok(true),
        Some(allowed) => Ok(allowed.iter().any(|item| item == course_id)),
    }
}

struct UserRowRecord {
    user_id: String,
    username: String,
    display_name: Option<String>,
    is_admin: bool,
    created_at: i64,
    last_seen_at: Option<i64>,
    disabled: bool,
    can_transcribe: bool,
    can_use_ai: bool,
}

/// Lists all local users with their course-access permissions.
pub fn list_users(db: &Database) -> Result<Vec<LocalUserSummary>> {
    let mut stmt = db.connection().prepare(
        "SELECT user_id, username, display_name, is_admin, created_at, last_seen_at, disabled, can_transcribe, can_use_ai
           FROM user
          ORDER BY is_admin DESC, created_at ASC, username ASC",
    )?;
    let base = stmt
        .query_map([], |row| {
            Ok(UserRowRecord {
                user_id: row.get(0)?,
                username: row.get(1)?,
                display_name: row.get(2)?,
                is_admin: row.get::<_, i64>(3)? != 0,
                created_at: row.get(4)?,
                last_seen_at: row.get(5)?,
                disabled: row.get::<_, i64>(6)? != 0,
                can_transcribe: row.get::<_, i64>(7)? != 0,
                can_use_ai: row.get::<_, i64>(8)? != 0,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut users = Vec::with_capacity(base.len());
    for row in base {
        let allowed_course_ids = if row.is_admin {
            None
        } else {
            list_user_course_access(db, &row.user_id)?
        };
        users.push(LocalUserSummary {
            user_id: row.user_id,
            username: row.username,
            display_name: row.display_name,
            is_admin: row.is_admin,
            created_at: row.created_at,
            last_seen_at: row.last_seen_at,
            disabled: row.disabled,
            can_transcribe: row.is_admin || row.can_transcribe,
            can_use_ai: row.is_admin || row.can_use_ai,
            allowed_course_ids,
        });
    }
    Ok(users)
}

fn normalize_course_ids(ids: &[String]) -> Vec<String> {
    let mut normalized: Vec<String> = ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && s.len() <= 256 && *s != NO_COURSE_ACCESS_SENTINEL)
        .map(str::to_owned)
        .collect();
    normalized.sort();
    normalized.dedup();
    normalized
}

/// Creates a new local student account, optionally applying course-access restrictions.
pub fn create_user(
    db: &mut Database,
    user_id: &str,
    username: &str,
    password_hash: &str,
    created_at: i64,
    allowed_course_ids: Option<&[String]>,
) -> Result<LocalUserSummary> {
    let tx = db
        .conn
        .transaction_with_behavior(TransactionBehavior::Immediate)?;
    let exists: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM user WHERE username = ?1)",
        [username],
        |row| row.get(0),
    )?;
    if exists {
        return Err(Error::UsernameTaken);
    }

    tx.execute(
        "INSERT INTO user (user_id, username, password_hash, is_admin, created_at, must_change_credentials)
          VALUES (?1, ?2, ?3, 0, ?4, 0)",
        rusqlite::params![user_id, username, password_hash, created_at],
    )?;

    let final_allowed = if let Some(ids) = allowed_course_ids {
        let normalized = normalize_course_ids(ids);
        if normalized.is_empty() {
            tx.execute(
                "INSERT INTO user_course_access (user_id, course_id) VALUES (?1, ?2)",
                rusqlite::params![user_id, NO_COURSE_ACCESS_SENTINEL],
            )?;
        } else {
            for course_id in &normalized {
                tx.execute(
                    "INSERT INTO user_course_access (user_id, course_id) VALUES (?1, ?2)",
                    rusqlite::params![user_id, course_id],
                )?;
            }
        }
        Some(normalized)
    } else {
        None
    };

    tx.commit()?;
    Ok(LocalUserSummary {
        user_id: user_id.to_owned(),
        username: username.to_owned(),
        display_name: None,
        is_admin: false,
        created_at,
        last_seen_at: None,
        disabled: false,
        can_transcribe: false,
        can_use_ai: false,
        allowed_course_ids: final_allowed,
    })
}

/// Updates the course-access permissions of a student user.
///
/// Passing `None` grants unrestricted access to every course; passing `Some(ids)` restricts
/// access to only the given identifiers.
pub fn set_user_course_access(
    db: &mut Database,
    user_id: &str,
    allowed_course_ids: Option<&[String]>,
) -> Result<Option<Vec<String>>> {
    let tx = db
        .conn
        .transaction_with_behavior(TransactionBehavior::Immediate)?;
    let is_admin: Option<bool> = tx
        .query_row(
            "SELECT is_admin FROM user WHERE user_id = ?1",
            [user_id],
            |row| Ok(row.get::<_, i64>(0)? != 0),
        )
        .optional()?;
    let Some(is_admin) = is_admin else {
        return Err(Error::UserNotFound);
    };
    if is_admin {
        return Err(Error::CannotModifyAdminUser);
    }

    tx.execute(
        "DELETE FROM user_course_access WHERE user_id = ?1",
        [user_id],
    )?;

    let final_allowed = if let Some(ids) = allowed_course_ids {
        let normalized = normalize_course_ids(ids);
        if normalized.is_empty() {
            tx.execute(
                "INSERT INTO user_course_access (user_id, course_id) VALUES (?1, ?2)",
                rusqlite::params![user_id, NO_COURSE_ACCESS_SENTINEL],
            )?;
        } else {
            for course_id in &normalized {
                tx.execute(
                    "INSERT INTO user_course_access (user_id, course_id) VALUES (?1, ?2)",
                    rusqlite::params![user_id, course_id],
                )?;
            }
        }
        Some(normalized)
    } else {
        None
    };

    tx.commit()?;
    Ok(final_allowed)
}

/// Removes a local student account and invalidates its sessions and permissions.
///
/// Administrator accounts cannot be removed by this operation.
pub fn delete_user(db: &mut Database, user_id: &str) -> Result<bool> {
    let tx = db
        .conn
        .transaction_with_behavior(TransactionBehavior::Immediate)?;
    let is_admin: Option<bool> = tx
        .query_row(
            "SELECT is_admin FROM user WHERE user_id = ?1",
            [user_id],
            |row| Ok(row.get::<_, i64>(0)? != 0),
        )
        .optional()?;
    let Some(is_admin) = is_admin else {
        return Ok(false);
    };
    if is_admin {
        return Err(Error::CannotModifyAdminUser);
    }

    tx.execute("DELETE FROM session WHERE user_id = ?1", [user_id])?;
    tx.execute(
        "DELETE FROM user_course_access WHERE user_id = ?1",
        [user_id],
    )?;
    tx.execute("DELETE FROM user WHERE user_id = ?1", [user_id])?;
    tx.commit()?;
    Ok(true)
}

fn normalize_display_name(raw: Option<&str>) -> Result<Option<String>> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().any(char::is_control) || trimmed.chars().count() > MAX_DISPLAY_NAME_CHARS {
        return Err(Error::InvalidDisplayName);
    }
    Ok(Some(trimmed.to_owned()))
}

/// Updates the authenticated user's friendly display name (`None` or blank clears it).
pub fn update_user_display_name(
    db: &Database,
    user_id: &str,
    display_name: Option<&str>,
) -> Result<Option<String>> {
    let normalized = normalize_display_name(display_name)?;
    let updated = db.connection().execute(
        "UPDATE user SET display_name = ?2 WHERE user_id = ?1",
        rusqlite::params![user_id, normalized.as_deref()],
    )?;
    if updated == 0 {
        return Err(Error::UserNotFound);
    }
    Ok(normalized)
}

/// Administrative update of a user's display name and/or disabled state.
///
/// Disabling an administrator's own active account is forbidden (`Error::CannotDisableSelf`).
/// When disabling an account, all of its active sessions are removed immediately.
pub fn update_user_admin(
    db: &mut Database,
    acting_admin_id: &str,
    target_user_id: &str,
    display_name: Option<Option<&str>>,
    disabled: Option<bool>,
    can_transcribe: Option<bool>,
    can_use_ai: Option<bool>,
) -> Result<LocalUserSummary> {
    let tx = db
        .conn
        .transaction_with_behavior(TransactionBehavior::Immediate)?;
    let row: Option<UserRowRecord> = tx
        .query_row(
            "SELECT user_id, username, display_name, is_admin, created_at, last_seen_at, disabled, can_transcribe, can_use_ai
               FROM user
              WHERE user_id = ?1",
            [target_user_id],
            |row| {
                Ok(UserRowRecord {
                    user_id: row.get(0)?,
                    username: row.get(1)?,
                    display_name: row.get(2)?,
                    is_admin: row.get::<_, i64>(3)? != 0,
                    created_at: row.get(4)?,
                    last_seen_at: row.get(5)?,
                    disabled: row.get::<_, i64>(6)? != 0,
                    can_transcribe: row.get::<_, i64>(7)? != 0,
                    can_use_ai: row.get::<_, i64>(8)? != 0,
                })
            },
        )
        .optional()?;
    let Some(mut record) = row else {
        return Err(Error::UserNotFound);
    };

    if disabled == Some(true) && target_user_id == acting_admin_id {
        return Err(Error::CannotDisableSelf);
    }
    if record.is_admin && (can_transcribe.is_some() || can_use_ai.is_some()) {
        return Err(Error::CannotModifyAdminUser);
    }

    if let Some(name_opt) = display_name {
        let normalized = normalize_display_name(name_opt)?;
        tx.execute(
            "UPDATE user SET display_name = ?2 WHERE user_id = ?1",
            rusqlite::params![target_user_id, normalized.as_deref()],
        )?;
        record.display_name = normalized;
    }

    if let Some(flag) = disabled {
        tx.execute(
            "UPDATE user SET disabled = ?2 WHERE user_id = ?1",
            rusqlite::params![target_user_id, i64::from(flag)],
        )?;
        if flag {
            tx.execute("DELETE FROM session WHERE user_id = ?1", [target_user_id])?;
        }
        record.disabled = flag;
    }

    if let Some(flag) = can_transcribe {
        tx.execute(
            "UPDATE user SET can_transcribe = ?2 WHERE user_id = ?1",
            rusqlite::params![target_user_id, i64::from(flag)],
        )?;
        record.can_transcribe = flag;
    }
    if let Some(flag) = can_use_ai {
        tx.execute(
            "UPDATE user SET can_use_ai = ?2 WHERE user_id = ?1",
            rusqlite::params![target_user_id, i64::from(flag)],
        )?;
        record.can_use_ai = flag;
    }

    tx.commit()?;

    let allowed_course_ids = if record.is_admin {
        None
    } else {
        list_user_course_access(db, target_user_id)?
    };
    Ok(LocalUserSummary {
        user_id: record.user_id,
        username: record.username,
        display_name: record.display_name,
        is_admin: record.is_admin,
        created_at: record.created_at,
        last_seen_at: record.last_seen_at,
        disabled: record.disabled,
        can_transcribe: record.is_admin || record.can_transcribe,
        can_use_ai: record.is_admin || record.can_use_ai,
        allowed_course_ids,
    })
}

/// Lists non-expired sessions for the given user, marking the caller's session via `is_current`.
pub fn list_user_sessions(
    db: &Database,
    user_id: &str,
    current_token_hash: &str,
    now: i64,
) -> Result<Vec<SessionSummary>> {
    let mut stmt = db.connection().prepare(
        "SELECT rowid, created_at, last_seen_at, expires_at, user_agent, token_hash = ?2
           FROM session
          WHERE user_id = ?1 AND expires_at > ?3
          ORDER BY COALESCE(last_seen_at, created_at, expires_at) DESC, rowid DESC",
    )?;
    let rows = stmt
        .query_map(rusqlite::params![user_id, current_token_hash, now], |row| {
            Ok(SessionSummary {
                session_id: row.get(0)?,
                created_at: row.get(1)?,
                last_seen_at: row.get(2)?,
                expires_at: row.get(3)?,
                user_agent: row.get(4)?,
                is_current: row.get::<_, i64>(5)? != 0,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Revokes a single session owned by `user_id` identified by its `session.rowid`.
pub fn revoke_user_session(db: &Database, user_id: &str, session_id: i64) -> Result<bool> {
    let deleted = db.connection().execute(
        "DELETE FROM session WHERE rowid = ?1 AND user_id = ?2",
        rusqlite::params![session_id, user_id],
    )?;
    Ok(deleted > 0)
}
