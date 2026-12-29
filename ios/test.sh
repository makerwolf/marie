#!/bin/bash
# Tests and builds the app for iOS. --device: only a build for devices, not signed.
set -euo pipefail
cd "$(dirname "$0")"

if [[ "${1:-}" == "--device" ]]; then
  exec xcodebuild -quiet -scheme Marie -configuration Release -destination 'generic/platform=iOS' \
    -derivedDataPath build/device CODE_SIGNING_ALLOWED=NO build
fi

simulator="${MARIE_IOS_SIMULATOR:-$(xcrun simctl list devices available | sed -nE 's/^ +iPhone .*\(([0-9A-F-]{36})\).*/\1/p' | tail -1)}"
[[ -n "$simulator" ]] || { echo "No iPhone simulator found (Xcode, Settings, Components)." >&2; exit 1; }
log="$(mktemp)"
trap 'rm -f "$log"' EXIT

(cd Packages/MarieMobile && xcodebuild -scheme MarieMobile -destination "platform=iOS Simulator,id=$simulator" \
  -derivedDataPath ../../build/tests test) >"$log" 2>&1 || { tail -60 "$log"; exit 1; }
# The exit status alone proves nothing: a run without tests succeeds too.
grep -E 'Test run with [1-9][0-9]* tests? .*passed' "$log" || { tail -60 "$log"; exit 1; }

xcodebuild -quiet -scheme Marie -destination "platform=iOS Simulator,id=$simulator" -derivedDataPath build build
echo "Built ios/build/Build/Products/Debug-iphonesimulator/MARIE.app"
