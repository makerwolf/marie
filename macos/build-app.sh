#!/usr/bin/env bash
# Builds "MARIE.app" into macos/build/.
#   ./build-app.sh            signed ad hoc, for the computer it was built on; without the share menu
#   ./build-app.sh --signed   signed with the first "Apple Development" certificate of the keychain, with "MARIE" in the
#                             share menu: the app and its extension share a folder, and macOS wants a team for that
# Neither ever updates itself; the app that does is made by release.sh.
# For a copy beside the real app: MARIE_APP_ID (another bundle identifier) and MARIE_APP_OUT (another folder).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"

id="${MARIE_APP_ID:-io.github.makerwolf.marie}"
out="${MARIE_APP_OUT:-$here/build}"
identity="-"
group=""
sign_options=()
archs=("$(uname -m)")
feed=""
feed_key=""
case "${1:-}" in
  "") ;;
  --signed)
    identity="$(security find-identity -v -p codesigning | awk '/Apple Development/ { print $2; exit }')"
    [ -n "$identity" ] || { echo "No valid \"Apple Development\" certificate in the keychain (Xcode, Settings, Accounts)." >&2; exit 1; }
    team="$(security find-certificate -a -c "Apple Development" -Z -p |
      awk -v h="$identity" '/^SHA-1/ { on = ($NF == h) } on && /BEGIN/ { p = 1 } on && p { print } /END/ { p = 0 }' |
      openssl x509 -noout -subject -nameopt multiline | awk -F' = ' '/organizationalUnitName/ { print $2; exit }')"
    [ -n "$team" ] || { echo "The certificate names no team." >&2; exit 1; }
    group="$team.$id"
    # The hardened runtime is what a notarized build has too.
    sign_options=(--options runtime)
    ;;
  *) echo "Usage: $0 [--signed]" >&2; exit 2 ;;
esac

version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$here/../package.json" | head -n 1)"
[ -n "$version" ] || { echo "No version in package.json." >&2; exit 1; }

. "$here/bundle.sh"
bundle_app
[ -n "$group" ] || echo "Without the share menu; for that: ./build-app.sh --signed"
echo "$app"
