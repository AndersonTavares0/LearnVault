# Security model

This document describes what the code enforces today, which tests back each guarantee, and which limits
are accepted on purpose. It covers the Rust server, the React SPA it serves, the Tauri desktop app, and
the shared core.

Security fixes target the latest release from the default branch. Report vulnerabilities through the
private channel described in [`.github/SECURITY.md`](../../.github/SECURITY.md); never open a public
issue.

## 1. Threat model

**Assets**

- Course files, which are read-only input and never a write target.
- Local account credentials and session cookies.
- Study data: progress, notes, PDF annotations, bookmarks, flashcards, reviews, preferences.
- The server filesystem layout outside the course library.
- The release channel used by the desktop updater.

**Adversaries considered**

- An unauthenticated client on the network.
- An authenticated user trying to read another user's data, a course they were not granted, or a file
  outside the library root.
- A crafted course tree: hostile file names, symlinks, junctions, oversized or malformed sidecars.
- A compromised or malicious dependency.
- Someone with access to a shared browser profile.

**Out of scope**

Host compromise, a malicious administrator (an admin can already read every course and manage every
account), traffic analysis, and denial of service beyond the request limits and rate limiting
described below. The desktop application is single-user and has no accounts.

## 2. Authentication and sessions

- Passwords are hashed with Argon2id at 64 MiB memory, 2 iterations, 1 lane, 32-byte output, stored as
  a PHC string. Verification returns a boolean and never leaks hash details
  (`crates/server/src/auth.rs`).
- Username and password bounds are validated before hashing, so oversized input never reaches Argon2.
- Every login runs the same-origin check and a per-source rate limit: 5 attempts per 60-second
  window, with the tracking table capped at 1024 sources. At capacity, the oldest non-throttled
  source bucket is evicted to admit a new source; throttled buckets stay in place. Excess requests
  receive `429 try again later` (`crates/server/src/state.rs`). A successful sign-in gives back only
  its own attempt, and so does one the server refuses with `503` without rejecting the password (together
  at most 30 per window), so people behind one address do not lock each other out while failed attempts
  stay counted, whichever account succeeds in between.
- The socket address is used unless the direct peer is in `TRUSTED_PROXY_IPS`. For a trusted peer,
  only `X-Forwarded-For` is used: the server walks the chain right to left, skips configured trusted
  proxy addresses, and selects the first untrusted address. `X-Real-IP` is ignored. Proxies must
  append the address they observed, and every trusted hop must be listed; if no usable untrusted
  address is present, the socket peer is used.
- A wrong username and a wrong password return the same generic `invalid credentials`, so the app
  does not reveal which accounts exist.
- Session tokens are 32 random bytes. Only the SHA-256 hash is persisted; the raw token exists only
  in the cookie.
- The cookie is `learnvault_session` with `Path=/; HttpOnly; SameSite=Strict`, plus `Secure` when the
  server is configured for TLS. The SPA cannot read it.
- Changing credentials deletes every session of that account and issues a fresh token, so a password
  change signs out other devices.
- An account with `mustChangeCredentials` can only reach the credential-change flow; other endpoints
  reject the session until the change is complete.
- Sessions carry an expiry, are filtered on every lookup, and expired rows are discarded. The window
  is 12 hours and slides: once half of it is consumed, a successful request moves `expires_at` forward
  by a full lifetime, so an active reader is not signed out mid-study while an idle session still dies.
  Expired rows are deleted when a new session is created, which keeps the table bounded without a
  background scheduler (`crates/core/src/auth.rs`, `crates/server/src/state.rs`).
- A `401` from any `/api` call other than `/api/login` raises `learnvault:session-expired`; the SPA
  re-reads the session and returns to the sign-in screen instead of showing stale or empty pages
  (`apps/web-next/src/lib/session-guard.ts`). Only a `401` from `/api/me` ends the session on screen; any
  other failure keeps it, or offers a retry when nothing is loaded yet.
- All tabs of a browser share one cookie, so another tab can sign in as someone else. A page belongs to the first
  account it saw until that account signs out there, and names it in `X-LearnVault-User` on every API call except
  `/api/me` and `/api/login`. The server compares it with the owner of the cookie before any handler runs and answers
  `409 account_changed` on a mismatch, so nothing of one account is written to, or read for, another. The header is a
  consistency check, never a credential: the cookie alone decides who is signed in, the header can only refuse, and
  requests without it (older clients, sync, media elements, scripts) work as before.
