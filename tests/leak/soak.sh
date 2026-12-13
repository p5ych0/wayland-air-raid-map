#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# The 24-hour soak (spec 7.4, checks 4 and 5; plan Task 13). Adapted from
# gnome-air-raid-map 0.1.1 tests/leak/soak.sh. Starts one test machine for each role
# with tests/wayland/run.sh <compositor> <backend> soak (scenarios/soak.sh), one after
# the other, and watches them until their samplers end. Then it stops each machine.
# Roles (name, compositor, backend, role, seconds, control period):
#   sway-updater       sway     awww       updater  <seconds>
#   sway-control       sway     awww       control  <seconds>  60
#   hyprland-updater   hyprland awww       updater  <seconds>
#   hyprland-control   hyprland awww       control  <seconds>  60
#   hyprpaper-updater  hyprland hyprpaper  updater  <seconds>  60. Only by name, not in the
#                      default roles: install.sh refuses hyprpaper 0.8.5 without
#                      --allow-hyprpaper-fade. Use hyprpaper from git:
#                        WAYLAND_TEST_HYPRPAPER=git SOAK_OUT_DIR="$PWD/tests/leak/out/hyprpaper" \
#                            tests/leak/soak.sh 86400 hyprpaper-updater hyprpaper-control
#                      The label mode is the hyprpaper default, unchanged, or SOAK_LABEL_MODE.
#   hyprpaper-control  hyprland hyprpaper  control. With hyprpaper-updater in the roles: the
#                      control of that pair, <seconds>, 60. Else information only
#                      (hyprpaper issue #383): SOAK_HYPRPAPER_SECONDS (default 7200, at most
#                      <seconds>), 30. The hyprpaper 0.8.5 package of the VM is used, or
#                      hyprpaper from git with WAYLAND_TEST_HYPRPAPER=git.
#   niri-updater       niri     awww       updater-only  SOAK_SHORT_SECONDS (default 3600,
#                      at most <seconds>). The 1-hour run of the other pairs (spec 7.4):
#                      an updater role with no control. Run it alone, with its own output
#                      folder (the lock is per folder):
#                        SOAK_OUT_DIR=tests/leak/out/niri tests/leak/soak.sh 3600 niri-updater
#                      Start it later with a transient user timer; --collect removes a
#                      failed service, so soak-report.sh sees the missing run:
#                        systemd-run --user --unit=wayland-air-raid-map-soak-niri --collect \
#                            --on-calendar='<YYYY-MM-DD HH:MM:SS> UTC' \
#                            --setenv=SOAK_OUT_DIR="$PWD/tests/leak/out/niri" \
#                            systemd-inhibit --what=sleep:idle --who=wayland-air-raid-map-soak-niri \
#                            --why='wayland-air-raid-map niri run' "$PWD/tests/leak/soak.sh" 3600 niri-updater
# updater: install.sh; the real timer runs the updater every 30 s against NEPTUN.
# control: the same session without the updater; the sampler sets a picture with the
# wallpaper program alone. A control with an updater role in its pair
# (<p>-control and <p>-updater) sets a picture as many times as the updater changed its
# picture: at each pass of the watch, this script writes that number to the file
# "target" of the control machine (a container: the mount of its folder; a VM: ssh).
# A control without its updater role (hyprpaper-control alone) sets a picture every
# <period> s. sway: a Podman container; hyprland: a QEMU/KVM VM (tests/wayland/vm.sh).
#
# Usage: tests/leak/soak.sh <seconds> [<role name> ...]
#   The default roles: the sway and hyprland pairs, and hyprpaper-control alone (the soak of
#   v0.1.0). Not hyprpaper-updater and not niri-updater.
#   Start the 24-hour soak, detached from the terminal, with no host suspend:
#     systemd-run --user --unit=wayland-air-raid-map-soak --collect \
#         systemd-inhibit --what=sleep:idle --who=wayland-air-raid-map-soak \
#         --why='wayland-air-raid-map soak' "$PWD/tests/leak/soak.sh" 86400
#   Watch:    tail -F tests/leak/out/soak-latest/soak.log
#   Evaluate (at any time): tests/leak/soak-report.sh
#
# bash reads a script while it runs it, so this script first copies itself to the
# output folder and runs the copy: an edit of the tree during the soak does not change
# it. The machines run copies too (a container: scenarios/soak.sh copies the sampler; a
# VM: a copy of the tree).
#
# Output folder: tests/leak/out/soak-<YYYYmmdd-HHMMSS in UTC>-<PID>/ (git-ignored);
# tests/leak/out/soak-latest links to it. Files:
#   soak.log        "soak: <time> ..." lines: the starts, a checkpoint every SOAK_CHECKPOINT s
#                   (default 600), "FAIL: ..." (a machine that stops before the end of its
#                   sampler, a sampler with no new sample), "NOTE: ..." (an updater run
#                   that did not succeed), "done" at the end.
#   info.txt        the start time, the seconds, one "role ..." line for each role, the host.
#   host-load.tsv   every 60 s: the load averages and MemAvailable of the host.
#   <role>/         the files of the machine of the role: soak-info.txt, samples.tsv,
#                   runs.tsv or sets.tsv, journal.txt, sampler.log, ... A container writes
#                   them at once (a mount); the files of a VM come every SOAK_COPY s
#                   (default 300) over ssh.
#   start-<role>.log  the output of run.sh for the role.
#   <role>.machine  "container <name>" or "vm <ssh port> <pid file> <disk>".
#   <role>/stopped  the time when this script stopped the machine.
#   aborted         the script stopped before the end (a signal or an error).
#   watcher-status  "ok", or "fail" if the watcher wrote a FAIL line; written before done.
#   done            all samplers ended, and the machines are stopped.
# Exit status 0 if every role ran to the end of its sampler.
# The WAYLAND_TEST_* variables of the caller go to run.sh and into each machine, for
# example WAYLAND_TEST_HYPRPAPER=git (hyprpaper from git on Hyprland) and
# WAYLAND_TEST_INSTALL_ARGS. info.txt records WAYLAND_TEST_HYPRPAPER.
# Variables for tests: SOAK_RUN (run.sh), SOAK_POLL (30), SOAK_COPY (300), SOAK_CHECKPOINT,
# SOAK_MAX_SAMPLE_AGE (150; for a VM, SOAK_COPY is added), SOAK_VM_MEMORY (3072 MiB),
# SOAK_VM_CPUS (2), SOAK_HOST_LOAD (60), SOAK_OUT_DIR (tests/leak/out).
# SOAK_LABEL_MODE (updated or unchanged; default: empty, the default of the backend): the
# label mode of the updater roles (WAYLAND_TEST_SOAK_LABEL_MODE of scenarios/soak.sh), for
# example updated for hyprpaper-updater, so that the picture changes at about every run.
# info.txt records it.
set -u -o pipefail
if [ -z "${SOAK_SELF_COPY:-}" ]; then
    SOAK_REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
    copy=$(mktemp "${TMPDIR:-/tmp}/wayland-air-raid-map-soak.XXXXXX") || exit 1
    cp "${BASH_SOURCE[0]}" "$copy" || exit 1
    SOAK_SELF_COPY=$copy SOAK_REPO=$SOAK_REPO exec bash "$copy" "$@"
