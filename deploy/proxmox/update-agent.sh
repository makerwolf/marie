#!/usr/bin/env bash
# The update service of the host (ADR-0064): run every minute by marie-update.timer as root. It writes a heartbeat for the web app and, when the
# web app left a request, checks it and runs update.sh. It talks to the server through three files in the volume `update` only:
#
#   host.json     written here every minute: { at, installed, agent }
#   request.json  written by the server: { id, tag, requestedAt, allowUncomparable }; hostile input, checked here, removed before acting
#   state.json    written here: { id, tag, from, step, error, startedAt, endedAt }; codes only, never output of a tool
#
# The output of update.sh goes to the log (MARIE_UPDATE_LOG, default /var/log/marie-update.log). Replaced in tests: MARIE_TARGET_DIR,
# MARIE_UPDATE_LOCK, MARIE_UPDATE_NO_LOCK=1 (no flock, as on macOS), MARIE_UPDATE_POLL (seconds between looks at the step).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=release-lib.sh
. "$here/release-lib.sh"
umask 022

target="$(marie_target)"
log="${MARIE_UPDATE_LOG:-/var/log/marie-update.log}"
lock="${MARIE_UPDATE_LOCK:-/run/marie-update.lock}"
poll="${MARIE_UPDATE_POLL:-1}"
max_request=4096
max_age=900
max_future=300

# No two runs at once (the timer does not start the unit twice either).
if [ "${MARIE_UPDATE_NO_LOCK:-}" != 1 ]; then
  command -v flock >/dev/null 2>&1 || { echo "flock is missing." >&2; exit 1; }
  exec 9>"$lock"
  flock -n 9 || exit 0
fi