- After a mismatch, or when another tab announces a sign-in or sign-out through `localStorage`, the page asks
  `/api/me` who is signed in. A new account gets a new document, so no cache, queue or timer of the previous one
  survives in memory. If the previous account left unsaved lesson or note text, the page stops, says so without
  showing the text, and reloads only after an explicit discard; when that account signs in again, the text is back.
  Positions and focus sessions refused this way stay in the previous account's own queue
  (`apps/web-next/src/lib/transport.ts`, `apps/web-next/src/app/account-changed.tsx`).

## 3. CSRF and transport

- There is no CSRF token. Protection relies on three layers: `SameSite=Strict` cookies, a same-origin
  check on every state-changing handler (login, credentials, logout, user management, course access),
  and the absence of CORS headers.
- A request without a matching `Origin` is rejected with `403`, not accepted by default.
- Every `/api` response is `no-store` or `private, no-store`, with one exception: `GET /api/catalog` uses `private, no-cache` plus a content `ETag`, so the browser may cache it but must revalidate before every reuse. A `304` never carries data.
- Network deployments must terminate HTTPS at a reverse proxy. With TLS configured, cookies carry
  `Secure`.

## 4. Authorization and user isolation

- The owner is always taken from the session, never from a request body or query parameter. Handlers
  forward the authenticated `user_id` to the core.
- Study data is scoped per owner in the SQL itself (`WHERE owner_id = ?`), not filtered afterwards in
  the UI: progress, notes, PDF annotations, bookmarks, flashcards, review logs, favorites, focus
  sessions, and player preferences.
- Search returns notes only for their owner. Catalog results are limited to courses the user may
  access.
- Course access is per user. With no `user_course_access` rows the user sees every course (the "all courses"
  choice in Settings). With rows, only the listed courses, and the sentinel `__none__` means no access.
  The new-account form starts with no course selected, so a new student sees nothing until an admin grants access.
- Students have separate, administrator-managed `can_transcribe` and `can_use_ai` permissions, both off by
  default. The authenticated session reads their current values on each request; administrators always have
  both effective permissions. Course grants continue to apply independently, and account permissions stay
  in the server database rather than entering desktop sync payloads.
- A sync pull reads the caller's journal and excludes the requesting device's writes. For non-admins it
  skips operations that reference known media outside the current course grants and advances the cursor past
  them. A later grant can expose entries the device has yet to pass. Copies already pulled remain on the
  device (`crates/core`, `pull_operations_for_user`).
- Admin-only operations: listing, creating, and deleting users, setting course access, catalog
  rescan, course import and removal, covers, manual ordering, media impact and removal, and database
  backup download, encrypted backup and restore. These check the admin role in the handler.
- The update status requires a valid session. Only administrators can force a refresh or read the update
  history, and the SPA hides the update surface from non-admins.

### AI study help

Off unless an administrator sets `AI_BASE_URL` and `AI_MODEL` in the environment; no route changes them
(`crates/server/src/ai.rs`, `crates/server/tests/it/ai_http.rs`).

- Asking needs a session, the same origin, the administrator role or `can_use_ai`, and the course grant of
  the lesson.
- What leaves the server: the question, the turns of the open conversation sent by the client, and transcript
  excerpts of that one lesson. Never notes, account names, file paths or other lessons.
- The destination is the administrator's choice, so loopback and private addresses are allowed. Plain HTTP is
  accepted only for them, checked on every resolved address; link-local, multicast and unspecified addresses
  are refused. Redirects are not followed and proxy variables are ignored.
- The key is read from the environment or a file and appears in no response, log or error. Upstream error
  bodies are never read back to the client.
- Question, history, request body, upstream bytes, connect time, idle time and total time are bounded. An
  account has one request in flight and the server four; others are refused at once. A client that leaves
  cancels the upstream request. No database lock or media slot is held during the call.
- Questions, answers and transcripts are neither stored nor logged.
- Transcripts and model output are untrusted. A transcript can steer what the model writes (prompt
  injection), but the model has no tools and its output triggers no action: it is text for the reader, and
  suggested flashcards are saved only when the reader approves them.
- The web interface names the destination host above the question field and keeps the conversation in the
  page's memory for the open lesson only. It renders an answer as data, never HTML, with no image request and
  no followed link (a link shows its address as text); the one control it makes from the text is a `[mm:ss]`
  time that exists in the lesson. Saved notes and suggested cards have Markdown links, images, references, raw
  HTML and autolinks broken apart, so they stay text in other readers of an export too
  (`apps/web-next/src/components/ai/`).

## 5. Media and the course library