fi
repo=$SOAK_REPO
RUN=${SOAK_RUN:-$repo/tests/wayland/run.sh}
POLL=${SOAK_POLL:-30}
COPY=${SOAK_COPY:-300}
CHECKPOINT=${SOAK_CHECKPOINT:-600}
MAX_SAMPLE_AGE=${SOAK_MAX_SAMPLE_AGE:-150}
HOST_LOAD=${SOAK_HOST_LOAD:-60}
OUT_DIR=${SOAK_OUT_DIR:-$repo/tests/leak/out}
KEY=$repo/tests/wayland/.cache/vm/key

[ $# -ge 1 ] && [[ $1 =~ ^[1-9][0-9]*$ ]] || { echo "usage: $0 <seconds> [<role name> ...]" >&2; rm -f "$SOAK_SELF_COPY"; exit 2; }
seconds=$1
shift
label_mode=${SOAK_LABEL_MODE:-}
case $label_mode in
    '' | updated | unchanged) ;;
    *) echo "$0: SOAK_LABEL_MODE must be empty, updated or unchanged" >&2; rm -f "$SOAK_SELF_COPY"; exit 2 ;;
esac
hyprpaper_seconds=${SOAK_HYPRPAPER_SECONDS:-7200}
[ "$hyprpaper_seconds" -le "$seconds" ] || hyprpaper_seconds=$seconds
hyprpaper_period=30
# With hyprpaper-updater, hyprpaper-control is the control of that pair, as the other controls.
for name in "$@"; do
    [ "$name" != hyprpaper-updater ] || hyprpaper_seconds=$seconds hyprpaper_period=60
