#!/usr/bin/env bash
# End-to-end check of the deployment: fresh install, start, backup (before and after the backup key), data loss, restore.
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
secret_key_of_env() { sed -n 's/^MARIE_SECRET_KEY=//p' "$MARIE_ENV_FILE" | tail -n 1; }

step "setup"
"$here/setup.sh" --port "$port" --backup-dir "$tmp/backups" >/dev/null
echo "MARIE_IMAGE=${MARIE_IMAGE:-marie:smoke}" >> "$MARIE_ENV_FILE"
if "$here/setup.sh" >/dev/null 2>&1; then fail "setup overwrote an existing env file"; fi
grep -q 'MARIE_BACKUP_KEY' "$MARIE_ENV_FILE" && fail "setup wrote a backup key into the env file"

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
# The exports of the old system (the import folder) are part of a backup unless it is asked otherwise.
in_app 'mkdir -p /data/import/smoke-org/export && echo before > /data/import/smoke-org/export/marker'

step "diagnostic archives of the bank fetch"
"$here/marie" yaxi-archives "$tmp/archives" 2>&1 >/dev/null | grep -q 'No diagnostic archives' || fail "yaxi-archives without an archive"
in_app 'echo sealed > "$MARIE_DIAGNOSTICS_DIR/yaxi-20260101T000000Z-smoke.txt"' || fail "the server cannot write to the volume of the diagnostic archives"
"$here/marie" yaxi-archives "$tmp/archives" >/dev/null 2>&1 || fail "yaxi-archives"
[ "$(cat "$tmp/archives/yaxi-20260101T000000Z-smoke.txt")" = sealed ] || fail "yaxi-archives did not copy the archive"

step "before a backup key exists"
if refusal="$("$here/marie" backup "$tmp/backups" 2>&1 >/dev/null)"; then fail "backup without a key was not refused"; fi
echo "$refusal" | grep -q 'Sicherung' || fail "the refusal does not name the page: $refusal"
echo "$refusal" | grep -q -- '--unencrypted' || fail "the refusal does not name --unencrypted: $refusal"
[ -z "$(ls "$tmp/backups" 2>/dev/null | grep -v '^\.work-' || true)" ] || fail "a refused backup left an archive"
plain="$("$here/marie" backup "$tmp/backups" --unencrypted 2>/dev/null)"
case "$plain" in *.tar) ;; *) fail "expected a plain archive (.tar), got $plain" ;; esac
[ -f "$plain" ] || fail "no plain archive"
update_out="$("$here/marie" update 2>"$tmp/update.err")" || fail "update without a key"
grep -qi 'not encrypted' "$tmp/update.err" || fail "update without a key did not say its backup is unencrypted"
echo "$update_out" | grep -q 'Backup before the update: .*marie-backup-.*\.tar$' || fail "update without a key made no plain archive: $update_out"
# An update does not touch the import folder, so its backup leaves it out; a backup made by hand takes it along.
update_archive="$(printf '%s\n' "$update_out" | sed -n 's/^Backup before the update: //p')"
update_members="$(tar -tf "$update_archive")"
plain_members="$(tar -tf "$plain")"
case "$update_members" in *import.tar*) fail "the backup of an update holds the import folder" ;; esac
case "$plain_members" in *import.tar*) ;; *) fail "the plain backup by hand holds no import.tar" ;; esac

step "the first person and the backup key, through the API"
# The keys stay in these two variables: they are never printed and never written to a file.
token="$("$here/marie" setup-token)" && [ -n "$token" ] || fail "setup token after the update"
compose exec -T marie sh -c 'cat > /tmp/smoke-key.mjs' < "$here/smoke-key.mjs"
keys="$(compose exec -T -e SMOKE_SETUP_TOKEN="$token" -e SMOKE_ORIGIN="$origin" marie node /tmp/smoke-key.mjs)" || fail "creating the first person and the backup key"
backup_key="$(printf '%s\n' "$keys" | sed -n 's/^backup //p')"
secret_key="$(printf '%s\n' "$keys" | sed -n 's/^secret //p')"
totp_secret="$(printf '%s\n' "$keys" | sed -n 's/^totp //p')"
keys=
[ "$(printf '%s' "$backup_key" | wc -c | tr -d ' ')" = 44 ] || fail "the backup key of the sheet is not 32 bytes of base64"
[ -n "$totp_secret" ] || fail "no authenticator secret"
[ "$secret_key" = "$(secret_key_of_env)" ] || fail "the secret key of the sheet is not the one of the env file"
case "$("$here/marie" backup "$tmp/backups" --unencrypted 2>/dev/null)" in *.tar) ;; *) fail "backup --unencrypted does not work once a key exists" ;; esac

