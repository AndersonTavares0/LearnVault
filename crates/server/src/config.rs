use std::{
    ffi::OsStr,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    time::Duration,
};

use thiserror::Error;

use learnvault_core::LegacyImportOptions;

use crate::ai::AiConfig;

/// Validated configuration needed to start the server.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    /// TCP address of the HTTP listener.
    pub listen_addr: SocketAddr,
    /// Path of the SQLite database.
    pub database_path: PathBuf,
    /// Optional root used to seed the first course when the registry does not
    /// exist yet. It is only a deployment convenience: normal management happens through the
    /// interface, which registers courses individually in a file next to the database.
    pub library_root: Option<PathBuf>,
    /// Optional root of the web interface's static files.
    pub web_root: Option<PathBuf>,
    /// Initial user used only when the database does not yet have an administrator.
    /// `ADMIN_USERNAME_FILE` loads the same value from a secret file.
    pub admin_username: Option<String>,
    /// Initial password used only when the database does not yet have an administrator.
    /// `ADMIN_PASSWORD_FILE` loads the same value from a secret file.
    pub admin_password: Option<String>,
    /// Defines whether session cookies get the `Secure` attribute.
    pub cookie_secure: bool,
    /// Defines whether the server queries LearnVault's latest release. When off,
    /// no network call leaves the process.
    pub update_check: bool,
    /// Folder of the daily database backup; `None` turns it off.
    pub auto_backup: Option<PathBuf>,
    /// Optional AI study help; `None` unless `AI_BASE_URL` and `AI_MODEL` are set.
    pub ai: Option<Box<AiConfig>>,
    /// Optional, locally configured Whisper CLI and model. Absent unless both paths are set.
    pub transcription: Option<TranscriptionConfig>,
}

/// Local programs and resource ceiling used by on-demand transcription.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TranscriptionConfig {
    /// FFmpeg executable (the existing `FFMPEG_PATH` setting or `ffmpeg` on `PATH`).
    pub ffmpeg_path: PathBuf,
    /// Configured whisper.cpp `whisper-cli` executable.
    pub whisper_cli_path: PathBuf,
    /// Configured ggml model file.
    pub model_path: PathBuf,
    /// Number of CPU threads passed to `whisper-cli`.
    pub threads: usize,
    /// Upper bound for one job, FFmpeg and Whisper together. Not configurable from outside.
    pub timeout: Duration,
}

/// Longest a transcription job may run before its processes are killed.
const TRANSCRIPTION_TIMEOUT: Duration = Duration::from_secs(8 * 60 * 60);

/// Command accepted by the executable before starting the listener.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Command {
    /// Prints the compiled version and exits.
    Version,
    /// Imports a Go database without starting the HTTP server.
    MigrateGo(LegacyImportOptions),
    /// Takes an intact backup of the SQLite database.
    Backup(BackupOptions),
    /// Restores the SQLite database from a backup.
    Restore(RestoreOptions),
    /// Starts the server with the validated configuration.
    Run(Config),
}

/// Options for the backup command on the command line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BackupOptions {
    /// Path of the SQLite database to be copied.
    pub database_path: PathBuf,
    /// Path of the output backup file.
    pub output_path: PathBuf,
}

/// Options for the restore command on the command line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RestoreOptions {
    /// Path of the source backup file.
    pub backup_path: PathBuf,
    /// Path of the destination database to restore into.
    pub database_path: PathBuf,
}

/// Safe errors of configuration and arguments.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum ConfigError {
    /// The listen address could not be interpreted.
    #[error("invalid listen address")]
    InvalidListenAddress,
    /// The database path is empty or contains an invalid value.
    #[error("invalid database path")]
    InvalidDatabasePath,
    /// The library root does not exist or is not a directory.
    #[error("invalid library root")]
    InvalidLibraryRoot,
    /// The web interface root does not exist or is not a directory.
    #[error("invalid web root")]
    InvalidWebRoot,
    /// An argument requires a following value.
    #[error("missing argument value")]
    MissingArgumentValue,
    /// The argument is not recognized.
    #[error("unknown argument")]
    UnknownArgument,
    /// The argument contains text that could not be interpreted.
    #[error("invalid argument")]
    InvalidArgument,
    /// A secret cannot be exposed in the process list.
    #[error("admin password must be supplied through ADMIN_PASSWORD or a secret file")]
    InsecureAdminPasswordArgument,
    /// An initial credential could not be loaded safely.
    #[error("invalid bootstrap credential configuration")]
    InvalidBootstrapCredential,
    /// The AI variables are incomplete or name a destination that is not allowed.
    #[error("invalid AI configuration")]
    InvalidAiConfiguration,
    /// Whisper is either only partly configured or has invalid file paths or thread count.
    #[error("invalid transcription configuration")]
    InvalidTranscriptionConfiguration,
    /// `--version` does not represent a run configuration.
    #[error("version requested")]
    VersionRequested,
}