done
short_seconds=${SOAK_SHORT_SECONDS:-3600}
[ "$short_seconds" -le "$seconds" ] || short_seconds=$seconds
ALL_ROLES=(
    "sway-updater sway awww updater $seconds 60"
    "sway-control sway awww control $seconds 60"
    "hyprland-updater hyprland awww updater $seconds 60"
    "hyprland-control hyprland awww control $seconds 60"
    "hyprpaper-updater hyprland hyprpaper updater $seconds 60"
    "hyprpaper-control hyprland hyprpaper control $hyprpaper_seconds $hyprpaper_period"
    "niri-updater niri awww updater-only $short_seconds 60"
)
ROLES=()
if [ $# -eq 0 ]; then
    # The 24-hour soak of v0.1.0: the pairs of awww, and the hyprpaper information role.
    for line in "${ALL_ROLES[@]}"; do
        read -r name _ _ what _ <<< "$line"
        [ "$what" = updater-only ] || [ "$name" = hyprpaper-updater ] || ROLES+=("$line")
    done
else
    for name in "$@"; do
        found=
        for line in "${ALL_ROLES[@]}"; do [ "${line%% *}" != "$name" ] || found=$line; done
        [ -n "$found" ] || { echo "$0: no role $name" >&2; rm -f "$SOAK_SELF_COPY"; exit 2; }
        ROLES+=("$found")
    done
fi

log() {
    echo "soak: $(date -Is) $*"
}

mkdir -p "$OUT_DIR"
lock=$OUT_DIR/soak.lock
if [ -s "$lock" ] && kill -0 "$(cat "$lock")" 2> /dev/null; then
    log "FAIL: another soak runs (PID $(cat "$lock")); stop it first"
    rm -f "$SOAK_SELF_COPY"
    exit 1
fi
run=soak-$(date -u +%Y%m%d-%H%M%S)-$$
dir=$OUT_DIR/$run
mkdir "$dir" || { log "FAIL: $dir exists"; rm -f "$SOAK_SELF_COPY"; exit 1; }
echo $$ > "$lock"
ln -sfn "$run" "$OUT_DIR/soak-latest"
mv "$SOAK_SELF_COPY" "$dir/soak.sh"
exec > >(tee -a "$dir/soak.log") 2>&1

declare -A kind=() name_of=() port=() pidfile=() disk=() ended=() failed_role=() reported=() copied=() registered=()
finished=0 load_pid=
start=$(date +%s)
{
    echo "start $start $(date -Is), $seconds s, repo $repo, commit $(git -C "$repo" rev-parse --short HEAD 2> /dev/null)"
    for line in "${ROLES[@]}"; do echo "role $line"; done
    echo "WAYLAND_TEST_HYPRPAPER=${WAYLAND_TEST_HYPRPAPER:-}"
    echo "SOAK_LABEL_MODE=$label_mode"
    echo "host: $(nproc) CPUs, $(awk '/^MemTotal:/ { print $2 " KB" }' /proc/meminfo), kernel $(uname -r), load $(cut -d' ' -f1-3 /proc/loadavg)"
} > "$dir/info.txt"

host_load() {
    printf '# epoch\tload1\tload5\tload15\tmem_available_kb\n' > "$dir/host-load.tsv"
    while :; do
        printf '%s\t%s\t%s\n' "$(date +%s)" "$(cut -d' ' -f1-3 /proc/loadavg | tr ' ' '\t')" \
            "$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo)" >> "$dir/host-load.tsv"
        sleep "$HOST_LOAD"
    done
}

vm_ssh() {
    ssh -i "$KEY" -p "$1" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
        -o LogLevel=ERROR -o BatchMode=yes -o ConnectTimeout=5 -o ServerAliveInterval=15 \
        tester@127.0.0.1 "${@:2}"
}

# copy_vm <role>: the files of /out of the VM into the folder of the role.
# The sampler writes while tar reads, and GNU tar then exits 1 ("file changed as we
# read it"); the archive is still good. So only the extraction decides.
copy_vm() {
    local tmp=$dir/.$1.copy
    rm -rf "$tmp" && mkdir "$tmp" || return 1
    if { vm_ssh "${port[$1]}" 'sudo tar -C /out -cf - . 2> /dev/null; true' 2> /dev/null || true; } |
        tar -C "$tmp" -xf - 2> /dev/null; then
        cp -a "$tmp/." "$dir/$1/" && copied[$1]=$(date +%s)
    fi
    rm -rf "$tmp"
}

# changes_of <updater role>: the picture changes so far: the runs after which the
# pictures (<name>:<inode>, runs.tsv) differ from the last run. summarize.js counts the same.
changes_of() {
    awk -F '\t' '!/^#/ && $2 == "wayland-air-raid-map.service" && $10 != "" { if ($10 != last) n++; last = $10 }
        END { print n + 0 }' "$dir/$1/runs.tsv" 2> /dev/null || echo 0
}

# feed_controls: gives each running control the picture changes of its updater role.
declare -A fed=()
feed_controls() {
    local line role updater n
    for line in "${ROLES[@]}"; do
        role=${line%% *}
        [[ $role == *-control ]] || continue
        updater=${role%-control}-updater
        [ -n "${kind[$updater]:-}" ] && [ -n "${kind[$role]:-}" ] && [ -z "${ended[$role]:-}" ] || continue
        n=$(changes_of "$updater")
        [ "$n" != "${fed[$role]:-}" ] || continue
        case ${kind[$role]} in
            container) printf '%s\n' "$n" > "$dir/$role/target.tmp" && mv -f "$dir/$role/target.tmp" "$dir/$role/target" ;;
            vm) vm_ssh "${port[$role]}" "echo $n | sudo tee /out/target.tmp > /dev/null && sudo mv -f /out/target.tmp /out/target" ;;
        esac && fed[$role]=$n
    done
}

