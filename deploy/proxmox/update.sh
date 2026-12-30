#!/usr/bin/env bash
# Updates MARIE inside the VM to a release of github.com/makerwolf/marie (run as root).
#
#   update.sh              the newest release (pre-releases included)
#   update.sh v2026.12.0   this release
#   update.sh --check      says what is installed and what is newest, changes nothing
#   update.sh --force      also an older release, or one that cannot be compared with the installed version
#
# Downloads the source over HTTPS, unpacks it as a new directory under /opt/marie/releases, runs `deploy/marie update` of that
# directory, which makes a backup, builds, switches `current` and starts. If the download, the unpacking, the backup or the build
# fails, `current` stays and the update can be tried again. If the start fails, `current` is switched all the same: the new
# containers may run and the database may be migrated.
#
# For the update service of the web app (ADR-0064, update-agent.sh): with MARIE_UPDATE_STEP_FILE set, the name of the step that starts is
# written to that file (downloading here; backup, building, starting by `deploy/marie update`) and the exit status tells the cause:
# 10 the download failed, 11 unpacking failed, 12 `deploy/marie update` failed, 1 anything else. Without it nothing changes (status 1).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=release-lib.sh
. "$here/release-lib.sh"

repo="makerwolf/marie"
api_url="${MARIE_RELEASES_URL:-https://api.github.com/repos/$repo/releases?per_page=30}"
download_base="${MARIE_DOWNLOAD_BASE:-https://github.com/$repo/archive/refs/tags}"

die() { echo "$*" >&2; exit 1; }
# fail STATUS MESSAGE: like die, with a status of its own when the update service asked for steps.
fail() { local code="$1"; shift; echo "$*" >&2; if [ -n "${MARIE_UPDATE_STEP_FILE:-}" ]; then exit "$code"; fi; exit 1; }
step() { [ -z "${MARIE_UPDATE_STEP_FILE:-}" ] || printf '%s\n' "$1" > "$MARIE_UPDATE_STEP_FILE" 2>/dev/null || true; }
usage() { echo "Usage: update.sh [--check] [--force] [tag]" >&2; }

check=0 force=0 want=
while [ $# -gt 0 ]; do
  case "$1" in
    --check) check=1; shift ;;
    --force) force=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) usage; exit 2 ;;
    *) [ -z "$want" ] || { usage; exit 2; }; want="$1"; shift ;;
  esac
done

target="$(marie_target)"
installed="$(marie_installed_release)"

# The newest release that is not a draft. Pre-releases count: there are only those so far.
newest_release() {
  curl -fsSL --proto '=https' --tlsv1.2 "$api_url" | python3 -I -c '
import json, sys
for release in json.load(sys.stdin):
    if not release.get("draft"):
        print(release["tag_name"]); break
'
}

if [ "$check" = 1 ]; then
  echo "Installed: ${installed:-nothing}"
  newest="$(newest_release)" || die "The list of releases could not be fetched."
  [ -n "$newest" ] || die "GitHub lists no release."
  marie_valid_tag "$newest" || die "The newest release has an unexpected name: $newest"
  echo "Newest:    $newest"
  if [ "$installed" = "$newest" ]; then echo "Up to date."; else echo "Update with: $0"; fi
  exit 0
fi

[ -f "$target/marie.env" ] || die "$target/marie.env is missing. This is not an installation that was set up: nothing to update."
[ -n "$installed" ] || die "$target/current is not a link to a release."

if [ -z "$want" ]; then
  want="$(newest_release)" || die "The list of releases could not be fetched."
  [ -n "$want" ] || die "GitHub lists no release."
fi
marie_valid_tag "$want" || die "Not a release tag: $want (expected a name such as v2026.12.0-alpha.4)."

if [ "$want" = "$installed" ]; then echo "$installed is installed already. Nothing to do. (If its update was interrupted: $target/current/deploy/marie update)"; exit 0; fi

if [ "$force" != 1 ] && ! marie_valid_tag "$installed"; then
  # ship.sh names a release after its commit, --source-archive after its checksum: neither can be compared with a tag.
  die "The installed version ($installed) was copied from a computer and is no release, so it cannot be told whether $want is newer. An older program may not work with the database. If you are sure that $want is newer: update.sh --force $want"
fi
if order="$(marie_version_cmp "$want" "$installed")"; then
  if [ "$order" = -1 ] && [ "$force" != 1 ]; then
    die "$want is older than the installed $installed. A newer version may have changed the database schema, and an older program may not work with it. If you are sure (a backup was made and you will restore it): update.sh --force $want"
  fi
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
step downloading
echo "Downloading $want ..."
curl -fsSL --proto '=https' --tlsv1.2 -o "$work/source.tar.gz" "$download_base/$want.tar.gz" || fail 10 "The download of $want failed. Nothing was changed."
marie_unpack_release "$work/source.tar.gz" "$want" || fail 11 "Unpacking failed. Nothing was changed; $installed stays active."
# `current` is switched by `deploy/marie update` between the build and the start; here once more, for a release that does not do so. Installs the units (backup, update service) of the new source, so that a release can bring a newer
# update service. A failure of the units is no reason to stop.
activate() {
  marie_switch_current "$want"
  echo "Active now: $want (before: $installed)."
  if [ -x "$target/current/deploy/proxmox/install-units.sh" ]; then
    "$target/current/deploy/proxmox/install-units.sh" || echo "Warning: the systemd units could not be installed again; run $target/current/deploy/proxmox/install-units.sh" >&2
  fi
}
# The step reached decides what a failure leaves behind, so there is always a step file, asked for or not.
stepfile="${MARIE_UPDATE_STEP_FILE:-$work/step}"
echo "Updating to $want ..."
if MARIE_UPDATE_SWITCH=1 MARIE_UPDATE_STEP_FILE="$stepfile" "$target/releases/$want/deploy/marie" update; then
  activate
elif [ "$(cat "$stepfile" 2>/dev/null)" = starting ]; then
  activate
  fail 12 "The update to $want did not finish. $want is the active source already. After fixing the cause run: $target/current/deploy/marie update"
else
  again="$target/current/deploy/proxmox/update.sh$([ "$force" != 1 ] || echo ' --force') $want"
  fail 12 "The update to $want did not finish; $installed stays active. After fixing the cause simply try again: $again"
fi
