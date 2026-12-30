# Distribution & Operations

**Audience:** operators who publish, install, or deploy LearnVault.
Developers should start with the [README](../../README.md) and the [Architecture Overview](../architecture/overview.md).

The current release workflow attaches the Windows NSIS installer, Linux server tarballs and Linux desktop Flatpak bundles ([`flatpak.md`](flatpak.md)) to GitHub Releases and pushes an OCI image to GHCR. The container runs the same server binary as a native install and serves the SPA from `/app/web`. Docker and Podman are optional.

## Release Targets

| Target | Artifact | Purpose | Status |
| --- | --- | --- | --- |
| Linux Server | `learnvault-linux-<arch>.tar.gz` (amd64, arm64) | Primary Linux server deployment | Available |
| Self-hosted | OCI image via Compose or Quadlet (Docker/Podman) | Containerized server | Local or published image |
| Windows Desktop | NSIS installer (`.exe`) | Per-user install in `%LOCALAPPDATA%\LearnVault`, no admin rights | Available, listed in `SHA256SUMS` |
| Linux Desktop | `learnvault-linux-desktop-<arch>.flatpak` (amd64, arm64) | Desktop app | First published in the v0.9.1 pre-release; first regular release v0.9.5. Built and sandbox-checked in CI |

The full asset list is in [Published Release Assets](../releases/process.md#published-release-assets).

## Choosing a Target

- **Windows Desktop:** run the NSIS installer.
- **Linux Server:** extract the tarball (see below).
- **Containers:** use Docker Compose or the Podman Quadlet unit in `deploy/`.
- **Linux Desktop:** `flatpak install --user <file>`. The GNOME runtime comes from Flathub. See [`flatpak.md`](flatpak.md).

### Update Notifications

The server checks the latest stable GitHub release over HTTPS and compares it with the running version using strict SemVer. The request times out after 5 seconds, reads at most 64 KiB, and normally reuses a cached result for an hour. Checks are enabled by default. Set `LEARNVAULT_UPDATE_CHECK=off` or `false`, or pass `--no-update-check`, to disable them. Source builds display `dev` and use `0.0.0` for version comparisons. The server reports availability without downloading or installing the release.

### Desktop Update Checks

The desktop app checks for a new version on launch and at most once every 24 hours, and stores the time of the last check locally. A failed check is silent: the app keeps working offline and does not retry. The result appears in the update banner.

In the banner or in Settings → Updates, **Download update** fetches the signed update in the background without pausing playback or reloading the page. When the download finishes, the banner shows **Restart to update** with the release notes. Nothing restarts on its own, so an open lesson is never interrupted. At install time the app checks the release again and applies the downloaded update only if the same version is still offered. Failures are reported as a generic message with no path or URL.

Inside the Flatpak the updater is off; a new version arrives as a new bundle.

### Daily Backup

The server copies its database once a day to `backups` next to it, as `learnvault-auto-<unix time>-<digest>.sqlite`, and keeps the seven newest copies. A day without new study data or account changes makes no copy, so an idle server does not lose older ones. Each copy passes an integrity check before it gets its final name. Other files in the folder are never touched.

Settings, Backup shows the last copy and the last failure, which is also written to stderr. A failed copy is tried again every hour.

To restore one, upload it in Settings, Backup, or stop the server and run `learnvault-server restore`. Like every backup of LearnVault, it holds the database only: course files, custom covers and the list of course folders are not in it.

The default folder is on the same disk as the data. Point `LEARNVAULT_BACKUP_DIR` to another disk, or copy the folder elsewhere, to survive a disk failure. In a container, the folder must be inside a mounted volume.

### Database Copy Before an Upgrade

When the installed version needs a newer schema than the database file has, the server and the desktop copy the file next to itself as `<database>.backup-<old-version>-<timestamp>` (for example `learnvault.sqlite.backup-12-1763000000`) before opening it. The server's `backup` command does the same, because opening the database upgrades it. The three newest copies are kept and older ones are deleted. A failed copy does not block startup; it is written to stderr.

To go back to the previous version:

1. Stop LearnVault and keep a copy of the current database elsewhere. Study progress saved after the upgrade is only there.
2. Delete the database file and its `-wal` and `-shm` files, if they exist.
3. Rename the backup to the original database name. If a `-wal` file sits next to the backup, rename it the same way.
4. Start the previous version. Newer versions would upgrade the file again.

The copy is on the same disk, so it does not replace a regular backup.

### Verify the Container Image

The release workflow signs the combined image index with keyless cosign, so there is no key to manage and the signature is tied to the workflow run. To check an image:

```sh
cosign verify ghcr.io/andersontavares0/learnvault:0.9.6 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/AndersonTavares0/LearnVault/\.github/workflows/release\.yml@refs/(tags/v[0-9]+\.[0-9]+\.[0-9]+|heads/main)$'
```

The command succeeds only for an image signed by `release.yml` in this repository. Images up to v0.8.0 are not signed.

The Compose updater (`deploy/scripts/update.sh`) runs the same check on the target version before it backs up or changes anything, and refuses an image that is unsigned or signed by anything else. Set `LEARNVAULT_VERIFY_SIGNATURE=false` only for a private mirror that re-publishes the image.

Limits of the check:

- The updater verifies the tag, then pulls and starts the verified digest (`repo@sha256:…`), so retagging the registry between check and pull has no effect.
- A signature proves the image came from `release.yml` in this repository, run for a version tag or for `main`. A manual run on `main` can re-sign a rebuilt tag, and the signature cannot tell that apart from the original.
- The workflow first pushes the image index under a temporary `staging-<run id>` tag, then signs and verifies it. Version, minor-line, `stable` and `latest` tags are applied only after verification, so a signing failure can leave an unsigned staging image but moves no release tag.
- If verification is enabled and `cosign` is missing, the updater installs it from the Alpine mirror, unpinned. Bake a pinned `cosign` into the updater image if your threat model needs that.
- `LEARNVAULT_CHANNEL` selects which releases may be installed. The `stable` channel (the default) accepts `X.Y.Z`, tries the server update endpoint and falls back to GitHub's latest release. The `rc` channel also accepts `X.Y.Z-rc.N` and reads the first entry in the GitHub release list. Both channels verify signatures by default.
- When the installed version matches the channel's version format, the updater installs only newer versions; otherwise it logs the comparison and exits without touching the containers.
- `LEARNVAULT_GITHUB_REPO` must use `owner/name`. `LEARNVAULT_VERIFY_SIGNATURE` defaults to `true` when unset or empty and otherwise accepts only `true` or `false`. Any other value stops the update.

### First Start with Podman Quadlet

`deploy/quadlet/learnvault.container` runs under your own user. Edit its paths, then create the two administrator secrets it mounts. Each file holds one value:

```sh
mkdir -p ~/.config/containers/systemd
cp deploy/quadlet/learnvault.container ~/.config/containers/systemd/
touch ~/stacks/learnvault/learnvault.env   # extra settings; the file must exist
podman secret create learnvault_admin_username ~/stacks/learnvault/secrets/admin_username
podman secret create learnvault_admin_password ~/stacks/learnvault/secrets/admin_password
systemctl --user daemon-reload
systemctl --user start learnvault
```

- The unit maps your user to UID 10001 in the container, so your user must own the data and cache folders.
- Keep both secrets after the first start: the container does not start without them.
- Do not set `ADMIN_USERNAME` or `ADMIN_PASSWORD` in `learnvault.env`. The server refuses to start when a credential comes from both a variable and a file.

### Automatic Updates with Podman Quadlet

`deploy/quadlet/learnvault.container` pulls `ghcr.io/andersontavares0/learnvault:stable` and sets `AutoUpdate=registry`. Enable the native Podman timer to apply new releases:

```sh
systemctl --user enable --now podman-auto-update.timer
podman auto-update --dry-run   # shows what would change
```

`Notify=healthy` holds the "started" signal until the container healthcheck passes. If a new image never becomes healthy, the unit restart fails and `podman auto-update` rolls back to the previous image. That rollback restores the image, not the database: if the new version already upgraded the database, put back the [copy made before the upgrade](#database-copy-before-an-upgrade). Regular backups (`deploy/scripts/backup.sh`) are still recommended.

To follow a slower line, change the tag to a minor line such as `:0.9`. To turn automatic updates off, pin an exact version.

### Linux Server Tarball

`learnvault-linux-<arch>.tar.gz` contains the `learnvault-linux-<arch>` binary, `LICENSE`, and the SPA files in `web/` (including `web/200.html`). Extract it and point `--web-root` at `web`:

```sh
tar -xzf learnvault-linux-amd64.tar.gz
./learnvault-linux-amd64 --web-root web
```

Without `--web-root` the server serves only the JSON API.

### Windows Desktop Installer (NSIS)

The release workflow builds the NSIS `.exe`. It installs per user to `%LOCALAPPDATA%\LearnVault` and offers English and Brazilian Portuguese. If the WebView2 runtime is missing, the installer downloads it (`downloadBootstrapper`).

To build it locally on Windows:

```sh
pnpm install --frozen-lockfile
pnpm run build:desktop
pnpm exec tauri build --bundles nsis --config crates/desktop/tauri.conf.json
```

The installer lands in `target/release/bundle/nsis/`. Verify downloaded installers against `SHA256SUMS`.

#### Desktop User Data Paths on Windows

Desktop state is kept apart from the course library:

| Path | Contents |
| --- | --- |
| `%APPDATA%\app.learnvault.desktop\library.json` | Selected library root |
| `%APPDATA%\app.learnvault.desktop\learnvault.sqlite` | Catalog metadata, notes, flashcards, study progress |
| `%LOCALAPPDATA%\app.learnvault.desktop\` | WebView2 cache and state |

Reinstalling or updating keeps this data. The uninstaller has an opt-in checkbox to delete the application data. Course folders are never touched.

## Build & Release Constraints

- Containers add no behavior of their own: the image runs `learnvault-server --web-root /app/web` as UID 10001.
- The SPA builds into `crates/server/web/build` and `crates/desktop/frontend-dist`.
- Container definitions live in `deploy/container/`, `deploy/compose/`, and `deploy/quadlet/`.
- Release Please manages the changelog and the release PR.
- `.github/workflows/release.yml` runs when a release is published, or manually to rebuild the assets of an existing release (see [Asset Repair](../releases/process.md#asset-repair--manual-triggers)). It accepts only tags shaped `vMAJOR.MINOR.PATCH`.

## Read-Only Verification

`scripts/verify-readonly.sh` checks that the container cannot write to the mounted library:

```sh
COMPOSE="docker compose --env-file deploy/compose/.env.example -f deploy/compose/compose.yaml" \
  ./scripts/verify-readonly.sh
```

## OCI Image Validation

`scripts/verify-rust-oci.sh` validates the container image locally:

```sh
./scripts/verify-rust-oci.sh
CONTAINER_ENGINE=podman ./scripts/verify-rust-oci.sh
```

It checks:

- Non-root execution (UID 10001), `no-new-privileges`, and all capabilities dropped.
- A read-only root filesystem and a read-only, readable `/library` mount that the container cannot write to.
- A writable `/data` whose database and directory survive a restart.
- `/api/healthz` returns JSON with `status: ok` and the running `version`, with `Cache-Control: no-store`, the image `HEALTHCHECK` becomes healthy, and health returns after a restart. Under Podman the script may skip the check of the image healthcheck command.
- `/api/catalog` and `/api/media` return `401` without a session.
- The packaged binary reports its version, and the script's validation container is removed afterwards.

## Configuration Reference

Environment variables and CLI flags (a flag overrides its variable):

| Variable | Flag | Default | Purpose |
| --- | --- | --- | --- |
| `LISTEN_ADDR`, `PORT` | `--listen-addr <ip:port>` | `127.0.0.1`, `8090` | `LISTEN_ADDR` accepts a literal IP or a full socket address; a full socket address ignores `PORT`. The flag takes a full socket address and overrides both. |
| `DATA_DIR` | `--database <file>` | `data` (database `data/learnvault.sqlite`) | Database and course registry location |
| `LIBRARY_DIR` | `--library-root <dir>` | unset | Initial library seed (see [API reference](../reference/api.md#catalog-organization)) |
| | `--web-root <dir>` | unset | Serve the SPA from this directory |
| `ADMIN_USERNAME` or `ADMIN_USERNAME_FILE` | `--admin-username` | unset | Initial admin username; the `_FILE` variable reads it from a file. Setting both forms is an error. |
| `ADMIN_PASSWORD` or `ADMIN_PASSWORD_FILE` | none | unset | Initial admin password. The `_FILE` form reads the password from a file. Setting both forms is an error. There is no password flag. |
| `COOKIE_SECURE` | `--insecure-http` | `true` | Session cookie `Secure` flag; the flag sets it to `false` for local HTTP only |
| `LEARNVAULT_UPDATE_CHECK` | `--no-update-check` | on | Unset or blank enables checks. After trimming, `on` and `true` enable and `off` and `false` disable, case-insensitively. Other values fail startup unless the CLI flag disables checks. |
| `LEARNVAULT_AUTO_BACKUP` | none | on | [Daily backup](#daily-backup). Takes the same values as `LEARNVAULT_UPDATE_CHECK` |
| `LEARNVAULT_BACKUP_DIR` | none | `backups` next to the database | Folder of the daily backup. It cannot be inside a course folder |
| `AI_BASE_URL`, `AI_MODEL` | none | unset (off) | OpenAI-compatible API and model for [AI study help](#ai-study-help). Set both or neither. |
| `AI_API_KEY` or `AI_API_KEY_FILE` | none | unset | Optional key sent as a bearer token. The `_FILE` form reads it from a file. Setting both forms is an error. |
| `TRUSTED_PROXY_IPS` | none | empty | Comma-separated literal IP addresses of trusted reverse proxies, used only for login throttling (see below) |
| `FFMPEG_PATH` | none | `ffmpeg` on `PATH` | FFmpeg used for video covers, playback conversion and transcription |
| `WHISPER_CLI_PATH` | none | unset | whisper.cpp `whisper-cli` executable. Turns on [on-demand transcription](#on-demand-transcription) together with the model |
| `WHISPER_MODEL_PATH` | none | unset | ggml model file for `whisper-cli` |
| `WHISPER_THREADS` | none | half of the available cores, at least 1 | Threads given to `whisper-cli`, from 1 to 256 |

Creating the first administrator on a network listener requires explicit credentials. A loopback-only first start may create temporary `admin/admin` credentials. A session with a pending credential change can read `/api/me` and update credentials at `/api/account/credentials`.

The server ignores `HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY` for WebDAV remote sources and connects directly to the validated address, so the server must be able to reach each source without a proxy (see [Remote Course Sources](../reference/api.md#remote-course-sources-webdav-and-smb)).

Course folders stay external and read-only on every platform. Installers never copy them.

## AI Study Help

Students can ask about the open lesson and get suggested flashcards from its transcript once the server points to an OpenAI-compatible chat completions API. A local [Ollama](https://ollama.com) keeps the text on your machine:

```sh
AI_BASE_URL=http://127.0.0.1:11434/v1
AI_MODEL=llama3.2
```

- `AI_BASE_URL` is the base that `/chat/completions` is appended to. Plain `http://` is accepted only for loopback and private addresses (a host name must resolve only to such addresses); anything else needs `https://`. An invalid or partial configuration stops the server at startup.
- The key never reaches the browser and can be changed only in the environment.
- The server connects directly, ignoring `HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY`, and follows no redirect.
- What is sent: the question, the turns of the open conversation and transcript excerpts of the open lesson. A hosted provider receives that text under its own terms.
- A request sends up to about 5,000 tokens. Ollama defaults to a 4,096-token context and silently drops what does not fit, so start it with `OLLAMA_CONTEXT_LENGTH=8192`.
- Inside a container, `127.0.0.1` is the container itself; use the private address or service name of the machine that runs the model.
- A reverse proxy must not buffer `/api/ai/ask`. The server asks nginx not to with `X-Accel-Buffering: no`.

Then tick "Use AI" for each student account in Settings > Users; administrators always have it. The "AI" tab appears beside the other study tools of a video or audio lesson. See the [API reference](../reference/api.md#ai-study-help).

## On-demand Transcription

The server can create a subtitle track for a local lesson that has no `.vtt` or `.srt`, with
[whisper.cpp](https://github.com/ggml-org/whisper.cpp) running on the same machine. It is off by
default and only the environment configures it; nothing about it can be changed from the web.

- Set both `WHISPER_CLI_PATH` and `WHISPER_MODEL_PATH` to existing files. Setting only one, a
  missing file or an invalid `WHISPER_THREADS` stops the server at startup.
- FFmpeg 6.1 or newer is required. When FFmpeg cannot run, the server starts with transcription off.
- LearnVault does not ship whisper.cpp or any model, and the official container image does not
  include them. A container deployment has to add a `whisper-cli` built for the image and mount the
  model.
- English-only models (`*.en`) ignore the requested language.
- One job runs at a time and may take longer than the lesson itself on a CPU. A job is stopped after
  8 hours, and a restart loses it.
- While a job runs, the decoded audio takes about 115 MB per hour in a private directory beside the
  database (up to 1 GiB, about nine hours of audio). It is removed when the job ends.
- Accounts other than administrators also need the transcription permission and access to the
  course. Finished tracks are part of the database backup and are never synchronized.

In the web app, open a lesson's Transcript tab and choose **Generate subtitles**. The option shows
only on a server set up as above, for an account allowed to use it. Grant students the permission
under Settings, Accounts, with **Generate subtitles**. Administrators can generate a track again or
delete it from the same tab.

## Reverse Proxy and Login Rate Limiting

Login rate limiting is keyed on the client address. Behind a reverse proxy, set `TRUSTED_PROXY_IPS` to the proxy IP addresses (comma-separated literals; CIDR ranges are not supported and invalid entries are ignored) and make the proxy append the address it observed to `X-Forwarded-For`. When the direct peer is trusted, the server walks the `X-Forwarded-For` chain right to left, skips trusted addresses, and uses the first untrusted one. If none is usable, it uses the socket peer. Client-supplied entries to the left of the first untrusted address are never used. List every trusted hop.

> **Warning:** `X-Real-IP` is ignored. A proxy that sets only `X-Real-IP` puts every client in the proxy's rate-limit bucket.
>
> **Upgrading:** if you relied on `X-Real-IP`, add `X-Forwarded-For` to the proxy configuration and keep the proxy address in `TRUSTED_PROXY_IPS`.

nginx, in the `location` that proxies to LearnVault:

```nginx
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

Caddy's `reverse_proxy` sends `X-Forwarded-For` by default. If another proxy or load balancer sits in front of Caddy, list it in `trusted_proxies` (global `servers` options) so Caddy appends to the incoming chain instead of replacing it.

```caddyfile
example.com {
	reverse_proxy 127.0.0.1:8090
}
```

Traefik appends the client address automatically. Only if Traefik itself sits behind another trusted proxy, list that proxy under the entry point's forwarded headers (static configuration):

```yaml
entryPoints:
  websecure:
    address: ":443"
    forwardedHeaders:
      trustedIPs:
        - "192.0.2.10/32"
```

Replace the example addresses with your own and check your proxy's documentation for the options in your version.

## Related Documentation

- [Architecture Overview](../architecture/overview.md): core, server, and desktop boundaries.
- [Governance](../governance/overview.md): contribution guidelines and CI checks.
- [Requirements](../product/requirements.md): functional and non-functional requirements.
