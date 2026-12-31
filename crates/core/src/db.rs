//! Opening the database and guaranteeing the schema.

use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use rusqlite::config::DbConfig;
use rusqlite::{Connection, OptionalExtension, params, types::ValueRef};
use sha2::{Digest, Sha256};

use crate::error::{Error, Result};
use crate::migrations::{SCHEMA_VERSION, migrate_to_latest, schema_version};

/// SQLite connection with the domain schema applied.
///
/// The structure guarantees three invariants on every connection: foreign keys
/// enabled, `journal_mode` WAL requested for persistent databases and schema at the
/// version known to this program. A database written by a newer version is
/// refused before any write.
#[derive(Debug)]
pub struct Database {
    pub(crate) conn: Connection,
}

/// Schema version this binary can serve.
pub const CURRENT_SCHEMA_VERSION: usize = SCHEMA_VERSION;
const MAX_SCHEMA_SQL_BYTES: i64 = 64 * 1024;

/// Reads `PRAGMA user_version` from a database file without creating, migrating, or writing it.
///
/// The connection is read-only, so a caller can decide whether to back the file up before
/// [`Database::open`] applies the migration chain. A missing or unreadable file is an error.
pub fn file_schema_version(path: impl AsRef<Path>) -> Result<usize> {
    let path = path.as_ref();
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|source| Error::OpenDatabase {
            path: PathBuf::from(path),
            source,
        })?;
    schema_version(&conn).map_err(read_schema_version)
}

/// Checks the supported schema in a database file without opening it for writing.
pub fn file_has_current_schema(path: impl AsRef<Path>) -> Result<bool> {
    let path = path.as_ref();
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|source| Error::OpenDatabase {
            path: PathBuf::from(path),
            source,
        })?;
    // Wait briefly for transient SQLite lock contention while keeping probes bounded.
    conn.busy_timeout(Duration::from_millis(500))?;
    Database { conn }.has_current_schema()
}

