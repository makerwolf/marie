#!/usr/bin/env bash
# Shared by bootstrap.sh (first installation inside the VM) and update.sh: unpacking a source archive into
# /opt/marie/releases/<name> with the layout ship.sh makes, switching `current`, comparing versions.
# Sourced, not run. Works with the bash of macOS (3.2) so the tests can run there.
#
#   /opt/marie/current -> releases/<name>      the active version, switched last
#   /opt/marie/releases/<name>/                one directory per version (deploy/.env and backups are links)
#   /opt/marie/marie.env                       configuration and secrets
#   /opt/marie/backups/                        default backup directory

marie_target() {
  local target="${MARIE_TARGET_DIR:-/opt/marie}"
  case "$target" in
    /*) ;;
    *) echo "Invalid MARIE_TARGET_DIR: must be an absolute path." >&2; return 2 ;;
  esac
  if ! printf '%s' "$target" | grep -Eq '^/[A-Za-z0-9._/-]+$' || printf '%s' "$target" | grep -Eq '(^|/)\.\.(/|$)'; then
    echo "Invalid MARIE_TARGET_DIR: unsafe characters or traversal in '$target'." >&2; return 2
  fi
  printf '%s\n' "${target%/}"
}

# A release name: a version tag (v2026.12.0-alpha.4) or local-<12 hex>.
marie_valid_release_name() {
  grep -Eq '^(v[0-9]{4}\.[0-9]{1,2}\.[0-9]+(-(alpha|beta)\.[0-9]+)?|local-[0-9a-f]{12})$' <<<"$1"
}

marie_valid_tag() {
  grep -Eq '^v[0-9]{4}\.[0-9]{1,2}\.[0-9]+(-(alpha|beta)\.[0-9]+)?$' <<<"$1"
}

# Prints -1, 0 or 1 (A older than, equal to, newer than B). alpha < beta < release; 2026.12.0-alpha.4 < 2026.12.0.
# Returns 2 and prints nothing when one side is no version tag.
marie_version_cmp() {
  local ka kb
  marie_valid_tag "$1" && marie_valid_tag "$2" || return 2
  ka="$(marie_version_key "$1")"; kb="$(marie_version_key "$2")"
  if [[ $ka < $kb ]]; then echo -1; elif [[ $ka > $kb ]]; then echo 1; else echo 0; fi
}

# A string of fixed width that sorts like the version: year, month, n, rank (0 alpha, 1 beta, 2 release), number.
marie_version_key() {
  local v="${1#v}" core pre='' rank=2 num=0 year month n
  core="${v%%-*}"
  case "$v" in *-*) pre="${v#*-}" ;; esac
  case "$pre" in
    alpha.*) rank=0; num="${pre#alpha.}" ;;
    beta.*) rank=1; num="${pre#beta.}" ;;
  esac
  IFS=. read -r year month n <<<"$core"
  printf '%05d%03d%05d%d%05d\n' "$((10#$year))" "$((10#$month))" "$((10#$n))" "$rank" "$((10#$num))"
}

# marie_unpack_release ARCHIVE NAME
# Unpacks a .tar or .tar.gz (a GitHub tarball with one top directory, or `git archive` without) into
# <target>/releases/NAME. An existing complete release of that name is kept as it is. Does not touch `current`.
marie_unpack_release() {
  local archive="$1" name="$2" target release tmp root count entry listing
  marie_valid_release_name "$name" || { echo "Invalid release name: $name" >&2; return 2; }
  [ -f "$archive" ] || { echo "No such archive: $archive" >&2; return 1; }
  target="$(marie_target)" || return 2
  release="$target/releases/$name"
  mkdir -p "$target/releases" "$target/backups"
  chmod 700 "$target/backups"
  if [ -f "$release/deploy/compose.yaml" ] && [ -f "$release/REVISION" ]; then
    echo "Release $name is in place already."
    return 0
  fi
  listing="$(tar -tf "$archive" 2>/dev/null || true)"
  if grep -Eq '(^|/)\.\.(/|$)|^/' <<<"$listing"; then
    echo "The archive holds paths that leave its directory; refused." >&2; return 1
  fi
  tmp="$(mktemp -d "$target/releases/.unpack.XXXXXX")" || return 1
  if ! tar -xf "$archive" -C "$tmp"; then
    rm -rf "$tmp"; echo "The archive could not be unpacked." >&2; return 1
  fi
  root="$tmp"
  if [ ! -d "$tmp/deploy" ]; then
    count=0
    for entry in "$tmp"/* "$tmp"/.[!.]*; do
      [ -e "$entry" ] || continue
      count=$((count + 1)); root="$entry"
    done
    [ "$count" = 1 ] && [ -d "$root" ] || { rm -rf "$tmp"; echo "The archive has no deploy/ directory." >&2; return 1; }
  fi
  if [ ! -f "$root/deploy/compose.yaml" ]; then
    rm -rf "$tmp"; echo "The archive holds no deploy/compose.yaml; it is not a MARIE source archive." >&2; return 1
  fi
  rm -rf "$release"
  mv "$root" "$release"
  rm -rf "$tmp"
  ln -s ../../../marie.env "$release/deploy/.env"
  ln -s ../../backups "$release/backups"
  printf '%s\n' "$name" > "$release/REVISION"
  echo "Unpacked $name."
}

# marie_switch_current NAME: the link goes last, after a complete unpack.
marie_switch_current() {
  local name="$1" target
  target="$(marie_target)" || return 2
  [ -f "$target/releases/$name/deploy/compose.yaml" ] || { echo "Release $name is not complete." >&2; return 1; }
  if [ -e "$target/current" ] && [ ! -L "$target/current" ]; then echo "$target/current is not a link." >&2; return 1; fi
  ln -sfn "releases/$name" "$target/current"
}

# Name of the installed release, or nothing.
marie_installed_release() {
  local target link
  target="$(marie_target)" || return 2
  [ -L "$target/current" ] || return 0
  link="$(readlink "$target/current")"
  basename "$link"
}
