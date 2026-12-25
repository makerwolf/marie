#!/usr/bin/env bash
# Builds "MARIE.app" into macos/build/. Signed ad hoc: for the computer it was built on.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"

version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$here/../package.json" | head -n 1)"
[ -n "$version" ] || { echo "No version in package.json." >&2; exit 1; }

swift build -c release
binary="$(swift build -c release --show-bin-path)/Marie"

app="$here/build/MARIE.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$binary" "$app/Contents/MacOS/Marie"

# The icon is drawn by the program itself, so the repository holds no picture of it.
iconset="$here/build/AppIcon.iconset"
rm -rf "$iconset"
"$binary" --iconset "$iconset"
iconutil --convert icns --output "$app/Contents/Resources/AppIcon.icns" "$iconset"
rm -rf "$iconset"

# NSAllowsArbitraryLoads: the health check may go to a plain http address in the own network.
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>de</string>
  <key>CFBundleExecutable</key><string>Marie</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIdentifier</key><string>io.github.makerwolf.marie</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>MARIE</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>${version%%-*}</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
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
codesign --force --sign - "$app"
echo "$app"
