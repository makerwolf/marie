# Puts "MARIE.app" together; read by build-app.sh and release.sh, which set before:
#   id, version, out    bundle identifier, version, folder of the result
#   identity            for codesign; "-" is ad hoc
#   group               app group shared with the extension of the share menu; empty: without the share menu
#   sign_options        further options for codesign (array)
#   archs               processors (array), e.g. arm64 x86_64
#   feed, feed_key      address of the update feed and public key of the updates; empty: a build that never updates itself
# Result: $app
bundle_app() {
  local flags=() arch binary number appex framework sparkle updates="" file parts=()
  local sign=(codesign --force ${sign_options[@]+"${sign_options[@]}"} --sign "$identity")
  for arch in "${archs[@]}"; do flags+=(--arch "$arch"); done
  swift build -c release "${flags[@]}"
  binary="$(swift build -c release "${flags[@]}" --show-bin-path)/Marie"
  number="$("$binary" --build-number "$version")"

  app="$out/MARIE.app"
  appex="$app/Contents/PlugIns/MarieShare.appex"
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  rm -rf "$app"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$app/Contents/Frameworks"
  cp "$binary" "$app/Contents/MacOS/Marie"

  # Without the XPC services, which only an app with a sandbox needs, and without what only a compiler reads.
  sparkle="$here/.build/artifacts/sparkle/Sparkle"
  framework="$app/Contents/Frameworks/Sparkle.framework"
  ditto "$sparkle/Sparkle.xcframework/macos-arm64_x86_64/Sparkle.framework" "$framework"
  for file in XPCServices Headers PrivateHeaders Modules; do rm -rf "$framework/$file" "$framework/Versions/B/$file"; done
  cp "$sparkle/LICENSE" "$app/Contents/Resources/Sparkle-LICENSE.txt"

  # The icon is drawn by the program itself, so the repository holds no picture of it.
  "$binary" --iconset "$work/AppIcon.iconset"
  iconutil --convert icns --output "$app/Contents/Resources/AppIcon.icns" "$work/AppIcon.iconset"

  if [ -n "$feed" ]; then
    # Once a day, loaded quietly, installed at quitting. The feed and the image must both carry a valid signature: the app
    # can run shell commands, so whoever gets into the website must not be able to offer an update.
    updates="<key>SUFeedURL</key><string>$feed</string>
  <key>SUPublicEDKey</key><string>$feed_key</string>
  <key>SUEnableAutomaticChecks</key><true/>
  <key>SUAutomaticallyUpdate</key><true/>
  <key>SUScheduledCheckInterval</key><integer>86400</integer>
  <key>SUEnableSystemProfiling</key><false/>
  <key>SURequireSignedFeed</key><true/>
  <key>SUVerifyUpdateBeforeExtraction</key><true/>
  <key>SURequireFeedBundleIdentifier</key><true/>"
  fi

plist_head='<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">'

# Plain http, as far as `Host.isPrivate` (apple/MarieKit) accepts it. NSAllowsLocalNetworking covers names without a dot, .local
# and the addresses of private networks, but neither 100.64.0.0/10 (Tailscale) nor names below localhost (tried on macOS 27.3).
# The same in ios/App/Info.plist.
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
  <key>CFBundleVersion</key><string>$number</string>
  <key>CFBundleDocumentTypes</key>
  <array><dict>
    <key>CFBundleTypeName</key><string>Beleg</string>
    <key>CFBundleTypeRole</key><string>Viewer</string>
    <key>LSHandlerRank</key><string>Alternate</string>
    <key>LSItemContentTypes</key>
    <array>
      <string>com.adobe.pdf</string><string>public.jpeg</string><string>public.png</string>
      <string>public.heic</string><string>public.tiff</string><string>public.xml</string>
    </array>
  </dict></array>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>MarieGroup</key><string>$group</string>
  $updates
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key><true/>
    <key>NSExceptionDomains</key>
    <dict>
      <key>ts.net</key>
      <dict><key>NSIncludesSubdomains</key><true/><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
      <key>localhost</key>
      <dict><key>NSIncludesSubdomains</key><true/><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
      <key>100.64.0.0/10</key>
      <dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
    </dict>
  </dict>
  <key>NSLocalNetworkUsageDescription</key>
  <string>MARIE verbindet sich mit Ihrem MARIE-Server.</string>
  <key>NSDownloadsFolderUsageDescription</key>
  <string>MARIE legt heruntergeladene Dateien in „Downloads“ ab.</string>
</dict>
</plist>
PLIST
plutil -lint -s "$app/Contents/Info.plist"

# Inside out, never --deep: it would give the parts the entitlements of the app.
for file in Autoupdate Updater.app; do "${sign[@]}" "$framework/Versions/B/$file"; done
"${sign[@]}" "$framework"

if [ -z "$group" ]; then
  "${sign[@]}" "$app"
  codesign --verify --strict --deep "$app"
  return
fi

# The share menu. No Xcode project: the extension is one executable whose entry point is NSExtensionMain.
kit="$here/../apple/MarieKit/Sources/MarieKit"
mkdir -p "$appex/Contents/MacOS" "$appex/Contents/Resources"
cp "$app/Contents/Resources/AppIcon.icns" "$appex/Contents/Resources/"
for arch in "${archs[@]}"; do
  xcrun swiftc -O -parse-as-library -application-extension -swift-version 6 \
    -target "$arch-apple-macosx14.0" -sdk "$(xcrun --sdk macosx --show-sdk-path)" \
    -module-name MarieShare -Xlinker -e -Xlinker _NSExtensionMain -o "$work/MarieShare-$arch" \
    ShareExtension/ShareViewController.swift "$kit/Outbox.swift" "$kit/DownloadName.swift"
  parts+=("$work/MarieShare-$arch")
done
lipo -create "${parts[@]}" -output "$appex/Contents/MacOS/MarieShare"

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
  <key>CFBundleVersion</key><string>$number</string>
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

"${sign[@]}" --entitlements "$work/share.entitlements" "$appex"
"${sign[@]}" --entitlements "$work/app.entitlements" "$app"
codesign --verify --strict --deep "$app"
}
