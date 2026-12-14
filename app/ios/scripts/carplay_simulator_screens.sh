#!/usr/bin/env bash
# Runs on the Codemagic Mac (ios-carplay-simulator workflow), never locally.
# Boots the newest iPhone simulator, installs the Debug simulator build, opens
# the simulator's CarPlay display (I/O > External Displays > CarPlay) and saves
# screenshots of the car screen to carplay-screens/.
set -uo pipefail

OUT="${CM_BUILD_DIR:-$PWD}/app/carplay-screens"
[ -d "${CM_BUILD_DIR:-}/app" ] || OUT="$PWD/carplay-screens"
mkdir -p "$OUT"
APP=build/ios/iphonesimulator/Runner.app
BUNDLE_ID=com.eclipsemuhendislik.drama

DEVICE=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
def version(key):
    return [int(x) for x in key.rsplit("iOS-", 1)[-1].split("-") if x.isdigit()]
for key in sorted((k for k in devices if "iOS" in k), key=version, reverse=True):
    phones = [d for d in devices[key] if d["name"].startswith("iPhone")]
    if phones:
        print(phones[-1]["udid"])
        break
')
echo "Simulator: $DEVICE"
xcrun simctl list devices | grep "$DEVICE" || true

# Show the CarPlay window when the Simulator app starts.
defaults write com.apple.iphonesimulator CarPlay -bool YES
xcrun simctl boot "$DEVICE" 2>/dev/null || true
open -a Simulator --args -CurrentDeviceUDID "$DEVICE"
xcrun simctl bootstatus "$DEVICE" -b

xcrun simctl install "$DEVICE" "$APP"
SIMCTL_CHILD_ECLIPSE_CARPLAY_SERVER="${ECLIPSE_CARPLAY_SERVER:-}" \
SIMCTL_CHILD_ECLIPSE_CARPLAY_TOKEN="${ECLIPSE_CARPLAY_TOKEN:-}" \
  xcrun simctl launch "$DEVICE" "$BUNDLE_ID"

# Fallback when the defaults key is ignored: use the Simulator menu.
osascript \
  -e 'tell application "Simulator" to activate' \
  -e 'tell application "System Events" to tell process "Simulator" to click menu item "CarPlay" of menu 1 of menu item "External Displays" of menu 1 of menu bar item "I/O" of menu bar 1' \
  || echo "Could not open the CarPlay window from the menu (UI scripting not allowed?)"

for i in 1 2 3; do
  sleep 10
  xcrun simctl io "$DEVICE" screenshot --display=external "$OUT/carplay-$i.png" \
    || echo "No CarPlay (external) display yet"
done
xcrun simctl io "$DEVICE" screenshot "$OUT/iphone.png" || true
xcrun simctl spawn "$DEVICE" log show --last 3m --style compact \
  --predicate 'process == "Runner" OR subsystem CONTAINS[c] "carplay"' \
  > "$OUT/log.txt" 2>&1 || true
ls -la "$OUT"
exit 0
