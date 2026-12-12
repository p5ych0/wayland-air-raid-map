#!/bin/bash
# SPDX-License-Identifier: MIT
# The sampler of the 24-hour soak (spec 7.4, checks 4 and 5; plan Task 13). Adapted from
# gnome-air-raid-map 0.1.1 tests/gnome/soak-sampler.sh. tests/wayland/scenarios/soak.sh
# starts it as a system service of the test machine (systemd-run), so it does not depend
# on the host. It runs as root for <seconds>.
# Usage: soak-sampler.sh <seconds> <role> <backend> <output> <period> <picture a> <picture b>
#   role     updater: the real timer runs the updater; the sampler records its runs.
#            control: no updater; the sampler sets a picture with the wallpaper program
#            alone: picture a and picture b in turn. While the file $SOAK_OUT/target has a
#            number (tests/leak/soak.sh writes the picture changes of the updater role of
#            the pair there), it sets a picture while it has fewer sets than that number,
#            one at each pass of the loop. Without that file, every <period> s.
#   backend  awww or hyprpaper: the wallpaper program to sample and, in the control, to use.
#   output   the output of the control pictures.
# Variables: SOAK_OUT (default /out), SOAK_POWEROFF (1: power off the machine SOAK_GRACE s
# after the end, default 1800, if tests/leak/soak.sh did not stop it first),
# SOAK_SESSION_ENV (default $SOAK_OUT/session.env: the environment of the wallpaper
# program, NUL-separated), SOAK_PROC (default /proc), SOAK_CURSOR_DIR (default /var/tmp),
# SOAK_TICK (default 5: seconds between two passes of the loop), SOAK_SAMPLE (default 60), SOAK_SETTLE (default 10),
# SOAK_RUNTIME (default /run/user/<uid of tester>; a test gives a folder of its own).
# Files in $SOAK_OUT (each line is written at once, so a crash keeps the lines before it):
#   samples.tsv  every SOAK_SAMPLE s: the wallpaper program (awww-daemon or hyprpaper) of
#                the test user: PID; PSS, its anonymous and shmem parts, and RSS from
#                /proc/<pid>/smaps_rollup; CPU time (user + system) from /proc/<pid>/stat;
#                the 1-minute load and MemAvailable of the machine; the lines of
#                journal.txt. In the updater role, a sample waits up to 5 s while a run is
#                active: a run maps the same libraries, and so it changes the PSS.
#   runs.tsv     updater: every run of wayland-air-raid-map.service and of
#                wayland-air-raid-map-failed.service that ended, from systemctl --user
#                show: start time, result, exit status, run time, MemoryPeak,
#                MemorySwapPeak, CPUUsageNSec, and "pictures": <name>:<inode> of each
#                picture-*.png in the runtime folder. A new inode is a new picture (the
#                updater writes a temporary file and renames it): a change for awww.
#   sets.tsv     control: each picture change: time, number, exit status, duration in ms,
#                file.
#   journal.txt  updater: the journalctl --user lines of the two units.
#   journal-user-end.txt  the whole user journal, at the end.
#   sampler.log  "sampler start", "sampler end" and the errors of the control.
set -u
OUT=${SOAK_OUT:-/out}
PROC=${SOAK_PROC:-/proc}
CURSOR_DIR=${SOAK_CURSOR_DIR:-/var/tmp}
TICK=${SOAK_TICK:-5}
SAMPLE=${SOAK_SAMPLE:-60}
# A control sets no picture in the SETTLE s before a sample: awww-daemon maps the buffer
# of a new picture for a short time, and a sample must not see it.
SETTLE=${SOAK_SETTLE:-10}
GRACE=${SOAK_GRACE:-1800}
[ $# -eq 7 ] || { echo "usage: $0 <seconds> <role> <backend> <output> <period> <picture a> <picture b>" >&2; exit 2; }
seconds=$1 role=$2 backend=$3 output=$4 period=$5
pictures=("$6" "$7")
case $backend in
    awww) DAEMON=awww-daemon ;;
    hyprpaper) DAEMON=hyprpaper ;;
    *) echo "unknown backend: $backend" >&2; exit 2 ;;
esac
TEST_USER=tester
TEST_UID=$(id -u "$TEST_USER")
TEST_HOME=$(getent passwd "$TEST_USER" | cut -d: -f6)
TEST_RUNTIME=${SOAK_RUNTIME:-/run/user/$TEST_UID}
APP=wayland-air-raid-map
UNITS=("$APP.service" "$APP-failed.service")
RUNDIR=$TEST_RUNTIME/$APP
CONTROL_DIR=$TEST_RUNTIME/soak-control
TICKS=$(getconf CLK_TCK)
SESSION_ENV=()
mapfile -d '' -t SESSION_ENV < "${SOAK_SESSION_ENV:-$OUT/session.env}"

