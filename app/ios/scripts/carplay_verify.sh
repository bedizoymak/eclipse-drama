#!/usr/bin/env bash
# Strict CarPlay verification on the iOS Simulator (Codemagic Mac only).
#
#   carplay_verify.sh <variant: video|audio> <output dir>
#
# Every check ends as PASS, FAIL, BLOCKED (an earlier required check failed)
# or UNSUPPORTED (the simulator/CI machine cannot do it). Only PASS counts:
# the script exits 1 unless every required check passed. A successful build
# is never treated as working CarPlay.
#
# Exit codes: 0 all required checks passed, 1 a required check did not pass,
# 10 (video variant only) the CarPlay display works but does not list the
# video app, so the caller may retry with the simulator-only audio variant.
#
# Needs: build/ios/iphonesimulator/Runner.app (Debug, simulator),
# build/carplay_ui (ios/scripts/carplay_ui.swift), API_BASE and either
# ECLIPSE_CARPLAY_TOKEN or ECLIPSE_CARPLAY_PASSWORD for a test session.

set -uo pipefail

VARIANT="${1:?variant video|audio}"
OUT="${2:?output dir}"
APP=build/ios/iphonesimulator/Runner.app
BUNDLE_ID=com.eclipsemuhendislik.drama
UI=build/carplay_ui
LOG="$OUT/carplay-log.txt"
RESULTS="$OUT/results.tsv"
mkdir -p "$OUT"
: > "$RESULTS"
: > "$LOG"

case "$VARIANT" in
  video) EXPECTED_KEY=com.apple.developer.carplay-video ;;
  audio) EXPECTED_KEY=com.apple.developer.carplay-audio ;;
  *) echo "unknown variant $VARIANT"; exit 2 ;;
esac

# --- helpers ---------------------------------------------------------------

# record <id> <required|capability> <PASS|FAIL|BLOCKED|UNSUPPORTED|INFO> <message>
record() {
  printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" >> "$RESULTS"
  printf '[%s] %-28s %s\n' "$3" "$1" "$4"
}

status_of() { awk -F'\t' -v id="$1" '$1==id {s=$3} END {print s}' "$RESULTS"; }
passed() { [ "$(status_of "$1")" = "PASS" ]; }

# wait_log <regex> <seconds>: waits for a matching line in the app log.
wait_log() {
  local end=$((SECONDS + $2))
  while [ $SECONDS -lt $end ]; do
    grep -E "$1" "$LOG" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

last_log() { grep -E "$1" "$LOG" | tail -1; }

# field <line> <key>: value of key=value in a CPV line.
field() { sed -n "s/.* $2=\([^ ]*\).*/\1/p" <<<"$1" | head -1; }

# shot <name>: CarPlay display screenshot; validates it is a real, non-blank image.
shot() {
  local file="$OUT/$1.png"
  rm -f "$file"
  if ! xcrun simctl io "$DEVICE" screenshot --display=external "$file" >/dev/null 2>&1 || [ ! -s "$file" ]; then
    # Fallback: capture the CarPlay window itself (needs screen recording permission).
    local wid
    wid=$("$UI" windows 2>/dev/null | python3 -c '
import json, sys
w = [x for x in json.load(sys.stdin) if "CarPlay" in x["name"] or x["w"] > x["h"] * 1.25]
print(w[0]["id"] if w else "")' 2>/dev/null)
    [ -n "$wid" ] && screencapture -x -o -l"$wid" "$file" >/dev/null 2>&1
    [ -s "$file" ] && echo "$1: window capture fallback" >> "$OUT/capture.log"
  fi
  [ -s "$file" ] || return 1
  local s
  s=$("$UI" stats "$file" 2>/dev/null) || return 1
  python3 - "$s" <<'PY' || return 1
import json, sys
s = json.loads(sys.argv[1])
sys.exit(0 if s["width"] > s["height"] and s["stddev"] > 3 else 1)
PY
}

ocr_dump() { "$UI" ocr "$OUT/$1.png" > "$OUT/$1.ocr.json" 2>/dev/null || true; }

# tap <screenshot> <targets...>: returns the helper's exit code (3 = no UI input).
tap() { "$UI" tap "$OUT/$1.png" "${@:2}" >> "$OUT/taps.log" 2>&1; }

blocked_from() {
  # blocked_from <first id> ...: marks the remaining required checks BLOCKED.
  local reason="$1"; shift
  for id in "$@"; do record "$id" required BLOCKED "not run: $reason"; done
}

finish() {
  [ -n "${LOG_PID:-}" ] && kill "$LOG_PID" 2>/dev/null
  python3 - "$RESULTS" "$OUT" "$VARIANT" <<'PY'
import sys
rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[1]) if l.strip()]
out, variant = sys.argv[2], sys.argv[3]
req = [r for r in rows if r[1] == "required"]
cap = [r for r in rows if r[1] == "capability"]
ok = req and all(r[2] == "PASS" for r in req)
lines = [f"# CarPlay simulator verification ({variant} entitlement)", "",
         f"**Result: {'PASS' if ok else 'FAIL'}** — "
         f"{sum(r[2]=='PASS' for r in req)}/{len(req)} required checks passed.", "",
         "## Required checks", "", "| Check | Status | Detail |", "|---|---|---|"]
lines += [f"| {r[0]} | {r[2]} | {r[3]} |" for r in req]
lines += ["", "## Simulator capabilities (reported separately)", "",
          "| Capability | Status | Detail |", "|---|---|---|"]
lines += [f"| {r[0]} | {r[2]} | {r[3]} |" for r in cap]
open(f"{out}/report.md", "w").write("\n".join(lines) + "\n")
print("\n".join(lines))
PY
}