step "backup"
archive="$("$here/marie" backup "$tmp/backups" 2>/dev/null)"
[ -f "$archive" ] || fail "no archive"
case "$archive" in *.tar.enc) ;; *) fail "expected encrypted backup archive (.tar.enc), got $archive" ;; esac
[ "$(sql "SELECT count(*) FROM backup_run WHERE encrypted AND archive_name = '$(basename "$archive")'")" = 1 ] || fail "the encrypted run was not recorded"
"$here/marie" backup "$tmp/backups" --bogus >/dev/null 2>&1 && fail "backup accepted an unknown option"
[ "$(sql "SELECT count(*) FROM backup_run WHERE NOT encrypted")" -ge 2 ] || fail "the plain runs were not recorded"
if grep -qF -- "$backup_key" "$archive"; then fail "the backup key appears in the archive in the clear"; fi

step "the backup service of the web app"
# Its heartbeat file is what the web app trusts (docs: the page "Sicherung" starts and downloads backups through this service).
heartbeat=
for _ in $(seq 1 30); do
  if compose exec -T backup test -f /data/backups/heartbeat 2>/dev/null; then heartbeat=1; break; fi
  sleep 1
done
[ -n "$heartbeat" ] || fail "the backup service wrote no heartbeat"

step "backup, upload and restore through the web app"
# The person's part, through the API (smoke-restore.mjs inside the image); the web server restarts during a restore, so what has to outlive it runs out here.
compose exec -T marie sh -c 'cat > /tmp/smoke-restore.mjs' < "$here/smoke-restore.mjs"
ui() { compose exec -T -e SMOKE_ORIGIN="$origin" -e SMOKE_TOTP_SECRET="$totp_secret" marie node /tmp/smoke-restore.mjs "$@"; }
ui_out="$(ui backup)" || fail "backup, download or upload through the API"
ui_archive="$(printf '%s\n' "$ui_out" | sed -n 's/^archive //p')"
ui_upload="$(printf '%s\n' "$ui_out" | sed -n 's/^uploaded //p')"
case "$ui_archive" in marie-backup-*.tar.enc) ;; *) fail "the web app made no archive: $ui_out" ;; esac
case "$ui_upload" in marie-upload-*.tar.enc) ;; *) fail "the upload made no archive: $ui_out" ;; esac
[ "$(compose exec -T backup head -c 8 "/data/backups/archives/$ui_archive")" = MARIEBK1 ] || fail "the archive of the web app is not encrypted"
[ "$(sql "SELECT count(*) FROM backup_run WHERE encrypted AND archive_name = '$ui_archive'")" = 1 ] || fail "the backup of the web app was not recorded"

sql "UPDATE smoke_marker SET value = 'ui-after'"
in_app 'rm -f /data/files/smoke/marker && echo stray > /data/files/smoke/stray'
in_app 'echo ui-after > /data/import/smoke-org/export/marker && echo stray > /data/import/smoke-org/stray'
restore_out="$(ui restore "$ui_archive")" || fail "asking for the restore through the API"
restore_job="$(printf '%s\n' "$restore_out" | sed -n 's/^job //p')"
[ -n "$restore_job" ] || fail "no restore job: $restore_out"
# The status needs no session and answers during the maintenance; connection errors are the moment the server restarts.
restore_done=
for _ in $(seq 1 300); do
  body="$(curl -sS --max-time 5 "$origin/api/installation/restore/$restore_job" 2>/dev/null || true)"
  case "$body" in
    *'"status":"done"'*) restore_done=1; break ;;
    *'"status":"failed"'*) fail "the restore failed: $body" ;;
  esac
  sleep 1
done
[ -n "$restore_done" ] || fail "the restore did not finish in five minutes"
# `done` is written before the server ends and restarts; the health check answers during the maintenance too: wait for a route that answers 503 then.
back=
for _ in $(seq 1 120); do
  if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$origin/api/setup" 2>/dev/null || true)" = 200 ]; then back=1; break; fi
  sleep 1
