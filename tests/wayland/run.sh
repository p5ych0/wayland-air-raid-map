#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Runs the integration scenarios of tests/wayland/scenarios in a disposable test
# machine, with systemd as PID 1, a systemd user manager for the test user, and a
# compositor (spec 7.3). The real install.sh, units, timer and journal run. Nothing is
# installed on the host. Adapted from gnome-air-raid-map 0.1.1 tests/gnome/run-systemd.sh.
# The test machine (docs/decisions/2026-12-12-test-environment.md):
#   sway, niri  a Podman container (Containerfile.arch). Sway runs headless; niri runs
#               nested in a headless Sway.
#   hyprland    a QEMU/KVM VM with virtio-gpu and virgl (vm.sh). The VM image is in
#               tests/wayland/.cache/vm (git-ignored); vm.sh makes it on the first run.
# Usage: tests/wayland/run.sh <compositor> <backend> [scenario ...]
#   compositor/backend: sway/awww, niri/awww, hyprland/awww, hyprland/hyprpaper
#   hyprland/hyprpaper needs a hyprpaper with the in-place fix (hyprpaper-git on Arch):
#   install.sh refuses hyprpaper 0.8.5 without --allow-hyprpaper-fade (backends/index.js).
#   scenarios (default, in this order): install layouts flicker banner no-compositor
#   session-end uninstall uninstall-color
#   (the scenario soak is not in the default list: tests/leak/soak.sh starts it)
#   The scenarios share one container and run in the given order. A scenario that
#   needs the program installs it first if it is not installed.
# Output: TAP on stdout (numbered "ok"/"not ok" lines, "#" lines, and the plan line at
# the end). Exit 0 if no check failed ("not ok ... # TODO" lines do not count).
# Files go to tests/wayland/out/<compositor>-<backend>/ (run.sh empties it first).
# Variables:
#   FLICKER_RUNS        updates of the flicker scenario (default 100)
#   WAYLAND_TEST_AUTHFILE  a podman auth file for the base image pull (for example a
#                       file with "{}" when the default credentials are stale)
#   WAYLAND_TEST_KEEP=1 keeps the container or the VM after the run (its name or ssh
#                       port is printed)
#   WAYLAND_TEST_OUT    the output folder (default tests/wayland/out/<compositor>-<backend>)
#   WAYLAND_TEST_MACHINE_FILE  a file for the machine: "container <name>", or
#                       "vm <ssh port> <QEMU pid file> <disk>" (tests/leak/soak.sh)
#   WAYLAND_TEST_*      go into the test machine: WAYLAND_TEST_LAYOUTS (scenarios/layouts.sh),
#                       WAYLAND_TEST_NO_INSTALL=1 (session-lib.sh, ensure_installed),
#                       WAYLAND_TEST_HYPRLAND_LUA (session-hyprland.sh),
#                       WAYLAND_TEST_HYPRPAPER=git (session-hyprland.sh: hyprpaper from git
#                       with the in-place fix, in place of the hyprpaper 0.8.5 package),
#                       WAYLAND_TEST_INSTALL_ARGS (session-lib.sh: more install.sh arguments,
#                       for example --allow-hyprpaper-fade),
#                       WAYLAND_TEST_FLICKER_INFO=1 (scenarios/flicker.sh: the counts only,
#                       and a check for black samples; for hyprpaper 0.8.5 in fade mode),
#                       WAYLAND_TEST_FLICKER_RULE=one-black (scenarios/flicker.sh: an update
#                       can have one (0,0,0) sample; for hyprpaper from git),
#                       WAYLAND_TEST_EXPECT_REFUSAL=1 (scenarios/install.sh: install.sh must
#                       refuse hyprpaper 0.8.5)
#   vm.sh has the variables of the VM.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
ALL=(install layouts flicker banner no-compositor session-end uninstall uninstall-color)

usage() {
    echo "usage: $0 <compositor> <backend> [scenario ...]" >&2
    echo "  pairs: sway awww, niri awww, hyprland awww, hyprland hyprpaper" >&2
    echo "  scenarios: ${ALL[*]}" >&2
    exit 2
}
[ $# -ge 2 ] || usage
compositor=$1 backend=$2
shift 2
case $compositor/$backend in
    sway/awww | niri/awww) machine=container image=arch ;;
    hyprland/awww | hyprland/hyprpaper) machine=vm ;;
    *) usage ;;