- The client never sends a filesystem path. HTTP media requests identify a course and a relative path;
  desktop playback uses an opaque media ID. For local media, the core finds the catalog entry and opens its
  stored relative path through a read-only handle confined to the course root
  (`crates/core/src/media.rs`).
- On Unix every path component is opened relative to its parent directory descriptor and symlinks are
  refused. On Windows the file is opened relative to a directory capability, so an intermediate
  junction cannot redirect access outside the root.
- Hard links to files outside the root are indistinguishable from ordinary files. This is a known,
  documented limit of the confinement model.
- Cover discovery, server video cover generation and scan hashing use the same confined opener as
  streaming (`open_confined_file`): they inspect the opened handle (regular file, not a link or reparse
  point, inside the root) and read only from it instead of checking a path and reopening it by name.
  FFmpeg receives the opened handle on stdin, not a pathname.
- Range requests are supported for streaming. No code path writes, renames, moves, or deletes inside
  the course library; the scanner and indexer are read-only.
- Subtitle sidecars are served through the same authenticated media route with the same confinement,
  not through a separate static handler.
- Remote sources (WebDAV, SMB) keep this contract: read-only access, credentials encrypted at
  rest, never logged, and never echoed back in API responses. WebDAV refuses redirects
  and SMB disables DFS referrals, so credentials never follow a server-chosen redirect to another host.
  Literal addresses in 0.0.0.0/8 or that are link-local, multicast, broadcast, or unspecified are rejected
  with `unsafe_source_target`. A host name is rejected before connection if any address it resolves to
  violates the same policy, and the connection goes only to a validated address (IPv4 and IPv6).
  WebDAV keeps the URL host name for TLS and `Host` and ignores `HTTP_PROXY`, `HTTPS_PROXY` and
  `ALL_PROXY`, so a proxy cannot resolve the name outside the policy. Private LAN and loopback addresses
  stay allowed by design, and plain `http://`/`dav://` credentials are accepted with a warning in the admin UI.
- Course roots of a remote source (ADR 0004) keep the same boundary. Browsing a source and choosing
  its folders as courses is administrator-only (and same-origin for changes), lists one folder
  level per request and never writes to the source. A client path must be a clean relative path
  (no `..`, absolute, drive or NUL), the remote server only receives paths under the source's own
  base URL, and a root's media is found only inside its folder because the lookup runs on the
  root's own library. Access to a root is decided by the root's own id, so a user granted only a
  root never sees the rest of the source, and removing a root never turns a restricted user into
  an unrestricted one.

### On-demand transcription

Off by default. The two executables and the model come only from the environment of the server
process (`FFMPEG_PATH`, `WHISPER_CLI_PATH`, `WHISPER_MODEL_PATH`), so no account can choose what
runs. `crates/server/src/transcription.rs` owns it.

- Starting needs a same-origin request from an admin, or from an account with `can_transcribe` and
  access to the course. The starter or an admin cancels; only an admin deletes or regenerates a
  finished track. Reading a track follows course access.
- The lesson is opened with the confined opener and FFmpeg receives only that handle on stdin, with
  `-protocol_whitelist fd` and a demuxer forced from the extension, so a file cannot make FFmpeg open
  another one. No shell is involved, and the only request value that reaches a command line is a
  language from a fixed list.
- One job at a time, without a queue. It is bounded to 8 hours, 1 GiB of decoded audio and 4 MiB of
  output, and its processes are killed and reaped on cancel, timeout, error and graceful shutdown.
- Audio and intermediate output stay in a private `0700` directory beside the database (never
  `/tmp`), removed when the job ends and swept at startup.
- A track is published in one transaction, only after success and only if the source did not change.
  Clients receive stable error codes; paths and tool output go only to the server log, truncated.
- Transcripts are course content: they are stored in the database and its backups and are never
  synchronized or sent to another service.

## 6. Browser hardening

- Each response carries a Content Security Policy: `default-src 'self'`; `script-src 'self'` plus
  per-build inline hashes; `style-src 'self' 'unsafe-hashes'` plus the same hash mechanism;
  `img-src 'self' data: blob:`; `media-src 'self' data: blob:`; `frame-ancestors 'none'`.
- Additional headers: `x-content-type-options: nosniff`, `x-frame-options: DENY`,
  `referrer-policy: no-referrer`.
- `dangerouslySetInnerHTML` is rejected by ESLint (`no-restricted-syntax` in
  `apps/web-next/eslint.config.js`). Notes, titles, and file names render as text. Markdown is parsed
  into React elements by `apps/web-next/src/lib/markdown.ts`; there is no raw HTML rendering path.