done
[ -n "$back" ] || fail "the server did not come back after the restore"
curl -fsS "$origin/api/health" | grep -q '"ok"' || fail "health after the restore through the web app"
[ "$(sql 'SELECT value FROM smoke_marker')" = before ] || fail "the database was not restored through the web app"
[ "$(in_app 'cat /data/files/smoke/marker')" = before ] || fail "the file was not restored through the web app"
in_app 'test ! -e /data/files/smoke/stray' || fail "a stray file survived the restore through the web app"
[ "$(in_app 'cat /data/import/smoke-org/export/marker')" = before ] || fail "the exports were not restored through the web app"
in_app 'test ! -e /data/import/smoke-org/stray' || fail "a stray file in the import folder survived the restore through the web app"
[ "$(sql "SELECT count(*) FROM restore_run WHERE archive_name = '$ui_archive'")" = 1 ] || fail "the restore was not recorded"
[ "$(sql 'SELECT count(*) FROM user_session WHERE ended_at IS NULL')" = 0 ] || fail "a sign-in session survived the restore"
[ "$(sql 'SELECT count(*) FROM backup_key')" = 1 ] || fail "the backup key did not come back with the restore"
safety="$(compose exec -T backup sh -c 'ls /data/backups/archives' | tr -d '\r' | grep '^marie-before-restore-.*\.tar\.enc$' | head -n 1)"
[ -n "$safety" ] || fail "no backup of the state before the restore"
ui "after" "$ui_archive" >/dev/null || fail "signing in after the restore, or the page does not show the restore"
compose exec -T backup sh -c 'test ! -e /data/files/.restore-new-* && test ! -e /data/files/.restore-old-* && test ! -e /data/import/.restore-new-* && test ! -e /data/import/.restore-old-*' || fail "a restore directory was left in the files or the import folder"
[ "$(sql "SELECT count(*) FROM pg_database WHERE datname IN ('marie_restore_staging', 'marie_restore_old')")" = 0 ] || fail "a database of the restore was left"

# The archive the worker made is one the script on the host takes, too: it holds the state before the restore (marker "ui-after").
compose exec -T backup cat "/data/backups/archives/$safety" > "$tmp/worker-made.tar.enc"
"$here/marie" restore "$tmp/worker-made.tar.enc" --yes >/dev/null || fail "deploy/marie restore does not accept the archive of the worker"
[ "$(sql 'SELECT value FROM smoke_marker')" = ui-after ] || fail "the archive of the worker did not hold the state before the restore"
# The safety backup of the restore held the exports, because the archive restored did.
[ "$(in_app 'cat /data/import/smoke-org/export/marker')" = ui-after ] || fail "the backup before the restore did not hold the exports"
curl -fsS "$origin/api/health" | grep -q '"ok"' || fail "health after the restore with the script"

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

step "a backup folder that is a link (releases/<name>/backups on a VM)"
mkdir -p "$tmp/real-backups"; ln -s "$tmp/real-backups" "$tmp/linked-backups"
for n in 1 2; do echo old > "$tmp/real-backups/marie-backup-2020010${n}T000000Z-00000000.tar"; touch -t "2020010${n}0000" "$tmp/real-backups/marie-backup-2020010${n}T000000Z-00000000.tar"; done
sql "SELECT backup_keep_days_set(owner_user_id, 7, now()) FROM installation" >/dev/null || fail "setting the days"
cp "$MARIE_ENV_FILE" "$tmp/env.before-link"
echo "MARIE_BACKUP_DIR=$tmp/linked-backups" >> "$MARIE_ENV_FILE"
"$here/marie" backup-cleanup >/dev/null 2>&1 || fail "backup-cleanup of a linked folder"
cp "$tmp/env.before-link" "$MARIE_ENV_FILE"
[ ! -e "$tmp/real-backups/marie-backup-20200101T000000Z-00000000.tar" ] && [ -f "$tmp/real-backups/marie-backup-20200102T000000Z-00000000.tar" ] \
  || fail "backup-cleanup did nothing in a linked folder"
host_report | grep -q '"archives":1,' || fail "the host report of a linked folder does not count its archive"

