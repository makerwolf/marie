#!/usr/bin/env bash
# One backup, then removal of old archives (`deploy/marie backup-cleanup`): after the days set in the web app (page "Sicherung"), or after
# MARIE_BACKUP_KEEP_DAYS (default 30) while nobody chose there. Removal happens only after a successful backup.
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
# stdout is the archive's path only.
"$deploy/marie" backup-cleanup >&2 || echo "The backup was made, but old archives could not be removed." >&2
echo "$archive"
