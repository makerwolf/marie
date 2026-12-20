#!/usr/bin/env bash
# One backup, then removal of archives older than MARIE_BACKUP_KEEP_DAYS (default 30). Removal happens only
# after a successful backup, so the newest archive always stays.
set -euo pipefail
deploy="$(cd "$(dirname "$0")/.." && pwd)"
env_file="${MARIE_ENV_FILE:-$deploy/.env}"
[ -f "$env_file" ] || { echo "Nightly backup aborted: $env_file not found." >&2; exit 1; }
# The backup key is stored in the database (ADR-0034); `deploy/marie backup` refuses when there is none.
# --scheduled: the exports of the old system go along only if the setting of the web app (page "Sicherung") says so; off by default.
archive="$("$deploy/marie" backup --scheduled)" || {
  echo "Nightly backup failed. If MARIE has no backup key yet, create it in the web app (settings, page \"Sicherung\"); the recovery sheet it shows is what you must keep." >&2
  exit 1
}
keep="$(sed -n 's/^MARIE_BACKUP_KEEP_DAYS=//p' "$env_file" | tail -n 1)"
find "$(dirname "$archive")" -maxdepth 1 -type f \( -name 'marie-backup-*.tar' -o -name 'marie-backup-*.tar.enc' \) -mtime "+${keep:-30}" -delete
echo "$archive"
