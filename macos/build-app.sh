#!/usr/bin/env bash
# Builds "MARIE.app" into macos/build/.
#   ./build-app.sh            signed ad hoc, for the computer it was built on; without the share menu
#   ./build-app.sh --signed   signed with the first "Apple Development" certificate of the keychain, with "MARIE" in the
#                             share menu: the app and its extension share a folder, and macOS wants a team for that
# For a copy beside the real app: MARIE_APP_ID (another bundle identifier) and MARIE_APP_OUT (another folder).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"

id="${MARIE_APP_ID:-io.github.makerwolf.marie}"
out="${MARIE_APP_OUT:-$here/build}"
identity="-"
group=""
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
    ;;
  *) echo "Usage: $0 [--signed]" >&2; exit 2 ;;
esac

version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$here/../package.json" | head -n 1)"
[ -n "$version" ] || { echo "No version in package.json." >&2; exit 1; }

swift build -c release
binary="$(swift build -c release --show-bin-path)/Marie"

app="$out/MARIE.app"
appex="$app/Contents/PlugIns/MarieShare.appex"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$binary" "$app/Contents/MacOS/Marie"

# The icon is drawn by the program itself, so the repository holds no picture of it.
"$binary" --iconset "$work/AppIcon.iconset"
iconutil --convert icns --output "$app/Contents/Resources/AppIcon.icns" "$work/AppIcon.iconset"

plist_head='<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">'

# NSAllowsArbitraryLoads: the health check may go to a plain http address in the own network.
cat > "$app/Contents/Info.plist" <<PLIST
$plist_head
<dict>
  <key>CFBundleDevelopmentRegion</key><string>de</string>
  <key>CFBundleExecutable</key><string>Marie</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIdentifier</key><string>$id</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>MARIE</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>${version%%-*}</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>MarieGroup</key><string>$group</string>
  <key>NSAppTransportSecurity</key>
  <dict><key>NSAllowsArbitraryLoads</key><true/></dict>
  <key>NSLocalNetworkUsageDescription</key>
  <string>MARIE verbindet sich mit Ihrem MARIE-Server.</string>
  <key>NSDownloadsFolderUsageDescription</key>
  <string>MARIE legt heruntergeladene Dateien in „Downloads“ ab.</string>
</dict>
</plist>
PLIST
plutil -lint -s "$app/Contents/Info.plist"

if [ "$identity" = "-" ]; then
  codesign --force --sign - "$app"
  echo "Without the share menu; for that: ./build-app.sh --signed"
  echo "$app"
  exit 0
fi

# The share menu. No Xcode project: the extension is one executable whose entry point is NSExtensionMain.
mkdir -p "$appex/Contents/MacOS" "$appex/Contents/Resources"
cp "$app/Contents/Resources/AppIcon.icns" "$appex/Contents/Resources/"
xcrun swiftc -O -parse-as-library -application-extension -swift-version 6 \
  -target "$(uname -m)-apple-macosx14.0" -sdk "$(xcrun --sdk macosx --show-sdk-path)" \
  -module-name MarieShare -Xlinker -e -Xlinker _NSExtensionMain \
  -o "$appex/Contents/MacOS/MarieShare" \
  ShareExtension/ShareViewController.swift Sources/MarieCore/Outbox.swift Sources/MarieCore/DownloadName.swift

cat > "$appex/Contents/Info.plist" <<PLIST
$plist_head
<dict>
  <key>CFBundleDevelopmentRegion</key><string>de</string>
  <key>CFBundleDisplayName</key><string>MARIE</string>
  <key>CFBundleExecutable</key><string>MarieShare</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIdentifier</key><string>$id.share</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>MARIE</string>
  <key>CFBundlePackageType</key><string>XPC!</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>${version%%-*}</string>
  <key>CFBundleSupportedPlatforms</key><array><string>MacOSX</string></array>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>MarieGroup</key><string>$group</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionPointIdentifier</key><string>com.apple.share-services</string>
    <key>NSExtensionPrincipalClass</key><string>ShareViewController</string>
    <key>NSExtensionAttributes</key>
    <dict>
      <key>NSExtensionActivationRule</key>
      <dict>
        <key>NSExtensionActivationSupportsFileWithMaxCount</key><integer>20</integer>
        <key>NSExtensionActivationSupportsImageWithMaxCount</key><integer>20</integer>
      </dict>
    </dict>
  </dict>
</dict>
</plist>
PLIST

# macOS loads only a sandboxed extension.
group_entry="<key>com.apple.security.application-groups</key><array><string>$group</string></array>"
echo "$plist_head<dict><key>com.apple.security.app-sandbox</key><true/>$group_entry</dict></plist>" > "$work/share.entitlements"
echo "$plist_head<dict>$group_entry</dict></plist>" > "$work/app.entitlements"
plutil -lint -s "$appex/Contents/Info.plist" "$work/share.entitlements" "$work/app.entitlements"

# Inside out; the hardened runtime is what a notarized build has too.
codesign --force --options runtime --sign "$identity" --entitlements "$work/share.entitlements" "$appex"
codesign --force --options runtime --sign "$identity" --entitlements "$work/app.entitlements" "$app"
codesign --verify --strict "$app"
echo "$app"
