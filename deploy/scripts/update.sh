#!/bin/sh
# LearnVault - standalone update script with backup and safe rollback
#
# Steps:
# 1. Find the current version and the target version
# 2. Check that the target image is signed by this project's release workflow (cosign)
# 3. Take a pre-update backup and check its integrity
# 4. Pull the new, versioned image (by the verified digest)
# 5. Update the containers with Docker Compose
# 6. Check the healthcheck and the migrations after start
# 7. On failure: roll back to the previous image and database automatically
# 8. Record a structured history in /data/update-history.json
# 9. Keep the new image for later `docker compose up` runs, or say which version to pin
set -eu

CONTAINER="${LEARNVAULT_CONTAINER:-learnvault}"
DATABASE_PATH="/data/learnvault.sqlite"
state_dir="${LEARNVAULT_UPDATE_STATE_DIR:-${DATA_DIR:-}}"
if [ -z "$state_dir" ]; then
    # The host shell does not inherit DATA_DIR from the Compose project's .env file.
    state_dir=$(docker inspect --format='{{range .Mounts}}{{if and (eq .Destination "/data") (eq .Type "bind")}}{{.Source}}{{end}}{{end}}' "$CONTAINER")
    if [ -z "$state_dir" ] || [ ! -d "$state_dir" ]; then
        printf '%s\n' 'Could not locate the local /data bind mount; update aborted.' >&2
        exit 1
    fi