machine_running() {
    case ${kind[$1]} in
        container) [ "$(podman inspect -f '{{.State.Running}}' "${name_of[$1]}" 2> /dev/null)" = true ] ;;
        vm) kill -0 "$(cat "${pidfile[$1]}" 2> /dev/null)" 2> /dev/null ;;
        *) return 1 ;;
    esac
}

# gone <pid> <seconds>
gone() {
    local i
    for ((i = 0; i < $2 * 5; i++)); do
        kill -0 "$1" 2> /dev/null || return 0
        sleep 0.2
    done
    return 1
}

# stop_machine <role>: a VM gets a last copy, then a poweroff (60 s), SIGTERM, SIGKILL;
# its disk goes. A container goes with podman rm.
stop_machine() {
    local role=$1 pid
    case ${kind[$role]:-} in
        container)
            podman rm -f -t 5 "${name_of[$role]}" > /dev/null 2>&1 ;;
        vm)
            pid=$(cat "${pidfile[$role]}" 2> /dev/null)
            if [ -n "$pid" ] && kill -0 "$pid" 2> /dev/null; then
                copy_vm "$role"
                vm_ssh "${port[$role]}" sudo systemctl poweroff > /dev/null 2>&1
                gone "$pid" 60 || { kill -TERM "$pid" 2> /dev/null; gone "$pid" 10; } ||
                    { kill -KILL "$pid" 2> /dev/null; gone "$pid" 10; } || log "$role: QEMU (PID $pid) still runs"
            fi
            [ -z "${disk[$role]:-}" ] || rm -f "${disk[$role]}" ;;
        *) return 0 ;;
    esac
    date -Is > "$dir/$role/stopped"
}