- There are no third-party requests: no CDN, web fonts, analytics, or telemetry. Fonts are bundled.
  The browser makes no outbound request. The only other server request is [AI study help](#ai-study-help),
  when configured. The server's update check is on by default. Disable it with
  `--no-update-check` or `LEARNVAULT_UPDATE_CHECK=off` (`false` also works; unset or empty leaves it on).
  The flag wins over the variable.
- Browser storage holds preferences and caches only. Session tokens and secrets are never written to
  `localStorage`, `sessionStorage`, or IndexedDB.
  One exception, by explicit choice: the sign-in page's "Remember username on this device" checkbox (off by
  default) stores only the username in `localStorage` (`learnvault-remembered-username`). It is erased when
  the box is cleared on the next sign-in or via "Forget this device". Passwords and tokens are never stored.
- URLs composed from user or file data are encoded, and external links use
  `rel="noopener noreferrer"`.
- Signing out clears per-user browser data: avatar cache, player preferences, the focus outbox, and
  per-user thumbnail entries. If an unsynced focus outbox exists, sign-out warns first instead of
  discarding it.

## 7. Desktop application (Tauri)

- The webview CSP in `crates/desktop/tauri.conf.json` allows `'self'`, the IPC scheme, and the custom
  `learnvault-media` and `learnvault-cover` schemes only. `object-src 'none'` and `base-uri 'self'`.
- Capabilities in `crates/desktop/capabilities/default.json` are an explicit allowlist: core window
  controls plus the application's own commands. There is no shell, process, HTTP, broad filesystem,
  dialog, store, remote, or direct updater permission.
- The study owner is fixed in Rust. IPC commands never accept an owner from the webview.
- "Open in system player" accepts a media id only, never a path or URL.
- The updater reads `latest.json` from GitHub Releases and verifies the downloaded update payload against
  the bundled public key and the payload's detached signature. Pre-releases are ignored, so a beta never
  moves a stable installation. Inside Flatpak the built-in updater is off.