as_user_bare() {
    runuser -u "$TEST_USER" -- env -i HOME="$TEST_HOME" PATH=/usr/local/bin:/usr/bin:/bin \
        XDG_RUNTIME_DIR="$TEST_RUNTIME" DBUS_SESSION_BUS_ADDRESS="unix:path=$TEST_RUNTIME/bus" "$@"
}

in_session() {
    runuser -u "$TEST_USER" -- env -i "${SESSION_ENV[@]}" "$@"
}

user_show() {
    as_user_bare systemctl --user show "$@"
}

log() {
    echo "$(date -Is) $*" >> "$OUT/sampler.log"
}

# journal_append <file> <unit ...>: appends the new journal lines of the units.
journal_append() {
    local file=$1 cursor err
    cursor=$CURSOR_DIR/wayland-test-soak-$(basename "$1").cursor
    shift
    # The errors of journalctl go to sampler.log: an empty journal.txt must have a cause.
    if ! err=$(as_user_bare journalctl --user --no-pager -q -o short-iso-precise --cursor-file="$cursor" \
        "${@/#/--unit=}" 2>&1 >> "$OUT/$file"); then
        log "journalctl failed ($file): ${err:-no message}"
    elif [ -n "$err" ]; then
        log "journalctl ($file): $err"
    fi
}

daemon_pid() {
    local pid
    pid=$(pgrep -u "$TEST_UID" -x "$DAEMON" | tail -n 1)
    echo "${pid:-0}"
}

# memory <pid>: PSS, its anonymous and shmem parts, and RSS, in KB, tab-separated.
memory() {
    awk '/^Pss:/ { p = $2 } /^Pss_Anon:/ { a = $2 } /^Pss_Shmem:/ { s = $2 } /^Rss:/ { r = $2 }
        END { if (p == "") exit 1; printf "%d\t%d\t%d\t%d", p, a, s, r }' "$PROC/$1/smaps_rollup" 2> /dev/null ||
        printf '\t\t\t'
}

# The updater role: wait up to 5 s while a run is active.
quiet() {
    local i
    [ "$role" = updater ] || return 0
    for ((i = 0; i < 10; i++)); do
        [ "$(user_show -p ActiveState --value "${UNITS[0]}" 2> /dev/null)" = activating ] || return 0
        sleep 0.5
    done
}

sample() {
    local now pid memory cpu=''
    quiet
    now=$(date +%s)
    pid=$(daemon_pid)
    if [ "$pid" -gt 0 ] && [ -r "$PROC/$pid/stat" ]; then
        memory=$(memory "$pid")
        # Fields 14 and 15 of /proc/<pid>/stat: utime and stime in clock ticks, of all threads.
        cpu=$(awk -v t="$TICKS" '{ sub(/^.*\) /, ""); printf "%.2f", ($12 + $13) / t }' "$PROC/$pid/stat" 2> /dev/null)
    else
        pid=0 memory=$'\t\t\t'
    fi
    [ "$role" != updater ] || journal_append journal.txt "${UNITS[@]}"
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$now" "$((now - start))" "$pid" "$memory" "$cpu" \
        "$(cut -d' ' -f1 "$PROC/loadavg" 2> /dev/null)" \
        "$(awk '/^MemAvailable:/ { print $2 }' "$PROC/meminfo" 2> /dev/null)" \
        "$(wc -l < "$OUT/journal.txt")" >> "$OUT/samples.tsv"
}

# <name>:<inode> of each picture of the updater, comma-separated.
picture_inodes() {
    local file list=()
    for file in "$RUNDIR"/picture-*.png; do
        [ -f "$file" ] && list+=("$(basename "$file"):$(stat -c %i "$file" 2> /dev/null)")
    done
    (IFS=,; echo "${list[*]}")
}

declare -A last=()
RUN_PROPS=(InvocationID ActiveState Result ExecMainStatus ExecMainStartTimestamp
    ExecMainStartTimestampMonotonic ExecMainExitTimestampMonotonic MemoryPeak MemorySwapPeak CPUUsageNSec)
# Appends a line to runs.tsv for each unit with a run that ended since the last check.
poll_runs() {
    local unit key value
    for unit in "${UNITS[@]}"; do
        local -A p=()
        while IFS='=' read -r key value; do p[$key]=$value; done \
            < <(user_show --timestamp=unix "${RUN_PROPS[@]/#/-p}" "$unit" 2> /dev/null)
        [ -n "${p[InvocationID]:-}" ] || continue
        [ "${p[InvocationID]}" != "${last[$unit]:-}" ] || continue
        case ${p[ActiveState]:-} in inactive | failed) ;; *) continue ;; esac
        last[$unit]=${p[InvocationID]}
        printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "${p[ExecMainStartTimestamp]#@}" "$unit" "${p[InvocationID]}" \
            "${p[Result]:-}" "${p[ExecMainStatus]:-}" \
            "$(awk -v a="${p[ExecMainStartTimestampMonotonic]:-0}" -v b="${p[ExecMainExitTimestampMonotonic]:-0}" \
                'BEGIN { printf "%.3f", (b - a) / 1e6 }')" \
            "${p[MemoryPeak]:-}" "${p[MemorySwapPeak]:-}" "${p[CPUUsageNSec]:-}" "$(picture_inodes)" >> "$OUT/runs.tsv"
    done
}

