#!/usr/bin/env bash
# Codemagic step "Verify CarPlay on the simulator (strict)".
# Expects the Debug simulator build made with RunnerCarPlay.entitlements.
# Runs ios/scripts/carplay_verify.sh; if this simulator's CarPlay display does
# not list video apps, rebuilds once with the simulator-only audio variant and
# verifies again (reported as an unsupported simulator capability).
# Exits non-zero unless every required check passed.
set -uo pipefail

OUT=carplay-screens
rm -rf "$OUT"
mkdir -p "$OUT"

if ! swiftc -O -o build/carplay_ui ios/scripts/carplay_ui.swift > "$OUT/carplay_ui-build.log" 2>&1; then
  cat "$OUT/carplay_ui-build.log"
  echo "FAIL: could not build the verification helper"
  exit 1
fi

# Disposable CI machine only: let the helper drive Simulator.app.
bash ios/scripts/carplay_ci_permissions.sh build/carplay_ui "$OUT"
CARPLAY_PERMISSIONS_SUMMARY=$(sed -n 's/^SUMMARY: //p' "$OUT/permissions.txt" | tail -1)
export CARPLAY_PERMISSIONS_SUMMARY

bash ios/scripts/carplay_verify.sh video "$OUT/video"
RC=$?
REPORTS="$OUT/video/report.md"

if [ $RC -eq 10 ]; then
  echo "The simulator does not list CarPlay video apps; verifying the same screens with the simulator-only audio entitlement."
  cp ios/Runner/RunnerCarPlaySimAudio.entitlements ios/Runner/Runner.entitlements
  if flutter build ios --simulator --debug --dart-define=API_BASE="$API_BASE" > "$OUT/audio-build.log" 2>&1; then
    bash ios/scripts/carplay_verify.sh audio "$OUT/audio"
    RC=$?
    REPORTS="$REPORTS $OUT/audio/report.md"
  else
    tail -40 "$OUT/audio-build.log"
    echo "FAIL: audio variant did not build"
    RC=1
  fi
fi

cat $REPORTS > "$OUT/report.md"
echo
echo "Full report: $OUT/report.md"
[ $RC -eq 0 ] && echo "CARPLAY VERIFICATION PASSED" || echo "CARPLAY VERIFICATION FAILED"
exit $RC