on_exit() {
    local code=$? line role
    [ -z "$load_pid" ] || kill "$load_pid" 2> /dev/null
    rm -f "$lock"
    [ "$finished" -eq 1 ] && return
    log "FAIL: soak.sh stopped before the end (exit status $code); stopping the machines"
    echo "soak.sh stopped at $(date -Is), exit status $code" >> "$dir/aborted"
    for line in "${ROLES[@]}"; do
        role=${line%% *}
        [ -n "${ended[$role]:-}" ] || stop_machine "$role"
    done
    log "the machines are stopped"
}
trap on_exit EXIT
trap 'log "FAIL: soak.sh got SIGTERM"; exit 143' TERM
trap 'log "FAIL: soak.sh got SIGINT"; exit 130' INT
trap 'log "FAIL: soak.sh got SIGHUP"; exit 129' HUP

host_load &
load_pid=$!
log "start: $seconds s, output $dir, roles: $(for line in "${ROLES[@]}"; do printf '%s ' "${line%% *}"; done)"
for line in "${ROLES[@]}"; do
    read -r role compositor backend what role_seconds period <<< "$line"
    log "$role: starting ($compositor, $backend, $what, $role_seconds s)"
    mkdir -p "$dir/$role"
    WAYLAND_TEST_KEEP=1 WAYLAND_TEST_OUT=$dir/$role WAYLAND_TEST_MACHINE_FILE=$dir/$role.machine \
        WAYLAND_TEST_SOAK_ROLE=${what%-only} WAYLAND_TEST_SOAK_SECONDS=$role_seconds WAYLAND_TEST_SOAK_PERIOD=$period \
        WAYLAND_TEST_VM_MEMORY=${SOAK_VM_MEMORY:-3072} WAYLAND_TEST_VM_CPUS=${SOAK_VM_CPUS:-2} \
        WAYLAND_TEST_SOAK_LABEL_MODE=$label_mode \
        "$RUN" "$compositor" "$backend" soak < /dev/null > "$dir/start-$role.log" 2>&1 &
    wait $! || code=$?
    code=${code:-0}
    if [ -s "$dir/$role.machine" ]; then
        read -r "kind[$role]" a b c < "$dir/$role.machine"
        case ${kind[$role]} in
            container) name_of[$role]=$a ;;
            vm) port[$role]=$a pidfile[$role]=$b disk[$role]=$c ;;
        esac
    fi
    if [ "$code" -ne 0 ] || ! machine_running "$role"; then
        log "FAIL: $role: the machine did not start the soak (run.sh exit status $code); see $dir/start-$role.log"
        sed 's/^/  /' "$dir/start-$role.log" | tail -n 30
        exit 1
    fi
    registered[$role]=$(date +%s)
    [ "${kind[$role]}" != vm ] || copy_vm "$role"
    log "$role: started: $(cat "$dir/$role.machine")"
    feed_controls
    unset code
done

last_line() {
    grep -v '^#' "$1" 2> /dev/null | tail -n 1 || true
}

bad_runs() {
    awk -F '\t' '$2 == "wayland-air-raid-map.service" && ($4 != "success" || $5 != 0)' \
        "$dir/$1/runs.tsv" 2> /dev/null || true
}

sampler_ended() {
    grep -q 'sampler end' "$dir/$1/sampler.log" 2> /dev/null
}