- The desktop database lives in the application data directory and is not shared with the server.
- Rust makes two kinds of outbound request: the update manifest check and, if the user links a server,
  sync. The webview makes none. Sync calls one user-configured server over http(s), never disables TLS
  verification, sends only the operation log (see [Offline Sync](../reference/api.md#offline-sync); the
  server applies current course grants on pull, section 4), and keeps the session cookie in a `0600` file
  next to its database. The desktop never opens a listening socket, and the guard tests in
  `crates/desktop/tests/foundation.rs` forbid listeners, embedded servers, and privileged Tauri plugins.

## 8. Secrets and configuration

- Keep credentials, databases, course data, and generated media out of version control.
  Git ignores common local secret and data files. The CI hygiene check on every pull request
  rejects tracked credential paths and high-confidence secret patterns. GitHub secret scanning
  and push protection are enabled.
- If you commit a secret, revoke or rotate it first, then remove it from the repository.
  Coordinate any history rewrite with the repository owner.
- Initial credentials can be supplied through a file instead of a command line, keeping them out of
  process listings and shell history.
- Passwords are only stored hashed, session tokens only as hashes, and credentials never appear in
  logs or error responses.
- Update and backup responses are served with `private, no-store`.

## 9. Supply chain

- `Cargo.lock` and `pnpm-lock.yaml` are committed and installs use frozen lockfiles.
  [`rust-toolchain.toml`](../../rust-toolchain.toml) pins Rust and `packageManager` in the
  [root manifest](../../package.json) pins pnpm. CI uses the Node.js major declared in
  `devEngines.runtime` in the [web app manifest](../../apps/web-next/package.json).
- GitHub code scanning runs CodeQL for JavaScript and TypeScript through the repository's default setup
  (no workflow file), on pull requests, pushes to the default branch, and a weekly schedule. The ruleset does
  not require it.
- CI runs dependency review on pull requests, `cargo audit --deny unsound`, and
  `pnpm audit --audit-level=low`.
- Five advisory exceptions are configured. `pnpm-workspace.yaml` records the deepmerge, minimatch and picomatch
  exceptions, and `.cargo/audit.toml` records the glib and rsa exceptions. Those files give the rationale and
  removal condition for each. Issue #224 tracks the glib exception.
- Each new runtime dependency must be justified in its pull request, and Dependabot alerts stay open
  until the upgrade is actually possible.

## 10. Data, privacy, and retention

- There is no analytics, telemetry, or crash reporting. The server contacts GitHub only for the release
  check and, if AI study help is configured, the API the administrator chose; the desktop only its update
  manifest and, if configured, its sync server.
- All study data lives in the local SQLite database. Nothing is uploaded anywhere by default. With AI
  study help configured, the text listed in section 4 is sent when a user asks.
- Backups are generated on demand and downloadable by an admin only. An admin can also download a
  passphrase-encrypted `.lvbackup` (Argon2id 64 MiB/3/1 into ChaCha20-Poly1305, header as AAD; format in
  `docs/reference/api.md`) and restore a plain or encrypted backup into the running server.
- Threat model: encryption protects a backup file that is copied, synced or stored outside the server; it does not
  protect against someone who already is an admin or who has the passphrase, and the passphrase is never stored or logged.
- Restore is admin-only and same-origin, spools the upload and decrypted stage to a private `0700`/`0600` temp area
  in the data directory (never `/tmp`), validates integrity, full schema, administrator presence, and
  non-loopback credential rules before committing, keeps an atomic safety copy, coordinates readers/health
  checks while swapping, and clears all sessions. A restored backup carries the accounts and password hashes of that moment.
- The restore passphrase travels in the `X-Backup-Passphrase` request header. The server never logs it, but a reverse
  proxy configured to log headers would; serve over HTTPS and do not log that header.

## 11. Accepted risks and known gaps

- **Live in-memory rate limiting.** Counters reset on restart and are not shared between processes;
  running several instances behind a proxy weakens the limit.
- **No CSRF token.** The design depends on `SameSite=Strict` plus the `Origin` check. A deployment
  that relaxes the cookie policy would weaken it.
- **No "sign out everywhere" and no sign-in history.** A password change does revoke all sessions.
- **User deletion keeps study rows.** Deleting a user removes the sessions and the course-access
  rows, and the account becomes unreachable, but owner-keyed study rows remain on disk. Erasing them
  requires a manual cleanup or a future deletion job.
- **No encryption at rest.** The SQLite file relies on OS permissions and, ideally, full-disk
  encryption.
- **Hard links escape the media confinement check** in the sense that a hard link to a file outside
  the root looks like a normal file inside it.
- **Desktop has no accounts and no at-rest encryption.** Anyone with access to the machine profile
  can read the local database.
- **Remote source coverage is uneven.** WebDAV and SMB credentials are encrypted at rest with the
  same store, but remote sources have no custom cover, manual ordering or
  transcoding. SMB uses NTLM only (no Kerberos) and no end-to-end test against a real SMB server
  runs in CI; URL validation, error mapping and credential non-disclosure are covered by unit tests.
- **Transcription tools are not sandboxed.** FFmpeg and `whisper-cli` run as the server user and
  decode course files; keep them updated. A permitted account can keep the machine's CPU busy for one
  job at a time. After a forced kill of the server (not `SIGTERM`), a child process can outlive it.
  Permissions are checked when a job starts, so revoking them does not stop a running job.

## 12. Verification

The guarantees above are covered by automated checks; a pull request that touches these areas must
keep them green.

| Area | Evidence |
| --- | --- |
| Login, cookie flags, CSRF, rate limiting, generic errors | `crates/server/tests/auth_http.rs` |
| CSP and security headers on the SPA and API | `crates/server/tests/spa_http.rs` |
| Owner isolation for notes, progress, bookmarks, flashcards, search | `crates/core/tests/*`, `crates/server/tests/*_http.rs` |
| Media confinement | `crates/core/tests/media.rs` |
| AI permission, egress contents, limits and cancellation | `crates/server/tests/it/ai_http.rs` |
| AI UI consent, inert rendering, permission and cancellation | `apps/web-next/src/components/ai/ai-panel.test.tsx`, `tests/e2e/web-next-ai.spec.ts` |
| Catalog access filtering | `crates/server/tests/catalog_http.rs` |
| Transcription permissions, confinement, limits and cleanup | `crates/server/src/transcription/tests.rs`, `crates/core/tests/it/subtitles.rs` |
| Desktop IPC and capability surface | `crates/desktop/tests/ipc.rs`, `crates/desktop/capabilities/default.json` |
| No raw HTML injection in the SPA | `pnpm --filter learnvault-web-next lint` |
| Dependency and supply-chain checks | `.github/workflows/ci.yml` |
| No secrets or generated media in git | `scripts/repo-hygiene.mjs` |

## 13. Reporting

Follow [`.github/SECURITY.md`](../../.github/SECURITY.md). Do not open a public issue. Include the
affected version, reproduction steps, impact, and logs with secrets removed, and never include course
files, passwords, session cookies, tokens, or private network details.