trap finish EXIT
EXIT_CODE=1

# --- R1 signed entitlements ------------------------------------------------

ENT_CODESIGN=$(codesign -d --entitlements - --xml "$APP" 2>/dev/null || true)
ENT_BINARY=$(python3 - "$APP/Runner" "$EXPECTED_KEY" <<'PY'
import sys
data = open(sys.argv[1], "rb").read()
print("yes" if f"<key>{sys.argv[2]}</key>".encode() in data else "no")
PY
)
if grep -q "$EXPECTED_KEY" <<<"$ENT_CODESIGN"; then
  record signed_entitlements required PASS "$EXPECTED_KEY in the code signature"
elif [ "$ENT_BINARY" = "yes" ]; then
  record signed_entitlements required PASS "$EXPECTED_KEY in the simulator entitlements section"
else
  record signed_entitlements required FAIL "$EXPECTED_KEY missing from the signed app"
fi
echo "$ENT_CODESIGN" > "$OUT/entitlements.xml"

# --- R2 CarPlay scene manifest ---------------------------------------------

plutil -extract UIApplicationSceneManifest json -o "$OUT/scene-manifest.json" "$APP/Info.plist" 2>/dev/null
if python3 - "$OUT/scene-manifest.json" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
c = m.get("UISceneConfigurations", {}).get("CPTemplateApplicationSceneSessionRoleApplication", [])
ok = any(x.get("UISceneClassName") == "CPTemplateApplicationScene"
         and x.get("UISceneDelegateClassName", "").endswith(".CarPlaySceneDelegate") for x in c)
sys.exit(0 if ok else 1)
PY
then record scene_manifest required PASS "CPTemplateApplicationScene -> CarPlaySceneDelegate"
else record scene_manifest required FAIL "CarPlay scene configuration missing in Info.plist"
fi

# --- R3 test session -------------------------------------------------------

TOKEN="${ECLIPSE_CARPLAY_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -n "${ECLIPSE_CARPLAY_PASSWORD:-}" ]; then
  TOKEN=$(python3 - "$API_BASE" <<'PY'
import json, os, sys, urllib.request
req = urllib.request.Request(sys.argv[1].rstrip("/") + "/auth/login",
    data=json.dumps({"password": os.environ["ECLIPSE_CARPLAY_PASSWORD"]}).encode(),
    headers={"Content-Type": "application/json"}, method="POST")
def find(o):
    if isinstance(o, dict):
        if isinstance(o.get("token"), str): return o["token"]
        for v in o.values():
            t = find(v)
            if t: return t
    return None
try: print(find(json.load(urllib.request.urlopen(req, timeout=20))) or "")
except Exception: print("")
PY
)
fi
if [ -z "$TOKEN" ]; then
  record test_session required FAIL "no test credentials (set ECLIPSE_CARPLAY_TOKEN or ECLIPSE_CARPLAY_PASSWORD)"