checkpoint() {
    local line role elapsed=$(($(date +%s) - start)) text sample runs sets
    text=$(printf "%dh%02dm elapsed" $((elapsed / 3600)) $((elapsed / 60 % 60)))
    for line in "${ROLES[@]}"; do
        role=${line%% *}
        sample=$(last_line "$dir/$role/samples.tsv")
        text+="; $role: PSS $(cut -f4 <<< "$sample") KB, CPU $(cut -f8 <<< "$sample") s"
        if [ -f "$dir/$role/runs.tsv" ]; then
            runs=$(grep -c $'\twayland-air-raid-map.service\t' "$dir/$role/runs.tsv" || true)
            text+=", runs ${runs:-0} (not success $(bad_runs "$role" | wc -l))"
        elif [ -f "$dir/$role/sets.tsv" ]; then
            sets=$(grep -vc '^#' "$dir/$role/sets.tsv" || true)
            text+=", sets ${sets:-0}"
        fi
        [ -z "${ended[$role]:-}" ] || text+=" (ended)"
    done
    log "$text"
}

next=$((start + CHECKPOINT))
status=0
longest=0
for line in "${ROLES[@]}"; do
    read -r _ _ _ _ role_seconds _ <<< "$line"
    [ "$role_seconds" -le "$longest" ] || longest=$role_seconds
done
while [ ${#ended[@]} -lt ${#ROLES[@]} ]; do
    # In the background, so that a signal stops the wait at once.
    sleep "$POLL" &
    wait $!
    now=$(date +%s)
    for line in "${ROLES[@]}"; do
        role=${line%% *}
        [ -z "${ended[$role]:-}" ] || continue
        if [ "${kind[$role]}" = vm ] && [ $((now - ${copied[$role]:-0})) -ge "$COPY" ]; then
            copy_vm "$role"
        fi
        if sampler_ended "$role"; then
            stop_machine "$role"
            ended[$role]=1
            log "$role: the sampler ended; the machine is stopped"
            continue
        fi
        if ! machine_running "$role"; then
            log "FAIL: $role: the machine stopped before the end of its sampler"
            failed_role[$role]=1
            ended[$role]=1
            status=1
            stop_machine "$role"
            continue
        fi
        # The age of the last sample; until the first sample, the time since the start.
        limit=$MAX_SAMPLE_AGE
        [ "${kind[$role]}" != vm ] || limit=$((limit + COPY))
        epoch=$(last_line "$dir/$role/samples.tsv" | cut -f1)
        [[ $epoch =~ ^[0-9]+$ ]] || epoch=${registered[$role]}
        if [ $((now - epoch)) -gt "$limit" ] && [ -z "${failed_role[$role]:-}" ]; then
            log "FAIL: $role: the sampler stopped (the last sample is $((now - epoch)) s old, more than $limit s)"
            failed_role[$role]=1
            status=1
        fi
        count=$(bad_runs "$role" | wc -l)
        if [ "$count" -gt "${reported[$role]:-0}" ]; then
            bad_runs "$role" | tail -n +$((${reported[$role]:-0} + 1)) |
                while IFS=$'\t' read -r at _ _ result code _; do
                    log "NOTE: $role: updater run at $(date -u -d "@$at" +%T) UTC: result $result, status $code"
                done
            reported[$role]=$count
        fi
    done
    feed_controls
    if [ "$now" -ge "$next" ]; then
        checkpoint
        next=$((next + CHECKPOINT))
    fi
    if [ "$now" -gt $((start + longest + 3600)) ]; then
        log "FAIL: the samplers did not end 1 hour after the end"
        exit 1
    fi
done
checkpoint
finished=1
# The result of the watcher for soak-report.sh, before "done": "fail" after a FAIL line
# above (a machine that stopped early, a sampler with no new sample).
if [ "$status" -eq 0 ]; then echo ok; else echo fail; fi > "$dir/watcher-status"
date -Is > "$dir/done"
log "done; evaluate with: tests/leak/soak-report.sh $dir"
exit $status