# The control: one picture change with the wallpaper program alone, with the arguments of
# the backend (backends/awww.js, backends/hyprpaper.js).
sets=0 previous=
set_picture() {
    local source=${pictures[$((sets % 2))]} path code=0 t0 reply
    sets=$((sets + 1))
    t0=$(date +%s%3N)
    case $backend in
        awww)
            # One stable name, rewritten with a rename, as the updater does it.
            path=$CONTROL_DIR/picture-1920x1080@1.png
            as_user_bare cp "$source" "$CONTROL_DIR/.picture.tmp" &&
                as_user_bare mv -f "$CONTROL_DIR/.picture.tmp" "$path" &&
                in_session awww img -o "$output" --resize crop --transition-type none "$path" \
                    > /dev/null 2>> "$OUT/sampler.log" || code=$? ;;
        hyprpaper)
            # A new name for each change; the old file goes after the change.
            path=$CONTROL_DIR/picture-1920x1080@1-$t0.png
            as_user_bare cp "$source" "$path" || code=$?
            if [ $code -eq 0 ]; then
                reply=$(in_session hyprctl hyprpaper wallpaper "$output, $path, cover" 2>&1) || code=$?
                if [ $code -eq 0 ] && grep -qiE '^error|couldn.t|invalid' <<< "$reply"; then code=1; fi
                [ $code -eq 0 ] || log "hyprctl hyprpaper wallpaper: $reply"
            fi
            [ -z "$previous" ] || [ $code -ne 0 ] || as_user_bare rm -f "$previous"
            [ $code -ne 0 ] || previous=$path ;;
    esac
    printf '%s\t%s\t%s\t%s\t%s\n' "$((t0 / 1000))" "$sets" "$code" "$(($(date +%s%3N) - t0))" "$path" >> "$OUT/sets.tsv"
}

start=$(date +%s)
end=$((start + seconds))
printf '# epoch\telapsed_s\tdaemon_pid\tpss_kb\tpss_anon_kb\tpss_shmem_kb\trss_kb\tcpu_s\tload1\tmem_available_kb\tjournal_lines\n' \
    > "$OUT/samples.tsv"
: > "$OUT/journal.txt"
rm -f "$CURSOR_DIR"/wayland-test-soak-*.cursor
case $role in
    updater)
        printf '# start_epoch\tunit\tinvocation\tresult\tstatus\tseconds\tpeak_bytes\tswap_peak_bytes\tcpu_ns\tpictures\n' \
            > "$OUT/runs.tsv"
        # The runs before the sampler started (the install) are in journal-user-end.txt, not in runs.tsv.
        for unit in "${UNITS[@]}"; do last[$unit]=$(user_show -p InvocationID --value "$unit" 2> /dev/null); done ;;
    control)
        printf '# epoch\tset\tstatus\tms\tfile\n' > "$OUT/sets.tsv"
        as_user_bare mkdir -p "$CONTROL_DIR" ;;
    *) echo "unknown role: $role" >&2; exit 2 ;;
esac
log "sampler start: $seconds s, role $role, backend $backend, daemon $DAEMON (PID $(daemon_pid))"
next=$start
next_set=$start
while :; do
    now=$(date +%s)
    if [ "$role" = control ] && [ "$now" -lt "$end" ] && [ $((next - now)) -ge "$SETTLE" ]; then
        target=$(cat "$OUT/target" 2> /dev/null)
        if [[ $target =~ ^[0-9]+$ ]]; then
            [ "$sets" -ge "$target" ] || set_picture
        elif [ "$now" -ge "$next_set" ]; then
            set_picture
            next_set=$((next_set + period))
        fi
    fi
    if [ "$now" -ge "$next" ]; then
        sample
        next=$((next + SAMPLE))
    fi
    [ "$role" != updater ] || poll_runs
    [ "$now" -lt "$end" ] || break
    sleep "$TICK"
done
# Before "sampler end": soak.sh stops the machine after that line.
as_user_bare journalctl --user --no-pager -o short-iso-precise > "$OUT/journal-user-end.txt" 2>&1
log "sampler end"
if [ "${SOAK_POWEROFF:-1}" = 1 ]; then
    sleep "$GRACE"
    systemctl poweroff --no-block
fi
