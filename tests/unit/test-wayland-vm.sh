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

# source_vm <out> <repo>: loads vm.sh with the variables of run.sh, in the caller's shell.
source_vm() {
    # shellcheck disable=SC2034 # vm.sh uses here, repo and out.
    here=$root/tests/wayland repo=$2 out=$1
    # shellcheck source-path=SCRIPTDIR/../wayland source=vm.sh
    . "$root/tests/wayland/vm.sh"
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
        source_vm "$dir" "$root"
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

# run_case <name> <keep> <boot|session>: vm_run with fakes for the steps around QEMU. boot:
# vm_boot starts the fake QEMU (a detached sleep) and then fails (no ssh). session: the
# boot works, and the session script fails. Writes the exit status of run.sh's pipeline
# side to $tmp/<name>/code.
run_case() {
    local dir=$tmp/$1 keep=$2 fail_at=$3
    mkdir -p "$dir/cache" "$dir/repo" "$dir/bin"
    # A fake qemu-img: creates its last argument (the overlay file).
    # shellcheck disable=SC2016
    printf '#!/bin/sh\nfor last; do :; done\n: > "$last"\n' > "$dir/bin/qemu-img"
    chmod +x "$dir/bin/qemu-img"
    (
        set -euo pipefail
        PATH=$dir/bin:$PATH
        source_vm "$dir" "$dir/repo"
        VM_CACHE=$dir/cache
        [ "$keep" = 0 ] || export WAYLAND_TEST_KEEP=1
        # The fakes: vm_run calls them.
        # shellcheck disable=SC2329
        {
            vm_kvm_ok() { :; }
            vm_base() { :; }
            vm_seed() { :; }
            vm_provisioned() { :; }
            vm_boot() {
                VM_PORT=2222
                VM_PIDFILE=$dir/vm.pid
                (sleep 60 > /dev/null 2>&1 & echo $! > "$VM_PIDFILE")
                [ "$fail_at" != boot ]
            }
            vm_ssh() {
                echo "$*" >> "$dir/ssh.log"
                case $* in
                    'sudo systemctl poweroff') kill "$(cat "$VM_PIDFILE")"; return 255 ;;
                    uname*) echo 6.0-test ;;
                    'sudo rm -rf /repo'*) cat > /dev/null ;;
                    'sudo env '*) return 1 ;;
                    'sudo tar -C /out -cf - .') tar -cf - -T /dev/null ;;
                esac
            }
        }
        vm_run hyprland awww install > /dev/null
    ) 2> "$dir/err"
    # shellcheck disable=SC2031
    echo $? > "$dir/code"
}

# vm_boot fails after QEMU started (for example no ssh after 180 s). No line names the
# VM, so WAYLAND_TEST_KEEP=1 must not keep it: the cleanup stops QEMU and deletes the disk.
run_case keep-boot-fails 1 boot
d=$tmp/keep-boot-fails
check 'vm_run, KEEP=1, boot fails: the run fails' 1 "$(cat "$d/code")"
check 'vm_run, KEEP=1, boot fails: QEMU is stopped' 'sudo systemctl poweroff' "$(grep poweroff "$d/ssh.log")"
check 'vm_run, KEEP=1, boot fails: the run disk is deleted' '' "$(ls "$d/cache")"
check 'vm_run, KEEP=1, boot fails: the pid file is deleted' 'no' "$([ -e "$d/vm.pid" ] && echo yes || echo no)"
check 'vm_run, KEEP=1, boot fails: the message says that the VM is not kept' \
    '# vm: the VM did not start: it is not kept (WAYLAND_TEST_KEEP=1)' "$(grep 'not kept' "$d/err")"

run_case boot-fails 0 boot
d=$tmp/boot-fails
check 'vm_run, boot fails: the run disk is deleted' '' "$(ls "$d/cache")"

# After the boot, the VM has a record (its ssh port line): KEEP=1 keeps it, also when the
# session fails, so that the failure can be examined.
run_case keep-session-fails 1 session
d=$tmp/keep-session-fails
check 'vm_run, KEEP=1, session fails: the run fails' 1 "$(cat "$d/code")"
check 'vm_run, KEEP=1, session fails: no poweroff' '' "$(grep poweroff "$d/ssh.log")"
check 'vm_run, KEEP=1, session fails: the run disk stays' "run-$$.qcow2" "$(ls "$d/cache")"
check 'vm_run, KEEP=1, session fails: QEMU still runs' 'yes' \
    "$(kill -0 "$(cat "$d/vm.pid")" 2> /dev/null && echo yes || echo no)"
check 'vm_run, KEEP=1, session fails: the VM kept line' 1 "$(grep -c 'VM kept' "$d/err")"
kill "$(cat "$d/vm.pid")" 2> /dev/null

echo "1..$n"
exit $fail
