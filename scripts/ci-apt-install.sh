#!/usr/bin/env bash
# apt-get update + install for CI runners, with a hard limit per attempt: a slow mirror has hung jobs for minutes.
# Usage: scripts/ci-apt-install.sh <package>...  (APT_ATTEMPT_SECONDS sets the per-attempt timeout, default 75 s)
set -euo pipefail

sudo tee /etc/apt/apt.conf.d/99ci-resilience >/dev/null <<'CONF'
Acquire::Retries "3";
Acquire::http::Timeout "20";
Acquire::https::Timeout "20";
CONF
for attempt in 1 2 3; do
  if sudo env DEBIAN_FRONTEND=noninteractive timeout --kill-after=10 "${APT_ATTEMPT_SECONDS:-75}" bash -euo pipefail -c \
    'apt-get update; apt-get install -y --no-install-recommends "$@"' _ "$@"; then
    exit 0
  fi
  echo "::warning::apt install attempt ${attempt}/3 failed or timed out."
  if [ "${attempt}" -lt 3 ]; then
    sudo dpkg --configure -a || true
    if [ -s /etc/apt/apt-mirrors.txt ] && [ "$(wc -l < /etc/apt/apt-mirrors.txt)" -gt 1 ]; then
      echo "::warning::Dropping slow top mirror from /etc/apt/apt-mirrors.txt before retry."
      sudo sed -i '1d' /etc/apt/apt-mirrors.txt
    fi
    sleep 5
  fi
done
echo "::error::Failed to install $* after 3 attempts."
exit 1