impl Config {
    /// Reads and validates a configuration from command-line arguments.
    pub fn from_args<I, S>(args: I) -> Result<Self, ConfigError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        match parse_command(args)? {
            Command::Run(config) => Ok(config),
            Command::Version => Err(ConfigError::VersionRequested),
            Command::MigrateGo(_) | Command::Backup(_) | Command::Restore(_) => {
                Err(ConfigError::InvalidArgument)
            }
        }
    }

    /// Returns a startup warning when `cookie_secure` is disabled on a
    /// non-loopback listen address, where session cookies would be sent without
    /// the `Secure` attribute across a network interface.
    pub fn insecure_non_loopback_warning(&self) -> Option<String> {
        if !self.cookie_secure && !self.listen_addr.ip().is_loopback() {
            Some(format!(
                "WARNING: cookie_secure is disabled (--insecure-http or COOKIE_SECURE=false) on non-loopback listen address {}; session cookies will be sent without the Secure attribute. Only use this behind a TLS-terminating reverse proxy or on an isolated LAN.",
                self.listen_addr
            ))
        } else {
            None
        }
    }
}

/// Parses the executable's arguments without starting the server.
pub fn parse_command<I, S>(args: I) -> Result<Command, ConfigError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    parse_command_with_env(args, |key| std::env::var(key).ok())
}

