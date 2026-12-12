#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Tests for tests/wayland/vm.sh, the VM mode of tests/wayland/run.sh. run.sh runs with
# set -euo pipefail, and vm_cleanup runs in the EXIT trap of vm_run. No VM starts: a
# sleep process is the fake QEMU, and vm_ssh is a fake.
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

# cleanup_case <name> <status of the poweroff ssh>: a VM run ends. The fake QEMU stops
# at the poweroff. Writes the exit status of the run to $tmp/<name>/code.
cleanup_case() {
    local ssh_status=$2 dir=$tmp/$1
    mkdir -p "$dir/cache"
    # The fake QEMU is not a child of this shell (QEMU runs with -daemonize), so no
    # zombie stays after the kill.
    (sleep 60 > /dev/null 2>&1 & echo $! > "$dir/vm.pid")
    (
        set -euo pipefail
        here=$root/tests/wayland repo=$root out=$dir
        # shellcheck source-path=SCRIPTDIR/../wayland source=vm.sh
        . "$root/tests/wayland/vm.sh"
        VM_CACHE=$dir/cache
        VM_PORT=2222
        VM_PIDFILE=$dir/vm.pid
        # vm_cleanup calls the fake through vm_stop.
        # shellcheck disable=SC2329
        vm_ssh() {
            echo "$*" >> "$dir/ssh.log"
            if [ "$*" = 'sudo systemctl poweroff' ]; then
                kill "$(cat "$VM_PIDFILE")"
                return "$ssh_status"
            fi
        }
        : > "$VM_CACHE/run-$$.qcow2"
        trap vm_cleanup EXIT
        exit 0
    ) 2> "$dir/err"
    # The local dir of vm.sh (vm_seed) is in the subshell only.
    # shellcheck disable=SC2031
    echo $? > "$dir/code"
}

# The VM closes the ssh connection at the poweroff, so ssh often exits 255. The cleanup
# must still delete the run disk, and the run must keep its own status.
cleanup_case ssh-fails 255
d=$tmp/ssh-fails
check 'vm_cleanup: a failed poweroff ssh does not change the status of the run' 0 "$(cat "$d/code")"
check 'vm_cleanup: the poweroff is asked for' 'sudo systemctl poweroff' "$(cat "$d/ssh.log")"
check 'vm_cleanup: the run disk is deleted after a failed poweroff ssh' '' "$(ls "$d/cache")"
check 'vm_cleanup: the pid file is deleted' 'no' "$([ -e "$d/vm.pid" ] && echo yes || echo no)"
check 'vm_cleanup: no message' '' "$(cat "$d/err")"

cleanup_case ssh-ok 0
d=$tmp/ssh-ok
check 'vm_cleanup: status after a good poweroff ssh' 0 "$(cat "$d/code")"
check 'vm_cleanup: the run disk is deleted after a good poweroff ssh' '' "$(ls "$d/cache")"

echo "1..$n"
exit $fail
