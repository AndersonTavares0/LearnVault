# API Reference

The Rust server (`crates/server`) exposes the HTTP endpoints below. The React SPA uses the same study and catalog contract over HTTP and over desktop IPC. Endpoints consume and produce JSON unless stated otherwise. Authentication uses an HttpOnly session cookie with `SameSite=Strict`.

The course registry is stored in `courses.json` next to the database. Catalog responses never include the absolute path of a course root: courses have opaque IDs, and files are listed by relative path with their metadata. Rescans revalidate each root and reject detected tampering.

A course whose folder is absent when the server starts (for example on a disconnected drive) is left out of the catalog but stays in `courses.json`. It returns with the same ID on the next rescan or automatic indexing round after the folder is back, and `DELETE /api/admin/courses/{id}` still removes it. When `courses.json`, `sources.json` or `catalog-order.json` is corrupted or has an unknown version, the server starts without that data and, before the next write, copies the original to `<name>.unreadable-N` in the same directory; if the copy fails, nothing is written. The desktop application does the same with `library.json` and `catalog-order.json`.

The session cookie has the `Secure` flag by default and travels only over HTTPS. For local development without TLS, pass `--insecure-http`; never use it in production. Guarded writes accept an HTTP(S) `Origin` matching `Host`. If `Origin` is missing or unreadable as header text, the server checks the HTTP(S) `Referer` origin instead. `Host` defaults to `localhost` when absent. A failed check returns `403 csrf_failed`.

`X-LearnVault-User: <user_id>` is an optional request header with the account the client believes is signed in. When the session cookie opens another account, the server returns `409 {"error":"account_changed"}` before the endpoint runs and changes nothing; read `GET /api/me` without the header to learn who is signed in. The header grants nothing: without a valid cookie the answer is still `401`. Requests without it are handled as usual.

## SPA Delivery in Rust Server

Static serving is off by default. Pass `--web-root` with the web build directory (`crates/server/web/build`), which contains the `200.html` shell. Existing files are served directly, extensionless paths fall back to `200.html`, missing files with an extension return 404, and `/api/*` never falls back to HTML. A missing shell returns 503, and a file or shell larger than 16 MiB returns 413. The shell is served with `Cache-Control: no-cache`, assets under `_app/immutable/` are cached as immutable, and SPA error responses use `no-store`. Errors never reveal local filesystem paths.

### Compression

Clients that send `Accept-Encoding: gzip` get gzip for the text assets under `_app/immutable/` (compressed once per version of the file and kept in memory; a request that arrives during that compression gets the plain file) and for `GET /api/catalog`, `/api/study/state`, `/api/study/notes` and `/api/study/flashcards` when the body is at least 1 KiB. These responses carry `Vary: accept-encoding`, and compressed JSON has no `Content-Length`. Compression is opt-in per route: media, ranges, covers, avatars, backups, search and account responses are never compressed, so no compressed body contains a credential or echoes the request. This holds as long as a reverse proxy in front does not compress on its own; the provided Caddyfile does not.

### Capacity

The server answers `503` instead of queueing without limit. It runs up to 32 blocking tasks (database, files), 64 asset, 16 shell and 32 media streams (16 per account) at once. A stalled SMB stream holds about 1.5 MiB. Password hashing (64 MiB each) and FFmpeg transcodes are limited to 4 each.

## Health & Authentication Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/healthz` | Public | Database readiness and running version: `{"status":"ok","version":"..."}` (`dev` on source builds) |
| `POST` | `/api/login` | Public (same origin) | Authenticates `{ "username": "...", "password": "..." }`; returns `{ user_id, username, display_name, is_admin, must_change_credentials, can_transcribe, can_use_ai }` and sets the session cookie. Throttled attempts return `429` |
| `POST` | `/api/logout` | Public (same origin) | Clears the cookie and returns an empty `204`, revoking the session if present. Returns `503` when the server is busy and `500` when the session could not be deleted; in both cases the session is still valid and the cookie is kept |
| `GET` | `/api/me` | Session | Returns `{ user_id, username, display_name, is_admin, must_change_credentials, can_transcribe, can_use_ai, avatar_version }`; the two permissions are effective values and are always `true` for administrators. `avatar_version` is the image mtime version, `null` when none exists, or omitted when no blocking worker is free. `401` without a valid session, `503` when the session could not be read, which does not end it |
| `POST` | `/api/account/credentials` | Session (same origin) | Accepts `{ "current_password": "...", "username": "...", "password": "..." }`, updates credentials, revokes older sessions, and returns the account with a new session cookie, including effective `can_transcribe` and `can_use_ai`; `422 invalid_credentials_format` for a rejected value |
| `PUT` | `/api/account/profile` | Session (same origin) | Sets the display name `{ "display_name": "..." }` (up to 80 characters; `null` or blank clears it) and returns the account; `422 invalid_display_name` for a rejected value |
| `GET` | `/api/account/sessions` | Session | Lists the account's open sessions: `{ items: [{ session_id, created_at, last_seen_at, expires_at, user_agent, is_current }] }` |
| `DELETE` | `/api/account/sessions/{id}` | Session (same origin) | Signs out one of the account's own sessions; returns `{ "revoked": true }`, or `404` when it is not one of them |

Readiness uses a separate read-only SQLite connection that waits at most 500 ms on a lock, so it does not queue behind the shared database connection that scans and writes hold. A missing, unreadable or incompatible database returns `503 {"status":"unavailable"}`, and so does a server with no spare capacity for blocking work. Responses carry `Cache-Control: no-store`.

When the database has no administrator, first start may create temporary credentials (`admin/admin`), and only when the server listens on a loopback address. The account then has `must_change_credentials: true`, and every protected endpoint except `GET /api/me` and `POST /api/account/credentials` returns `403 credentials_change_required` until the password changes. Creating the first administrator on a non-loopback listener requires explicit bootstrap credentials; an existing eligible administrator starts without them, but one still marked for a credential change blocks network startup.

