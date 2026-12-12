#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Tests for flicker_judge of tests/wayland/scenarios/flicker.sh, on made-up sample files
# ("<ms> <r> <g> <b>" lines). The scenario file is sourced with no-op stubs for the
# session functions, so its checks do not run.
set -u
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
n=0

ok() { n=$((n + 1)); echo "ok $n - $1"; }
nok() { n=$((n + 1)); echo "not ok $n - $1"; [ -z "${2:-}" ] || echo "# $2"; fail=1; }
check() { # check <name> <expected> <actual>
    if [ "$2" = "$3" ]; then ok "$1"; else nok "$1" "expected [$2] got [$3]"; fi
}

# Load flicker_judge. The stubs replace the functions of session-lib.sh that the
# scenario calls when it is sourced.
load_flicker() {
    # shellcheck disable=SC2329 # The scenario calls the stubs.
    {
        check() { :; }
        user_systemctl() { :; }
        fixture() { :; }
    }
    # shellcheck disable=SC2034 # The scenario uses TIMER.
    TIMER=wayland-air-raid-map.timer
    # shellcheck source-path=SCRIPTDIR/../wayland/scenarios source=flicker.sh
    . "$root/tests/wayland/scenarios/flicker.sh"
}
judge() { # judge <name> <written ms> <lines...>: prints the verdict line
    local name=$1 written=$2
    shift 2
    printf '%s\n' "$@" > "$tmp/$name.txt"
    (load_flicker; flicker_judge "$tmp/$name.txt" "$written")
}

red='207 70 85' yellow='198 146 53'

v=$(judge clean 1000 "900 $red" "950 $red" "1300 $yellow" "1350 $yellow")
check 'flicker_judge: old color, then the new color within 2 s: pass' pass "${v%% *}"

# The sequence of the review finding: an old-color sample, then samples with no RGB data
# (grim gave nothing), then a new-color sample within 2 s.
v=$(judge capture 1000 "900 $red" "950" "1000 " "1300 $yellow")
check 'flicker_judge: samples with no RGB data: fail' fail "${v%% *}"
check 'flicker_judge: the reason is "capture failed"' 1 "$(grep -c 'capture failed' <<< "$v")"
check 'flicker_judge: the number of samples with no RGB data' 1 "$(grep -cE ' capture_failed=2( |$)' <<< "$v")"

# A line with too many values (for example two pixels) is not a sample either.
v=$(judge extra 1000 "900 $red" "950 $red 1" "1300 $yellow")
check 'flicker_judge: a sample with more than 3 values: fail' fail "${v%% *}"

# Each verdict line has the capture_failed field.
v=$(judge clean2 1000 "900 $red" "1300 $yellow")
check 'flicker_judge: a clean update has capture_failed=0' 1 "$(grep -cE ' capture_failed=0( |$)' <<< "$v")"

echo "1..$n"
exit $fail
