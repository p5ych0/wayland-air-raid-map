#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# The collector of the soak (spec 7.4, checks 4 and 5; plan Task 13). It works at any
# time: while the soak runs (the verdicts use the data so far, with PENDING lines), and
# after the end (the final verdicts).
# Usage: tests/leak/soak-report.sh [<soak folder>]
#   With no folder: the 24-hour soak (tests/leak/out/soak-latest), and the 1-hour niri run
#   (tests/leak/out/niri/soak-latest). If that folder does not exist: while the user timer
#   wayland-air-raid-map-soak-niri.timer waits, the niri run is PENDING (2); else the
#   niri run did not run (3), also while the 24-hour soak runs, because it cannot start now.
#   The hyprpaper soak (hyprpaper-updater and hyprpaper-control, in its own output folder;
#   see tests/leak/soak.sh) needs its folder:
#     tests/leak/soak-report.sh tests/leak/out/hyprpaper/soak-latest
# For each soak folder: the state of the soak (running or ended, the planned end of each
# role, the last lines of soak.log), then the output of tests/leak/summarize.js --soak.
# The files of a VM role come over ssh every 300 s (tests/leak/soak.sh), so while the
# soak runs they can be up to 5 minutes old.
# Exit status (with two folders: the more important one, in the order 4, 3, 1, 2, 0):
#   0  the soak is over ("done"), and no line is FAIL;
#   1  a line is FAIL (also while the soak runs, and for an aborted soak). The watcher
#      of soak.sh counts too: the file watcher-status is "fail", or soak.log has a
#      "FAIL: " line of soak.sh;
#   2  no line is FAIL, and the soak runs (PENDING), or the niri run is scheduled;
#   3  the niri run did not run (see above); or soak.sh does not run, and there is no
#      "done" and no "aborted" file (for example after SIGKILL or a host reboot): the
#      data that exists is judged as final. This status wins over 1: the soak is not
#      complete;
#   4  a usage error, or summarize.js cannot read the data.
# SOAK_REPORT_OUT: the output folder of soak.sh (default tests/leak/out; for tests).
set -u -o pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out=${SOAK_REPORT_OUT:-$here/out}
NIRI_TIMER=wayland-air-raid-map-soak-niri.timer

# watcher_failed <soak folder>: the result of the watcher of soak.sh. It fails if the
# file watcher-status is "fail", or if soak.log has a FAIL line of soak.sh (an older
# soak.sh writes no watcher-status). Prints a FAIL line for each; returns 0 if one exists.
watcher_failed() {
    local dir=$1 found=1
    local -a lines
    if [ "$(cat "$dir/watcher-status" 2> /dev/null)" = fail ]; then
        echo "FAIL: soak.sh: the watcher found a failure (watcher-status: fail)"
        found=0
    fi
    mapfile -t lines < <(grep -E '^soak: [^ ]+ FAIL: ' "$dir/soak.log" 2> /dev/null)
    if [ ${#lines[@]} -gt 0 ]; then
        printf 'FAIL: soak.log: %s\n' "${lines[@]}"
        found=0
    fi
    return $found
}

# report <soak folder>: prints the report of one soak; returns the status above.
report() {
    local dir=$1 start pid state final=() name seconds first rc fail=0
    [ -f "$dir/info.txt" ] || { echo "soak-report.sh: no info.txt in $dir" >&2; return 4; }
    dir=$(cd "$dir" && pwd -P)
    start=$(sed -n 's/^start \([0-9]*\) .*/\1/p' "$dir/info.txt")
    echo "# soak folder: $dir"
    if [ -f "$dir/done" ]; then
        state=ended
        echo "# state: ended at $(cat "$dir/done")"
    elif [ -f "$dir/aborted" ]; then
        state=aborted
        echo "# state: aborted: $(cat "$dir/aborted")"
    else
        pid=$(cat "$dir/../soak.lock" 2> /dev/null)
        if [ -n "$pid" ] && kill -0 "$pid" 2> /dev/null && [ "$(readlink -f "$dir/../soak-latest")" = "$dir" ]; then
            state=running
            echo "# state: running (soak.sh PID $pid)"
        else
            state=stopped final=(--final)
            echo "# state: not running: the soak stopped without an end record (no done file and no aborted file;" \
                "for example SIGKILL or a host reboot). The data that exists is judged as final."
        fi
    fi
    while read -r _ name _ _ _ seconds _; do
        # The sampler of the role starts a few minutes after soak.sh: its first sample.
        first=$(grep -v '^#' "$dir/$name/samples.tsv" 2> /dev/null | head -n 1 | cut -f1)
        [[ $first =~ ^[0-9]+$ ]] || first=$start
        printf '# %s: planned end %s' "$name" "$(date -d "@$((first + seconds))" -Is)"
        [ ! -f "$dir/$name/stopped" ] || printf '; machine stopped %s' "$(cat "$dir/$name/stopped")"
        echo
    done < <(grep '^role ' "$dir/info.txt")
    echo "# last lines of soak.log:"
    tail -n 3 "$dir/soak.log" 2> /dev/null | sed 's/^/#   /'
    echo
    gjs -m "$here/summarize.js" --soak "${final[@]}" "$dir"
    rc=$?
    [ "$state" != stopped ] || echo "FAIL: the soak stopped without an end record"
    ! watcher_failed "$dir" || fail=1
    case $rc in
        0) ;;
        1) fail=1 ;;
        *) return 4 ;;
    esac
    [ "$fail" -eq 0 ] || [ "$state" = stopped ] || return 1
    case $state in
        stopped) return 3 ;;
        running) return 2 ;;
        *) return 0 ;;
    esac
}

# The status of two folders: the more important one (4, 3, 1, 2, 0).
worst=0
rank() {
    case $1 in 4) echo 4 ;; 3) echo 3 ;; 1) echo 2 ;; 2) echo 1 ;; *) echo 0 ;; esac
}
note() {
    [ "$(rank "$1")" -le "$(rank "$worst")" ] || worst=$1
}

if [ $# -gt 1 ]; then
    echo "usage: $0 [<soak folder>]" >&2
    exit 4
elif [ $# -eq 1 ]; then
    report "$1"
    exit
fi
report "$out/soak-latest"
note $?
echo
echo "# the 1-hour niri run:"
if [ -e "$out/niri/soak-latest" ]; then
    report "$out/niri/soak-latest"
    note $?
elif [ "$(systemctl --user show -p SubState --value "$NIRI_TIMER" 2> /dev/null)" = waiting ]; then
    echo "PENDING: the niri run is scheduled: $(systemctl --user list-timers --all --no-legend "$NIRI_TIMER" 2> /dev/null | head -n 1)"
    note 2
else
    echo "FAIL: the niri 1-hour run did not run (no folder $out/niri/soak-latest, and $NIRI_TIMER does not wait)"
    note 3
fi
exit "$worst"