impl Database {
    /// Opens (or creates) the database at `path` and applies the migration chain.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        let conn = Connection::open(path).map_err(|source| Error::OpenDatabase {
            path: PathBuf::from(path),
            source,
        })?;
        Self::from_connection(conn, true)
    }

    /// Opens an in-memory database with the schema applied.
    ///
    /// Useful for ephemeral runs and for tests. It does not enable WAL, which only makes
    /// sense on persistent files.
    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        Self::from_connection(conn, false)
    }

    /// Lends the connection for reading and writing.
    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    /// Schema version recorded in the database (`PRAGMA user_version`).
    pub fn schema_version(&self) -> Result<usize> {
        schema_version(&self.conn).map_err(read_schema_version)
    }

    /// Checks that the database is exactly on the supported schema and keeps the essential tables.
    ///
    /// The distinction between `NoneSet`, earlier versions and later versions is intentional:
    /// none of them is a ready dependency for the HTTP server, even when reading the
    /// version produces no error.
    pub fn has_current_schema(&self) -> Result<bool> {
        if schema_version(&self.conn).map_err(read_schema_version)? != CURRENT_SCHEMA_VERSION {
            return Ok(false);
        }

        for table in REQUIRED_FTS_TABLES {
            let found: i64 = self.conn.query_row(
                "SELECT COUNT(*) FROM pragma_table_list
                 WHERE schema = 'main' AND type = 'virtual' AND name = ?1",
                [table],
                |row| row.get(0),
            )?;
            if found != 1 {
                return Ok(false);
            }
        }
        let virtual_count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM pragma_table_list WHERE schema = 'main' AND type = 'virtual'",
            [],
            |row| row.get(0),
        )?;
        let view_count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'view'",
            [],
            |row| row.get(0),
        )?;
        if virtual_count != REQUIRED_FTS_TABLES.len() as i64 || view_count != 0 {
            return Ok(false);
        }

        for definition in REQUIRED_TABLES {
            if !definition_matches(&self.conn, definition)? {
                return Ok(false);
            }
        }
        let table_count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM (
                 SELECT 1 FROM pragma_table_list
                 WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'
                 LIMIT ?1
             )",
            [REQUIRED_TABLES.len() as i64 + 1],
            |row| row.get(0),
        )?;
        if table_count != REQUIRED_TABLES.len() as i64
            || !index_matches(
                &self.conn,
                "session",
                Some("session_expires_at_idx"),
                false,
                &[("expires_at", "BINARY")],
            )?
            || !index_matches(
                &self.conn,
                "study_note",
                Some("study_note_owner_media_idx"),
                false,
                &[
                    ("owner_id", "BINARY"),
                    ("media_id", "BINARY"),
                    ("position_seconds", "BINARY"),
                ],
            )?
            || !index_matches(
                &self.conn,
                "pdf_annotation",
                Some("pdf_annotation_owner_media_idx"),
                false,
                &[
                    ("owner_id", "BINARY"),
                    ("media_id", "BINARY"),
                    ("page", "BINARY"),
                ],
            )?
            || !index_matches(
                &self.conn,
                "flashcard",
                Some("flashcard_owner_media_due_idx"),
                false,
                &[
                    ("owner_id", "BINARY"),
                    ("media_id", "BINARY"),
                    ("next_due", "BINARY"),
                ],
            )?
            || !index_matches(
                &self.conn,
                "flashcard_review",
                Some("flashcard_review_owner_card_idx"),
                false,
                &[
                    ("owner_id", "BINARY"),
                    ("card_id", "BINARY"),
                    ("reviewed_at", "BINARY"),
                ],
            )?
            || !index_matches(
                &self.conn,
                "study_favorite",
                Some("study_favorite_owner_kind_idx"),
                false,
                &[
                    ("owner_id", "BINARY"),
                    ("target_kind", "BINARY"),
                    ("created_at", "BINARY"),
                ],
            )?
            || !index_matches(
                &self.conn,
                "media_bookmark",
                Some("media_bookmark_owner_media_idx"),
                false,
                &[
                    ("owner_id", "BINARY"),
                    ("media_id", "BINARY"),
                    ("position_seconds", "BINARY"),
                    ("created_at", "BINARY"),
                ],
            )?
            || !index_matches(
                &self.conn,
                "subtitle_cue",
                Some("subtitle_cue_media_idx"),
                false,
                &[("media_id", "BINARY"), ("start_ms", "BINARY")],
            )?
        {
            return Ok(false);
        }
        Ok(
            unique_index_matches(&self.conn, "user", &[("username", "NOCASE")])?
                && unique_index_matches(
                    &self.conn,
                    "media",
                    &[("library_id", "BINARY"), ("relative_path_key", "BINARY")],
                )?,
        )
    }

    fn from_connection(conn: Connection, persistent: bool) -> Result<Self> {
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_FKEY, true)?;

        // The legacy signature is read before any change to the file. This must happen
        // before the version so that a Go database is never treated as a Rust
        // migration, even if the file has an unexpected SQLite version.
        if is_legacy_go_database(&conn)? {
            return Err(Error::LegacyGoDatabase);
        }

        // The version is read before any change to the file. Refusing a newer
        // schema must be an operation with no side effect: no switching the journal or
        // creating tables in a database this binary does not know.
        let found = schema_version(&conn).map_err(read_schema_version)?;
        if found > SCHEMA_VERSION {
            return Err(Error::SchemaTooNew {
                found,
                known: SCHEMA_VERSION,
            });
        }

        if persistent {
            conn.pragma_update_and_check(None, "journal_mode", "WAL", |_| Ok(()))?;
        }

        let mut conn = conn;
        migrate_to_latest(&mut conn).map_err(Error::Migrations)?;

        Ok(Self { conn })
    }

    /// Creates a transactional, intact safety copy of the database at `destination`.
    ///
    /// It uses SQLite's online backup API to capture the connection's current state,
    /// including active pages of the WAL journal, writing atomically to the final destination and
    /// validating with `PRAGMA integrity_check`.
    pub fn backup_to(&self, destination: impl AsRef<Path>) -> Result<()> {
        let dest_path = destination.as_ref();
        if let Some(parent) = dest_path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent).map_err(|source| Error::BackupIo {
                operation: "criar diretório de destino".to_owned(),
                path: dest_path.to_path_buf(),
                source,
            })?;
        }
        let (_staging_directory, staging_file) = private_staging_file(dest_path)?;
        let temp_path = staging_file.path().to_path_buf();
        let mut dest_conn = Connection::open(&temp_path).map_err(|source| Error::OpenDatabase {
            path: temp_path.clone(),
            source,
        })?;
        dest_conn.busy_timeout(Duration::from_secs(5))?;

        let backup_job = rusqlite::backup::Backup::new(&self.conn, &mut dest_conn)?;
        let mut retries = 0;
        loop {
            match backup_job.step(256)? {
                rusqlite::backup::StepResult::Done => break,
                rusqlite::backup::StepResult::More => continue,
                rusqlite::backup::StepResult::Busy | rusqlite::backup::StepResult::Locked => {
                    retries += 1;
                    if retries > 300 {
                        drop(backup_job);
                        drop(dest_conn);
                        let _ = std::fs::remove_file(&temp_path);
                        return Err(Error::BackupTimeout);
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                _ => {
                    drop(backup_job);
                    drop(dest_conn);
                    let _ = std::fs::remove_file(&temp_path);
                    return Err(Error::BackupFailed(
                        "resultado inesperado do backup".to_owned(),
                    ));
                }
            }
        }
        drop(backup_job);

        let integrity: String =
            dest_conn.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
        if integrity != "ok" {
            drop(dest_conn);
            let _ = std::fs::remove_file(&temp_path);
            return Err(Error::BackupIntegrityFailed(integrity));
        }
        drop(dest_conn);

        staging_file
            .persist(dest_path)
            .map_err(|error| Error::BackupIo {
                source: error.error,
                operation: "renomear arquivo de backup para destino final".to_owned(),
                path: dest_path.to_path_buf(),
            })?;

        Ok(())
    }

    /// Digest of what people made: accounts, progress, notes, cards and the rest of the study data.
    ///
    /// Tables a scan rebuilds and sign-in sessions are left out, because they change by themselves.
    /// A table added later counts until it is listed here.
    pub fn study_digest(&self) -> Result<String> {
        const DERIVED: [&str; 9] = [
            "library",
            "library_root",
            "media",
            "scan",
            "scan_inaccessible",
            "session",
            "subtitle_cue",
            "subtitle_index",
            "sync_device",
        ];
        let mut names = self.conn.prepare(
            "SELECT name FROM sqlite_schema
             WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%'
             ORDER BY name",
        )?;
        let names = names
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut hasher = Sha256::new();
        for name in names
            .iter()
            .filter(|name| !DERIVED.contains(&name.as_str()))
        {
            hasher.update(name.as_bytes());
            let mut statement = self.conn.prepare(&format!("SELECT * FROM \"{name}\""))?;
            let columns = statement.column_count();
            let mut rows = statement.query([])?;
            while let Some(row) = rows.next()? {
                for column in 0..columns {
                    // The tag and the length keep neighbouring values from running together.
                    let (tag, bytes): (u8, Vec<u8>) = match row.get_ref(column)? {
                        ValueRef::Null => (0, Vec::new()),
                        ValueRef::Integer(value) => (1, value.to_le_bytes().to_vec()),
                        ValueRef::Real(value) => (2, value.to_le_bytes().to_vec()),
                        ValueRef::Text(value) => (3, value.to_vec()),
                        ValueRef::Blob(value) => (4, value.to_vec()),
                    };
                    hasher.update([tag]);
                    hasher.update((bytes.len() as u64).to_le_bytes());
                    hasher.update(&bytes);
                }
            }
        }
        Ok(hasher
            .finalize()
            .iter()
            .take(8)
            .map(|byte| format!("{byte:02x}"))
            .collect())
    }

    /// Restores a database from a backup file at `backup_path`.
    ///
    /// It validates integrity (`PRAGMA integrity_check`) and the schema before applying,
    /// creates a prior safety copy if the destination database already existed, and atomically
    /// replaces the target database. A damaged destination does not stop the restore: its raw
    /// bytes and those of its WAL become the safety copy.
    pub fn restore_from(
        backup_path: impl AsRef<Path>,
        target_path: impl AsRef<Path>,
    ) -> Result<()> {
        Self::restore_from_inner(backup_path.as_ref(), target_path.as_ref(), None)
    }

    fn restore_from_inner(
        backup_path: &Path,
        target_path: &Path,
        rollback_path_override: Option<&Path>,
    ) -> Result<()> {
        if !backup_path.is_file() {
            return Err(Error::BackupFileNotFound(backup_path.to_path_buf()));
        }

        let backup_conn =
            Connection::open_with_flags(backup_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(|source| Error::OpenDatabase {
                    path: backup_path.to_path_buf(),
                    source,
                })?;
        backup_conn.busy_timeout(Duration::from_secs(5))?;
        backup_conn.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;

        let integrity: String =
            backup_conn.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
        if integrity != "ok" {
            return Err(Error::BackupIntegrityFailed(integrity));
        }

        if is_legacy_go_database(&backup_conn)? {
            return Err(Error::LegacyGoDatabase);
        }

        let found = schema_version(&backup_conn).map_err(read_schema_version)?;
        if found > SCHEMA_VERSION {
            return Err(Error::SchemaTooNew {
                found,
                known: SCHEMA_VERSION,
            });
        }
        validate_restore_schema(&backup_conn, found, target_path)?;

        if let Some(parent) = target_path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent).map_err(|source| Error::BackupIo {
                operation: "criar diretório de destino".to_owned(),
                path: target_path.to_path_buf(),
                source,
            })?;
        }

        if target_path.exists() {
            let copy_path = match rollback_path_override {
                Some(path) => path.to_path_buf(),
                None => unique_rollback_path(target_path),
            };
            let (_directory, copy) = private_staging_file(&copy_path)?;
            match safety_copy(target_path, copy.path()) {
                Ok(()) => {
                    persist_rollback_copy(copy, &copy_path)?;
                    checkpoint_restore_destination(target_path)?;
                }
                Err(error) if is_damage(&error) => preserve_damaged(target_path, &copy_path)?,
                // The destination is busy or unreachable; the backup is not to blame.
                Err(Error::Database(_) | Error::OpenDatabase { .. }) => {
                    return Err(Error::RestoreCheckpointFailed);
                }
                Err(error) => return Err(error),
            }
        }
        remove_sqlite_sidecar(target_path, "-wal")?;
        remove_sqlite_sidecar(target_path, "-shm")?;

        let (_staging_directory, staging_file) = private_staging_file(target_path)?;
        let temp_target = staging_file.path().to_path_buf();
        let mut dest_conn =
            Connection::open(&temp_target).map_err(|source| Error::OpenDatabase {
                path: temp_target.clone(),
                source,
            })?;
        dest_conn.busy_timeout(Duration::from_secs(5))?;
        dest_conn.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;
        dest_conn.pragma_update_and_check(None, "journal_mode", "WAL", |_| Ok(()))?;

        let backup_job = rusqlite::backup::Backup::new(&backup_conn, &mut dest_conn)?;
        let mut retries = 0;
        loop {
            match backup_job.step(256)? {
                rusqlite::backup::StepResult::Done => break,
                rusqlite::backup::StepResult::More => continue,
                rusqlite::backup::StepResult::Busy | rusqlite::backup::StepResult::Locked => {
                    retries += 1;
                    if retries > 300 {
                        drop(backup_job);
                        drop(dest_conn);
                        let _ = std::fs::remove_file(&temp_target);
                        return Err(Error::BackupTimeout);
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                _ => {
                    drop(backup_job);
                    drop(dest_conn);
                    let _ = std::fs::remove_file(&temp_target);
                    return Err(Error::BackupFailed(
                        "falha inesperada na restauração".to_owned(),
                    ));
                }
            }
        }
        drop(backup_job);
        drop(backup_conn);
        drop(dest_conn);

        staging_file
            .persist(target_path)
            .map_err(|error| Error::BackupIo {
                operation: "replace restored database".to_owned(),
                path: target_path.to_path_buf(),
                source: error.error,
            })?;

        let _ = remove_sqlite_sidecar(target_path, "-wal");
        let _ = remove_sqlite_sidecar(target_path, "-shm");

        Ok(())
    }
}

/// Consistent copy of the database being replaced, taken without changing it or its WAL.
fn safety_copy(target_path: &Path, copy_path: &Path) -> Result<()> {
    // SQLite deletes the WAL of a zero-length database as soon as it is opened.
    if std::fs::metadata(target_path).is_ok_and(|file| file.len() == 0) {
        return Err(Error::BackupIntegrityFailed("empty database".to_owned()));
    }
    let open = |path: &Path| -> Result<Connection> {
        let conn = Connection::open(path).map_err(|source| Error::OpenDatabase {
            path: path.to_path_buf(),
            source,
        })?;
        conn.busy_timeout(Duration::from_secs(5))?;
        Ok(conn)
    };
    let mut copy_conn = open(copy_path)?;
    let source_conn = open(target_path)?;
    // Closing must not fold the WAL into a damaged file before the raw copy is made.
    source_conn.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
    backup_connection(&source_conn, &mut copy_conn)?;
    let integrity: String = copy_conn.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
    if integrity != "ok" {
        return Err(Error::BackupIntegrityFailed(integrity));
    }
    Ok(())
}

/// Tells a damaged database from one that is busy or cannot be reached.
fn is_damage(error: &Error) -> bool {
    match error {
        Error::BackupIntegrityFailed(_) => true,
        Error::Database(error) | Error::OpenDatabase { source: error, .. } => matches!(
            error.sqlite_error_code(),
            Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
        ),
        _ => false,
    }
}

/// Keeps the bytes of a damaged database and of its WAL as `<copy>` and `<copy>-wal`, names that
/// recovery tools open as a pair.
fn preserve_damaged(target_path: &Path, copy_path: &Path) -> Result<()> {
    for suffix in ["-wal", ""] {
        let with_suffix = |path: &Path| {
            let mut name = path.as_os_str().to_owned();
            name.push(suffix);
            PathBuf::from(name)
        };
        let (source_path, copy_path) = (with_suffix(target_path), with_suffix(copy_path));
        if !source_path.exists() {
            continue;
        }
        let (_directory, mut copy) = private_staging_file(&copy_path)?;
        std::fs::File::open(&source_path)
            .and_then(|mut source| std::io::copy(&mut source, copy.as_file_mut()))
            .map_err(|source| Error::BackupIo {
                operation: "copy damaged database".to_owned(),
                path: source_path,
                source,
            })?;
        persist_rollback_copy(copy, &copy_path)?;
    }
    Ok(())
}

fn persist_rollback_copy(copy: tempfile::NamedTempFile, copy_path: &Path) -> Result<()> {
    copy.as_file()
        .sync_all()
        .map_err(|source| Error::BackupIo {
            operation: "sync rollback copy".to_owned(),
            path: copy_path.to_path_buf(),
            source,
        })?;
    copy.persist_noclobber(copy_path)
        .map_err(|error| Error::BackupIo {
            operation: "create rollback copy".to_owned(),
            path: copy_path.to_path_buf(),
            source: error.error,
        })?;
    Ok(())
}

static ROLLBACK_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn unique_rollback_path(target_path: &Path) -> PathBuf {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let sequence = ROLLBACK_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    target_path.with_extension(format!(
        "rollback.{}.{}-{sequence}.bak",
        elapsed.as_secs(),
        elapsed.subsec_nanos()
    ))
}

/// Exposes `restore_from` with a deterministic rollback destination for symlink-collision tests.
#[doc(hidden)]
pub fn restore_from_with_rollback_path_for_test(
    backup_path: impl AsRef<Path>,
    target_path: impl AsRef<Path>,
    rollback_path: impl AsRef<Path>,
) -> Result<()> {
    Database::restore_from_inner(
        backup_path.as_ref(),
        target_path.as_ref(),
        Some(rollback_path.as_ref()),
    )
}

/// Checks the staged backup without changing it. Testing a migrated copy means that an older
/// valid schema remains restorable while incomplete or unrelated files are refused.
fn validate_restore_schema(conn: &Connection, version: usize, target_path: &Path) -> Result<()> {
    if version == 0 || version > SCHEMA_VERSION {
        return Err(Error::RestoreInvalidSchema);
    }

    let has_foreign_key_violation = conn
        .query_row("PRAGMA foreign_key_check", [], |_| Ok(()))
        .optional()
        .map_err(|_| Error::RestoreInvalidSchema)?
        .is_some();
    if has_foreign_key_violation {
        return Err(Error::RestoreInvalidSchema);
    }

    let staging_anchor = if target_path
        .parent()
        .is_none_or(|parent| parent.as_os_str().is_empty() || parent.exists())
    {
        target_path.to_path_buf()
    } else {
        std::env::temp_dir().join("learnvault-validate.sqlite")
    };
    let (_staging_dir, staging_file) = private_staging_file(&staging_anchor)?;
    let mut validation_copy =
        Connection::open(staging_file.path()).map_err(|source| Error::OpenDatabase {
            path: staging_file.path().to_path_buf(),
            source,
        })?;
    validation_copy.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;
    validation_copy.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_FKEY, true)?;
    backup_connection(conn, &mut validation_copy)?;
    validation_copy.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;
    validation_copy.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_FKEY, true)?;
    migrate_to_latest(&mut validation_copy).map_err(|_| Error::RestoreInvalidSchema)?;
    let schema_ok = {
        let db = Database {
            conn: validation_copy,
        };
        db.has_current_schema()? && canonical_triggers_match(db.connection())?
    };
    if !schema_ok {
        return Err(Error::RestoreInvalidSchema);
    }
    Ok(())
}

