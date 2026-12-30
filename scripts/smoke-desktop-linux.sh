#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <previous-flatpak-bundle> <candidate-flatpak-bundle>" >&2
  exit 2
fi

previous_bundle="$1"
candidate_bundle="$2"
app_id="app.learnvault.desktop"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
state_helper="${script_dir}/desktop-smoke-state.mjs"

if [[ ! -f "$previous_bundle" ]]; then
  echo "::error::Previous release Flatpak bundle is missing: $previous_bundle" >&2
  exit 1
fi
if [[ ! -f "$candidate_bundle" ]]; then
  echo "::error::Candidate Flatpak bundle is missing: $candidate_bundle" >&2
  exit 1
fi

smoke_dir="$(mktemp -d)"
cleanup() {
  rm -rf "$smoke_dir"
}
trap cleanup EXIT

course_dir="${smoke_dir}/synthetic-course"
mkdir -p "$course_dir"
printf '%s\n' 'synthetic desktop smoke lesson' >"${course_dir}/01-intro.mp4"

app_data_dir="${HOME}/.var/app/${app_id}/data/${app_id}"
app_config_dir="${HOME}/.var/app/${app_id}/config/${app_id}"
db_path="${app_data_dir}/learnvault.sqlite"
config_path="${app_config_dir}/library.json"

rm -rf "${HOME}/.var/app/${app_id}"

echo "Installing previous release Flatpak: ${previous_bundle}"
flatpak install --user -y --reinstall --bundle "$previous_bundle"

perms="$(flatpak info --user --show-permissions "$app_id")"
echo "$perms"
if grep -Eq 'filesystems=.*(home|host)' <<<"$perms"; then
  echo "::error::Previous Flatpak grants broad filesystem access" >&2
  exit 1
fi
if ! grep -q 'pulseaudio' <<<"$perms"; then
  echo "::error::Previous Flatpak does not grant audio (pulseaudio)" >&2
  exit 1
fi
if ! grep -q 'WEBKIT_DISABLE_DMABUF_RENDERER=1' <<<"$perms"; then
  echo "::error::Previous Flatpak does not disable WebKitGTK DMA-BUF renderer" >&2
  exit 1
fi

run_desktop() {
  local label="$1"
  local seconds="$2"
  echo "Launching ${label} under Xvfb for ${seconds}s"
  set +e
  dbus-run-session -- xvfb-run -a timeout "$seconds" flatpak run --user --filesystem="${course_dir}:ro" "$app_id"
  local code=$?
  set -e
  echo "${label} exit code: ${code}"
  if [[ "$code" -ne 124 ]]; then
    echo "::error::${label} stopped before timeout (exit ${code})" >&2
    exit 1
  fi
}

run_desktop "previous release Flatpak" 25

if [[ ! -f "$db_path" ]]; then
  echo "::error::Previous release Flatpak did not create database at ${db_path}" >&2
  exit 1
fi

seed_json="$(node "$state_helper" seed \
  --db "$db_path" \
  --config "$config_path" \
  --course-path "$course_dir" \
  --lesson-rel "01-intro.mp4" \
  --position 123 \
  --note "Smoke test note kept across Linux Flatpak upgrade")"
echo "Seeded state: ${seed_json}"

prev_schema="$(node -e "const s = JSON.parse(process.argv[1]); console.log(s.schemaVersion);" "$seed_json")"
lesson_sha="$(node -e "const s = JSON.parse(process.argv[1]); console.log(s.lessonSha256);" "$seed_json")"

echo "Upgrading in-place to candidate Flatpak: ${candidate_bundle}"
flatpak install --user -y --reinstall --bundle "$candidate_bundle"

candidate_perms="$(flatpak info --user --show-permissions "$app_id")"
echo "$candidate_perms"
if grep -Eq 'filesystems=.*(home|host)' <<<"$candidate_perms"; then
  echo "::error::Candidate Flatpak grants broad filesystem access" >&2
  exit 1
fi
if ! grep -q 'pulseaudio' <<<"$candidate_perms"; then
  echo "::error::Candidate Flatpak does not grant audio (pulseaudio)" >&2
  exit 1
fi
if ! grep -q 'WEBKIT_DISABLE_DMABUF_RENDERER=1' <<<"$candidate_perms"; then
  echo "::error::Candidate Flatpak does not disable WebKitGTK DMA-BUF renderer" >&2
  exit 1
fi

run_desktop "candidate Flatpak" 25

verify_json="$(node "$state_helper" verify \
  --db "$db_path" \
  --config "$config_path" \
  --course-path "$course_dir" \
  --lesson-rel "01-intro.mp4" \
  --lesson-sha256 "$lesson_sha" \
  --position 123 \
  --note "Smoke test note kept across Linux Flatpak upgrade" \
  --min-schema "$prev_schema")"
echo "Verified state: ${verify_json}"

echo "DESKTOP_LINUX_SMOKE_OK"
