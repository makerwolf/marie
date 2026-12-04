#!/usr/bin/env bash
# End-to-end check of the deployment: fresh install, start, backup, data loss, restore.
# Uses its own compose project, env file and port, and removes only what it created.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
export MARIE_PROJECT="marie-smoke-$$" MARIE_ENV_FILE="$tmp/env"
port="${MARIE_SMOKE_PORT:-3961}"
origin="http://localhost:$port"
compose() { docker compose --project-name "$MARIE_PROJECT" --env-file "$MARIE_ENV_FILE" -f "$here/compose.yaml" "$@"; }
step() { echo "== $*"; }
fail() { echo "FAILED: $*" >&2; compose logs --tail 50 >&2 || true; exit 1; }
cleanup() {
  [ ! -f "$MARIE_ENV_FILE" ] || compose --profile https down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
sql() { compose exec -T postgres psql -qAt -v ON_ERROR_STOP=1 -U marie_admin -d marie -c "$1"; }
in_app() { compose exec -T marie sh -c "$1"; }

step "setup"
"$here/setup.sh" --port "$port" --backup-dir "$tmp/backups" >/dev/null
echo "MARIE_IMAGE=${MARIE_IMAGE:-marie:smoke}" >> "$MARIE_ENV_FILE"
if "$here/setup.sh" >/dev/null 2>&1; then fail "setup overwrote an existing env file"; fi

step "build and start"
compose build migrate >/dev/null
"$here/marie" up >/dev/null
curl -fsS "$origin/api/health" | grep -q '"ok"' || fail "health"
curl -fsS "$origin/" | grep -qi '<!doctype html' || fail "web app"
curl -fsS "$origin/.well-known/oauth-protected-resource/mcp" | grep -q "$origin/mcp" || fail "MCP metadata"
token="$("$here/marie" setup-token)" && [ -n "$token" ] || fail "setup token"
[ "$(in_app 'id -u')" != 0 ] || fail "the server runs as root"
[ -z "$(compose exec -T marie printenv MARIE_DATABASE_OWNER_URL || true)" ] || fail "the server knows the owner role"

step "PDF rendering inside the image"
compose exec -T marie sh -c 'cat > /tmp/samples.ts' < "$here/../packages/einvoice/samples/invoices.ts"
compose exec -T marie sh -c 'cat > /tmp/smoke-pdf.mjs' < "$here/smoke-pdf.mjs"
in_app 'node /tmp/smoke-pdf.mjs' || fail "PDF rendering"

step "marker data"
sql "CREATE TABLE smoke_marker (value text); INSERT INTO smoke_marker VALUES ('before')"
in_app 'mkdir -p /data/files/smoke && echo before > /data/files/smoke/marker && chmod 400 /data/files/smoke/marker && chmod 700 /data/files/smoke'

step "backup"
archive="$("$here/marie" backup "$tmp/backups")"
[ -f "$archive" ] || fail "no archive"
case "$archive" in *.tar.enc) ;; *) fail "expected encrypted backup archive (.tar.enc), got $archive" ;; esac

step "large file archive check with GNU tar"
compose exec -T marie bash -euo pipefail -c '
  tar --version | head -n 1
  tar --version | grep -qi "GNU tar" || { echo "Expected GNU tar in image" >&2; exit 1; }
  d="$(mktemp -d /tmp/large-tar-XXXXXX)"
  trap '\''rm -rf "$d" /tmp/large.tar'\'' EXIT
  seq 1 4000 | xargs -I{} touch "$d/file-{}.txt"
  tar -C "$d" -cf /tmp/large.tar .
  [ -s /tmp/large.tar ]
  tar -tf /tmp/large.tar >/dev/null
  file_count="$(tar -tf /tmp/large.tar | wc -l)"
  [ "${file_count:-0}" -gt 4000 ]
' || fail "GNU tar 4000-file check"

step "the nightly backup of the VM"
nightly="$("$here/proxmox/nightly-backup.sh" 2>/dev/null)" || fail "nightly backup"
[ -f "$nightly" ] && [ -f "$archive" ] || fail "nightly backup removed or missed an archive"

step "damage, then restore"
sql "UPDATE smoke_marker SET value = 'after'"
in_app 'rm -f /data/files/smoke/marker && echo stray > /data/files/smoke/stray'
if MARIE_BACKUP_KEY="$(openssl rand -base64 32)" "$here/marie" restore "$archive" --yes >/dev/null 2>&1; then fail "wrong backup key accepted"; fi
"$here/marie" restore "$archive" --yes >/dev/null
[ "$(sql 'SELECT value FROM smoke_marker')" = before ] || fail "database not restored"
[ "$(in_app 'cat /data/files/smoke/marker')" = before ] || fail "file not restored"
in_app 'test ! -e /data/files/smoke/stray' || fail "stray file survived the restore"
curl -fsS "$origin/api/health" | grep -q '"ok"' || fail "health after restore"

step "restore onto an empty installation"
compose down --volumes >/dev/null 2>&1
"$here/marie" restore "$archive" --yes >/dev/null
[ "$(sql 'SELECT value FROM smoke_marker')" = before ] || fail "database not restored onto empty"
curl -fsS "$origin/api/health" | grep -q '"ok"' || fail "health on empty restore"

step "a damaged archive is refused"
printf 'x' > "$tmp/broken.tar"
if "$here/marie" restore "$tmp/broken.tar" --yes >/dev/null 2>&1; then fail "damaged archive accepted"; fi

step "update and password reset command"
"$here/marie" down >/dev/null 2>&1
out="$("$here/marie" update 2>/dev/null)" || fail "update"
echo "$out" | grep -q 'Backup before the update: .*marie-backup-' || fail "update made no backup after down"
[ "$(sql 'SELECT value FROM smoke_marker')" = before ] || fail "data lost by the update"
if out="$("$here/marie" reset-user nobody@example.test 2>&1)"; then fail "reset of an unknown user succeeded"; fi
echo "$out" | grep -qi 'nobody@example.test\|no user\|unknown' || fail "unexpected reset output: $out"

echo "Smoke test passed."