fn database_triggers(conn: &Connection) -> Result<Vec<(String, String, Option<String>)>> {
    let mut statement = conn.prepare(
        "SELECT name, tbl_name, sql FROM sqlite_master
         WHERE type = 'trigger'
         ORDER BY name ASC",
    )?;
    let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(Into::into)
}

fn canonical_triggers_match(candidate: &Connection) -> Result<bool> {
    let canonical = Database::open_in_memory()?;
    Ok(database_triggers(candidate)? == database_triggers(canonical.connection())?)
}

/// Copies a live SQLite connection with the online backup API, including committed WAL pages.
fn backup_connection(source: &Connection, destination: &mut Connection) -> Result<()> {
    let backup = rusqlite::backup::Backup::new(source, destination)?;
    let mut retries = 0;
    loop {
        match backup.step(256)? {
            rusqlite::backup::StepResult::Done => break,
            rusqlite::backup::StepResult::More => continue,
            rusqlite::backup::StepResult::Busy | rusqlite::backup::StepResult::Locked => {
                retries += 1;
                if retries > 300 {
                    return Err(Error::BackupTimeout);
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => return Err(Error::BackupFailed("unexpected backup result".to_owned())),
        }
    }
    Ok(())
}

fn remove_sqlite_sidecar(database_path: &Path, suffix: &str) -> Result<()> {
    let mut sidecar_name = database_path.as_os_str().to_os_string();
    sidecar_name.push(suffix);
    let sidecar_path = PathBuf::from(sidecar_name);
    match std::fs::remove_file(&sidecar_path) {
        Ok(()) => Ok(()),
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(source) => Err(Error::BackupIo {
            operation: "remove database sidecar".to_owned(),
            path: sidecar_path,
            source,
        }),
    }
}

fn checkpoint_restore_destination(database_path: &Path) -> Result<()> {
    let conn = Connection::open(database_path).map_err(|_| Error::RestoreCheckpointFailed)?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|_| Error::RestoreCheckpointFailed)?;
    let (busy, log_frames, checkpointed_frames): (i64, i64, i64) = conn
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .map_err(|_| Error::RestoreCheckpointFailed)?;
    if busy != 0 || (log_frames >= 0 && checkpointed_frames < log_frames) {
        return Err(Error::RestoreCheckpointFailed);
    }
    drop(conn);
    Ok(())
}

struct TableDefinition {
    name: &'static str,
    columns: &'static [(&'static str, &'static str, bool, Option<&'static str>, i64)],
}

