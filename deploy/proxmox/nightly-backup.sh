#!/usr/bin/env bash
# One backup, then removal of archives older than MARIE_BACKUP_KEEP_DAYS (default 30). Removal happens only
# after a successful backup, so the newest archive always stays.
set -euo pipefail
deploy="$(cd "$(dirname "$0")/.." && pwd)"
env_file="${MARIE_ENV_FILE:-$deploy/.env}"
archive="$("$deploy/marie" backup)"
keep="$(sed -n 's/^MARIE_BACKUP_KEEP_DAYS=//p' "$env_file" | tail -n 1)"
find "$(dirname "$archive")" -maxdepth 1 -type f \( -name 'marie-backup-*.tar' -o -name 'marie-backup-*.tar.enc' \) -mtime "+${keep:-30}" -delete
echo "$archive"