step "the nightly backup of the VM"
nightly="$("$here/proxmox/nightly-backup.sh" 2>/dev/null)" || fail "nightly backup"
[ -f "$nightly" ] && [ -f "$archive" ] || fail "nightly backup removed or missed an archive"
# The exports go along only if the setting of the web app (page "Sicherung") says so: off by default, then on.
archive_members() { MARIE_BACKUP_KEY="$backup_key" compose run --rm --no-deps -T -e MARIE_BACKUP_KEY --entrypoint node marie packages/server/dist/backup-crypto.js decrypt < "$1" | tar -tf -; }
case "$(archive_members "$nightly")" in *import.tar*) fail "the nightly backup holds the import folder although the setting is off" ;; esac
sql "SELECT backup_setting_set(owner_user_id, true, now()) FROM installation" >/dev/null || fail "switching on the setting of the nightly backup"
nightly_with="$("$here/proxmox/nightly-backup.sh" 2>/dev/null)" || fail "nightly backup with the setting on"
case "$(archive_members "$nightly_with")" in *import.tar*) ;; *) fail "the nightly backup holds no import.tar although the setting is on" ;; esac
sql "SELECT backup_setting_set(owner_user_id, false, now()) FROM installation" >/dev/null || fail "switching off the setting of the nightly backup"

step "old backups are removed after the days of the setting"
host_report() { compose exec -T backup cat /data/backups/host.json; }
host_report | grep -q '"keepDays":30' || fail "the host did not report its backup folder with the default of 30 days"
aged="$tmp/backups/marie-backup-20200101T000000Z-1.tar.enc"
other="$tmp/backups/keep-me.tar.enc"
age_file() { echo old > "$1"; touch -t 202001010000 "$1"; }
age_file "$aged"; age_file "$other"
sql "SELECT backup_keep_days_set(owner_user_id, 0, now()) FROM installation" >/dev/null || fail "setting the days"
"$here/marie" backup-cleanup >/dev/null 2>&1 || fail "backup-cleanup with 0 days"
[ -f "$aged" ] || fail "0 days (never) removed an archive"
sql "SELECT backup_keep_days_set(owner_user_id, 7, now()) FROM installation" >/dev/null || fail "setting the days"
aged_ui=marie-backup-20200101T000000Z-00000000.tar.enc
compose exec -T backup sh -c "echo old > /data/backups/archives/$aged_ui && touch -d 2020-01-01 /data/backups/archives/$aged_ui"
"$here/marie" backup-cleanup >/dev/null 2>&1 || fail "backup-cleanup with 7 days"
[ ! -e "$aged" ] || fail "an archive older than the setting is still there"
[ -f "$other" ] && [ -f "$nightly" ] && [ -f "$archive" ] || fail "backup-cleanup removed something it must keep"
host_report | grep -q '"keepDays":7' || fail "the host did not report the days of the setting"
# The backup service looks at its start (and every ten minutes).
compose restart backup >/dev/null 2>&1
gone=
for _ in $(seq 1 30); do
  if compose exec -T backup test ! -e "/data/backups/archives/$aged_ui" 2>/dev/null; then gone=1; break; fi
  sleep 1
done
[ -n "$gone" ] || fail "the backup service did not remove an old archive"
compose exec -T backup test -f "/data/backups/archives/$ui_archive" || fail "the backup service removed a new archive"
rm -f "$other"

step "damage, then restore"
sql "UPDATE smoke_marker SET value = 'after'"
in_app 'rm -f /data/files/smoke/marker && echo stray > /data/files/smoke/stray'
in_app 'echo after > /data/import/smoke-org/export/marker && echo stray > /data/import/smoke-org/stray'
if MARIE_BACKUP_KEY="$(openssl rand -base64 32)" "$here/marie" restore "$archive" --yes >/dev/null 2>&1; then fail "wrong backup key accepted"; fi
[ "$(sql 'SELECT value FROM smoke_marker')" = after ] || fail "a refused restore changed the database"
# With the stored keys: no key in the environment, the database holds it.
"$here/marie" restore "$archive" --yes >/dev/null
[ "$(sql 'SELECT value FROM smoke_marker')" = before ] || fail "database not restored"
[ "$(in_app 'cat /data/files/smoke/marker')" = before ] || fail "file not restored"
in_app 'test ! -e /data/files/smoke/stray' || fail "stray file survived the restore"
[ "$(in_app 'cat /data/import/smoke-org/export/marker')" = before ] || fail "the exports were not restored"
in_app 'test ! -e /data/import/smoke-org/stray' || fail "a stray file in the import folder survived the restore"
curl -fsS "$origin/api/health" | grep -q '"ok"' || fail "health after restore"