fn parse_command_with_env<I, S, F>(args: I, env: F) -> Result<Command, ConfigError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
    F: Fn(&str) -> Option<String>,
{
    let mut args = args.into_iter();
    let _program = args.next();
    let first_argument = args.next();
    let first_arg_str = first_argument
        .as_ref()
        .and_then(|argument| argument.as_ref().to_str());
    if first_arg_str == Some("migrate-go") {
        return parse_migrate_go(args);
    }
    if first_arg_str == Some("backup") {
        return parse_backup(args, &env);
    }
    if first_arg_str == Some("restore") {
        return parse_restore(args, &env);
    }
    let mut args = first_argument.into_iter().chain(args);
    let env_listen_addr = env("LISTEN_ADDR").unwrap_or_else(|| "127.0.0.1".to_owned());
    let env_port = env("PORT").unwrap_or_else(|| "8090".to_owned());
    let mut listen_addr = None;
    let data_dir = env("DATA_DIR").unwrap_or_else(|| "data".to_owned());
    let mut database_path = PathBuf::from(data_dir).join("learnvault.sqlite");
    let mut library_root = env("LIBRARY_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);
    let mut web_root = None;
    let mut admin_username = bootstrap_credential(&env, "ADMIN_USERNAME")?;
    let admin_password = bootstrap_credential(&env, "ADMIN_PASSWORD")?;
    let env_cookie_secure = env("COOKIE_SECURE");
    let mut cookie_secure = None;
    let env_update_check = env("LEARNVAULT_UPDATE_CHECK");
    let whisper_cli_path = env("WHISPER_CLI_PATH").filter(|value| !value.is_empty());
    let whisper_model_path = env("WHISPER_MODEL_PATH").filter(|value| !value.is_empty());
    let whisper_threads = env("WHISPER_THREADS").filter(|value| !value.is_empty());
    let ffmpeg_path = env("FFMPEG_PATH")
        .filter(|value| !value.is_empty())
        .map_or_else(|| PathBuf::from("ffmpeg"), PathBuf::from);
    let mut update_check = None;
    let mut version_requested = false;

    while let Some(argument) = args.next() {
        let argument = argument
            .as_ref()
            .to_str()
            .ok_or(ConfigError::InvalidArgument)?;
        match argument {
            "--version" => version_requested = true,
            "--listen-addr" => {
                let value = next_value(&mut args)?;
                listen_addr = Some(
                    value
                        .parse::<SocketAddr>()
                        .map_err(|_| ConfigError::InvalidListenAddress)?,
                );
            }
            "--database" => database_path = PathBuf::from(next_value(&mut args)?),
            "--library-root" => library_root = Some(PathBuf::from(next_value(&mut args)?)),
            "--web-root" => web_root = Some(PathBuf::from(next_value(&mut args)?)),
            "--admin-username" => admin_username = Some(next_value(&mut args)?),
            "--admin-password" => {
                let _ = next_value(&mut args)?;
                return Err(ConfigError::InsecureAdminPasswordArgument);
            }
            "--insecure-http" => cookie_secure = Some(false),
            "--no-update-check" => update_check = Some(false),
            _ => return Err(ConfigError::UnknownArgument),
        }
    }

    if version_requested {
        return Ok(Command::Version);
    }

    if database_path.as_os_str().is_empty() {
        return Err(ConfigError::InvalidDatabasePath);
    }

    let listen_addr = match listen_addr {
        Some(address) => address,
        None => listen_addr_from_env(&env_listen_addr, &env_port)?,
    };
    let cookie_secure = match cookie_secure {
        Some(value) => value,
        None => env_cookie_secure
            .as_deref()
            .map(parse_bool)
            .transpose()?
            .unwrap_or(true),
    };
    let update_check = match update_check {
        Some(value) => value,
        None => on_unless_off(env_update_check.as_deref())?,
    };
    let auto_backup = on_unless_off(env("LEARNVAULT_AUTO_BACKUP").as_deref())?.then(|| {
        env("LEARNVAULT_BACKUP_DIR")
            .filter(|value| !value.is_empty())
            .map_or_else(|| database_path.with_file_name("backups"), PathBuf::from)
    });

    let transcription = match (whisper_cli_path, whisper_model_path) {
        (None, None) => None,
        (Some(cli), Some(model)) => {
            let cli = transcription_file(&cli)?;
            let model = transcription_file(&model)?;
            let threads = match whisper_threads {
                Some(value) => value
                    .parse::<usize>()
                    .ok()
                    .filter(|threads| (1..=256).contains(threads))
                    .ok_or(ConfigError::InvalidTranscriptionConfiguration)?,
                None => {
                    std::thread::available_parallelism().map_or(1, |cores| (cores.get() / 2).max(1))
                }
            };
            Some(TranscriptionConfig {
                ffmpeg_path,
                whisper_cli_path: cli,
                model_path: model,
                threads,
                timeout: TRANSCRIPTION_TIMEOUT,
            })
        }
        _ => return Err(ConfigError::InvalidTranscriptionConfiguration),
    };

    let library_root = library_root
        .map(|path| {
            path.canonicalize()
                .ok()
                .filter(|path| path.is_dir())
                .ok_or(ConfigError::InvalidLibraryRoot)
        })
        .transpose()?;
    let web_root = web_root
        .map(|path| {
            path.canonicalize()
                .ok()
                .filter(|path| path.is_dir())
                .ok_or(ConfigError::InvalidWebRoot)
        })
        .transpose()?;

    let config = Config {
        listen_addr,
        database_path,
        library_root,
        web_root,
        admin_username,
        admin_password,
        cookie_secure,
        update_check,
        auto_backup,
        ai: AiConfig::from_env(&env)?.map(Box::new),
        transcription,
    };
    if let Some(warning) = config.insecure_non_loopback_warning() {
        eprintln!("{warning}");
    }

    Ok(Command::Run(config))
}

fn transcription_file(value: &str) -> Result<PathBuf, ConfigError> {
    PathBuf::from(value)
        .canonicalize()
        .ok()
        .filter(|path| path.is_file())
        .ok_or(ConfigError::InvalidTranscriptionConfiguration)
}

pub(crate) fn bootstrap_credential<F>(env: &F, name: &str) -> Result<Option<String>, ConfigError>
where
    F: Fn(&str) -> Option<String>,
{
    let direct = env(name).filter(|value| !value.is_empty());
    let file_path = env(&format!("{name}_FILE")).filter(|value| !value.is_empty());
    match (direct, file_path) {
        (Some(_), Some(_)) => Err(ConfigError::InvalidBootstrapCredential),
        (Some(value), None) => Ok(Some(value)),
        (None, Some(file_path)) => {
            let mut value = std::fs::read_to_string(file_path)
                .map_err(|_| ConfigError::InvalidBootstrapCredential)?;
            if let Some(without_lf) = value.strip_suffix('\n') {
                value = without_lf
                    .strip_suffix('\r')
                    .unwrap_or(without_lf)
                    .to_owned();
            }
            if value.is_empty() {
                return Err(ConfigError::InvalidBootstrapCredential);
            }
            Ok(Some(value))
        }
        (None, None) => Ok(None),
    }
}

fn parse_migrate_go<I, S>(args: I) -> Result<Command, ConfigError>
where
    I: Iterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut input = None;
    let mut output = None;
    let mut backup = None;
    let mut library_id = None;

    let mut args = args;
    while let Some(argument) = args.next() {
        let argument = argument
            .as_ref()
            .to_str()
            .ok_or(ConfigError::InvalidArgument)?;
        let slot = match argument {
            "--input" => &mut input,
            "--output" => &mut output,
            "--backup" => &mut backup,
            "--library-id" => &mut library_id,
            _ => return Err(ConfigError::UnknownArgument),
        };
        if slot.is_some() {
            return Err(ConfigError::InvalidArgument);
        }
        let value = next_value(&mut args)?;
        if value.is_empty() {
            return Err(ConfigError::InvalidArgument);
        }
        *slot = Some(value);
    }

    let (Some(input), Some(output), Some(backup), Some(library_id)) =
        (input, output, backup, library_id)
    else {
        return Err(ConfigError::InvalidArgument);
    };
    if library_id.trim().is_empty() {
        return Err(ConfigError::InvalidArgument);
    }

    Ok(Command::MigrateGo(LegacyImportOptions {
        input: PathBuf::from(input),
        output: PathBuf::from(output),
        backup: PathBuf::from(backup),
        library_id,
    }))
}

