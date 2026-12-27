#!/usr/bin/env bash
# Makes the app that others download: signed, notarized, in a disk image, with the signed feed of the updates.
# It publishes nothing; it prints the commands that do.
#   ./release.sh             needs, once on this Mac (macos/README.md, "Publishing"):
#                              a certificate "Developer ID Application" (MARIE_SIGN_IDENTITY chooses among several)
#                              the notarization's sign-in in the keychain (MARIE_NOTARY_PROFILE, else "marie")
#                              the key of the updates in the keychain, its public part in macos/update-key.pub
#   ./release.sh --dry-run   all steps but Apple's, into build/dry-run, with a throw-away key. Changes no file of the repository.
# For trying updates, dry run only: MARIE_APP_ID, MARIE_APP_OUT, MARIE_VERSION, MARIE_FEED_URL, MARIE_DOWNLOAD_URL,
# MARIE_UPDATE_KEY (file with the private key), MARIE_SIGN_IDENTITY and MARIE_TEAM (else ad hoc).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"
fail() { echo "$1" >&2; exit 1; }

dry=""
case "${1:-}" in
  "") ;;
  --dry-run) dry=1 ;;
  *) echo "Usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

id="io.github.makerwolf.marie"
version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' ../package.json | head -n 1)"
[ -n "$version" ] || fail "No version in package.json."
feed="https://makerwolf.github.io/marie/appcast.xml"
archs=(arm64 x86_64)
sparkle="$here/.build/artifacts/sparkle/Sparkle/bin"
keys=(--account marie)

if [ -n "$dry" ]; then
  # Not the real identifier: macOS would know two apps by it.
  id="${MARIE_APP_ID:-$id.check}"
  version="${MARIE_VERSION:-$version}"
  feed="${MARIE_FEED_URL:-$feed}"
  out="${MARIE_APP_OUT:-$here/build/dry-run}"
  identity="${MARIE_SIGN_IDENTITY:--}"
  group="${MARIE_TEAM:-NOTEAM0000}.$id"
  sign_options=(--options runtime --timestamp=none)
else
  for name in MARIE_APP_ID MARIE_APP_OUT MARIE_VERSION MARIE_FEED_URL MARIE_DOWNLOAD_URL MARIE_UPDATE_KEY MARIE_TEAM; do
    [ -z "${!name:-}" ] || fail "$name is for --dry-run only."
  done
  [ -z "$(git status --porcelain)" ] || fail "The tree has changes. A release is built from what is committed."
  [ "$(git rev-parse HEAD)" = "$(git rev-parse -q --verify "refs/tags/v$version^{commit}")" ] ||
    fail "This commit does not carry the tag v$version."
  out="$here/build/release"
  profile="${MARIE_NOTARY_PROFILE:-marie}"
  found="$(security find-identity -v -p codesigning | grep "Developer ID Application" | grep -F -- "${MARIE_SIGN_IDENTITY:-}" || true)"
  [ -n "$found" ] || fail "No certificate \"Developer ID Application\" in the keychain."
  [ "$(wc -l <<< "$found")" -eq 1 ] || fail "Several certificates \"Developer ID Application\": choose one with MARIE_SIGN_IDENTITY."
  identity="$(awk '{ print $2 }' <<< "$found")"
  group="$(sed -E 's/.*\(([A-Z0-9]{10})\)".*/\1/' <<< "$found").$id"
  sign_options=(--options runtime --timestamp)
  [ -s update-key.pub ] || fail "macos/update-key.pub is missing: the public key of the updates."
  xcrun notarytool history --keychain-profile "$profile" > /dev/null || fail "The notarization's sign-in \"$profile\" does not work."
fi
download="${MARIE_DOWNLOAD_URL:-https://github.com/makerwolf/marie/releases/download/v$version/}"

swift package resolve
temp="$(mktemp -d)"
image=""
cleanup() {
  if [ -n "$image" ]; then hdiutil detach -quiet "$image" || true; fi
  rm -rf "$temp" "${work:-$temp}"
}
if [ -n "$dry" ]; then
  key="${MARIE_UPDATE_KEY:-$temp/key}"
  [ -n "${MARIE_UPDATE_KEY:-}" ] || swift update-key.swift new > "$key"
  feed_key="$(swift update-key.swift public "$key")"
  keys=(--ed-key-file "$key")
else
  feed_key="$(cat update-key.pub)"
  [ "$("$sparkle/generate_keys" "${keys[@]}" -p)" = "$feed_key" ] ||
    fail "The key in the keychain does not belong to macos/update-key.pub. Installed apps would refuse the update."
fi

mkdir -p "$out"
. "$here/bundle.sh"
bundle_app
trap cleanup EXIT
[ "$(lipo -archs "$app/Contents/MacOS/Marie" | tr ' ' '\n' | sort | xargs)" = "arm64 x86_64" ] || fail "Not built for both processors."

# The disk image: the app beside a link to the folder it belongs in.
dmg="$out/MARIE-$version.dmg"
rm -f "$dmg"
mkdir "$temp/image"
ditto "$app" "$temp/image/MARIE.app"
ln -s /Applications "$temp/image/Applications"
hdiutil create -quiet -fs HFS+ -format ULFO -volname MARIE -srcfolder "$temp/image" "$dmg"
codesign --force --sign "$identity" "${sign_options[@]:2}" "$dmg"

if [ -z "$dry" ]; then
  xcrun notarytool submit "$dmg" --keychain-profile "$profile" --wait --timeout 30m | tee "$temp/notary"
  grep -q "status: Accepted" "$temp/notary" || fail "Apple did not accept it: xcrun notarytool log <id> --keychain-profile $profile"
  xcrun stapler staple -q "$dmg"
  xcrun stapler validate -q "$dmg"
  spctl --assess --type open --context context:primary-signature "$dmg"
fi

# What people get is looked at in the image, not beside it.
image="$temp/mounted"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$image" "$dmg"
codesign --verify --strict --deep "$image/MARIE.app"
[ -L "$image/Applications" ] || fail "The image has no link to the programs."
[ -n "$dry" ] || spctl --assess --type execute "$image/MARIE.app"
hdiutil detach -quiet "$image"
image=""

# A feed with this version only: whoever is behind goes straight to it.
mkdir "$temp/feed"
cp "$dmg" "$temp/feed/"
printf '[Was neu ist](https://github.com/makerwolf/marie/releases/tag/v%s)\n' "$version" > "$temp/feed/MARIE-$version.md"
"$sparkle/generate_appcast" "${keys[@]}" --download-url-prefix "$download" --embed-release-notes --maximum-deltas 0 \
  --link "https://makerwolf.github.io/marie/" -o "$temp/feed/appcast.xml" "$temp/feed"
"$sparkle/sign_update" --verify "${keys[@]}" "$temp/feed/appcast.xml"
grep -q "<sparkle:version>$(plutil -extract CFBundleVersion raw "$app/Contents/Info.plist")<" "$temp/feed/appcast.xml" ||
  fail "The feed does not name this build."

if [ -n "$dry" ]; then
  cp "$temp/feed/appcast.xml" "$out/appcast.xml"
  echo "Dry run: $dmg and $out/appcast.xml. Nothing was notarized."
  exit 0
fi
cp "$temp/feed/appcast.xml" ../site/public/appcast.xml
cat <<TEXT

Ready, and nothing is published. In this order, because installed apps load the image as soon as the feed names it:

  gh release upload v$version "$dmg"
  git add site/public/appcast.xml && git commit -s -m "chore: feed of the app for $version"
  git push origin main

The website then carries the feed (.github/workflows/pages.yml).
TEXT