step "a backup without the exports leaves the import folder of a restore alone"
sql "UPDATE smoke_marker SET value = 'kept-db'"
in_app 'echo kept > /data/import/smoke-org/export/marker'
noimport="$("$here/marie" backup "$tmp/backups" --no-import 2>/dev/null)"
[ -f "$noimport" ] || fail "no archive without the exports"
sql "UPDATE smoke_marker SET value = 'later'"
"$here/marie" restore "$noimport" --yes >/dev/null
[ "$(sql 'SELECT value FROM smoke_marker')" = kept-db ] || fail "the database was not restored from the archive without exports"
[ "$(in_app 'cat /data/import/smoke-org/export/marker')" = kept ] || fail "a restore of an archive without exports changed the import folder"
in_app 'echo before > /data/import/smoke-org/export/marker'
sql "UPDATE smoke_marker SET value = 'before'"

step "restore onto an empty installation"
compose down --volumes >/dev/null 2>&1
# The empty installation holds no key: the backup key of the sheet comes from the environment.
if MARIE_BACKUP_KEY="$(openssl rand -base64 32)" "$here/marie" restore "$archive" --yes >/dev/null 2>&1; then fail "wrong backup key accepted on an empty installation"; fi
MARIE_BACKUP_KEY="$backup_key" "$here/marie" restore "$archive" --yes >/dev/null
[ "$(sql 'SELECT value FROM smoke_marker')" = before ] || fail "database not restored onto empty"
[ "$(in_app 'cat /data/import/smoke-org/export/marker')" = before ] || fail "the exports were not restored onto an empty installation"
curl -fsS "$origin/api/health" | grep -q '"ok"' || fail "health on empty restore"
[ "$(sql 'SELECT count(*) FROM backup_key')" = 1 ] || fail "the stored backup key did not come back with the restore"

step "restore during the setup of an installation with another secret key"
# A new machine: its own env file (new MARIE_SECRET_KEY, new database passwords), empty volumes, setup not done. The archive of the old installation and the two
# keys of its recovery sheet ($backup_key, $secret_key) come in through the setup routes, as the setup page does it.
cp "$MARIE_ENV_FILE" "$tmp/env-first"
compose down --volumes >/dev/null 2>&1
rm -f "$MARIE_ENV_FILE"
"$here/setup.sh" --port "$port" --backup-dir "$tmp/backups" >/dev/null
echo "MARIE_IMAGE=${MARIE_IMAGE:-marie:smoke}" >> "$MARIE_ENV_FILE"
[ "$(secret_key_of_env)" != "$secret_key" ] || fail "the new installation got the old secret key"
"$here/marie" up >/dev/null
curl -fsS "$origin/api/health" | grep -q '"ok"' || fail "health of the new installation"
heartbeat=
for _ in $(seq 1 30); do
  if compose exec -T backup test -f /data/backups/heartbeat 2>/dev/null; then heartbeat=1; break; fi
  sleep 1