fn parse_backup<I, S, F>(args: I, env: &F) -> Result<Command, ConfigError>
where
    I: Iterator<Item = S>,
    S: AsRef<OsStr>,
    F: Fn(&str) -> Option<String>,
{
    let data_dir = env("DATA_DIR").unwrap_or_else(|| "data".to_owned());
    let default_database = PathBuf::from(data_dir).join("learnvault.sqlite");
    let mut database_path = None;
    let mut output_path = None;

    let mut args = args;
    while let Some(argument) = args.next() {
        let argument = argument
            .as_ref()
            .to_str()
            .ok_or(ConfigError::InvalidArgument)?;
        match argument {
            "--database" => {
                if database_path.is_some() {
                    return Err(ConfigError::InvalidArgument);
                }
                let value = next_value(&mut args)?;
                if value.is_empty() {
                    return Err(ConfigError::InvalidArgument);
                }
                database_path = Some(PathBuf::from(value));
            }
            "--output" => {
                if output_path.is_some() {
                    return Err(ConfigError::InvalidArgument);
                }
                let value = next_value(&mut args)?;
                if value.is_empty() {
                    return Err(ConfigError::InvalidArgument);
                }
                output_path = Some(PathBuf::from(value));
            }
            _ => return Err(ConfigError::UnknownArgument),
        }
    }

    let database_path = database_path.unwrap_or(default_database);
    let output_path = output_path.ok_or(ConfigError::InvalidArgument)?;

    Ok(Command::Backup(BackupOptions {
        database_path,
        output_path,
    }))
}

fn parse_restore<I, S, F>(args: I, env: &F) -> Result<Command, ConfigError>
where
    I: Iterator<Item = S>,
    S: AsRef<OsStr>,
    F: Fn(&str) -> Option<String>,
{
    let data_dir = env("DATA_DIR").unwrap_or_else(|| "data".to_owned());
    let default_database = PathBuf::from(data_dir).join("learnvault.sqlite");
    let mut backup_path = None;
    let mut database_path = None;

    let mut args = args;
    while let Some(argument) = args.next() {
        let argument = argument
            .as_ref()
            .to_str()
            .ok_or(ConfigError::InvalidArgument)?;
        match argument {
            "--backup" => {
                if backup_path.is_some() {
                    return Err(ConfigError::InvalidArgument);
                }
                let value = next_value(&mut args)?;
                if value.is_empty() {
                    return Err(ConfigError::InvalidArgument);
                }
                backup_path = Some(PathBuf::from(value));
            }
            "--database" => {
                if database_path.is_some() {
                    return Err(ConfigError::InvalidArgument);
                }
                let value = next_value(&mut args)?;
                if value.is_empty() {
                    return Err(ConfigError::InvalidArgument);
                }
                database_path = Some(PathBuf::from(value));
            }
            _ => return Err(ConfigError::UnknownArgument),
        }
    }

    let backup_path = backup_path.ok_or(ConfigError::InvalidArgument)?;
    let database_path = database_path.unwrap_or(default_database);

    Ok(Command::Restore(RestoreOptions {
        backup_path,
        database_path,
    }))
}