Failed login attempts are limited to 5 per 60 seconds per client address; up to 30 sign-ins in that window that succeed, or that the server refuses with `503` before a decision, do not count. The address is the socket peer or, when that peer is listed in `TRUSTED_PROXY_IPS`, the first untrusted address in `X-Forwarded-For` read right to left. `X-Real-IP` is ignored. Proxy setup is in [Distribution & Operations](../operations/distribution.md#reverse-proxy-and-login-rate-limiting).

## Database Compatibility & Migration

Before bootstrapping or running migrations, the server checks for legacy Go database signatures (`users`, `sessions`, `schema_migrations`). If it finds them, it exits with `legacy_go_database_requires_migration: back up the database and migrate it before using the Rust server`. It does not create `admin/admin` or overwrite data. `learnvault-server migrate-go` converts a legacy database and takes a backup first (see [the migration guide](../operations/migration-go-to-rust.md)).

## Catalog, Courses & Media

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/catalog` | Session | Returns top-level course nodes (`role: course` with opaque `course_id` and `title`), with modules, lessons, and materials. Carries a weak content `ETag` (the same for plain and gzip bodies) and `Cache-Control: private, no-cache`; a request with a matching `If-None-Match` (weak comparison, lists and `*`) gets `304 Not Modified` with an empty body |
| `POST` | `/api/admin/courses` | Admin Session | Accepts `{ "path": "..." }` or `{ "folder": "..." }` (under `--library-root`) to register a course folder. Path must exist, be readable, and not be a symlink; an exact duplicate is `400 course_already_registered` and a path that is a parent or child of a registered course is `409 overlapping_course` |
| `DELETE` | `/api/admin/courses/{id}` | Admin Session | Unregisters a course folder without deleting course files or study progress |
| `POST` | `/api/admin/catalog/rescan` | Admin Session | Explicitly rescans all registered courses in a preserving manner: registers new files, confirms known ones, marks missing ones without deleting records. Without `Prefer: respond-async`, returns the result synchronously; with that preference, returns `202 { "id": "..." }` and a same-origin `Location` for polling |
| `GET` | `/api/admin/catalog/rescan/{id}` | Admin Session | Returns `{ "complete": false }` while pending, then `{ "complete": true, "result": ... }` or a stable error. Unknown or expired IDs return `404`; terminal results are in-memory and retained for up to five minutes |
| `GET` | `/api/indexing` | Session | Returns the current indexing job: `status` (`idle`/`running`/`done`/`cancelled`/`error`), `started_at`, `finished_at`, `changed_at` (end of the last run that left the catalog different; a run that finds nothing keeps it), `checked_at` (server time of the answer), `progress` (`files_seen`, `added`, `changed`, `removed`, `moved`, `probed`), course counters, `cancelable`, and a stable `last_error` code. `probed` counts media rows whose duration or page count a committed probe batch already stored, so it advances while a long course is still being probed. Every course is catalogued and playable before the first cover or duration is read; the completed-course counter advances in that second step. Manual rescans publish progress here while registered local courses are being scanned; their terminal response is kept on the job route above. |
| `POST` | `/api/indexing/cancel` | Admin Session | Cancels a running automatic indexing job. Returns `{ "cancelled": true }`, or `409` when no cancellable job is active, including during a manual catalog rescan |
| `PUT` | `/api/admin/courses/{id}/cover` | Admin Session | Saves custom course cover (raw image body up to 4 MiB; PNG/JPEG/WebP). Returns `{ "cover_version": <timestamp> }` |
| `DELETE` | `/api/admin/courses/{id}/cover` | Admin Session | Removes custom cover image atomically without modifying course folder. Returns `{ "removed": bool }` |
| `PUT` | `/api/admin/courses/{id}/description` | Admin Session (same origin) | Sets the course description `{ "description": "..." }` (up to 2000 characters; `null` or blank clears it), for local and remote courses. Returns `{ course_id, description }`; `404 course_not_found` or `422 invalid_description` |
| `PUT` | `/api/admin/courses/{id}/title` | Admin Session (same origin) | Sets the title shown for a course `{ "title": "..." }` (up to 200 characters on one line; `null` or blank goes back to the folder name), for local and remote courses. The folder is not renamed. Returns `{ course_id, title }`; `404 course_not_found` or `422 invalid_title` |
| `GET` | `/api/courses/{id}/cover` | Session | Serves custom course cover with appropriate `Content-Type` and `Cache-Control: private, no-store` |
| `GET`, `HEAD` | `/api/media?course=...&path=...` | Session | Streams approved media file with HTTP Range support (`200`/`206`/`416`) |
| `GET` | `/api/admin/media/{id}/impact` | Admin Session | Queries impact of removing media: `{ media_id, relative_path, availability, progress_owners, already_removed }` |
| `DELETE` | `/api/admin/media/{id}` | Admin Session | Explicitly removes media from catalog (permanent tombstone). Requires `{ "confirm_progress": true }` if progress exists |

Each course node also includes `scan_status`: `not_started` when no durable scan attempt exists, `incomplete` when the latest attempt failed or did not cover the whole course, and `complete` only after a successful full scan. This is independent of the catalog-level `complete` coverage flag. Incomplete scans preserve previously indexed media; only a complete scan can establish that a course has no lessons.

### Catalog Organization

A module directory that contains videos becomes a collapsible module with one lesson per video. Other files in it stay available as materials, and matching subtitles stay with the lesson video. The catalog retains intermediate folders at any depth. Automatic order compares numbers naturally (`2` before `10`) and ignores case and accents (`Módulo 00` before `Modulo 04`); saved manual ordering still takes precedence.

With no registered courses, the catalog is empty. `LIBRARY_DIR` / `--library-root` seeds a new deployment once, when no registry exists. Courses come from eligible top-level directories; hidden and system folders (`.*`, `@eaDir`, `$RECYCLE.BIN`, `System Volume Information`) and folders that cannot be opened as a course root are skipped. If a folder has 2 to 100 detected nested courses and at least one registers, the registered nested courses replace the parent. If no folder registers, a recognized media or material file directly in the root triggers the legacy `library-1` course, and the server also tries that legacy seed if it cannot list the root. Otherwise an empty root registers nothing. Administrators import folders added later.

The scanner reads directory metadata and does not follow symbolic links. It skips temporary download directories, detects media, subtitles and documents, and treats a `.ts` file as video only if it is at least 1 MiB, so TypeScript files are not mistaken for video.

### Automatic Indexing

The server indexes registered courses in the background, outside the request path. A filesystem watcher debounces bursts of events, and a reconciliation every five minutes covers network mounts where events are unreliable. One scan runs at a time. The background job waits for a running manual operation. A manual rescan, a source scan, a source removal and a restore stop a running automatic job (between two files) and take over; it runs again afterwards. A manual rescan that overlaps another scan returns `409 rescan_in_progress`; the other three return `409` without a code.

Each course is scanned without holding the database and applied in its own transaction. The database lock and the heavy-work permit are released between courses, so API requests are not blocked for the length of the library scan. `GET /api/indexing` exposes the job state, file counts, course progress, timestamps and a stable error code. Cancelling stops before the next course and keeps the courses already committed.

Detection is incremental: a known path is compared by size and mtime, and a sampled SHA-256 (both ends plus the length) separates a real content change from a mere timestamp touch. A file that appears at an unknown path matches a missing row by content hash (or by size and mtime when the hash is unavailable) and keeps its `media_id`, notes, bookmarks, and progress; ambiguous matches are refused instead of guessed. Files that disappear are marked `availability: missing`; no scan deletes rows, notes, bookmarks, or progress history. The read-only guarantee is unchanged: the scanner and the hash only read course files.

The desktop app has no background indexer; it keeps the explicit rescan command.

In the desktop app, `learnvault-media://localhost/<media-id>` serves media and subtitle files by opaque ID. `GET` and `HEAD` support single ranges. On Windows the SPA uses `http://learnvault-media.localhost/<media-id>`.

### Custom Covers

The application stores a custom cover itself: on the server in `covers/<id>.cover` next to `courses.json`, on desktop in the application data directory. Course folders stay read-only. PNG, JPEG and WebP are accepted, checked by magic bytes, and written atomically through a temporary file and `rename`.

Top-level course nodes carry `cover_version` when a cover exists, and the SPA appends it as `?v=` to bust its cache. A missing cover or unknown course ID returns `404` with an empty body.

## On-demand Transcription

Server only, for lessons of local courses, and only when the operator
[configured it](../operations/distribution.md#on-demand-transcription). `{id}` is the lesson's
`media_id`. Every route needs a session without a pending credential change (`401` with an empty
body, `403 credentials_change_required`) and can answer `503` when the server is busy. An unknown
lesson and a course the account was not granted answer alike. Errors are `{ "error": "<code>" }`.
Responses are `private, no-store`.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/media/{id}/transcription` | Session | Status object below. `404 media_not_found` |
| `POST` | `/api/media/{id}/transcription` | Admin, or `can_transcribe` with course access (same origin) | Body `{ "language": "auto" }`; `{}` means `auto`. Starts a job and returns `202` with the status object |
| `DELETE` | `/api/media/{id}/transcription` | The job's starter or an admin (same origin) | Cancels the running job. Answers `204` after its process ended. `404 no_job`, `404 media_not_found`, `403 transcription_not_permitted` |
| `GET` | `/api/media/{id}/transcription.vtt` | Session with course access | The finished track as `text/vtt; charset=utf-8`. `404 track_not_found` |
| `DELETE` | `/api/admin/media/{id}/transcription` | Admin Session (same origin) | Deletes the finished track and its search entries. `204`, `404 track_not_found`, `403 transcription_not_permitted` |

Status object:

```json
{
  "available": true,
  "can_generate": false,
  "languages": ["auto", "de", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "ru", "zh"],
  "track": { "language": "pt", "created_at": 1767000000, "url": "/api/media/{id}/transcription.vtt" },
  "job": { "percent": 45, "language": "auto", "can_cancel": true },
  "last_error": null
}
```

- `available`: transcription is configured and this account may use it.
- `can_generate`: a start would be accepted when no other job is running. It is `false` while this
  lesson has a job, when the lesson has a `.vtt` or `.srt` with cues, when the file is missing,
  removed or remote, and for non-admins once a track exists. Only an admin regenerates, and the old
  track stays until the new one is ready.
- `track`: the finished track, or `null`. It is `null` while the file is missing and is deleted when
  the file's content changes. A renamed file keeps it. It stays selectable if a subtitle file is
  added later. `language` is the requested code, or the detected one for `auto` (`auto` when
  `whisper-cli` reported none).
- `job`: the running job of this lesson, or `null`. `percent` is `0` while the audio is extracted.
  Poll this route for progress.
- `last_error`: why the last job of this lesson ended without a track, or `null`. It is kept in
  memory until the next start: `source_changed`, `audio_extraction_failed`, `audio_too_large`,
  `transcription_failed`, `output_too_large`, `no_speech`, `timed_out` or `internal_error`.
  Cancelling is not an error.

`POST` refusals, in the order they are checked: `403 csrf_failed`, `400 invalid_request`,
`404 media_not_found`, `501 transcription_unavailable`, `403 transcription_not_permitted`,
`422 invalid_language`, `422 unsupported_media`, `409 subtitle_exists`, `409 track_exists`,
`409 transcription_busy`. The busy answer names the running lesson only to an account that may see
its course, and `running` is `null` otherwise:

```json
{
  "error": "transcription_busy",
  "running": { "media_id": "...", "course_id": "...", "lesson_title": "...", "percent": 45 }
}
```

## Remote Course Sources (WebDAV and SMB)

A remote source is a read-only course tree served by WebDAV or SMB. Administrators configure it
with `dav://`, `davs://`, `http://`, `https://` or `smb://`; `dav` maps to `http` and `davs` to
`https`. URLs with embedded credentials, a query string or a fragment are rejected, and every
source URL is limited to 2048 characters. A WebDAV base path always ends in `/`. TLS certificates
are always verified; there is no option to accept an invalid certificate. Redirects are refused so
the `Authorization` header never reaches another host. `dav://` and `http://` send Basic
credentials without transport encryption, so use them only on a trusted private network; prefer
`davs://`/`https://`. WebDAV and SMB reject IPv4 addresses in `0.0.0.0/8`, link-local
(`169.254.0.0/16`) and multicast addresses, and the limited broadcast address. They also reject IPv6
link-local, multicast and unspecified addresses, and apply the IPv4 rules to IPv4-mapped IPv6
addresses. A rejected literal host in the URL produces `unsafe_source_target`. A hostname lookup
with any rejected address fails the connection and is reported as `unreachable` for WebDAV or
`denied` for SMB. Loopback and private LAN addresses are allowed, because a source on the same
network is the normal deployment. WebDAV connects directly to a validated address and ignores
`HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY`.

SMB sources use `smb://host[:port]/share/path`. The share is mandatory; `.`/`..` segments, encoded
separators and control characters are rejected before they become a UNC path. The server is
contacted on TCP/445 unless the URL names a port, with NTLM authentication and SMB signing support, and SMB3 encryption is used
when the server requires it. Kerberos is not supported in this build. DFS referrals are disabled so
credentials stay on the configured server instead of following a referral to another host.

Discovery uses `PROPFIND` with `Depth: 1` over WebDAV and directory enumeration over SMB; the tree
is walked through the read-only `CourseSource` abstraction (the local filesystem has a reference
implementation parity-tested against the local scanner), with hidden and temporary directories,
symlinks and the media classification rules identical to the local scanner. Media bytes are read
with a single `Range` over WebDAV (a server that ignores `Range` is rejected instead of streaming
the wrong span) or ranged SMB reads. Only `PROPFIND`, `GET` and read-only SMB operations are ever
issued: the remote server is never written, renamed or deleted.

A `CourseSource` walk descends at most 32 directory levels (deeper folders count as inaccessible)
and rejects a scan of more than 200,000 accepted files. A `read_range` call returns at most 8 MiB.
A single WebDAV or SMB directory listing is limited to 100,000 entries. Registered local folders use
the local scanner instead. A connection attempt times out after 10 seconds and each listing or read
block after 30 seconds; the whole remote walk is limited to 600 seconds and a connection test to
20 seconds.

Configuration lives in `sources.json` next to the database, next to `courses.json`. Passwords are
encrypted at rest with ChaCha20-Poly1305 under a 32-byte key in `sources.key` (`0600`), created on
the first save. The API never returns the password or the ciphertext, only `has_password`. A
missing or replaced key leaves the source listed with `credential_error: true`; the original
ciphertext is preserved until the key is restored.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/admin/sources` | Admin Session | Returns `{ sources: [{ id, name, url, username, has_password, credential_error }] }`; never returns the secret |
| `POST` | `/api/admin/sources` | Admin Session | Accepts `{ name, url, username?, password? }` and returns `201` with the sanitized source; a source with the same normalized URL and username returns `409 duplicate_source` |
| `DELETE` | `/api/admin/sources/{id}` | Admin Session | Removes the source configuration and detaches its roots (their media returns to the source library); returns `{ removed: bool }` and touches no remote file |
| `POST` | `/api/admin/sources/{id}/test` | Admin Session | Validates reachability and authentication with a root listing (`PROPFIND` or SMB directory enumeration); returns `404` (empty) for an unknown source, and otherwise HTTP `200` with `{ ok: true, entries }` or `{ ok: false, error }` for a failed probe too (`unreachable`, `denied`, `not_found`, `invalid_response`, `limit_exceeded`, `credentials_unavailable`, `invalid_source`, `timeout`). Needs the same origin |
| `POST` | `/api/admin/sources/{id}/scan` | Admin Session | Walks the remote tree and applies it to the catalog as a course; returns the same rescan counters as the local rescan |
| `GET` | `/api/admin/sources/{id}/browse?path=` | Admin Session | Lists one folder level of the source (`path` is relative, empty for the source root): `{ path, folders: [{ name, path, state }], media_files, other_files, truncated }`. `state` is `root`, `inside_root`, `contains_root` or `free`. Ignored folders are hidden and at most 2000 folders are listed (`truncated`). A path is relative, `\` is read as `/`, and an unclean one (`..`, absolute, `//`, a drive prefix, NUL, over 1024 characters) returns `400 invalid_path`; a missing folder returns `404 not_found`, unreadable credentials `400 credentials_unavailable`, a source that cannot build a client `400 invalid_source`, and a remote failure `502` or `504` with the same sanitized codes as the connection test |
| `GET` | `/api/admin/sources/{id}/roots` | Admin Session | Lists the folders chosen as courses: `{ roots: [{ id, name, path }] }` |
| `POST` | `/api/admin/sources/{id}/roots` | Admin Session | Accepts `{ path, mode }` with `mode` `course` (the folder is a course) or `children` (every folder directly inside is a course). The folder must exist on the source. `course` on an ignored folder (such as `temp`) or on an empty path returns `400 invalid_path` (use `children` at the source base to create roots below it); more than 100 folders in `children` return `400 too_many_folders`. Returns `201 { created, skipped }` where `skipped` lists `{ path, reason }` (`overlaps_existing_root`, `invalid_path`, `invalid_root` or `unavailable` when a database failure stopped the rest); a single `course` that cannot be created returns `409` with the reason. Changing requests need the same origin |
| `DELETE` | `/api/admin/sources/{id}/roots/{root_id}` | Admin Session | The folder stops being a course of its own and its media returns to the source course; returns `{ removed: true }`, `404` when the root does not belong to that source, and touches no remote file |

A scanned source appears in `GET /api/catalog` as a top-level `course` node with the source's
opaque `id`; `GET`/`HEAD /api/media?course=<source-id>&path=<relative-path>` streams its bytes with
`206` ranges. Only paths already present in the catalog are proxied to the remote server. Remote
courses have no custom cover, manual ordering or on-demand transcoding yet. Search covers their course and
lesson titles.

`POST /api/admin/catalog/rescan` rescans only the local courses (and answers `400 no_courses_registered` when none is registered). The SPA requests `Prefer: respond-async`, then polls the job-specific route until the local result is terminal before calling `POST /api/admin/sources/{id}/scan` for each source whose password can be read. It accepts a synchronous `200` from older servers and treats the no-local-courses response as fine when remote sources exist, so a server with only remote sources can still be refreshed from the library page.

The server also reads remote sources by itself: the first round starts 30 seconds after startup, sources are scanned one after another with a 5 second pause after each attempt, and the server sleeps an hour after each round. A source whose credentials cannot be read waits for the next round; while a scan holds the shared lock, the round asks again every minute. A walk lists up to 8 folders at once and is limited to 600 seconds (a share of about 3,300 folders and 16,000 files took 72 seconds over SMB on a home LAN); the HTTP timeout of both scan endpoints is 610 seconds. A reverse proxy in front of the server needs a read timeout at least that long for the manual refresh; the automatic hourly refresh does not go through it.

A source that is a whole library (categories, sub-categories, then courses) is split into one course per
course folder by its scan (`course_detect`, ADR 0004). The detector looks at the folders that contain media
and at the numbering of folder names. A folder holds courses, instead of being one, when it has no media of
its own, at least two levels of media-bearing folders below it, and either fewer than half of its media-bearing
subfolders are named like modules ("01 Intro", "Module 15", "Lesson 41") or one of them already holds courses.
Files under a root the administrator chose are left alone. Nothing is promoted when the scan could not read
some folders or when more than 100 courses would be found. A folder removed with `DELETE .../roots/{root_id}`
is remembered (`library_root_dismissed`) and is not found again; choosing it again forgets that. A source that
is one course, or has media at its top level, is not split.

A source can be split into several courses by choosing folders as roots (ADR 0004). Choosing a folder
moves its already scanned media to a course of its own and every later scan of the source is applied
per root, so progress, notes and flashcards follow each lesson. In `GET /api/catalog` each root is a
top-level `course` node with its own opaque `id`. Every course that lives on a remote source (a root or
the source itself) carries `remote: true`; local courses have no such key, and the SPA does not offer
them the local-only actions (cover, lesson order, removal from the registry). The tree of a root starts at its own folder, so
the folders above it never appear, while every file keeps its path relative to the source (the path
media requests use). The title is the folder name, with as many parent folders in parentheses as it
takes to tell roots of a source apart (`Redes (Pentest)`), counted only among the roots the user can
see. The rest of the source stays a course with the source's `id` only while it still holds a file,
and an unreadable area outside every root still makes `complete` false. Per-user access is decided
by the id of each course: a user who had the source when a root was chosen receives that root, one
granted only a root never sees the rest of the source, and a user granted the source later must be
granted each root by its own id. `GET`/`HEAD /api/media?course=<root-id>&path=` streams
through the owning source and only finds files inside the root's folder. A scan applies each chosen
folder and the rest of the source as separate libraries, each in its own transaction: if one fails
the others are still applied and the request reports the failure, and the next scan converges.

## Study Progress, Focus & Gamification

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/study/capabilities` | Session | Returns supported study capabilities |
| `GET` | `/api/study/recent` | Session | Returns recently studied lessons |
| `GET` | `/api/study/progress?media_id=<id>` | Session | Returns `{ media_id, position_seconds, completed, updated_at, recorded }` for one lesson (`recorded: false` and a null `updated_at` when none exists); `404 media_not_found` for an unknown or inaccessible lesson |
| `POST` | `/api/study/position` | Session | Records the resume position `{ "media_id", "position_seconds" }`; completion is preserved |
| `POST` | `/api/study/completed` | Session | Sets completion `{ "media_id", "completed", "elsewhere"? }`. `elsewhere: true` is for a lesson studied somewhere else: the row keeps its instant, or `0` when there was none, and no streak, mission or XP changes |
| `GET` | `/api/study/summary` | Session | Streaks and activity: `{ current_streak, longest_streak, today, today_active, at_risk, week_active_days, completed_lessons, days: [{ day, active }], active_days_year }` |
| `GET` | `/api/focus/sessions` | Session | Lists the user's focus sessions |
| `POST` | `/api/focus/sessions` | Session | Records a focus session `{ id, kind, planned_seconds, actual_seconds, completed, started_at, ended_at }`; `actual_seconds` must fit in `ended_at - started_at`, and only focus sessions of at least 300 actual seconds grant XP or count toward focus missions |
| `GET` | `/api/focus/summary` | Session | Focus totals, completion rate, best day, and per-day minutes |
| `GET` | `/api/rewards/summary` | Session | XP, completed lessons, weekly goal, and daily missions |
| `POST` | `/api/rewards/missions/{mission_id}/claim` | Session | Claims a daily mission reward; returns `{ "claimed": <bool> }` |
| `GET`, `PUT` | `/api/rewards/weekly-goal` | Session | Reads the weekly goal, or sets it with `{ "weekly_goal": <n> }` |
| `GET`, `PUT` | `/api/rewards/daily-focus-goal` | Session | Reads the daily focus goal, or sets it with `{ "daily_focus_minutes": <n> }` (5 to 600, default 50); `422 invalid_daily_focus_goal` outside that range |
| `GET` | `/api/study/favorites` | Session | Lists favorite courses and lessons |
| `POST` | `/api/study/favorites/course` | Session | Sets or clears a course favorite `{ "course_id", "favorite" }` |
| `POST` | `/api/study/favorites/lesson` | Session | Sets or clears a lesson favorite `{ "media_id", "favorite" }` |
| `GET`, `PUT` | `/api/player/preferences` | Session | Reads or writes the user's playback preferences |

## Notes & Flashcards

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/study/notes` | Session | Lists the user's notes; `?media_id=` filters one lesson |
| `POST` | `/api/study/notes` | Session | Creates a timestamped note `{ media_id, position_seconds, content }` |
| `PUT` | `/api/study/notes/{id}` | Session | Updates note text `{ content }` |
| `DELETE` | `/api/study/notes/{id}` | Session | Deletes a note |
| `GET`, `POST` | `/api/study/bookmarks` | Session | Lists lesson bookmarks (`?media_id=`, or up to 100 cross-course items when omitted) or creates one `{ media_id, position_seconds, label }` |
| `DELETE` | `/api/study/bookmarks/{id}` | Session | Deletes a bookmark |
| `GET`, `POST` | `/api/study/pdf-annotations` | Session | Lists (`?media_id=`, or up to 100 cross-course items when omitted) or creates PDF highlights, underlines and notes `{ media_id, page, kind, color, rects, quote?, ... }` |
| `PUT`, `DELETE` | `/api/study/pdf-annotations/{id}` | Session | Changes the color or note of an annotation, or deletes it |
| `GET` | `/api/study/flashcards` | Session | Lists the user's flashcards; `?media_id=` filters one lesson |
| `POST` | `/api/study/flashcards` | Session | Creates a spaced repetition flashcard `{ media_id, front, back, position_seconds? }` |
| `PUT` | `/api/study/flashcards/{id}` | Session | Edits `{ front, back }`; the review schedule is kept |
| `GET` | `/api/study/flashcards/due` | Session | Returns `{ "due": <n> }` for the session user's cards due now |
| `GET` | `/api/study/flashcards/{id}/reviews?limit=<n>` | Session | Returns the card's recent reviews, newest first |
| `POST` | `/api/study/flashcards/{id}/review` | Session | Records flashcard review grade and calculates next interval |
| `POST` | `/api/study/flashcards/{id}/suspend` | Session | Suspends or resumes a card `{ "suspended": <bool> }`; a suspended card keeps its history and leaves the due count. Not synced to other devices |
| `POST` | `/api/study/flashcards/{id}/reset` | Session | Makes the card new again: interval 0, due now, no lapses. The review history is kept |
| `POST` | `/api/study/flashcards/{id}/undo` | Session | Removes the latest review and restores the schedule it replaced; `409 no_review_to_undo` when there is none |
| `GET` | `/api/study/flashcards/stats` | Session | Counts reviews on accessible courses: `{ today, week, month, year, total }` (`week` starts on Monday; `month` and `year` are the last 30 and 365 days) |
| `DELETE` | `/api/study/flashcards/{id}` | Session | Deletes a flashcard |

Notes, bookmarks and flashcards accept `position_seconds` from 0 to 86400 (`422` otherwise) and their JSON bodies up to 64 KiB; a larger body is `413 {"error":"payload_too_large"}`. Reviewing a card that is not yet due records the review but keeps its interval and due date (only `again` resets it). `GET /api/study/flashcards` and `/due` skip cards of unregistered courses.

A card may carry `position_seconds` (the lesson moment it came from), returned on every card, and stays linked to its lesson through `media_id`. Each review appends a history row with the rating, the previous interval and the next due date, in the same transaction that updates the schedule.

The history endpoint is owner-scoped and read-only. `limit` defaults to 20 and is capped at `MAX_FLASHCARD_REVIEWS` (100). The response is `{ "items": [{ "review_id", "card_id", "rating", "previous_interval_days", "next_due", "reviewed_at" }], "total": <n> }`, where `total` counts every review in the log. The due count uses the same predicate as the review queue (`next_due <= now`) skips suspended cards, and only counts lessons the session user may still open; cards that were never reviewed are included.

## AI Study Help

Optional and off by default: it exists only when the server has `AI_BASE_URL` and `AI_MODEL` (see [configuration](../operations/distribution.md#ai-study-help)). An account may use it when it is an administrator or has `can_use_ai`, and only for lessons of courses it may open. The desktop application does not offer it. Conversations are not stored; the client keeps the turns and saves notes and flashcards with the usual study routes.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/ai?media_id=<id>` | Session | Returns `{ "available": bool, "host": string \| null, "transcript": bool \| null }`. `available` is true when the server is configured and the account may ask; only then is `host` the destination (`host` or `host:port`) that receives lesson text, to be shown before the first question. `media_id` is optional; with it and `available`, `transcript` says whether the lesson has one, and an unknown or ungranted lesson is `404 media_not_found` |
| `POST` | `/api/ai/ask` | Session (same origin) | Accepts `{ "media_id", "question", "position_seconds"?, "history"?: [{ "role": "user" \| "assistant", "content" }] }` and streams the answer as server-sent events |
| `POST` | `/api/ai/flashcards` | Session (same origin) | Accepts `{ "media_id", "position_seconds"? }` and returns `{ "cards": [{ "front", "back" }] }` with 1 to 5 suggestions, 1 to 4,000 characters a side. Nothing is saved |

`question` has 1 to 2,000 characters after trimming. `history` has at most 12 turns, oldest first; the server sends the newest ones that fit in 8,000 characters. `position_seconds` is a non-negative integer (default `0`). The body limit is 64 KiB.

The answer is `200 text/event-stream`. It uses `POST`, so read it with `fetch`, not `EventSource`. Each event is one `data:` line holding JSON; other lines, including `:` keep-alive comments, carry nothing:

```text
data: {"type":"delta","text":"Ownership moves the value "}

data: {"type":"delta","text":"[02:15]."}

data: {"type":"done","truncated":false}
```

The last event is `done` (`truncated` is true when the model stopped at its length limit) or `{"type":"error","error":"<code>"}`. A stream that ends without either was cut off. Closing the request cancels the upstream call. Answers cite moments as `[mm:ss]`, where minutes go past 59 (`[75:09]`); the text is untrusted, so make only times inside the lesson seekable and render it without raw HTML or remote images.

Errors are `{"error":"<code>"}` with `Cache-Control: private, no-store`:

| Status | Code | Meaning |
| --- | --- | --- |
| `401` | (empty body) | No session |
| `403` | `credentials_change_required`, `csrf_failed`, `ai_forbidden` | The account may not ask, or the origin differs |
| `404` | `ai_not_configured`, `media_not_found` | AI is off, or the lesson is unknown, removed, unavailable or not granted |
| `413` | `payload_too_large` | Body over 64 KiB |
| `422` | `invalid_ai_request`, `no_transcript` | Bad or out-of-range body, or the lesson has no indexed subtitle or transcript |
| `429` | `ai_request_in_progress`, `ai_busy` | This account already has a request in flight, or the server has four. Answered at once, never queued |
| `502` | `ai_upstream_failed`, `ai_response_too_large`, `ai_invalid_response` | The upstream was unreachable, refused, redirected or malformed; sent over 2 MiB; or returned no usable cards |
| `504` | `ai_upstream_timeout` | The upstream was silent for 120 s or took over 300 s |
| `503` | | The server has no free worker, as on other routes |

`ai_upstream_failed`, `ai_upstream_timeout` and `ai_response_too_large` can arrive as an HTTP error or, once the stream started, as its last event.

The transcript is one track: the first sidecar subtitle of the lesson (by path) with indexed cues, else the track generated for the video. A transcript of up to 12,000 characters is sent whole; a longer one is cut to the cues around the current position and, for questions, around those matching its words.

## Offline Sync

The desktop keeps an offline queue and reconciles it with the server through an operation
journal with a monotonic cursor. Superseded progress and preference operations are coalesced.
The authenticated session determines the owner, and no endpoint accepts an `owner_id`. Sync
transfers progress, notes, bookmarks, flashcards and their reviews, and playback preferences.
Media files stay in the course library.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/api/sync/push` | Session | Accepts `{ "device_id": "...", "operations": [...], "protocol": 2 }` (`protocol` optional) and applies each new operation, returning `{ protocol, applied, duplicated, rejected, cursor, results }`. When `protocol` is `2`, each operation reports its own status (`applied`, `duplicate`, `forbidden`, `rejected`) in `results` without failing the rest of the batch; without `protocol`, an operation referencing media outside the user's grants refuses the whole batch with `404 media_not_found`. A `device_id` with whitespace, control characters or path separators fails the push |
| `GET` | `/api/sync/pull?device=<id>&cursor=<seq>&limit=<n>` | Session | Returns `{ protocol, cursor, server_cursor, has_more, items }` (`limit` defaults to 100 and is clamped to 1-500; each item has `seq`, `op_id`, `device_id`, `client_at`, `payload`) with the operations after `cursor`, excluding the requesting device and, for non-admin users, operations on media of courses the user can no longer open (the cursor still advances past them). `server_cursor` is the owner's highest `seq`, letting clients detect a server restored from an older backup |
| `GET` | `/api/sync/media` | Session | Returns `{ protocol, items }` listing available media the session user may open (`media_id`, `course_id`, `path`, `size`, `hash`) for client-side sync matching. Only course-relative paths are returned; host filesystem paths never leave the server |

Writes made in a browser reach the journal too (ADR 0005). Once an owner has registered a device (any push
or pull registers it), the server records the owner's own study writes as operations of the reserved device
`server`, so a pull delivers them to the desktop; `server` is refused as a `device_id`. The first
registration also backfills what was written before (progress, bookmarks, flashcards without their review
schedule, preferences and notes that have no synced version yet). A newer `progress` replaces the older
ones of the same media and a newer `preference` the older ones, with `completed` staying set, so autosaves do
not grow the log; notes, bookmarks, flashcards, reviews and deletions are kept. Deletion tombstones and
idle devices older than 180 days are pruned on a best-effort basis, at most once per process per day (the owner's latest device is kept), and registering a device beyond 32 per owner forgets the least recently seen ones.

Each operation is `{ "op_id": "...", "client_at": <unix-seconds>, "payload": { "kind": ... } }`
with one of the payload kinds below:

| Kind | Fields |
| --- | --- |
| `progress` | `media_id`, `position_seconds`, `completed` |
| `note` | `note_id`, `media_id`, `position_seconds`, `content`, `created_at`, `updated_at` |
| `bookmark` | `bookmark_id`, `media_id`, `position_seconds`, `label`, `created_at` |
| `note_deleted` | `note_id` |
| `bookmark_deleted` | `bookmark_id` |
| `flashcard_created` | `card_id`, `media_id`, `position_seconds` (nullable), `front`, `back`, `created_at` |
| `flashcard_updated` | `card_id`, `front`, `back`, `updated_at` |
| `flashcard_deleted` | `card_id` |
| `flashcard_review` | `card_id`, `rating` (string `"again"` or `"good"`, object `{"grade":"hard"}` or `{"grade":"easy"}`), `reviewed_at` |
| `flashcard_review_undone` | `card_id`, `rating` (as in `flashcard_review`), `reviewed_at` of the undone review. Accepted, but no client sends it yet: an older peer refuses a batch or page that contains it |
| `preference` | `video_speed`, `audio_speed` (percent of normal), `subtitle_language` |

`op_id` is stable and globally unique: replaying a pushed operation is a duplicate and does
not repeat its effect. `seq` is the monotonic pull cursor, so a
device resumes from the last cursor it applied. A newer `progress` or `preference` operation replaces the older rows it supersedes under a new `seq`, inserted before the old rows are deleted, so incremental cursors keep working. Pulling excludes operations produced by the
requesting `device_id`, because that device already applied them locally.

Again and Good remain compatible with v0.9.6. Hard and Easy require an upgraded server
and desktop: v0.9.6 rejects the push or cannot read the pull page, so the outbox or cursor
stays unchanged. Upgrade both peers and sync again; do not reset the queue or cursor.

Conflict rules:

- **progress**: last write wins by `client_at`, with the position clamped to
  `[0, 86400]` seconds; completion is monotonic: no incoming sync operation clears it, even a newer one;
- **notes**: each synchronized version is identified by its `op_id`. The largest `op_id`
  (UUID v7, so the latest version) owns the note row and every other version is kept as a
  conflict copy with the deterministic id `<note_id>~<op_id>`. A deleted copy is not created again. No content is silently lost,
  and devices that saw the same versions converge on the same texts. Notes created before
  schema version 17 keep their row and never overwrite it;
- **flashcards**: last write wins by `updated_at`, where a create counts as its
  `created_at`; an older create or edit never overwrites a newer one, and an edit always
  preserves the review schedule (`interval_days`, `next_due`);
- **flashcard reviews**: identified by card, `reviewed_at` and `rating`, so a repeated one counts once,
  and scheduled in the order they were made, whatever the order of arrival. An undone review never comes
  back. A review whose card is still unknown stays journaled and is applied when the journal is pulled again from cursor 0;
- **preferences**: last write wins by `client_at`; speeds are clamped to 50–300 and an
  invalid subtitle language is skipped.

Every pushed `client_at` is clamped to the server receive time, so a device with a clock
far ahead cannot keep winning last-write-wins until the real clock catches up. A delete is never
clamped below the instant of the note or card text it deletes. Payload
instants (`created_at`, `updated_at`, `reviewed_at`) are reported by the device as-is.

Deleting a note, bookmark or flashcard creates a `note_deleted` / `bookmark_deleted` /
`flashcard_deleted` operation and a tombstone holding the delete instant; a create or
update whose own instant is not newer than the tombstone is skipped, so a row deleted on
one device is not resurrected by an older operation that arrives later. A delete does not remove a note or
card whose text is newer than it, and a deleted bookmark never comes back.

Applying the journal again from cursor 0 changes nothing ([ADR 0007](../architecture/adr/0007-sync-replay-from-zero.md)).

An operation that references media the server does not know is still recorded in the log
and applied when the media appears and the journal is pulled again from cursor 0; media that exists but is outside the user's course access
is refused as `404 media_not_found`. The push body accepts up to 200 operations and 4 MiB.

## Users, Avatars, Backup & Updates

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET`, `POST` | `/api/admin/users` | Admin Session | Lists users, or creates one `{ username, password, allowed_course_ids? }` |
| `PUT` | `/api/admin/users/{id}/courses` | Admin Session | Sets the courses a student may open |
| `PATCH` | `/api/admin/users/{id}` | Admin Session (same origin) | Changes `{ display_name?, disabled?, can_transcribe?, can_use_ai? }` and returns the user. Both feature permissions default to `false` for students and are always effective for administrators; changing a student permission applies to their next request, including an open session. Disabling an account ends its sessions; `422 cannot_disable_self` for your own; permission changes on an administrator return `403` |
| `DELETE` | `/api/admin/users/{id}` | Admin Session | Deletes a user |
| `GET`, `PUT`, `DELETE` | `/api/user/avatar` | Session | Reads (`Cache-Control: private, no-cache`, user-scoped `ETag`), replaces (raw image body up to 2 MiB) or removes the user's avatar |
| `PUT`, `DELETE` | `/api/admin/courses/{id}/order` | Admin Session | Saves or resets a manual lesson order for a course |
| `GET` | `/api/admin/backup` | Admin Session | Downloads a transactional backup of the database; non-administrators get `403`, and concurrent restores return `503` |
| `GET` | `/api/admin/backup/automatic` | Admin Session | State of the daily backup: `enabled`, `keep`, `copies`, `last_backup_at` (Unix seconds), `last_backup_name` and `last_error` (`backup_failed`, `backup_inside_courses` or `null`) |
| `POST` | `/api/admin/backup/encrypted` | Admin Session, same origin | Body `{ "passphrase": "..." }` (at least 12 characters, else `400 passphrase_too_short`). Returns `learnvault-backup-<ts>.lvbackup`, the same backup encrypted as described below. A database above 1 GiB gets `413 backup_too_large` |
| `POST` | `/api/admin/backup/restore` | Admin Session, same origin | Replaces the running database with the raw request body: a `.sqlite` backup or a `.lvbackup` file (up to 1 GiB plaintext plus the 66-byte `.lvbackup` envelope, else `413 backup_too_large`). For `.lvbackup`, send the passphrase percent-encoded (`encodeURIComponent`) in the `X-Backup-Passphrase` header. Returns `{ "restored": true, "safety_copy": "<file name>" }` |
| `GET` | `/api/update` | Session | Update check result `{ current, enabled, available, latest, releasedAt, url, changelog, checkedAt, error }`; `?force=1` or `?force=true` bypasses the interval for administrators only |
| `GET` | `/api/update/history` | Admin Session | Entries the Compose updater wrote to `update-history.json` on the data volume |
| `GET` | `/api/media/capabilities` | Session | Reports whether on-demand transcoding is available (`ffmpeg` found) |
| `GET`, `HEAD` | `/api/media/transcode?course=...&path=...` | Session | Streams a transcoded lesson video; `start` seeks and `reencode=true` forces H.264 encoding |

### Encrypted backups and restore

`.lvbackup` layout (all integers little-endian):

| Bytes | Content |
| --- | --- |
| 10 | Magic `LVBACKUP1\n` |
| 12 | Argon2id `m` (KiB), `t`, `p` as three `u32` (written as 65536, 3, 1; readers accept at most 131072, 10, 4) |
| 16 | Random salt |
| 12 | Random ChaCha20-Poly1305 nonce |
| rest | Ciphertext of the SQLite backup plus the 16-byte tag |

The key is `Argon2id(passphrase UTF-8, salt)`, 32 bytes. The first 50 bytes (the header) are the AEAD associated data, so editing any header byte or the ciphertext fails authentication. Salt and nonce come from the OS random source. A lost passphrase cannot be recovered.

Restoring a `.lvbackup` holds the whole file (up to 1 GiB) in memory, plus the Argon2 memory its header asks for: 64 MiB for files written by LearnVault, never more than 128 MiB. Only one backup or restore runs at a time.

Restore detects the magic: a `.lvbackup` is decrypted, anything else must start with `SQLite format 3`. Failures leave the running database untouched and return JSON `{ "error": code }`:

| Status | Code | Cause |
| --- | --- | --- |
| `400` | `backup_decrypt_failed` | Wrong or missing passphrase, tampered or truncated file (deliberately indistinguishable) |
| `400` | `backup_integrity_failed` | The backup's SQLite integrity check failed or the file is unreadable |
| `400` | `backup_schema_too_new` | Backup comes from a newer LearnVault |
| `400` | `backup_not_learnvault` | Not SQLite, or not a LearnVault schema |
| `400` | `backup_legacy` | Legacy Go database; use `migrate-go` |
| `403` | `csrf_failed` | Cross-origin request |
| `409` | none | A manual rescan or a source scan holds the rescan lock; retry later (automatic indexing gives way instead) |
| `413` | `backup_too_large` | Over 1 GiB (plus 66-byte `.lvbackup` framing limit) |
| `422` | `no_admin_user` | Restored database has no administrator account |
| `422` | `invalid_backup_database` | Non-loopback listener would restore default `admin/admin` or forced-change credentials |
| `503` | `server busy` | Server capacity saturated or another backup/restore is running |

On success the previous database is kept next to the live one as `<name>.rollback.<timestamp>.bak` (reported as `safety_copy`; delete it manually when no longer needed). If the previous database is damaged, the copy holds its raw bytes, with its write-ahead log in `<copy>-wal` when there is one, and the restore continues. Every session is deleted so everyone signs in again, and the response has the usual `private, no-store` policy. The course registry, ordering and remote-source files next to the database are not part of a backup and are not changed by a restore.

## Search

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/search?q=<text>&limit=<n>` | Session | Returns the session user's notes, flashcards and bookmarks (PDF annotations included), shared course/lesson title matches and matching subtitle cues, grouped as `notes`, `courses`, `lessons`, `flashcards`, `bookmarks` and `subtitles`. Courses from remote sources are included. Notes include a highlighted `snippet` and the lesson position; queries shorter than two characters return empty groups. |

The `subtitles` group lists cues from available, non-removed `.vtt` and `.srt` files sized at most 1 MB in registered local, WebDAV and SMB courses the caller can access. Remote subtitles are indexed during a source refresh within its existing time limit. Unreadable tracks and tracks that did not fit within the time limit are retried on a later refresh. Each entry has `cue_id`, `subtitle_name` (the subtitle basename), `media_id` (the owning lesson media), `course_id`, `course_title`, `lesson_path` and `lesson_title` of that owning lesson, `start_ms`, `end_ms` (milliseconds) and a highlighted `snippet`. Hits whose subtitle cannot be mapped to an available, non-removed owning lesson are omitted. Cues of [generated tracks](#on-demand-transcription) are listed too; their `subtitle_name` is the lesson's file name.