else
  CATALOG=$(ECLIPSE_TOKEN="$TOKEN" python3 - "$API_BASE" <<'PY'
import json, os, sys, urllib.request
req = urllib.request.Request(sys.argv[1].rstrip("/") + "/catalog",
    headers={"Authorization": "Bearer " + os.environ["ECLIPSE_TOKEN"]})
try:
    items = json.load(urllib.request.urlopen(req, timeout=20)).get("items", [])
    ready = [i for i in items if (i.get("readyEpisodeCount") or 0) > 0]
    print(f"{len(items)} {len(ready)}")
except Exception as e:
    print(f"error {type(e).__name__}")
PY
)
  if [[ "$CATALOG" =~ ^[0-9]+\ ([0-9]+)$ ]] && [ "${BASH_REMATCH[1]}" -gt 0 ]; then
    record test_session required PASS "signed in; catalog has ${BASH_REMATCH[1]} dramas with ready episodes"
  else
    record test_session required FAIL "test session cannot read a playable catalog ($CATALOG)"
  fi
fi

# --- simulator --------------------------------------------------------------

DEVICE=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
def version(key):
    return [int(x) for x in key.rsplit("iOS-", 1)[-1].split("-") if x.isdigit()]
for key in sorted((k for k in devices if "iOS" in k), key=version, reverse=True):
    phones = [d for d in devices[key] if d["name"].startswith("iPhone")]
    if phones:
        print(phones[-1]["udid"]); break