/// A switch that is on unless the variable says `off` or `false`.
fn on_unless_off(value: Option<&str>) -> Result<bool, ConfigError> {
    match value.map(str::trim) {
        None | Some("") => Ok(true),
        Some(value) if value.eq_ignore_ascii_case("off") || value.eq_ignore_ascii_case("false") => {
            Ok(false)
        }
        Some(value) if value.eq_ignore_ascii_case("on") || value.eq_ignore_ascii_case("true") => {
            Ok(true)
        }
        Some(_) => Err(ConfigError::InvalidArgument),
    }
}

fn listen_addr_from_env(host: &str, port: &str) -> Result<SocketAddr, ConfigError> {
    if let Ok(address) = host.parse::<SocketAddr>() {
        return Ok(address);
    }

    let ip = host
        .parse::<IpAddr>()
        .map_err(|_| ConfigError::InvalidListenAddress)?;
    let port = port
        .parse::<u16>()
        .map_err(|_| ConfigError::InvalidListenAddress)?;
    Ok(SocketAddr::new(ip, port))
}

fn parse_bool(value: &str) -> Result<bool, ConfigError> {
    match value {
        value if value.eq_ignore_ascii_case("true") => Ok(true),
        value if value.eq_ignore_ascii_case("false") => Ok(false),
        _ => Err(ConfigError::InvalidArgument),
    }
}

fn next_value<I, S>(args: &mut I) -> Result<String, ConfigError>
where
    I: Iterator<Item = S>,
    S: AsRef<OsStr>,
{
    args.next()
        .ok_or(ConfigError::MissingArgumentValue)?
        .as_ref()
        .to_str()
        .map(str::to_owned)
        .ok_or(ConfigError::InvalidArgument)
}

#[cfg(test)]
mod tests {
    use std::{
        collections::HashMap,
        path::{Path, PathBuf},
    };

    use super::{Command, ConfigError, parse_command_with_env};

    #[test]
    fn compose_environment_contract_builds_server_config() {
        let temp = tempfile::tempdir().unwrap();
        let library = temp.path().join("library");
        let data = temp.path().join("data");
        std::fs::create_dir_all(&library).unwrap();
        std::fs::create_dir_all(&data).unwrap();
        let environment = HashMap::from([
            ("LISTEN_ADDR", "0.0.0.0"),
            ("PORT", "8181"),
            ("DATA_DIR", data.to_str().unwrap()),
            ("LIBRARY_DIR", library.to_str().unwrap()),
            ("COOKIE_SECURE", "false"),
        ]);

        let command = parse_command_with_env(["learnvault-server"], |key| {
            environment.get(key).copied().map(str::to_owned)
        })
        .unwrap();
        let Command::Run(config) = command else {
            panic!("expected run command");
        };

        assert_eq!(config.listen_addr.to_string(), "0.0.0.0:8181");
        assert_eq!(config.database_path, data.join("learnvault.sqlite"));
        assert_eq!(config.library_root, Some(canonical(&library)));
        assert!(!config.cookie_secure);
    }

    #[test]
    fn command_line_values_override_compose_environment() {
        let temp = tempfile::tempdir().unwrap();
        let env_library = temp.path().join("env-library");
        let cli_library = temp.path().join("cli-library");
        let env_data = temp.path().join("env-data");
        std::fs::create_dir_all(&env_library).unwrap();
        std::fs::create_dir_all(&cli_library).unwrap();
        let environment = HashMap::from([
            ("LISTEN_ADDR", "not-an-address"),
            ("PORT", "not-a-port"),
            ("DATA_DIR", env_data.to_str().unwrap()),
            ("LIBRARY_DIR", env_library.to_str().unwrap()),
            ("COOKIE_SECURE", "not-a-bool"),
        ]);

        let command = parse_command_with_env(
            [
                "learnvault-server",
                "--listen-addr",
                "127.0.0.1:9090",
                "--database",
                "custom.sqlite",
                "--library-root",
                cli_library.to_str().unwrap(),
                "--insecure-http",
            ],
            |key| environment.get(key).copied().map(str::to_owned),
        )
        .unwrap();
        let Command::Run(config) = command else {
            panic!("expected run command");
        };

        assert_eq!(config.listen_addr.to_string(), "127.0.0.1:9090");
        assert_eq!(config.database_path, PathBuf::from("custom.sqlite"));
        assert_eq!(config.library_root, Some(canonical(&cli_library)));
        assert!(!config.cookie_secure);
    }