esac
scenarios=("$@")
[ ${#scenarios[@]} -gt 0 ] || scenarios=("${ALL[@]}")
for scenario in "${scenarios[@]}"; do
    [ -f "$here/scenarios/$scenario.sh" ] || { echo "no scenario: $here/scenarios/$scenario.sh" >&2; exit 2; }
done

# WAYLAND_TEST_OUT: another output folder (tests/leak/soak.sh gives one for each role).
out=${WAYLAND_TEST_OUT:-$here/out/$compositor-$backend}
rm -rf "$out"
mkdir -p "$out"

# Numbers the "ok" and "not ok" lines, and adds the plan line. A "not ok" line without
# "# TODO" is a failure.
tap() {
    awk '
        /^not ok( |$)/ { n++; line = "not ok " n substr($0, 7); if ($0 !~ /# TODO/) failed++; print line; fflush(); next }
        /^ok( |$)/ { n++; print "ok " n substr($0, 3); fflush(); next }
        { print; fflush() }
        END {
            print "1.." n
            if (failed) printf "# %d of %d checks failed\n", failed, n
            exit (failed > 0 || n == 0)
        }'
}

if [ "$machine" = vm ]; then
    # shellcheck source=vm.sh
    . "$here/vm.sh"
    started=$(date +%s)
    code=0
    vm_run "$compositor" "$backend" "${scenarios[@]}" | tap || code=1
    echo "# run time: $(($(date +%s) - started)) s; files: $out"
    exit $code
fi

# The layer cache makes this fast when the Containerfile did not change. The
# Containerfile comes on stdin, so the build has no context directory.
tag="localhost/wayland-air-raid-map-test:$image"
build=(podman build -t "$tag")
[ -z "${WAYLAND_TEST_AUTHFILE:-}" ] || build+=(--authfile "$WAYLAND_TEST_AUTHFILE")
if ! "${build[@]}" - < "$here/Containerfile.$image" > "$out/build.log" 2>&1; then
    tail -n 30 "$out/build.log" >&2
    exit 1
fi

# --systemd=always: systemd is PID 1, and Podman gives it the mounts and the cgroup
# it needs. --privileged: without it, dbus-broker (the system bus) and the linger of
# the test user fail in a rootless container, so the user manager does not start.
# Rootless --privileged has only the rights of the host user. It also turns off the
# SELinux separation, so the mounts need no :Z relabel.
# --shm-size: grim and awww-daemon share their pictures with Sway through /dev/shm. A
# 3840x2160 output needs 33 MB for each buffer; the Podman default of 64 MB makes grim
# fail with SIGBUS (bus error).
container="wayland-air-raid-map-$compositor-$backend-$$"
remove() {
    if [ "${WAYLAND_TEST_KEEP:-}" = 1 ]; then
        echo "# container kept: $container" >&2
        return
    fi
    podman rm -f -t 5 "$container" > /dev/null 2>&1 || true
}
podman run -d --rm --name "$container" --systemd=always --privileged --shm-size=1g \
    -e "FLICKER_RUNS=${FLICKER_RUNS:-100}" --env 'WAYLAND_TEST_*' \
    -v "$repo:/repo:ro" -v "$out:/out" \
    "$tag" /sbin/init > /dev/null
trap remove EXIT
# WAYLAND_TEST_MACHINE_FILE: the file gets "container <name>" (tests/leak/soak.sh).
[ -z "${WAYLAND_TEST_MACHINE_FILE:-}" ] || echo "container $container" > "$WAYLAND_TEST_MACHINE_FILE"

# No podman exec before systemd has moved itself into init.scope: an exec process
# joins the cgroup of PID 1, and while a process is in the root cgroup of the
# container, PID 1 cannot give the cpu and memory controllers to the user manager
# (the cgroup v2 rule "no internal processes"). So wait on the host side.
pid=$(podman inspect -f '{{.State.Pid}}' "$container")
for ((i = 0; i < 300; i++)); do
    [[ $(cat "/proc/$pid/cgroup" 2> /dev/null) == */init.scope ]] && break
    sleep 0.1
done
[[ $(cat "/proc/$pid/cgroup" 2> /dev/null) == */init.scope ]] || {
    echo "systemd in the container did not move into init.scope" >&2
    exit 1
}
# Boot ends with "running" or "degraded" (some kernel file systems cannot mount in a
# rootless container). Right after the start, systemctl cannot connect yet.
state=
for ((i = 0; i < 60; i++)); do
    state=$(podman exec "$container" systemctl is-system-running --wait 2> /dev/null || true)
    case $state in running | degraded) break ;; esac
    sleep 1
done
podman exec "$container" systemctl --failed --plain --no-legend > "$out/failed-system-units.txt" 2>&1 || true

started=$(date +%s)
echo "# container $container: system $state; scenarios: ${scenarios[*]}"
code=0
podman exec "$container" "/repo/tests/wayland/session-$compositor.sh" "$backend" "${scenarios[@]}" | tap || code=1
echo "# run time: $(($(date +%s) - started)) s; files: $out"
exit $code