')
RUNTIME=$(xcrun simctl list devices -j | python3 -c "
import json,sys
for k,v in json.load(sys.stdin)['devices'].items():
    if any(d['udid']=='$DEVICE' for d in v): print(k.rsplit('.',1)[-1])")
record simulator capability INFO "device $DEVICE ($RUNTIME)"

xcrun simctl shutdown "$DEVICE" >/dev/null 2>&1 || true
xcrun simctl boot "$DEVICE" >/dev/null 2>&1 || true
# Find Simulator.app by path: on CI images with several Xcodes it is not
# registered with Launch Services (`open -a Simulator` and `open -b` fail),
# and its place inside Xcode can differ between releases.
DEV_DIR=$(xcode-select -p)
XCODE_APP=$(dirname "$(dirname "$DEV_DIR")")
{
  echo "xcode-select: $DEV_DIR"
  echo "--- $DEV_DIR/Applications"; ls -la "$DEV_DIR/Applications" 2>&1
  echo "--- Simulator.app candidates"
  find "$XCODE_APP" -maxdepth 6 -type d -name 'Simulator.app' 2>/dev/null
  find /Applications -maxdepth 3 -type d -name 'Simulator.app' 2>/dev/null
  find /Library/Developer -maxdepth 4 -type d -name 'Simulator.app' 2>/dev/null
} > "$OUT/simulator-app.txt"
SIM_APP=""
for candidate in "$DEV_DIR/Applications/Simulator.app" "$XCODE_APP/Contents/Applications/Simulator.app" \
                 /Applications/Simulator.app \
                 $(sed -n '/^--- Simulator.app candidates/,$p' "$OUT/simulator-app.txt" | grep '/Simulator.app$'); do
  if [ -x "$candidate/Contents/MacOS/Simulator" ]; then SIM_APP="$candidate"; break; fi
done

sim_running() { pgrep -x Simulator >/dev/null 2>&1; }
wait_sim() {
  for _ in $(seq 1 "$1"); do sim_running && return 0; sleep 1; done
  return 1
}

SIM_RUNNING=no
if [ -n "$SIM_APP" ]; then
  open -a "$SIM_APP" --args -CurrentDeviceUDID "$DEVICE" >> "$OUT/simulator-app.txt" 2>&1 || true
  if ! wait_sim 15; then
    # Launch Services refused: start the app binary directly.
    nohup "$SIM_APP/Contents/MacOS/Simulator" -CurrentDeviceUDID "$DEVICE" \
      >> "$OUT/simulator-app.txt" 2>&1 &
  fi
fi
xcrun simctl bootstatus "$DEVICE" -b >/dev/null
if wait_sim 30; then SIM_RUNNING=yes; fi
if [ "$SIM_RUNNING" = yes ]; then
  record simulator_app capability PASS "Simulator.app running ($SIM_APP)"
elif [ -z "$SIM_APP" ]; then
  SIM_RUNNING=missing
  record simulator_app capability UNSUPPORTED "Simulator.app is not installed on this CI image (searched $XCODE_APP, /Applications, /Library/Developer; see simulator-app.txt)"
else
  record simulator_app capability FAIL "Simulator.app did not start ($SIM_APP; see simulator-app.txt)"
fi
xcrun simctl uninstall "$DEVICE" "$BUNDLE_ID" >/dev/null 2>&1 || true
xcrun simctl install "$DEVICE" "$APP"

xcrun simctl spawn "$DEVICE" log stream --style compact --level info \
  --predicate 'subsystem == "com.eclipsemuhendislik.drama" AND category == "CarPlay"' \
  > "$LOG" 2>&1 &
LOG_PID=$!
sleep 2

SIMCTL_CHILD_ECLIPSE_CARPLAY_SERVER="$API_BASE" \
SIMCTL_CHILD_ECLIPSE_CARPLAY_TOKEN="$TOKEN" \
SIMCTL_CHILD_ECLIPSE_CARPLAY_VERIFY=1 \
  xcrun simctl launch "$DEVICE" "$BUNDLE_ID" >/dev/null
sleep 5
xcrun simctl io "$DEVICE" screenshot "$OUT/00-iphone.png" >/dev/null 2>&1 || true

# --- R4 CarPlay display ----------------------------------------------------

UI_TRUSTED=$("$UI" trusted | sed 's/AX_TRUSTED=//')
if [ "$UI_TRUSTED" = "true" ]; then
  record ui_input capability PASS "accessibility permission available: menus and taps can be sent"
else
  record ui_input capability UNSUPPORTED "no accessibility permission on this machine: cannot open menus or tap${CARPLAY_PERMISSIONS_SUMMARY:+ ($CARPLAY_PERMISSIONS_SUMMARY)}"
fi

DISPLAY_OK=no
for attempt in 1 2 3; do
  if shot 01-carplay-home; then DISPLAY_OK=yes; break; fi
  if [ "$UI_TRUSTED" = "true" ]; then
    "$UI" menu "I/O" "External Displays" "CarPlay" >/dev/null 2>&1 \
      || "$UI" menu "Hardware" "External Displays" "CarPlay" >/dev/null 2>&1 || true
  fi
  sleep 8
done
"$UI" windows > "$OUT/windows.json" 2>/dev/null || true
if [ "$DISPLAY_OK" = yes ]; then
  record carplay_display required PASS "CarPlay display captured (01-carplay-home.png)"
elif [ "$SIM_RUNNING" = missing ]; then
  record carplay_display required UNSUPPORTED "this CI image has no Simulator.app, so no CarPlay window can be opened"
elif [ "$SIM_RUNNING" != yes ]; then
  record carplay_display required FAIL "Simulator.app is not running, so no CarPlay window could be opened"
elif [ "$UI_TRUSTED" != "true" ]; then
  record carplay_display required UNSUPPORTED "CarPlay window could not be opened without UI permission"
else
  record carplay_display required FAIL "no CarPlay display after opening I/O > External Displays > CarPlay"
fi

if ! passed carplay_display; then
  blocked_from "no CarPlay display" app_icon_visible scene_connected home_catalog drama_opened \
    episode_selected playback_started video_frames_decoded stage_screenshots
  exit 1
fi

# --- R5 app icon on the CarPlay home screen ----------------------------------

ICON_OK=no
for attempt in 1 2 3; do
  ocr_dump 01-carplay-home
  if "$UI" find "$OUT/01-carplay-home.png" "Eclipse Drama" "Eclipse" > "$OUT/icon-match.json" 2>/dev/null; then
    ICON_OK=yes; break
  fi
  sleep 5
  shot 01-carplay-home || true
done
if [ "$ICON_OK" = yes ]; then
  record app_icon_visible required PASS "\"Eclipse Drama\" found on the CarPlay home screen"
  [ "$VARIANT" = video ] && record video_app_listed capability PASS "the simulator lists the CarPlay video app"
else
  record app_icon_visible required FAIL "Eclipse Drama not on the CarPlay home screen (see 01-carplay-home.ocr.json)"
  blocked_from "app icon not visible" scene_connected home_catalog drama_opened episode_selected \
    playback_started video_frames_decoded stage_screenshots
  if [ "$VARIANT" = video ]; then
    record video_app_listed capability UNSUPPORTED "this simulator's CarPlay display does not list video apps"
    trap - EXIT; finish; exit 10
  fi
  exit 1
fi

# --- R6 open the app on the car screen: CarPlay scene connects ---------------

tap 01-carplay-home "Eclipse Drama" "Eclipse"
TAP_RC=$?
if [ $TAP_RC -eq 3 ]; then
  record scene_connected required UNSUPPORTED "cannot tap the CarPlay icon without UI permission"
elif wait_log "CPV SCENE_CONNECTED" 30; then
  LINE=$(last_log "CPV SCENE_CONNECTED")
  record scene_connected required PASS "CarPlay scene connected (${LINE##*CPV })"
  VIDEO_SUPPORTED=$(field "$LINE" videoSupported)
  if [ "$VIDEO_SUPPORTED" = "true" ]; then
    record simulator_video_playback capability PASS "CPSessionConfiguration.supportsVideoPlayback = true"
  else
    record simulator_video_playback capability UNSUPPORTED "supportsVideoPlayback = ${VIDEO_SUPPORTED:-unknown}: system video player not available, audio presentation used"
  fi
else
  record scene_connected required FAIL "tap sent (rc=$TAP_RC) but no CarPlay scene connection logged"
fi
if ! passed scene_connected; then
  blocked_from "CarPlay scene not connected" home_catalog drama_opened episode_selected \
    playback_started video_frames_decoded stage_screenshots
  exit 1
fi

# --- R7 catalog on the CarPlay home template --------------------------------

if wait_log "CPV (HOME_READY|SIGNED_OUT_SHOWN|HOME_ERROR)" 45 && wait_log "CPV HOME_READY" 1; then
  sleep 4
  shot 02-carplay-app-home || true
  ocr_dump 02-carplay-app-home
  HOME=$(last_log "CPV HOME_READY")
  DRAMAS=$(field "$HOME" dramas)
  IFS='|' read -r -a TITLES <<<"$(field "$(last_log "CPV HOME_TITLES")" titles | tr '_' ' ')"
  if [ "${DRAMAS:-0}" -gt 0 ] && [ ${#TITLES[@]} -gt 0 ] \
    && "$UI" find "$OUT/02-carplay-app-home.png" "${TITLES[@]}" > "$OUT/home-match.json" 2>/dev/null; then
    record home_catalog required PASS "$DRAMAS dramas loaded; a title is visible on the car screen"
  else
    record home_catalog required FAIL "home loaded ($DRAMAS dramas) but no drama title visible on the car screen"
  fi
else
  record home_catalog required FAIL "home did not load: $(last_log 'CPV (SIGNED_OUT_SHOWN|HOME_ERROR)' | sed 's/.*CPV //')"
  shot 02-carplay-app-home || true
fi
if ! passed home_catalog; then
  blocked_from "catalog not shown" drama_opened episode_selected playback_started \
    video_frames_decoded stage_screenshots
  exit 1
fi

# --- R8 open a drama from the catalog ---------------------------------------

DRAMA_OK=no
for title in "${TITLES[@]}"; do
  if tap 02-carplay-app-home "$title" && wait_log "CPV DRAMA_SHOWN" 30; then DRAMA_OK=yes; break; fi
done
if [ "$DRAMA_OK" = yes ]; then
  sleep 3
  shot 03-drama-detail || true
  SHOWN=$(last_log "CPV DRAMA_SHOWN")
  if [ "$(field "$SHOWN" ready)" -gt 0 ] 2>/dev/null; then
    record drama_opened required PASS "drama $(field "$SHOWN" drama) opened: $(field "$SHOWN" episodes) episodes, $(field "$SHOWN" seasons) season(s)"
  else
    record drama_opened required FAIL "drama opened but has no playable episode"
  fi
else
  record drama_opened required FAIL "tapping catalog titles did not open a drama page"
fi
if ! passed drama_opened; then
  blocked_from "drama page not opened" episode_selected playback_started video_frames_decoded stage_screenshots
  exit 1
fi

# --- R9 select an actual episode --------------------------------------------

ocr_dump 03-drama-detail
ROW=$(field "$(last_log "CPV DRAMA_EPISODE_ROW")" text | tr '_' ' ')
if tap 03-drama-detail "$ROW" "${ROW%%.*}." && wait_log "CPV EPISODE_SELECTED" 20; then
  record episode_selected required PASS "episode row \"$ROW\" selected on the car screen"
elif tap 03-drama-detail "Devam Et" "Resume" "Oynat" "Play" && wait_log "CPV EPISODE_SELECTED" 20; then
  record episode_selected required PASS "episode started from the drama header button"
else
  record episode_selected required FAIL "no episode selection reached the app (row \"$ROW\")"
fi
sleep 2
shot 04-episode-selected || true
if ! passed episode_selected; then
  blocked_from "no episode selected" playback_started video_frames_decoded stage_screenshots
  exit 1
fi

# --- R10 playback runs -------------------------------------------------------

if wait_log "CPV (PLAYER_READY|PLAYBACK_FAILED|PLAYER_FAILED)" 60 && wait_log "CPV PLAYER_READY" 1 \
  && wait_log "CPV PLAYER_TIME t=([3-9]|1[0-9])\." 45; then
  READY=$(last_log "CPV PLAYER_READY")
  record playback_started required PASS "playing: $(field "$READY" width)x$(field "$READY" height), duration $(field "$READY" duration)s, position passed 3 s"
else
  record playback_started required FAIL "$(last_log 'CPV (PLAYBACK_FAILED|PLAYER_FAILED|PLAYER_READY|PLAYER_TIME)' | sed 's/.*CPV //')"
fi
sleep 2
shot 05-carplay-playback || true

# --- R11 decoded video frames -------------------------------------------------

if passed playback_started && wait_log "CPV VIDEO_FRAME" 30; then
  FRAME=$(last_log "CPV VIDEO_FRAME")
  DATA=$(xcrun simctl get_app_container "$DEVICE" "$BUNDLE_ID" data 2>/dev/null)
  cp "$DATA/tmp/carplay-verify-frame.png" "$OUT/06-decoded-frame.png" 2>/dev/null || true
  if [ "$(field "$FRAME" ok)" = "true" ] && [ -s "$OUT/06-decoded-frame.png" ]; then
    record video_frames_decoded required PASS "frame $(field "$FRAME" width)x$(field "$FRAME" height) at $(field "$FRAME" time)s, luma mean $(field "$FRAME" mean), stddev $(field "$FRAME" stddev) (06-decoded-frame.png)"
  else
    record video_frames_decoded required FAIL "${FRAME##*CPV }"
  fi
elif passed playback_started; then
  record video_frames_decoded required FAIL "no decoded video frame reported"
else
  record video_frames_decoded required BLOCKED "not run: playback did not start"
fi

# The CarPlay system video player: only meaningful when the simulator supports it.
if [ "$(status_of simulator_video_playback)" = "PASS" ]; then
  record carplay_video_presentation capability INFO "system video player expected on the car screen: review 05-carplay-playback.png"
else
  record carplay_video_presentation capability UNSUPPORTED "simulator has no CarPlay video presentation; 05-carplay-playback.png shows the audio/Now Playing fallback"
fi

# --- R12 stage screenshots -----------------------------------------------------

MISSING=""
for name in 01-carplay-home 02-carplay-app-home 03-drama-detail 04-episode-selected 05-carplay-playback 06-decoded-frame; do
  [ -s "$OUT/$name.png" ] || MISSING="$MISSING $name"
done
if [ -z "$MISSING" ]; then
  record stage_screenshots required PASS "all stage screenshots captured"
else
  record stage_screenshots required FAIL "missing:$MISSING"
fi

if awk -F'\t' '$2=="required" && $3!="PASS" {bad=1} END {exit bad}' "$RESULTS"; then
  EXIT_CODE=0
fi
exit $EXIT_CODE
