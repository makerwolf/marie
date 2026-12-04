#!/usr/bin/env bash
# One backup, then removal of archives older than MARIE_BACKUP_KEEP_DAYS (default 30). Removal happens only
# after a successful backup, so the newest archive always stays.
set -euo pipefail
deploy="$(cd "$(dirname "$0")/.." && pwd)"
env_file="${MARIE_ENV_FILE:-$deploy/.env}"
[ -f "$env_file" ] || { echo "Nightly backup aborted: $env_file not found." >&2; exit 1; }
backup_key="${MARIE_BACKUP_KEY:-$(sed -n 's/^MARIE_BACKUP_KEY=//p' "$env_file" | tail -n 1)}"
if [ -z "$backup_key" ]; then
  cat >&2 <<EOF
Nightly backup aborted: MARIE_BACKUP_KEY is missing in $env_file.
Backups are encrypted by default. Add a key before the next run and copy it to your password manager:
  echo "MARIE_BACKUP_KEY=\$(openssl rand -base64 32)" >> "$env_file"
EOF
  exit 1
fi
archive="$("$deploy/marie" backup)"
keep="$(sed -n 's/^MARIE_BACKUP_KEEP_DAYS=//p' "$env_file" | tail -n 1)"
find "$(dirname "$archive")" -maxdepth 1 -type f \( -name 'marie-backup-*.tar' -o -name 'marie-backup-*.tar.enc' \) -mtime "+${keep:-30}" -delete
echo "$archive"
