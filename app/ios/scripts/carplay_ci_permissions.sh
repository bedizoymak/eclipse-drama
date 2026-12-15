#!/usr/bin/env bash
# CI only (disposable Codemagic Mac). Never run this on a personal machine.
#
#   carplay_ci_permissions.sh <helper binary> <output dir>
#
# The CarPlay verification drives Simulator.app (menus, taps) through the
# accessibility API and synthetic mouse events. A freshly built helper has no
# such permission, so this grants Accessibility, PostEvent and ScreenCapture to
# the helper and to the processes that run it, the same way CI images prepare
# UI-test runners. It writes the result to <output dir>/permissions.txt; the
# last line is a one-line summary the report shows. Failing to grant is not
# fatal here: carplay_verify.sh re-checks the permission and reports it.
set -uo pipefail

HELPER="${1:?helper binary}"
OUT="${2:?output dir}"
mkdir -p "$OUT"
LOGFILE="$OUT/permissions.txt"
: > "$LOGFILE"
say() { echo "$*" | tee -a "$LOGFILE"; }

DB="/Library/Application Support/com.apple.TCC/TCC.db"
SIP=$(csrutil status 2>/dev/null | sed 's/^System Integrity Protection status: //' | tr -d '.')
say "macOS $(sw_vers -productVersion 2>/dev/null), SIP: ${SIP:-unknown}"

HELPER_ABS="$(cd "$(dirname "$HELPER")" && pwd)/$(basename "$HELPER")"

# The helper plus every executable above this shell: TCC may attribute the
# request to the responsible ancestor rather than to the helper itself.
CLIENTS=("$HELPER_ABS")
pid=$$
for _ in $(seq 1 12); do
  exe=$(ps -o comm= -p "$pid" 2>/dev/null | sed 's/^ *//')
  case "$exe" in /*) CLIENTS+=("$exe") ;; esac
  pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')
  [ -z "$pid" ] || [ "$pid" -le 1 ] && break
done
for extra in /bin/bash /bin/sh /bin/zsh /usr/libexec/sshd-keygen-wrapper /usr/sbin/sshd; do
  [ -x "$extra" ] && CLIENTS+=("$extra")
done

GRANTED=0
FAILED=0
if ! sudo -n true 2>/dev/null; then
  say "no passwordless sudo: cannot write the system TCC database"
  FAILED=1
elif [ ! -f "$DB" ]; then
  say "system TCC database not found at $DB"
  FAILED=1
else
  NOW=$(date +%s)
  for client in $(printf '%s\n' "${CLIENTS[@]}" | sort -u); do
    for service in kTCCServiceAccessibility kTCCServicePostEvent kTCCServiceScreenCapture; do
      sql="INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, flags, last_modified) VALUES ('$service', '$client', 1, 2, 4, 1, 0, $NOW);"
      if err=$(sudo -n sqlite3 "$DB" "$sql" 2>&1); then
        GRANTED=$((GRANTED + 1))
      else
        FAILED=$((FAILED + 1))
        say "grant $service to $client failed: $err"
      fi
    done
  done
  say "granted $GRANTED permission entries to: $(printf '%s ' $(printf '%s\n' "${CLIENTS[@]}" | sort -u))"
fi

if [ "$("$HELPER_ABS" trusted 2>/dev/null)" = "AX_TRUSTED=true" ]; then
  say "SUMMARY: accessibility granted to the verification helper (SIP ${SIP:-unknown})"
else
  say "SUMMARY: accessibility still not granted after writing TCC (SIP ${SIP:-unknown}, $FAILED failed writes)"
fi
exit 0
