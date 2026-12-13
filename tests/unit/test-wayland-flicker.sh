#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Tests for flicker_judge of tests/wayland/scenarios/flicker.sh, on made-up sample files
# ("<ms> <r> <g> <b>" lines): the default rule, the rule one-black and the info mode
# (flicker_all, flicker_info_counts). The scenario file is sourced with no-op stubs for the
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

# judge_rule <rule> <name> <written ms> <lines...>: flicker_judge with WAYLAND_TEST_FLICKER_RULE.
judge_rule() {
    local rule=$1
    shift
    WAYLAND_TEST_FLICKER_RULE=$rule judge "$@"
}
black='0 0 0' background='17 17 17' blend='203 108 69'

# The default rule (awww): no wrong sample.
v=$(judge default-black 1000 "900 $red" "1100 $black" "1200 $yellow")
check 'default rule: one (0,0,0) sample: fail' fail "${v%% *}"
check 'default rule: the verdict counts the (0,0,0) sample' 1 "$(grep -cE ' black=1( |$)' <<< "$v")"

# The rule one-black (hyprpaper with the in-place fix).
v=$(judge_rule one-black ob-0 1000 "900 $red" "1100 $yellow" "1200 $yellow")
check 'one-black: no (0,0,0) sample: pass' pass "${v%% *}"
v=$(judge_rule one-black ob-1 1000 "900 $red" "1100 $black" "1200 $yellow")
check 'one-black: one (0,0,0) sample: pass' pass "${v%% *}"
v=$(judge_rule one-black ob-2 1000 "900 $red" "1100 $black" "1150 $black" "1200 $yellow")
check 'one-black: two (0,0,0) samples: fail' fail "${v%% *}"
v=$(judge_rule one-black ob-bg 1000 "900 $red" "1100 $background" "1200 $yellow")
check 'one-black: a (17,17,17) sample: fail' fail "${v%% *}"
v=$(judge_rule one-black ob-blend 1000 "900 $red" "1100 $blend" "1200 $yellow")
check 'one-black: a blend sample: fail' fail "${v%% *}"
v=$(judge_rule one-black ob-1-bg 1000 "900 $red" "1100 $black" "1150 $background" "1200 $yellow")
check 'one-black: one (0,0,0) and one (17,17,17) sample: fail' fail "${v%% *}"
v=$(judge_rule one-black ob-late 1000 "900 $red" "1100 $black" "3100 $yellow")
check 'one-black: one (0,0,0) sample, the new color after 2 s: fail' fail "${v%% *}"

# Info mode (hyprpaper 0.8.5 in fade mode): the verdict lists all wrong colors (the normal
# mode lists 3), and the only check is "no (0,0,0) sample".
v=$(WAYLAND_TEST_FLICKER_INFO=1 judge info-list 1000 "900 $red" "1050 1 1 1" "1100 2 2 2" "1150 3 3 3" "1200 4 4 4" "1300 $yellow")
check 'info mode: the verdict lists the 4 wrong colors' 4 "$(grep -o '\[[0-9 ]* at [0-9-]*\]' <<< "$v" | wc -l)"
v=$(judge normal-list 1000 "900 $red" "1050 1 1 1" "1100 2 2 2" "1150 3 3 3" "1200 4 4 4" "1300 $yellow")
check 'normal mode: the verdict lists 3 wrong colors' 3 "$(grep -o '\[[0-9 ]* at [0-9-]*\]' <<< "$v" | wc -l)"

# info_all <name> <verdict lines...>: flicker_all in info mode, with a flicker_update stub
# that writes the given verdict lines. Prints the output; the last line is the status.
info_all() {
    local name=$1
    shift
    mkdir -p "$tmp/$name"
    printf '%s\n' "$@" > "$tmp/$name/lines"
    (
        WAYLAND_TEST_FLICKER_INFO=1 load_flicker
        # shellcheck disable=SC2034 # flicker_all reads OUT and flicker_n.
        OUT=$tmp/$name flicker_n=$#
        # shellcheck disable=SC2329 # flicker_all calls the stub.
        flicker_update() { sed -n "${1}p" "$OUT/lines" >> "$OUT/flicker.txt"; return 1; }
        flicker_all
        echo "status $?"
    )
}
fade='fail old=red new=yellow samples=20 new_samples=8 delay_ms=450 other=2 back=0 capture_failed=0 black=0 [108 82 35 at 93] [131 75 49 at 138] written_after_start_ms=500'
dark='fail old=red new=yellow samples=20 new_samples=8 delay_ms=450 other=1 back=0 capture_failed=0 black=1 [0 0 0 at 93] written_after_start_ms=500'
v=$(info_all info-fade "1 $fade" "2 $fade")
check 'info mode: fades only: the check passes' 'status 0' "$(tail -n 1 <<< "$v")"
check 'info mode: one line for each update with wrong samples' 2 "$(grep -c '^#   update [12]: 2 samples of another color: \[108 82 35 at 93\] \[131 75 49 at 138\]$' <<< "$v")"
check 'info mode: no "failed update" line' 0 "$(grep -c 'failed update' <<< "$v")"
check 'info mode: no "updates pass" line' 0 "$(grep -c 'updates pass' <<< "$v")"
v=$(info_all info-black "1 $fade" "2 $dark")
check 'info mode: a (0,0,0) sample: the check fails' 'status 1' "$(tail -n 1 <<< "$v")"
check 'info mode: the count of updates with a (0,0,0) sample' 1 "$(grep -c '^#   info: 1 samples (0,0,0) in 1 updates$' <<< "$v")"

echo "1..$n"
exit $fail