/// FTS5 virtual tables created by schema versions 13, 22 and 26.
const REQUIRED_FTS_TABLES: &[&str] = &[
    "study_note_fts",
    "media_fts",
    "course_fts",
    "flashcard_fts",
    "media_bookmark_fts",
    "pdf_annotation_fts",
    "subtitle_cue_fts",
];

const REQUIRED_TABLES: &[TableDefinition] = &[
    TableDefinition {
        name: "library",
        columns: &[
            ("library_id", "TEXT", true, None, 1),
            ("available", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "media",
        columns: &[
            ("media_id", "TEXT", true, None, 1),
            ("library_id", "TEXT", true, None, 0),
            ("relative_path", "TEXT", true, None, 0),
            ("relative_path_key", "TEXT", true, None, 0),
            ("size", "INTEGER", true, None, 0),
            ("mtime", "INTEGER", true, None, 0),
            ("availability", "TEXT", true, None, 0),
            ("content_hash", "TEXT", false, None, 0),
            ("duration_seconds", "REAL", false, None, 0),
            ("page_count", "INTEGER", false, None, 0),
        ],
    },
    TableDefinition {
        name: "scan",
        columns: &[
            ("scan_id", "INTEGER", false, None, 1),
            ("library_id", "TEXT", true, None, 0),
            ("status", "TEXT", true, None, 0),
            ("completed_at", "INTEGER", true, None, 0),
            ("complete", "INTEGER", true, Some("1"), 0),
        ],
    },
    TableDefinition {
        name: "study_state",
        columns: &[
            ("owner_id", "TEXT", true, None, 1),
            ("media_id", "TEXT", true, None, 2),
            ("position_seconds", "INTEGER", true, Some("0"), 0),
            ("completed", "INTEGER", true, None, 0),
            ("updated_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "study_day",
        columns: &[
            ("owner_id", "TEXT", true, None, 1),
            ("day", "TEXT", true, None, 2),
            ("last_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "focus_session",
        columns: &[
            ("owner_id", "TEXT", true, None, 1),
            ("session_id", "TEXT", true, None, 2),
            ("kind", "TEXT", true, None, 0),
            ("planned_seconds", "INTEGER", true, None, 0),
            ("actual_seconds", "INTEGER", true, None, 0),
            ("completed", "INTEGER", true, None, 0),
            ("started_at", "INTEGER", true, None, 0),
            ("ended_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "lesson_completion_event",
        columns: &[
            ("event_id", "INTEGER", false, None, 1),
            ("owner_id", "TEXT", true, None, 0),
            ("media_id", "TEXT", true, None, 0),
            ("completed_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "xp_event",
        columns: &[
            ("owner_id", "TEXT", true, None, 1),
            ("event_key", "TEXT", true, None, 2),
            ("source", "TEXT", true, None, 0),
            ("source_id", "TEXT", true, None, 0),
            ("amount", "INTEGER", true, None, 0),
            ("created_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "daily_mission_claim",
        columns: &[
            ("owner_id", "TEXT", true, None, 1),
            ("day", "TEXT", true, None, 2),
            ("mission_id", "TEXT", true, None, 3),
            ("claimed_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "gamification_settings",
        columns: &[
            ("owner_id", "TEXT", true, None, 1),
            ("weekly_goal", "INTEGER", true, Some("3"), 0),
            ("daily_focus_minutes", "INTEGER", true, Some("50"), 0),
        ],
    },
    TableDefinition {
        name: "user",
        columns: &[
            ("user_id", "TEXT", true, None, 1),
            ("username", "TEXT", true, None, 0),
            ("password_hash", "TEXT", true, None, 0),
            ("is_admin", "INTEGER", true, None, 0),
            ("created_at", "INTEGER", true, None, 0),
            ("must_change_credentials", "INTEGER", true, Some("0"), 0),
            ("display_name", "TEXT", false, None, 0),
            ("last_seen_at", "INTEGER", false, None, 0),
            ("disabled", "INTEGER", true, Some("0"), 0),
            ("can_transcribe", "INTEGER", true, Some("0"), 0),
            ("can_use_ai", "INTEGER", true, Some("0"), 0),
        ],
    },
    TableDefinition {
        name: "session",
        columns: &[
            ("token_hash", "TEXT", true, None, 1),
            ("user_id", "TEXT", true, None, 0),
            ("expires_at", "INTEGER", true, None, 0),
            ("created_at", "INTEGER", false, None, 0),
            ("last_seen_at", "INTEGER", false, None, 0),
            ("user_agent", "TEXT", false, None, 0),
        ],
    },
    TableDefinition {
        name: "scan_inaccessible",
        columns: &[
            ("scan_id", "INTEGER", true, None, 1),
            ("relative_path", "TEXT", true, None, 2),
        ],
    },
    TableDefinition {
        name: "media_removal",
        columns: &[
            ("library_id", "TEXT", true, None, 1),
            ("media_id", "TEXT", true, None, 2),
            ("removed_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "library_root",
        columns: &[
            ("library_id", "TEXT", true, None, 1),
            ("source_id", "TEXT", true, None, 0),
            ("prefix", "TEXT", true, None, 0),
            ("prefix_key", "TEXT", true, None, 0),
        ],
    },
    TableDefinition {
        name: "library_root_dismissed",
        columns: &[
            ("source_id", "TEXT", true, None, 1),
            ("prefix_key", "TEXT", true, None, 2),
        ],
    },
    TableDefinition {
        name: "study_note",
        columns: &[
            ("note_id", "TEXT", true, None, 1),
            ("owner_id", "TEXT", true, None, 0),
            ("media_id", "TEXT", true, None, 0),
            ("position_seconds", "INTEGER", true, None, 0),
            ("content", "TEXT", true, None, 0),
            ("created_at", "INTEGER", true, None, 0),
            ("updated_at", "INTEGER", true, None, 0),
            ("sync_version", "TEXT", false, None, 0),
        ],
    },
    TableDefinition {
        name: "pdf_annotation",
        columns: &[
            ("annotation_id", "TEXT", true, None, 1),
            ("owner_id", "TEXT", true, None, 0),
            ("media_id", "TEXT", true, None, 0),
            ("page", "INTEGER", true, None, 0),
            ("kind", "TEXT", true, None, 0),
            ("color", "TEXT", true, None, 0),
            ("rects", "TEXT", true, None, 0),
            ("quote", "TEXT", true, None, 0),
            ("content", "TEXT", true, None, 0),
            ("created_at", "INTEGER", true, None, 0),
            ("updated_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "flashcard",
        columns: &[
            ("card_id", "TEXT", true, None, 1),
            ("owner_id", "TEXT", true, None, 0),
            ("media_id", "TEXT", true, None, 0),
            ("front", "TEXT", true, None, 0),
            ("back", "TEXT", true, None, 0),
            ("interval_days", "INTEGER", true, None, 0),
            ("next_due", "INTEGER", true, None, 0),
            ("created_at", "INTEGER", true, None, 0),
            ("updated_at", "INTEGER", true, None, 0),
            ("position_seconds", "INTEGER", false, None, 0),
            ("text_updated_at", "INTEGER", true, Some("0"), 0),
            ("suspended", "INTEGER", true, Some("0"), 0),
            ("lapses", "INTEGER", true, Some("0"), 0),
        ],
    },
    TableDefinition {
        name: "flashcard_review",
        columns: &[
            ("review_id", "INTEGER", false, None, 1),
            ("owner_id", "TEXT", true, None, 0),
            ("card_id", "TEXT", true, None, 0),
            ("rating", "TEXT", true, None, 0),
            ("previous_interval_days", "INTEGER", true, None, 0),
            ("next_due", "INTEGER", true, None, 0),
            ("reviewed_at", "INTEGER", true, None, 0),
            ("previous_next_due", "INTEGER", false, None, 0),
            ("previous_lapses", "INTEGER", false, None, 0),
        ],
    },
    TableDefinition {
        name: "course_metadata",
        columns: &[
            ("course_id", "TEXT", true, None, 1),
            ("description", "TEXT", false, None, 0),
            ("updated_at", "INTEGER", true, None, 0),
            ("display_title", "TEXT", false, None, 0),
        ],
    },
    TableDefinition {
        name: "study_favorite",
        columns: &[
            ("owner_id", "TEXT", true, None, 1),
            ("target_kind", "TEXT", true, None, 2),
            ("target_id", "TEXT", true, None, 3),
            ("created_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "user_course_access",
        columns: &[
            ("user_id", "TEXT", true, None, 1),
            ("course_id", "TEXT", true, None, 2),
        ],
    },
    TableDefinition {
        name: "media_bookmark",
        columns: &[
            ("bookmark_id", "TEXT", true, None, 1),
            ("owner_id", "TEXT", true, None, 0),
            ("media_id", "TEXT", true, None, 0),
            ("position_seconds", "INTEGER", true, None, 0),
            ("label", "TEXT", true, None, 0),
            ("created_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "player_preference",
        columns: &[
            ("owner_id", "TEXT", true, None, 1),
            ("video_speed", "INTEGER", true, Some("100"), 0),
            ("audio_speed", "INTEGER", true, Some("100"), 0),
            ("subtitle_language", "TEXT", true, Some("''"), 0),
            ("updated_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "sync_operation",
        columns: &[
            ("seq", "INTEGER", false, None, 1),
            ("op_id", "TEXT", true, None, 0),
            ("owner_id", "TEXT", true, None, 0),
            ("device_id", "TEXT", true, None, 0),
            ("client_at", "INTEGER", true, None, 0),
            ("received_at", "INTEGER", true, None, 0),
            ("payload", "TEXT", true, None, 0),
            ("coalesce_key", "TEXT", false, None, 0),
        ],
    },
    TableDefinition {
        name: "sync_device",
        columns: &[
            ("owner_id", "TEXT", true, None, 1),
            ("device_id", "TEXT", true, None, 2),
            ("last_seen_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "sync_outbox",
        columns: &[
            ("op_id", "TEXT", true, None, 1),
            ("owner_id", "TEXT", true, None, 0),
            ("device_id", "TEXT", true, None, 0),
            ("client_at", "INTEGER", true, None, 0),
            ("payload", "TEXT", true, None, 0),
            ("queued_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "sync_state",
        columns: &[
            ("owner_id", "TEXT", true, None, 1),
            ("device_id", "TEXT", true, None, 0),
            ("pull_cursor", "INTEGER", true, Some("0"), 0),
            ("updated_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "sync_tombstone",
        columns: &[
            ("owner_id", "TEXT", true, None, 1),
            ("kind", "TEXT", true, None, 2),
            ("target_id", "TEXT", true, None, 3),
            ("deleted_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "subtitle_cue",
        columns: &[
            ("cue_id", "INTEGER", false, None, 1),
            ("media_id", "TEXT", true, None, 0),
            ("start_ms", "INTEGER", true, None, 0),
            ("end_ms", "INTEGER", true, None, 0),
            ("text", "TEXT", true, None, 0),
        ],
    },
    TableDefinition {
        name: "subtitle_index",
        columns: &[
            ("media_id", "TEXT", true, None, 1),
            ("indexed_mtime", "INTEGER", true, None, 0),
            ("indexed_size", "INTEGER", true, None, 0),
            ("indexed_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "generated_subtitle",
        columns: &[
            ("media_id", "TEXT", true, None, 1),
            ("size", "INTEGER", true, None, 0),
            ("mtime", "INTEGER", true, None, 0),
            ("content_hash", "TEXT", false, None, 0),
            ("language", "TEXT", true, None, 0),
            ("created_at", "INTEGER", true, None, 0),
        ],
    },
    TableDefinition {
        name: "sync_media_map",
        columns: &[
            ("local_media_id", "TEXT", false, None, 1),
            ("remote_media_id", "TEXT", true, None, 0),
        ],
    },
];

fn definition_matches(conn: &Connection, definition: &TableDefinition) -> Result<bool> {
    let shape: Option<(String, i64, i64, i64)> = conn
        .query_row(
            "SELECT type, ncol, wr, strict FROM pragma_table_list
         WHERE schema = 'main' AND name = ?1",
            [definition.name],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    if shape != Some(("table".to_owned(), definition.columns.len() as i64, 0, 0)) {
        return Ok(false);
    }

    // SQLite exposes CHECK expressions only through sqlite_master. Tokenize the
    // bounded definition instead of using substring matching, so comments and
    // quoted spoof text cannot satisfy the contract.
    let sql: Option<String> = conn.query_row(
        "SELECT CASE WHEN length(CAST(sql AS BLOB)) <= ?2 THEN sql ELSE NULL END
         FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![definition.name, MAX_SCHEMA_SQL_BYTES],
        |row| row.get(0),
    )?;
    let Some(sql) = sql else { return Ok(false) };
    let expected_checks = expected_checks(definition.name)
        .iter()
        .map(|check| tokenize_sql(check))
        .collect::<Option<Vec<_>>>();
    if check_expressions(&sql) != expected_checks {
        return Ok(false);
    }

    let column_limit = definition.columns.len() as i64 + 1;
    let mut statement = conn.prepare(
        "SELECT cid, name, type, \"notnull\", dflt_value, pk, hidden
         FROM pragma_table_xinfo(?1) ORDER BY cid LIMIT ?2",
    )?;
    let columns = statement
        .query_map(params![definition.name, column_limit], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)? != 0,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if columns.len() != definition.columns.len() || columns.iter().any(|column| column.6 != 0) {
        return Ok(false);
    }
    if !columns
        .iter()
        .zip(definition.columns)
        .enumerate()
        .all(|(cid, (actual, expected))| {
            actual.0 == cid as i64
                && actual.1 == expected.0
                && actual.2.eq_ignore_ascii_case(expected.1)
                && actual.3 == expected.2
                && actual.4.as_deref().map(str::trim) == expected.3.map(str::trim)
                && actual.5 == expected.4
        })
    {
        return Ok(false);
    }

    let expected_foreign_keys = expected_foreign_keys(definition.name);
    let mut statement = conn.prepare(
        "SELECT \"from\", \"table\", \"to\", on_update, on_delete
         FROM pragma_foreign_key_list(?1) ORDER BY id, seq LIMIT ?2",
    )?;
    let foreign_keys = statement
        .query_map(
            params![definition.name, expected_foreign_keys.len() as i64 + 1],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(foreign_keys.len() == expected_foreign_keys.len()
        && foreign_keys
            .iter()
            .zip(expected_foreign_keys)
            .all(|(actual, expected)| {
                actual.0 == expected.0
                    && actual.1 == expected.1
                    && actual.2 == expected.2
                    && actual.3.eq_ignore_ascii_case("NO ACTION")
                    && actual.4.eq_ignore_ascii_case(expected.3)
            }))
}

fn expected_checks(table: &str) -> &'static [&'static str] {
    match table {
        "library" => &["available in (0, 1)"],
        "media" => &["availability in ('available', 'missing')"],
        "scan" => &["status in ('completed', 'failed')", "complete in (0, 1)"],
        "library_root" => &["library_id <> source_id"],
        "study_state" => &["completed in (0, 1)"],
        "focus_session" => &[
            "kind in ('focus', 'short', 'long')",
            "planned_seconds between 1 and 7200",
            "actual_seconds between 0 and 7200",
            "completed in (0, 1)",
            "ended_at >= started_at",
        ],
        "xp_event" => &[
            "source in ('lesson', 'focus', 'weekly_goal', 'mission')",
            "amount > 0",
        ],
        "daily_mission_claim" => &["mission_id in ('lesson', 'focus-two', 'focus-fifty')"],
        "gamification_settings" => &[
            "weekly_goal between 1 and 7",
            "daily_focus_minutes between 5 and 600",
        ],
        "user" => &[
            "is_admin in (0, 1)",
            "must_change_credentials in (0, 1)",
            "disabled in (0, 1)",
            "can_transcribe in (0, 1)",
            "can_use_ai in (0, 1)",
        ],
        "study_note" => &[
            "position_seconds >= 0",
            "length(trim(content)) > 0 and length(content) <= 10000",
        ],
        "pdf_annotation" => &[
            "page >= 1 and page <= 100000",
            "kind in ('highlight', 'underline', 'note')",
            "color in ('yellow', 'green', 'blue', 'pink')",
            "length(rects) > 0 and length(rects) <= 20000",
            "length(quote) <= 4000",
            "length(content) <= 10000",
        ],
        "flashcard" => &[
            "length(trim(front)) > 0 and length(front) <= 4000",
            "length(trim(back)) > 0 and length(back) <= 4000",
            "interval_days >= 0 and interval_days <= 365",
            "position_seconds is null or position_seconds >= 0",
            "suspended in (0, 1)",
        ],
        "flashcard_review" => &[
            "rating in ('again', 'hard', 'good', 'easy')",
            "previous_interval_days >= 0 and previous_interval_days <= 365",
        ],
        "study_favorite" => &[
            "target_kind in ('course', 'lesson')",
            "length(trim(target_id)) > 0 and length(target_id) <= 256",
        ],
        "user_course_access" => &["length(trim(course_id)) > 0 and length(course_id) <= 256"],
        "course_metadata" => &[
            "length(trim(course_id)) > 0 and length(course_id) <= 256",
            "description is null or length(description) <= 2000",
            "display_title is null or length(display_title) <= 200",
        ],
        "subtitle_cue" => &[
            "start_ms >= 0",
            "end_ms >= start_ms",
            "length(trim(text)) > 0",
        ],
        "subtitle_index" => &["indexed_mtime >= 0", "indexed_size >= 0"],
        "generated_subtitle" => &[
            "size >= 0",
            "mtime >= 0",
            "length(language) > 0 and length(language) <= 16",
        ],
        "media_bookmark" => &[
            "position_seconds >= 0",
            "length(trim(label)) > 0 and length(label) <= 200",
        ],
        "player_preference" => &[
            "video_speed between 50 and 300",
            "audio_speed between 50 and 300",
            "length(subtitle_language) <= 32",
        ],
        _ => &[],
    }
}

fn expected_foreign_keys(
    table: &str,
) -> &'static [(&'static str, &'static str, &'static str, &'static str)] {
    match table {
        "media" => &[("library_id", "library", "library_id", "NO ACTION")],
        "scan" => &[("library_id", "library", "library_id", "NO ACTION")],
        "study_state" => &[("media_id", "media", "media_id", "NO ACTION")],
        "session" => &[("user_id", "user", "user_id", "NO ACTION")],
        "scan_inaccessible" => &[("scan_id", "scan", "scan_id", "NO ACTION")],
        // `pragma_foreign_key_list` returns the keys in the reverse order of declaration in the
        // DDL, and SQLite promises no other order; the expectation follows the observed
        // order instead of depending on `id` as if it were semantic.
        "media_removal" => &[
            ("media_id", "media", "media_id", "NO ACTION"),
            ("library_id", "library", "library_id", "NO ACTION"),
        ],
        "library_root" => &[
            ("source_id", "library", "library_id", "NO ACTION"),
            ("library_id", "library", "library_id", "NO ACTION"),
        ],
        "study_note" => &[("media_id", "media", "media_id", "NO ACTION")],
        "pdf_annotation" => &[("media_id", "media", "media_id", "NO ACTION")],
        "flashcard" => &[("media_id", "media", "media_id", "NO ACTION")],
        "media_bookmark" => &[("media_id", "media", "media_id", "NO ACTION")],
        "subtitle_cue" => &[("media_id", "media", "media_id", "NO ACTION")],
        "subtitle_index" => &[("media_id", "media", "media_id", "NO ACTION")],
        "generated_subtitle" => &[("media_id", "media", "media_id", "NO ACTION")],
        "user_course_access" => &[("user_id", "user", "user_id", "CASCADE")],
        _ => &[],
    }
}

fn index_matches(
    conn: &Connection,
    table: &str,
    name: Option<&str>,
    unique: bool,
    expected_columns: &[(&str, &str)],
) -> Result<bool> {
    let Some(name) = name else { return Ok(false) };
    let index: Option<(i64, String, i64)> = conn
        .query_row(
            "SELECT \"unique\", origin, partial FROM pragma_index_list(?1) WHERE name = ?2",
            params![table, name],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((is_unique, origin, partial)) = index else {
        return Ok(false);
    };
    if (is_unique != i64::from(unique)) || origin != "c" || partial != 0 {
        return Ok(false);
    }
    let mut statement = conn.prepare(
        "SELECT name, coll FROM pragma_index_xinfo(?1)
         WHERE key = 1 ORDER BY seqno LIMIT ?2",
    )?;
    let columns = statement
        .query_map(params![name, expected_columns.len() as i64 + 1], |row| {
            Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(columns.len() == expected_columns.len()
        && columns
            .iter()
            .zip(expected_columns)
            .all(|(actual, expected)| {
                actual.0.as_deref() == Some(expected.0) && actual.1.eq_ignore_ascii_case(expected.1)
            }))
}

fn unique_index_matches(
    conn: &Connection,
    table: &str,
    expected_columns: &[(&str, &str)],
) -> Result<bool> {
    let mut statement = conn.prepare(
        "SELECT name FROM pragma_index_list(?1)
         WHERE \"unique\" = 1 AND origin = 'u' AND partial = 0 LIMIT 2",
    )?;
    let names = statement
        .query_map([table], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if names.len() != 1 {
        return Ok(false);
    }
    let mut statement = conn.prepare(
        "SELECT name, coll FROM pragma_index_xinfo(?1)
         WHERE key = 1 ORDER BY seqno LIMIT ?2",
    )?;
    let columns = statement
        .query_map(
            params![names[0], expected_columns.len() as i64 + 1],
            |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?)),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(columns.len() == expected_columns.len()
        && columns
            .iter()
            .zip(expected_columns)
            .all(|(actual, expected)| {
                actual.0.as_deref() == Some(expected.0) && actual.1.eq_ignore_ascii_case(expected.1)
            }))
}

fn check_expressions(sql: &str) -> Option<Vec<Vec<String>>> {
    let tokens = tokenize_sql(sql)?;
    let mut checks = Vec::new();
    let mut index = 0;
    while index < tokens.len() {
        if tokens[index] == "check" {
            if tokens.get(index + 1).map(String::as_str) != Some("(") {
                return None;
            }
            let start = index + 2;
            let mut depth = 1;
            let mut end = start;
            while end < tokens.len() {
                match tokens[end].as_str() {
                    "(" => depth += 1,
                    ")" => {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    }
                    _ => {}
                }
                end += 1;
            }
            if depth != 0 {
                return None;
            }
            checks.push(tokens[start..end].to_vec());
            index = end;
        }
        index += 1;
    }
    Some(checks)
}

/// Tokenizes only the bounded schema definition. Comments are discarded and
/// quoted literals remain one token, preventing comment/text spoofing.
fn tokenize_sql(sql: &str) -> Option<Vec<String>> {
    let bytes = sql.as_bytes();
    let mut tokens = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index].is_ascii_whitespace() {
            index += 1;
            continue;
        }
        if bytes[index] == b'-' && bytes.get(index + 1) == Some(&b'-') {
            index += 2;
            while bytes.get(index).is_some_and(|byte| *byte != b'\n') {
                index += 1;
            }
            continue;
        }
        if bytes[index] == b'/' && bytes.get(index + 1) == Some(&b'*') {
            index += 2;
            while index + 1 < bytes.len() && !(bytes[index] == b'*' && bytes[index + 1] == b'/') {
                index += 1;
            }
            if index + 1 >= bytes.len() {
                return None;
            }
            index += 2;
            continue;
        }
        let start = index;
        match bytes[index] {
            b'\'' | b'"' | b'`' => {
                let quote = bytes[index];
                index += 1;
                while index < bytes.len() {
                    if bytes[index] == quote {
                        if bytes.get(index + 1) == Some(&quote) {
                            index += 2;
                            continue;
                        }
                        index += 1;
                        break;
                    }
                    index += 1;
                }
                if index > bytes.len() || bytes.get(index.saturating_sub(1)) != Some(&quote) {
                    return None;
                }
            }
            b'[' => {
                index += 1;
                while index < bytes.len() && bytes[index] != b']' {
                    index += 1;
                }
                if index == bytes.len() {
                    return None;
                }
                index += 1;
            }
            b'(' | b')' | b',' | b';' => index += 1,
            _ => {
                while index < bytes.len()
                    && !bytes[index].is_ascii_whitespace()
                    && !matches!(bytes[index], b'(' | b')' | b',' | b';')
                    && !(bytes[index] == b'/' && bytes.get(index + 1) == Some(&b'*'))
                    && !(bytes[index] == b'-' && bytes.get(index + 1) == Some(&b'-'))
                {
                    index += 1;
                }
            }
        }
        let token = if bytes[start] == b'\'' {
            // SQL string literals are case-sensitive values, unlike keywords
            // and identifiers. Preserve their exact UTF-8 bytes for CHECKs.
            String::from_utf8_lossy(&bytes[start..index]).into_owned()
        } else {
            String::from_utf8_lossy(&bytes[start..index]).to_ascii_lowercase()
        };
        tokens.push(token);
    }
    Some(tokens)
}

/// Recognizes the signature of the Go database without creating schema, changing persistent pragmas or
/// querying tables that may not exist. The check happens before the bootstrap.
fn is_legacy_go_database(conn: &Connection) -> Result<bool> {
    let has_signature: i64 = conn.query_row(
        "SELECT (
            EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users')
            AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions')
            AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations')
        )",
        [],
        |row| row.get(0),
    )?;
    Ok(has_signature != 0)
}

/// Translates the failure to read the schema version, which is not a migration.
fn read_schema_version(source: rusqlite::Error) -> Error {
    Error::ReadSchemaVersion { source }
}

/// Current instant in seconds since the Unix epoch.
///
/// A clock before the Unix epoch is recorded as `0`, which the domain documents as
/// "unknown moment". It is the single source of the domain's time columns (`completed_at`
/// in the scan and `updated_at` in study progress).
pub(crate) fn now_unix_seconds() -> i64 {
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(elapsed) => i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX),
        Err(_) => 0,
    }
}

/// Private (`0700` on Unix) temporary directory that deletes its contents when dropped.
pub type PrivateTempDir = tempfile::TempDir;

/// Creates a private (`0700` on Unix) temporary directory inside `parent` with the given prefix.
pub fn private_staging_dir(parent: &Path, prefix: &str) -> Result<PrivateTempDir> {
    tempfile::Builder::new()
        .prefix(prefix)
        .tempdir_in(parent)
        .map_err(|source| Error::BackupIo {
            operation: "create private database staging directory".to_owned(),
            path: parent.to_path_buf(),
            source,
        })
}

/// Keep SQLite staging and sidecars private until atomic promotion to the destination.
pub fn private_staging_file(
    destination: &Path,
) -> Result<(tempfile::TempDir, tempfile::NamedTempFile)> {
    let parent = destination
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let staging = (|| -> std::io::Result<_> {
        let directory = tempfile::Builder::new()
            .prefix(".learnvault-staging-")
            .tempdir_in(parent)?;
        let file = tempfile::NamedTempFile::new_in(directory.path())?;
        Ok((directory, file))
    })();
    staging.map_err(|source| Error::BackupIo {
        operation: "create private database staging".to_owned(),
        path: destination.to_path_buf(),
        source,
    })
}