fi
case "$state_dir" in
    /*) ;;
    *) state_dir="$(pwd -P)/$state_dir" ;;
esac
HISTORY_FILE="$state_dir/update-history.json"
TARGET_VERSION="${1:-}"

# Serialize updates sharing the same persistent data directory.
mkdir -p "$state_dir"
UPDATE_LOCK="$state_dir/.update.lock"
if ! mkdir "$UPDATE_LOCK" 2>/dev/null; then
    printf '%s\n' "Another update holds $UPDATE_LOCK; update aborted." >&2
    exit 1
fi
# shortcut: a crash can leave this lock behind; add supervisor-owned locking for automatic crash recovery.
trap 'rmdir "$UPDATE_LOCK"' 0

# The channel decides which releases the updater may install: `stable` refuses candidates,
# `rc` also accepts release candidates. The image signature check still applies to both.
CHANNEL="${LEARNVAULT_CHANNEL:-stable}"
case "$CHANNEL" in
    stable|rc) ;;
    *)
        printf '%s\n' "LEARNVAULT_CHANNEL must be stable or rc; update aborted." >&2
        exit 1
        ;;
esac

# Prints the certificate identity a valid release signature must have: this repository's
# release workflow, run for a version tag or for main. $1 is owner/name, already validated.
signer_identity_regex() {
    owner_name=$(printf '%s' "$1" | sed 's/[.]/\\./g')
    printf '%s' "^https://github\\.com/${owner_name}/\\.github/workflows/release\\.yml@refs/(tags/v[0-9]+\\.[0-9]+\\.[0-9]+(-rc\\.[0-9]+)?|heads/main)\$"
}

log() {
    printf "[%s] %s\n" "$(date +'%Y-%m-%d %H:%M:%S')" "$*"
}

record_history() {
    status="$1"
    from_ver="$2"
    to_ver="$3"
    msg="$4"
    timestamp=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
    
    entry="{\"timestamp\":\"${timestamp}\",\"status\":\"${status}\",\"from\":\"${from_ver}\",\"to\":\"${to_ver}\",\"message\":\"${msg}\"}"

    tmp_history=$(mktemp "$state_dir/.update-history.XXXXXX")
    if [ -s "$HISTORY_FILE" ]; then
        # Remove the closing bracket before appending the new entry.
        sed '$d' "$HISTORY_FILE" > "$tmp_history"
        printf '  ,%s\n]\n' "$entry" >> "$tmp_history"
    else
        printf '[\n  %s\n]\n' "$entry" > "$tmp_history"
    fi
    # The application's unprivileged user reads this file via the admin API.
    chmod 0644 "$tmp_history"
    mv -f "$tmp_history" "$HISTORY_FILE"
}

log "Starting the LearnVault update check..."

# Replay the exact Compose project and ordered file list that created the running service.
compose_project=$(docker inspect --format='{{index .Config.Labels "com.docker.compose.project"}}' "$CONTAINER")
compose_files=$(docker inspect --format='{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$CONTAINER")
compose_dir=$(docker inspect --format='{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$CONTAINER")
if [ -z "$compose_project" ] || [ -z "$compose_files" ] || [ -z "$compose_dir" ] || ! cd "$compose_dir"; then
    log "Could not locate the running Compose project; update aborted."
    exit 1
fi
export COMPOSE_PROJECT_NAME="$compose_project" COMPOSE_FILE="$compose_files" COMPOSE_PATH_SEPARATOR=,
export LEARNVAULT_COMPOSE_DIR="$compose_dir"
if ! docker compose config --quiet; then
    log "Could not load the running project's Compose files; update aborted."
    exit 1
fi

read_service_endpoint() {
    docker compose exec -T "$CONTAINER" sh -c 'wget -q -O - "http://127.0.0.1:${PORT:-8090}/api/$1"' sh "$1"
}

# 1. Look up the current version before making changes to the service or database.
current_health=$(read_service_endpoint healthz 2>/dev/null || true)
CURRENT_VERSION=$(printf "%s" "$current_health" | grep -o '"version":"[^"]*"' | cut -d'"' -f4)

if [ -z "$CURRENT_VERSION" ] || [ "$CURRENT_VERSION" = "unknown" ]; then
    log "Could not read the current version of the running container; update aborted."
    exit 1
fi

log "Installed version: ${CURRENT_VERSION}"

# If no target version was given, query the internal endpoint or the official repository
if [ -z "$TARGET_VERSION" ]; then
    log "Looking up the latest available version..."
    REPO="${LEARNVAULT_GITHUB_REPO:-AndersonTavares0/LearnVault}"
    if [ "$CHANNEL" = "stable" ]; then
        # The server only reports published stable releases, which is exactly this channel.
        update_info=$(read_service_endpoint update 2>/dev/null || true)
        if [ -n "$update_info" ]; then
            TARGET_VERSION=$(printf "%s" "$update_info" | grep -o '"latest": *"[^"]*"' | cut -d'"' -f4 | sed 's/^v//' || true)
        fi
    fi
    if [ -z "$TARGET_VERSION" ]; then
        if [ "$CHANNEL" = "rc" ]; then
            # Candidates are not "latest", so read the release list; it is ordered by creation
            # date and never includes drafts for an unauthenticated caller.
            # shortcut: newest by date, not by version order; revisit when parallel release lines exist.
            raw_tag=$(wget -q -O - -U "LearnVault-Updater" "https://api.github.com/repos/${REPO}/releases?per_page=10" 2>/dev/null \
                | grep -o '"tag_name": *"[^"]*"' | cut -d'"' -f4 | head -n 1 || true)
        else
            latest_release=$(wget -q -O - -U "LearnVault-Updater" "https://api.github.com/repos/${REPO}/releases/latest" 2>/dev/null || true)
            raw_tag=$(printf "%s" "$latest_release" | grep -o '"tag_name": *"[^"]*"' | cut -d'"' -f4 || true)
        fi
        if [ -n "$raw_tag" ]; then
            TARGET_VERSION=$(printf "%s" "$raw_tag" | sed 's/^v//')
        fi
    fi
    if [ -n "$TARGET_VERSION" ]; then
        log "New version found: ${TARGET_VERSION}"
    else
        log "No new version found, or the service is temporarily unavailable."
        exit 0
    fi
fi

TARGET_VERSION=${TARGET_VERSION#v}
CURRENT_VERSION=${CURRENT_VERSION#v}

# Prints 0 when the first version is newer than the second one. A final release sorts above
# its release candidates, and candidates sort by their number.
version_is_newer() {
    left=${1#v}
    right=${2#v}
    left_candidate=999999
    right_candidate=999999
    case "$left" in
        *-rc.*) left_candidate=${left##*-rc.}; left=${left%-rc.*} ;;
    esac
    case "$right" in
        *-rc.*) right_candidate=${right##*-rc.}; right=${right%-rc.*} ;;
    esac
    left_major=${left%%.*}; left=${left#*.}
    left_minor=${left%%.*}; left=${left#*.}
    right_major=${right%%.*}; right=${right#*.}
    right_minor=${right%%.*}; right=${right#*.}
    left_patch=${left}
    right_patch=${right}
    [ "$left_major" -gt "$right_major" ] && return 0
    [ "$left_major" -lt "$right_major" ] && return 1
    [ "$left_minor" -gt "$right_minor" ] && return 0
    [ "$left_minor" -lt "$right_minor" ] && return 1
    [ "$left_patch" -gt "$right_patch" ] && return 0
    [ "$left_patch" -lt "$right_patch" ] && return 1
    [ "$left_candidate" -gt "$right_candidate" ]
}

# Each channel only accepts its own version shape, so a stale list cannot cross channels.
if [ "$CHANNEL" = "rc" ]; then
    version_pattern='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.[1-9][0-9]*)?$'
else
    version_pattern='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
fi
if ! printf '%s\n' "$TARGET_VERSION" | grep -Eq "$version_pattern"; then
    log "Target version ${TARGET_VERSION} is not published on the ${CHANNEL} channel; update aborted."
    exit 1
fi

if [ "$CURRENT_VERSION" = "$TARGET_VERSION" ]; then
    log "LearnVault is already on version ${TARGET_VERSION}. Nothing to do."
    exit 0
fi

# Never move backwards: a stale release list or an older candidate must not downgrade the data.
if printf '%s\n' "$CURRENT_VERSION" | grep -Eq "$version_pattern" && ! version_is_newer "$TARGET_VERSION" "$CURRENT_VERSION"; then
    log "Target ${TARGET_VERSION} is not newer than the installed ${CURRENT_VERSION}; nothing to do."
    exit 0
fi

log "Preparing the update from ${CURRENT_VERSION} to ${TARGET_VERSION}..."

# Stop if the original settings cannot be reproduced (e.g. missing env-file or shell overrides).
running_image=$(docker inspect --format='{{.Config.Image}}' "$CONTAINER")
running_hash=$(docker inspect --format='{{index .Config.Labels "com.docker.compose.config-hash"}}' "$CONTAINER")
if [ -z "$running_image" ] || [ -z "$running_hash" ] ||
    [ "$(LEARNVAULT_IMAGE="$running_image" docker compose config --hash "$CONTAINER")" != "$CONTAINER $running_hash" ]; then
    log "Compose settings do not match the running service; update aborted. Recreate it with the intended files and environment first."
    exit 1
fi

# 1b. Only an image signed by this project's release workflow is accepted (cosign keyless).
# The signature is checked before anything is backed up, downloaded or changed, and the image
# that is then pulled and started is the verified digest, not the mutable tag. Set
# LEARNVAULT_VERIFY_SIGNATURE=false only for a private mirror that re-publishes the image.
IMAGE_REPO="${LEARNVAULT_IMAGE_REPO:-ghcr.io/andersontavares0/learnvault}"
SIGNER_REPO="${LEARNVAULT_GITHUB_REPO:-AndersonTavares0/LearnVault}"
VERIFY_SIGNATURE="${LEARNVAULT_VERIFY_SIGNATURE:-true}"
VERIFIED_IMAGE=""
# The image name ends up in docker commands, so it must look like a registry path and cannot start like an option.
if ! printf '%s\n' "$IMAGE_REPO" | grep -Eq '^[a-z0-9][a-z0-9._:/-]*$'; then
    log "LEARNVAULT_IMAGE_REPO must be a lowercase registry path such as ghcr.io/owner/name; update aborted."
    exit 1
fi
case "$VERIFY_SIGNATURE" in
    true|false) ;;
    *)
        log "LEARNVAULT_VERIFY_SIGNATURE must be true or false; update aborted."
        exit 1 ;;
esac
if [ "$VERIFY_SIGNATURE" = "true" ]; then
    if ! printf '%s\n' "$SIGNER_REPO" | grep -Eq '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'; then
        log "LEARNVAULT_GITHUB_REPO must look like owner/name; update aborted."
        exit 1
    fi
    if ! command -v cosign >/dev/null 2>&1; then
        # shortcut: cosign is installed from the Alpine mirror at run time, unpinned; bake a pinned cosign into the updater image.
        apk add --no-cache cosign >/dev/null 2>&1 || true
    fi
    if ! command -v cosign >/dev/null 2>&1; then
        log "cosign is not available, so the image signature cannot be checked; update aborted."
        record_history "failed_verification" "$CURRENT_VERSION" "$TARGET_VERSION" "cosign unavailable; signature not checked"
        exit 1
    fi
    verify_errors="$state_dir/.cosign-verify.err"
    if ! verified=$(cosign verify "${IMAGE_REPO}:${TARGET_VERSION}" \
        --certificate-oidc-issuer https://token.actions.githubusercontent.com \
        --certificate-identity-regexp "$(signer_identity_regex "$SIGNER_REPO")" 2>"$verify_errors"); then
        log "The image ${IMAGE_REPO}:${TARGET_VERSION} has no valid signature from the release workflow; update aborted and the running service is unchanged."
        sed -n '1,3p' "$verify_errors" 2>/dev/null | while IFS= read -r line; do log "cosign: $line"; done
        record_history "failed_verification" "$CURRENT_VERSION" "$TARGET_VERSION" "Image signature missing or invalid"
        exit 1
    fi
    verified_digest=$(printf '%s' "$verified" | grep -o '"docker-manifest-digest":"sha256:[0-9a-f]\{64\}"' | head -n 1 | cut -d'"' -f4)
    if [ -z "$verified_digest" ]; then
        log "cosign did not report the verified digest; update aborted and the running service is unchanged."
        record_history "failed_verification" "$CURRENT_VERSION" "$TARGET_VERSION" "Verified digest missing"
        exit 1
    fi
    VERIFIED_IMAGE="${IMAGE_REPO}@${verified_digest}"
    log "Image signature verified (${verified_digest})."
fi

# The deployment must use the release image rather than an overlay that pins a local build.
NEW_IMAGE="${VERIFIED_IMAGE:-${IMAGE_REPO}:${TARGET_VERSION}}"
if [ "$(LEARNVAULT_IMAGE="$NEW_IMAGE" docker compose config --images "$CONTAINER")" != "$NEW_IMAGE" ]; then
    log "Compose does not select the target release image; update aborted."
    exit 1
fi

# 2. Pre-update backup with an integrity check
TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
BACKUP_PATH="/data/backups/pre-update-${CURRENT_VERSION}-${TIMESTAMP}.sqlite"

log "Creating the pre-update backup at ${BACKUP_PATH}..."
if ! docker compose exec -T "$CONTAINER" /app/learnvault-server backup --database "$DATABASE_PATH" --output "$BACKUP_PATH"; then
    log "ERROR: Failed to create the pre-update backup. Update aborted to protect the data."
    record_history "failed_pre_backup" "$CURRENT_VERSION" "$TARGET_VERSION" "Pre-update backup failed"
    exit 1
fi
log "Pre-update backup created successfully."

# 3. Pull the image of the new version
log "Pulling the new image: ${NEW_IMAGE}..."

if ! docker pull "$NEW_IMAGE" 2>/dev/null; then
    log "Target image download failed; the running service is unchanged."
    record_history "failed_download" "$CURRENT_VERSION" "$TARGET_VERSION" "Target image download failed"
    exit 1
fi

# 4. Apply the new image
# Retain the immutable previous image, not a mutable image tag.
PREVIOUS_IMAGE=$(docker inspect --format='{{.Image}}' "$CONTAINER" 2>/dev/null || true)
if [ -z "$PREVIOUS_IMAGE" ]; then
    log "Could not identify the previous image; update aborted."
    exit 1
fi
log "Starting target image..."
started=0
if LEARNVAULT_IMAGE="$NEW_IMAGE" docker compose up -d --no-build "$CONTAINER"; then
    started=1
fi

# 5. Healthcheck validation with a timeout
log "Waiting for startup and healthcheck validation (up to 60s)..."
attempts=0
max_attempts=30
healthy=0

while [ "$started" -eq 1 ] && [ "$attempts" -lt "$max_attempts" ]; do
    status=$(docker inspect --format='{{if .State.Health}}{{.State.Health.Status}}{{else}}unknown{{end}}' "$CONTAINER" 2>/dev/null || echo "unhealthy")
    if [ "$status" = "healthy" ]; then
        healthy=1
        break
    fi
    attempts=$((attempts + 1))
    sleep 2
done

if [ "$healthy" -eq 1 ]; then
    new_health=$(read_service_endpoint healthz 2>/dev/null || true)
    NEW_ACTIVE_VERSION=$(printf "%s" "$new_health" | grep -o '"version":"[^"]*"' | cut -d'"' -f4 || true)
    NEW_ACTIVE_VERSION=${NEW_ACTIVE_VERSION#v}
    [ "$NEW_ACTIVE_VERSION" = "$TARGET_VERSION" ] || healthy=0
fi

if [ "$healthy" -eq 1 ]; then
    log "SUCCESS: LearnVault updated to version ${NEW_ACTIVE_VERSION} and validated!"
    record_history "success" "$CURRENT_VERSION" "$NEW_ACTIVE_VERSION" "Update completed successfully"
    # The digest above lives only in this command's environment, while a later `docker compose up -d`
    # uses the image the project names. Move a floating tag locally; never rewrite an operator's pin.
    project_image=$(unset LEARNVAULT_IMAGE; docker compose config --images "$CONTAINER" || true)
    case "$project_image" in
        "$NEW_IMAGE"|"${IMAGE_REPO}:${TARGET_VERSION}") exit 0 ;;
        "${IMAGE_REPO}:latest"|"${IMAGE_REPO}:stable"|"${IMAGE_REPO}:${TARGET_VERSION%.*}")
            if docker tag "$NEW_IMAGE" "$project_image"; then
                log "Local tag ${project_image} now points at version ${TARGET_VERSION}."
                exit 0
            fi ;;
    esac
    log "ACTION NEEDED: the Compose project still selects ${project_image:-an unknown image}. Set LEARNVAULT_IMAGE=${IMAGE_REPO}:${TARGET_VERSION} in .env before the next 'docker compose up -d'; an older image may refuse the migrated database."
    exit 0
else
    # 6. AUTOMATIC ROLLBACK ON FAILURE
    log "CRITICAL: The healthcheck failed on the new version! Starting a safe rollback..."
    
    # Stop the failed container
    docker compose stop "$CONTAINER"
    
    # Restore the pre-update database
    log "Restoring the database from the pre-update backup ${BACKUP_PATH}..."
    LEARNVAULT_IMAGE="$PREVIOUS_IMAGE" docker compose run --rm --entrypoint /app/learnvault-server "$CONTAINER" restore --backup "$BACKUP_PATH" --database "$DATABASE_PATH"
    
    # Go back to the previous image
    if [ -n "$PREVIOUS_IMAGE" ]; then
        log "Restoring the previous image: ${PREVIOUS_IMAGE}..."
        LEARNVAULT_IMAGE="$PREVIOUS_IMAGE" docker compose up -d "$CONTAINER"
    else
        docker compose start "$CONTAINER"
    fi
    
    log "Rollback complete. The database and the previous version were restored."
    record_history "rollback" "$CURRENT_VERSION" "$TARGET_VERSION" "Rollback performed after a healthcheck failure on the new version"
    exit 1
fi