    #[test]
    fn invalid_cookie_secure_is_rejected_without_exposing_value() {
        let temp = tempfile::tempdir().unwrap();
        let library = temp.path().join("library");
        std::fs::create_dir_all(&library).unwrap();
        let environment = HashMap::from([
            ("LIBRARY_DIR", library.to_str().unwrap()),
            ("COOKIE_SECURE", "not-a-secret-value"),
        ]);

        let error = parse_command_with_env(["learnvault-server"], |key| {
            environment.get(key).copied().map(str::to_owned)
        })
        .unwrap_err();

        assert_eq!(error, ConfigError::InvalidArgument);
        assert!(!error.to_string().contains("not-a-secret-value"));
    }

    #[test]
    fn empty_bootstrap_credentials_use_the_safe_first_startup_flow() {
        let temp = tempfile::tempdir().unwrap();
        let library = temp.path().join("library");
        std::fs::create_dir_all(&library).unwrap();
        let environment = HashMap::from([
            ("LIBRARY_DIR", library.to_str().unwrap()),
            ("ADMIN_USERNAME", ""),
            ("ADMIN_PASSWORD", ""),
        ]);

        let command = parse_command_with_env(["learnvault-server"], |key| {
            environment.get(key).copied().map(str::to_owned)
        })
        .unwrap();
        let Command::Run(config) = command else {
            panic!("expected run command");
        };

        assert_eq!(config.admin_username, None);
        assert_eq!(config.admin_password, None);
    }

    #[test]
    fn bootstrap_credentials_can_be_loaded_from_secret_files() {
        let temp = tempfile::tempdir().unwrap();
        let library = temp.path().join("library");
        let username_file = temp.path().join("username");
        let password_file = temp.path().join("password");
        std::fs::create_dir_all(&library).unwrap();
        std::fs::write(&username_file, "first-admin\r\n").unwrap();
        std::fs::write(&password_file, "synthetic-test-secret\n").unwrap();
        let environment = HashMap::from([
            ("LIBRARY_DIR", library.to_str().unwrap()),
            ("ADMIN_USERNAME_FILE", username_file.to_str().unwrap()),
            ("ADMIN_PASSWORD_FILE", password_file.to_str().unwrap()),
        ]);

        let command = parse_command_with_env(["learnvault-server"], |key| {
            environment.get(key).copied().map(str::to_owned)
        })
        .unwrap();
        let Command::Run(config) = command else {
            panic!("expected run command");
        };

        assert_eq!(config.admin_username.as_deref(), Some("first-admin"));
        assert_eq!(
            config.admin_password.as_deref(),
            Some("synthetic-test-secret")
        );
    }

    #[test]
    fn direct_and_file_bootstrap_credentials_cannot_be_combined() {
        let temp = tempfile::tempdir().unwrap();
        let password_file = temp.path().join("password");
        std::fs::write(&password_file, "synthetic-test-secret").unwrap();
        let environment = HashMap::from([
            ("ADMIN_PASSWORD", "direct-secret"),
            ("ADMIN_PASSWORD_FILE", password_file.to_str().unwrap()),
        ]);

        let error = parse_command_with_env(["learnvault-server"], |key| {
            environment.get(key).copied().map(str::to_owned)
        })
        .unwrap_err();

        assert!(!error.to_string().contains("direct-secret"));
        assert!(!error.to_string().contains(password_file.to_str().unwrap()));
    }

    #[test]
    fn missing_bootstrap_secret_file_fails_without_exposing_its_path() {
        let temp = tempfile::tempdir().unwrap();
        let missing_file = temp.path().join("missing-secret");
        let environment = HashMap::from([("ADMIN_PASSWORD_FILE", missing_file.to_str().unwrap())]);

        let error = parse_command_with_env(["learnvault-server"], |key| {
            environment.get(key).copied().map(str::to_owned)
        })
        .unwrap_err();

        assert!(!error.to_string().contains(missing_file.to_str().unwrap()));
    }