current_marie="$target/current/deploy/marie"
[ -x "$current_marie" ] || exit 0
dir="$("$current_marie" update-dir 2>/dev/null)" || exit 0
case "$dir" in /*) ;; *) exit 0 ;; esac
[ -d "$dir" ] || exit 0

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# All JSON is made by json.dumps, from values that are arguments, never from text pasted together. The file is written next to its
# place under a random name and renamed: the reader never sees half a file, and a link left in the folder by the server is replaced, not followed.
write_json() { # host AT INSTALLED | state ID TAG FROM STEP ERROR STARTED ENDED  (empty = null)
  local kind="$1"; shift
  python3 -I -c '
import json, os, shutil, sys, tempfile
kind, path, a = sys.argv[1], sys.argv[2], sys.argv[3:]
def nul(v):
    return v if v else None
if kind == "host":
    obj = {"at": a[0], "installed": nul(a[1]), "agent": 1}
else:
    obj = dict((k, nul(v)) for k, v in zip(["id", "tag", "from", "step", "error", "startedAt", "endedAt"], a))
fd, tmp = tempfile.mkstemp(prefix="." + os.path.basename(path) + ".", dir=os.path.dirname(path))
try:
    with os.fdopen(fd, "w") as f:
        f.write(json.dumps(obj) + "\n")
        # By the descriptor, not the path: the container can write this folder and could put a link in its place.
        os.fchmod(f.fileno(), 0o644)
    try:
        os.replace(tmp, path)
    except IsADirectoryError:
        # The server can write this folder and put a directory in the place of the file. rmtree follows no link.
        shutil.rmtree(path)
        os.replace(tmp, path)
except BaseException:
    try:
        os.unlink(tmp)
    except OSError:
        pass
    raise
' "$kind" "$dir/$kind.json" "$@"
}
write_host() { write_json host "$(now)" "$(marie_installed_release)"; }
write_state() { write_json state "$@"; }

# The request: read without following a link, at most 4 KB, strict JSON with exactly the four keys and types, and every rule of ADR-0064
# point 5 that does not need the installed version. Prints id, tag, allowUncomparable (an empty line for what is not valid), exit status 3 = refused.
READ_REQUEST='
import json, os, re, stat, sys
from datetime import datetime, timezone
path, limit, max_age, max_future = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
UUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
TAG = re.compile(r"v[0-9]{4}\.[0-9]{1,2}\.[0-9]+(-(alpha|beta)\.[0-9]+)?")
TIME = re.compile(r"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(\.[0-9]{1,9})?(Z|\+00:00)")
out = ["", "", ""]
def done(ok):
    for line in out:
        print(line)
    sys.exit(0 if ok else 3)
try:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            done(False)
        data = os.read(fd, limit + 1)
    finally:
        os.close(fd)
except OSError:
    done(False)
if len(data) > limit:
    done(False)
def no_duplicates(pairs):
    keys = [k for k, _ in pairs]
    if len(set(keys)) != len(keys):
        raise ValueError("duplicate key")
    return dict(pairs)
def no_constant(name):
    raise ValueError(name)
try:
    req = json.loads(data.decode("utf-8"), object_pairs_hook=no_duplicates, parse_constant=no_constant)
except (ValueError, UnicodeDecodeError, RecursionError):
    done(False)
if not isinstance(req, dict) or set(req) != {"id", "tag", "requestedAt", "allowUncomparable"}:
    done(False)
rid, tag, at, allow = req["id"], req["tag"], req["requestedAt"], req["allowUncomparable"]
if isinstance(rid, str) and UUID.fullmatch(rid):
    out[0] = rid
if isinstance(tag, str) and TAG.fullmatch(tag):
    out[1] = tag
if not (isinstance(allow, bool) and out[0] and out[1] and isinstance(at, str)):
    done(False)
out[2] = "true" if allow else "false"
m = TIME.fullmatch(at)
if not m:
    done(False)
try:
    when = datetime.strptime(m.group(1), "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
except ValueError:
    done(False)
age = (datetime.now(timezone.utc) - when).total_seconds()
if age > max_age or age < -max_future:
    done(False)
done(True)
'

write_host

# A state that still names a running step although nothing runs (this run holds the lock): the update was cut off, by a reboot for example.
# It ends as failed, so that the web app stops waiting. The file lies in a folder the server writes to: read as carefully as a request.
OPEN_STATE='
import json, os, re, stat, sys
path, limit = sys.argv[1], int(sys.argv[2])
FORMS = {
    "id": re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"),
    "tag": re.compile(r"v[0-9]{4}\.[0-9]{1,2}\.[0-9]+(-(alpha|beta)\.[0-9]+)?"),
    "from": re.compile(r"v[0-9]{4}\.[0-9]{1,2}\.[0-9]+(-(alpha|beta)\.[0-9]+)?|local-[0-9a-f]{12}"),
    "startedAt": re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z"),
}
try:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            sys.exit(1)
        data = os.read(fd, limit + 1)
    finally:
        os.close(fd)
    state = json.loads(data.decode("utf-8")) if len(data) <= limit else None
except (OSError, ValueError, UnicodeDecodeError, RecursionError):
    sys.exit(1)
if not isinstance(state, dict) or state.get("step") not in ("downloading", "backup", "building", "starting"):
    sys.exit(1)
for key, form in FORMS.items():
    value = state.get(key)
    print(value if isinstance(value, str) and form.fullmatch(value) else "")
'
if open_state="$(python3 -I -c "$OPEN_STATE" "$dir/state.json" "$max_request" 2>/dev/null)"; then
  write_state "$(printf '%s\n' "$open_state" | sed -n 1p)" "$(printf '%s\n' "$open_state" | sed -n 2p)" "$(printf '%s\n' "$open_state" | sed -n 3p)" \
    failed update_failed "$(printf '%s\n' "$open_state" | sed -n 4p)" "$(now)"
  echo "=== $(now) an update that was cut off is marked as failed ===" >> "$log" 2>/dev/null || true
fi

req="$dir/request.json"
{ [ -e "$req" ] || [ -L "$req" ]; } || exit 0

ok=1
parsed="$(python3 -I -c "$READ_REQUEST" "$req" "$max_request" "$max_age" "$max_future" 2>/dev/null)" || ok=0
rm -rf -- "$req"   # never taken twice, whatever the answer
id="$(printf '%s\n' "$parsed" | sed -n 1p)"
tag="$(printf '%s\n' "$parsed" | sed -n 2p)"
allow="$(printf '%s\n' "$parsed" | sed -n 3p)"
installed="$(marie_installed_release)"
started="$(now)"

force=0
if [ "$ok" = 1 ]; then
  if marie_valid_tag "$installed"; then
    # Only a newer release; the flag of the request is of no use here.
    order="$(marie_version_cmp "$tag" "$installed")" || order=
    [ "$order" = 1 ] || ok=0
  elif [ -n "$installed" ] && [ "$allow" = true ]; then
    force=1   # the installed version is no tag and cannot be compared: the person said so
  else
    ok=0
  fi
fi
if [ "$ok" != 1 ]; then
  write_state "$id" "$tag" "$installed" failed refused "$started" "$(now)"
  { echo "=== $(now) request refused (id ${id:-?}, tag ${tag:-?}) ==="; } >> "$log" 2>/dev/null || true
  exit 0
fi

touch "$log"; chmod 600 "$log"
echo "=== $started update id=$id tag=$tag from=$installed ===" >> "$log"
stepdir="$(mktemp -d)"
trap 'rm -rf "$stepdir"' EXIT
stepfile="$stepdir/step"
: > "$stepfile"
write_state "$id" "$tag" "$installed" downloading "" "$started" ""

args=()
[ "$force" = 1 ] && args+=(--force)
rc=0
MARIE_UPDATE_STEP_FILE="$stepfile" "$here/update.sh" ${args[@]+"${args[@]}"} "$tag" >> "$log" 2>&1 &
pid=$!
last=downloading
beat="$(date +%s)"
while kill -0 "$pid" 2>/dev/null; do
  step="$(head -n 1 "$stepfile" 2>/dev/null || true)"
  case "$step" in
    downloading|backup|building|starting)
      if [ "$step" != "$last" ]; then write_state "$id" "$tag" "$installed" "$step" "" "$started" ""; last="$step"; fi ;;
  esac
  # A long update must not look like a missing service.
  if [ "$(( $(date +%s) - beat ))" -ge 30 ]; then write_host; beat="$(date +%s)"; fi
  sleep "$poll"
done
wait "$pid" || rc=$?

case "$rc" in
  0) write_state "$id" "$tag" "$installed" done "" "$started" "$(now)" ;;
  10) write_state "$id" "$tag" "$installed" failed download_failed "$started" "$(now)" ;;
  11) write_state "$id" "$tag" "$installed" failed unpack_failed "$started" "$(now)" ;;
  *) write_state "$id" "$tag" "$installed" failed update_failed "$started" "$(now)" ;;
esac
echo "=== $(now) update ended with status $rc ===" >> "$log"
write_host