done
[ -n "$heartbeat" ] || fail "the backup service of the new installation wrote no heartbeat"
[ "$(sql 'SELECT count(*) FROM app_user')" = 0 ] || fail "the new installation is not empty"
token="$("$here/marie" setup-token)" && [ -n "$token" ] || fail "setup token of the new installation"
curl -fsS "$origin/api/setup" | grep -q '"restore":"available"' || fail "the setup does not offer the restore"
compose exec -T marie sh -c 'cat > /tmp/smoke-setup-restore.mjs' < "$here/smoke-setup-restore.mjs"
setup_ui() { compose exec -T -e SMOKE_ORIGIN="$origin" -e SMOKE_SETUP_TOKEN="$token" -e SMOKE_BACKUP_KEY="$backup_key" -e SMOKE_SECRET_KEY="$secret_key" marie node /tmp/smoke-setup-restore.mjs "$@"; }
# Wrong keys fail and leave the setup open and the archive in place.
wrong_out="$(setup_ui wrong < "$archive")" || fail "the refusals of the restore during setup"
setup_archive="$(printf '%s\n' "$wrong_out" | sed -n 's/^uploaded //p')"
case "$setup_archive" in marie-upload-*.tar.enc) ;; *) fail "the upload during setup made no archive: $wrong_out" ;; esac
[ "$(sql 'SELECT count(*) FROM app_user')" = 0 ] || fail "a failed restore during setup changed the database"
compose exec -T backup test -f "/data/backups/archives/$setup_archive" || fail "a failed restore removed the uploaded archive"
# The keys of the sheet go through.
restore_out="$(setup_ui restore "$setup_archive")" || fail "asking for the restore during setup"
restore_job="$(printf '%s\n' "$restore_out" | sed -n 's/^job //p')"
[ -n "$restore_job" ] || fail "no restore job during setup: $restore_out"
restore_done=
for _ in $(seq 1 300); do
  body="$(curl -sS --max-time 5 "$origin/api/installation/restore/$restore_job" 2>/dev/null || true)"
  case "$body" in
    *'"status":"done"'*) restore_done=1; break ;;
    *'"status":"failed"'*) fail "the restore during setup failed: $body" ;;
  esac
  sleep 1
done
[ -n "$restore_done" ] || fail "the restore during setup did not finish in five minutes"
back=
for _ in $(seq 1 120); do
  if curl -fsS --max-time 5 "$origin/api/setup" 2>/dev/null | grep -q '"needed":false'; then back=1; break; fi
  sleep 1
done
[ -n "$back" ] || fail "the server did not come back, set up, after the restore during setup"
curl -fsS "$origin/api/health" | grep -q '"ok"' || fail "health after the restore during setup"
[ "$(sql 'SELECT value FROM smoke_marker')" = before ] || fail "the database was not restored during setup"
[ "$(in_app 'cat /data/files/smoke/marker')" = before ] || fail "the file was not restored during setup"
[ "$(in_app 'cat /data/import/smoke-org/export/marker')" = before ] || fail "the exports were not restored during setup"
[ "$(sql "SELECT count(*) FROM restore_run WHERE archive_name = '$setup_archive' AND secret_key_changed AND requested_by IS NULL")" = 1 ] || fail "the restore during setup was not recorded as one that changed the secret key"
[ "$(sql 'SELECT count(*) FROM user_session WHERE ended_at IS NULL')" = 0 ] || fail "a sign-in session survived the restore during setup"
[ "$(compose exec -T backup sh -c 'ls /data/backups/archives' | tr -d '\r' | grep -c '^marie-before-restore-')" = 0 ] || fail "a restore during setup made a safety backup of an empty installation"
# The person signs in with the old password and authenticator; the page says the sheet is outdated (the installation has another secret key now).
# The container is a new one: the script has to be copied into it.
compose exec -T marie sh -c 'cat > /tmp/smoke-restore.mjs' < "$here/smoke-restore.mjs"
compose exec -T -e SMOKE_ORIGIN="$origin" -e SMOKE_TOTP_SECRET="$totp_secret" -e SMOKE_EXPECT_SHEET_OUTDATED=1 marie node /tmp/smoke-restore.mjs after "$setup_archive" >/dev/null || fail "signing in after the restore during setup, or the sheet is not reported as outdated"
# MARIE starts again with its own key alone: the signing keys and every sealed value were re-sealed (`reseal` and `marie` check them at every start).
"$here/marie" down >/dev/null 2>&1
"$here/marie" up >/dev/null || fail "restart after the restore during setup"
curl -fsS "$origin/api/health" | grep -q '"ok"' || fail "health after the restart"
curl -fsS "$origin/api/setup" | grep -q '"needed":false' || fail "the setup is open again after the restart"
[ "$(sql 'SELECT value FROM smoke_marker')" = before ] || fail "data lost by the restart"
# The container is a new one: the script has to be copied into it.
compose exec -T marie sh -c 'cat > /tmp/smoke-restore.mjs' < "$here/smoke-restore.mjs"
compose exec -T -e SMOKE_ORIGIN="$origin" -e SMOKE_TOTP_SECRET="$totp_secret" -e SMOKE_EXPECT_SHEET_OUTDATED=1 marie node /tmp/smoke-restore.mjs after "$setup_archive" >/dev/null || fail "signing in after the restart"
# Setup is complete now: the token opens nothing any more.
after_out="$(curl -s -X POST "$origin/api/setup/restore/archives" -H 'content-type: application/json' -H 'x-marie-request: 1' -H 'sec-fetch-site: same-origin' -H "origin: $origin" -d "{\"setupToken\":\"$token\"}")"
printf '%s' "$after_out" | grep -q 'invalid_setup_token' || fail "the setup token still works after the setup: $after_out"

