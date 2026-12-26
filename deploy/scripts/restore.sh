#!/bin/sh
# Restores the LearnVault database from a verified backup.
# Takes a safety copy before the replacement and validates integrity.
set -eu

BACKUP_FILE="${1:-}"
CONTAINER="${CONTAINER:-learnvault}"
DATABASE_PATH="${DATABASE_PATH:-/data/learnvault.sqlite}"

if [ -z "$BACKUP_FILE" ]; then
    printf "Usage: %s <backup-path.sqlite>\n" "$0" >&2
    exit 1
fi

printf "Starting the LearnVault restore from %s...\n" "$BACKUP_FILE"

if [ -f "/app/learnvault-server" ]; then
    /app/learnvault-server restore --backup "$BACKUP_FILE" --database "$DATABASE_PATH"
else
    installed=$(docker compose ps --all --quiet "$CONTAINER")
    case "$installed" in
        ''|*[!a-fA-F0-9]*)
            printf '%s\n' 'Restore requires exactly one existing LearnVault container.' >&2
            exit 1
            ;;
    esac
    installed_image=$(docker inspect --format='{{.Image}}' "$installed")
    installed_user=$(docker inspect --format='{{.Config.User}}' "$installed")
    was_running=$(docker inspect --format='{{.State.Running}}' "$installed")
    if [ "$was_running" = true ]; then
        docker stop "$installed"
    fi

    set -- --volumes-from "$installed" --entrypoint /app/learnvault-server "$installed_image" \
        restore --backup "$BACKUP_FILE" --database "$DATABASE_PATH"
    if [ -n "$installed_user" ]; then
        set -- --user "$installed_user" "$@"
    fi
    restore_status=0
    docker run --rm "$@" || restore_status=$?

    if [ "$was_running" = true ]; then
        if ! docker start "$installed"; then
            printf '%s\n' 'Could not restart LearnVault after the restore attempt. Start the existing container manually.' >&2
            [ "$restore_status" -ne 0 ] || restore_status=1
        fi
    fi
    [ "$restore_status" -eq 0 ] || exit "$restore_status"
fi

printf "Restore completed successfully.\n"