    #[test]
    fn empty_bootstrap_secret_file_is_rejected() {
        let temp = tempfile::tempdir().unwrap();
        let password_file = temp.path().join("password");
        std::fs::write(&password_file, "\n").unwrap();
        let environment = HashMap::from([("ADMIN_PASSWORD_FILE", password_file.to_str().unwrap())]);

        assert!(
            parse_command_with_env(["learnvault-server"], |key| {
                environment.get(key).copied().map(str::to_owned)
            })
            .is_err()
        );
    }

    #[test]
    fn parses_migrate_go_without_server_environment() {
        let command = parse_command_with_env(
            [
                "learnvault-server",
                "migrate-go",
                "--input",
                "go.sqlite",
                "--output",
                "rust.sqlite",
                "--backup",
                "go.sqlite.backup",
                "--library-id",
                "library-42",
            ],
            |_| None,
        )
        .unwrap();

        assert_eq!(
            command,
            Command::MigrateGo(learnvault_core::LegacyImportOptions {
                input: "go.sqlite".into(),
                output: "rust.sqlite".into(),
                backup: "go.sqlite.backup".into(),
                library_id: "library-42".into(),
            })
        );
    }

    #[test]
    fn migrate_go_requires_all_explicit_options() {
        let error = parse_command_with_env(
            ["learnvault-server", "migrate-go", "--input", "go.sqlite"],
            |_| None,
        )
        .unwrap_err();

        assert_eq!(error, ConfigError::InvalidArgument);
    }

    #[test]
    fn migrate_go_rejects_duplicate_and_unknown_options() {
        let duplicate = parse_command_with_env(
            [
                "learnvault-server",
                "migrate-go",
                "--input",
                "one.sqlite",
                "--input",
                "two.sqlite",
                "--output",
                "rust.sqlite",
                "--backup",
                "backup.sqlite",
                "--library-id",
                "library-1",
            ],
            |_| None,
        )
        .unwrap_err();
        assert_eq!(duplicate, ConfigError::InvalidArgument);

        let unknown = parse_command_with_env(
            [
                "learnvault-server",
                "migrate-go",
                "--input",
                "go.sqlite",
                "--output",
                "rust.sqlite",
                "--backup",
                "backup.sqlite",
                "--library-id",
                "library-1",
                "--listen-addr",
            ],
            |_| None,
        )
        .unwrap_err();
        assert_eq!(unknown, ConfigError::UnknownArgument);
    }

    #[test]
    fn update_check_defaults_to_enabled() {
        let command = parse_command_with_env(["learnvault-server"], |_| None).unwrap();
        let Command::Run(config) = command else {
            panic!("expected run command");
        };

        assert!(config.update_check);
        assert!(config.transcription.is_none());
    }

    #[test]
    fn transcription_is_off_unless_both_files_are_configured_and_threads_are_bounded() {
        let temp = tempfile::tempdir().unwrap();
        let whisper = temp.path().join("whisper-cli");
        let model = temp.path().join("model.bin");
        std::fs::write(&whisper, b"synthetic whisper executable").unwrap();
        std::fs::write(&model, b"synthetic model").unwrap();

        let environment = HashMap::from([
            ("WHISPER_CLI_PATH", whisper.to_str().unwrap()),
            ("WHISPER_MODEL_PATH", model.to_str().unwrap()),
            ("WHISPER_THREADS", "3"),
            ("FFMPEG_PATH", "/synthetic/ffmpeg"),
        ]);
        let command = parse_command_with_env(["learnvault-server"], |key| {
            environment.get(key).copied().map(str::to_owned)
        })
        .unwrap();
        let Command::Run(config) = command else {
            panic!("expected run command");
        };
        let transcription = config.transcription.unwrap();
        assert_eq!(transcription.whisper_cli_path, canonical(&whisper));
        assert_eq!(transcription.model_path, canonical(&model));
        assert_eq!(
            transcription.ffmpeg_path,
            PathBuf::from("/synthetic/ffmpeg")
        );
        assert_eq!(transcription.threads, 3);

        for invalid in ["0", "257", "threads"] {
            let environment = HashMap::from([
                ("WHISPER_CLI_PATH", whisper.to_str().unwrap()),
                ("WHISPER_MODEL_PATH", model.to_str().unwrap()),
                ("WHISPER_THREADS", invalid),
            ]);
            assert_eq!(
                parse_command_with_env(["learnvault-server"], |key| {
                    environment.get(key).copied().map(str::to_owned)
                })
                .unwrap_err(),
                ConfigError::InvalidTranscriptionConfiguration
            );
        }
    }