step "setup of a new machine takes the secret key of the sheet"
MARIE_SECRET_KEY="$secret_key" MARIE_ENV_FILE="$tmp/env-recovery" "$here/setup.sh" --recovery --port "$port" >/dev/null || fail "setup --recovery"
[ "$(sed -n 's/^MARIE_SECRET_KEY=//p' "$tmp/env-recovery")" = "$secret_key" ] || fail "setup --recovery did not write the secret key of the sheet"
grep -q 'MARIE_BACKUP_KEY' "$tmp/env-recovery" && fail "setup --recovery wrote a backup key"
if MARIE_SECRET_KEY="not-a-key" MARIE_ENV_FILE="$tmp/env-bad" "$here/setup.sh" --recovery >/dev/null 2>&1; then fail "setup --recovery accepted a malformed key"; fi
[ ! -e "$tmp/env-bad" ] || fail "setup --recovery wrote a file for a malformed key"

step "a damaged archive is refused"
printf 'x' > "$tmp/broken.tar"
if "$here/marie" restore "$tmp/broken.tar" --yes >/dev/null 2>&1; then fail "damaged archive accepted"; fi

step "volumes that the image before the update does not know"
# What happened to the folder of the update service (ADR-0064): the backup of an update runs with the old image, which has no such folder, so Docker makes
# the volume for root; then the service of the host writes into it, and the new image cannot set the owner any more.
"$here/marie" down >/dev/null 2>&1
docker volume rm "${MARIE_PROJECT}_update" "${MARIE_PROJECT}_diagnostics" >/dev/null || fail "removing two volumes of the test"
smoke_image="$(sed -n 's/^MARIE_IMAGE=//p' "$MARIE_ENV_FILE" | tail -n 1)"
printf 'FROM %s\nUSER root\nRUN rmdir /data/update /data/diagnostics\nUSER node\n' "$smoke_image" | docker build -q -t "$smoke_image" - >/dev/null || fail "building the older image"
"$here/marie" backup "$tmp/backups" --no-import >/dev/null 2>&1 || fail "backup with the older image"
compose run --rm --no-deps -T --user 0:0 --entrypoint sh marie -c 'echo "{}" > /data/update/host.json && echo x > /data/diagnostics/x' >/dev/null 2>&1 || fail "writing into the volumes as the host does"
owner_of() { compose run --rm --no-deps -T --entrypoint stat marie -c '%u:%a' "$1" 2>/dev/null; }
[ "$(owner_of /data/update)" = 0:755 ] || fail "the test does not show the fault: /data/update does not belong to root ($(owner_of /data/update))"

step "update and password reset command"
out="$("$here/marie" update 2>/dev/null)" || fail "update"
in_app 'for d in /data/*; do touch "$d/.smoke" && rm "$d/.smoke" || exit 1; done' || fail "the server cannot write in one of its folders after the update"
[ "$(owner_of /data/update)" = 1000:755 ] && [ "$(owner_of /data/diagnostics)" = 1000:700 ] || fail "owner or mode of the repaired folders"
[ "$(owner_of /data/update/host.json | cut -d: -f1)" = 0 ] || fail "the repair changed a file inside the volume"
echo "$out" | grep -q 'Backup before the update: .*marie-backup-.*\.tar\.enc$' || fail "update made no encrypted backup after down"
[ "$(sql 'SELECT value FROM smoke_marker')" = before ] || fail "data lost by the update"
if out="$("$here/marie" reset-user nobody@example.test 2>&1)"; then fail "reset of an unknown user succeeded"; fi
echo "$out" | grep -qi 'nobody@example.test\|no user\|unknown' || fail "unexpected reset output: $out"

echo "Smoke test passed."