    #[test]
    fn partial_transcription_configuration_is_rejected_without_echoing_paths() {
        let environment = HashMap::from([("WHISPER_CLI_PATH", "/private/whisper-cli")]);
        let error = parse_command_with_env(["learnvault-server"], |key| {
            environment.get(key).copied().map(str::to_owned)
        })
        .unwrap_err();
        assert_eq!(error, ConfigError::InvalidTranscriptionConfiguration);
        assert!(!error.to_string().contains("/private/whisper-cli"));
    }

    #[test]
    fn the_no_update_check_flag_wins_over_the_environment() {
        let environment = HashMap::from([("LEARNVAULT_UPDATE_CHECK", "on")]);

        let command = parse_command_with_env(["learnvault-server", "--no-update-check"], |key| {
            environment.get(key).copied().map(str::to_owned)
        })
        .unwrap();
        let Command::Run(config) = command else {
            panic!("expected run command");
        };

        assert!(!config.update_check);
    }

    #[test]
    fn the_daily_backup_sits_next_to_the_database_unless_told_otherwise() {
        let folder = |environment: &[(&str, &str)]| {
            let environment: HashMap<_, _> = environment.iter().copied().collect();
            let Command::Run(config) = parse_command_with_env(
                ["learnvault-server", "--database", "/data/lv.sqlite"],
                |key| environment.get(key).copied().map(str::to_owned),
            )
            .unwrap() else {
                panic!("expected run command");
            };
            config.auto_backup
        };
        assert_eq!(folder(&[]), Some(PathBuf::from("/data/backups")));
        assert_eq!(
            folder(&[("LEARNVAULT_BACKUP_DIR", "/mnt/copies")]),
            Some(PathBuf::from("/mnt/copies"))
        );
        assert_eq!(folder(&[("LEARNVAULT_AUTO_BACKUP", "off")]), None);
    }

    #[test]
    fn the_update_check_environment_can_disable_the_check() {
        let environment = HashMap::from([("LEARNVAULT_UPDATE_CHECK", "off")]);

        let command = parse_command_with_env(["learnvault-server"], |key| {
            environment.get(key).copied().map(str::to_owned)
        })
        .unwrap();
        let Command::Run(config) = command else {
            panic!("expected run command");
        };

        assert!(!config.update_check);
    }

    #[test]
    fn insecure_cookie_warning_only_triggers_on_non_loopback_addresses() {
        let make_config = |listen_addr: &str, cookie_secure: bool| {
            let mut env = HashMap::from([
                ("LISTEN_ADDR", listen_addr),
                (
                    "COOKIE_SECURE",
                    if cookie_secure { "true" } else { "false" },
                ),
            ]);
            let command = parse_command_with_env(["learnvault-server"], |key| {
                env.get(key).copied().map(str::to_owned)
            })
            .unwrap();
            let Command::Run(config) = command else {
                panic!("expected run command");
            };
            let _ = &mut env;
            config
        };

        let ipv4_any = make_config("0.0.0.0:8090", false);
        assert!(
            ipv4_any
                .insecure_non_loopback_warning()
                .is_some_and(|msg| msg.contains("0.0.0.0:8090"))
        );

        let ipv6_any = make_config("[::]:8090", false);
        assert!(ipv6_any.insecure_non_loopback_warning().is_some());

        assert!(
            make_config("127.0.0.1:8090", false)
                .insecure_non_loopback_warning()
                .is_none()
        );
        assert!(
            make_config("[::1]:8090", false)
                .insecure_non_loopback_warning()
                .is_none()
        );
        assert!(
            make_config("0.0.0.0:8090", true)
                .insecure_non_loopback_warning()
                .is_none()
        );
    }

    #[test]
    fn invalid_update_check_environment_is_rejected_without_exposing_value() {
        let environment = HashMap::from([("LEARNVAULT_UPDATE_CHECK", "not-a-secret-value")]);

        let error = parse_command_with_env(["learnvault-server"], |key| {
            environment.get(key).copied().map(str::to_owned)
        })
        .unwrap_err();

        assert_eq!(error, ConfigError::InvalidArgument);
        assert!(!error.to_string().contains("not-a-secret-value"));
    }

    fn canonical(path: &Path) -> std::path::PathBuf {
        path.canonicalize().unwrap()
    }
}
