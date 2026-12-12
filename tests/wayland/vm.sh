# SPDX-License-Identifier: MIT
# shellcheck shell=bash disable=SC2154 # here, repo and out come from run.sh.
# The VM mode of tests/wayland/run.sh (Hyprland). Sourced by run.sh; uses its variables
# here, repo and out.
# Hyprland 0.57 does not run nested and does not run on vkms. It runs in a QEMU/KVM VM
# with virtio-gpu and virgl (-device virtio-gpu-gl-pci -display egl-headless): the host
# GPU draws through the GL of the host. hyprpaper draws pixels only with virgl
# (docs/decisions/2026-12-12-test-environment.md).
# The files are in tests/wayland/.cache/vm (git-ignored):
#   base.qcow2         the Arch Linux cloud image (VM_IMAGE_URL, checked with VM_IMAGE_SHA256)
#   key, key.pub       the ssh key of the test user
#   seed.iso           the cloud-init data: the user "tester" (uid 2000, sudo, the key)
#   provisioned.qcow2  an overlay on base.qcow2 with the packages (vm-provision.sh).
#                      provisioned.stamp has the hash of its inputs; a change makes it again.
#   run-<pid>.qcow2    an overlay on provisioned.qcow2 for one run; deleted after the run
# Variables:
#   WAYLAND_TEST_VM_MEMORY  MiB of memory (default 4096)
#   WAYLAND_TEST_VM_CPUS    CPUs (default 4)
#   WAYLAND_TEST_VM_NAME    the QEMU name of the VM (default wayland-air-raid-map-test), so
#                           that a test run and a soak VM are easy to tell apart
#   WAYLAND_TEST_KEEP=1     keeps the VM after the run (its ssh port is printed). A VM that
#                           did not start (no ssh port line) is not kept.
# Host needs: qemu-system-x86_64 with virtio-gpu-gl and egl-headless, qemu-img, /dev/kvm,
# ssh, ssh-keygen, curl, sha256sum, and cloud-localds or genisoimage (or mkisofs).

VM_CACHE=$here/.cache/vm
VM_IMAGE_VERSION=20261201.633489
VM_IMAGE_URL=https://geo.mirror.pkgbuild.com/images/v$VM_IMAGE_VERSION/Arch-Linux-x86_64-cloudimg-$VM_IMAGE_VERSION.qcow2
# From Arch-Linux-x86_64-cloudimg-20261201.633489.qcow2.SHA256 of the same folder.
VM_IMAGE_SHA256=5f4797b16fa8a3eb8a0fcb1bb14ba779e5f229122a23c605715ad43a4d57f361
VM_MEMORY=${WAYLAND_TEST_VM_MEMORY:-4096}
VM_CPUS=${WAYLAND_TEST_VM_CPUS:-4}
VM_NAME=${WAYLAND_TEST_VM_NAME:-wayland-air-raid-map-test}
VM_PORT=
VM_PIDFILE=
# 1 after vm_run printed the ssh port line of the VM: from then on, WAYLAND_TEST_KEEP=1
# can keep the VM. Before, nothing names the VM, so the cleanup stops it in all cases.
VM_RECORDED=0

vm_log() {
    echo "# vm: $*" >&2
}

vm_ssh() {
    ssh -i "$VM_CACHE/key" -p "$VM_PORT" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
        -o LogLevel=ERROR -o BatchMode=yes -o ConnectTimeout=5 -o ServerAliveInterval=15 \
        tester@127.0.0.1 "$@"
}

# The base image: download once, check the published checksum.
vm_base() {
    local file=$VM_CACHE/base.qcow2
    [ -f "$file" ] && return 0
    vm_log "downloading $VM_IMAGE_URL"
    curl -fL --retry 3 -o "$file.part" "$VM_IMAGE_URL" || return 1
    if ! echo "$VM_IMAGE_SHA256  $file.part" | sha256sum -c --quiet -; then
        vm_log "the checksum of the base image is wrong"
        rm -f "$file.part"
        return 1
    fi
    mv "$file.part" "$file"
}

vm_user_data() {
    cat <<EOF
#cloud-config
users:
  - name: tester
    uid: 2000
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    ssh_authorized_keys:
      - $(cat "$VM_CACHE/key.pub")
ssh_pwauth: false
runcmd:
  - [ systemctl, enable, --now, sshd ]
EOF
}

vm_seed() {
    local dir=$VM_CACHE/seed
    [ -f "$VM_CACHE/key" ] || ssh-keygen -q -t ed25519 -N '' -C wayland-air-raid-map-test -f "$VM_CACHE/key" || return 1
    mkdir -p "$dir"
    vm_user_data > "$dir/user-data"
    printf 'instance-id: wayland-air-raid-map-test\nlocal-hostname: wayland-test\n' > "$dir/meta-data"
    rm -f "$VM_CACHE/seed.iso"
    if command -v cloud-localds > /dev/null; then
        cloud-localds "$VM_CACHE/seed.iso" "$dir/user-data" "$dir/meta-data"
    else
        local iso
        iso=$(command -v genisoimage || command -v mkisofs) || { vm_log "no cloud-localds, genisoimage or mkisofs"; return 1; }
        "$iso" -quiet -output "$VM_CACHE/seed.iso" -volid cidata -joliet -rock "$dir/user-data" "$dir/meta-data"
    fi
}

# A free TCP port on the host for the ssh forward.
vm_free_port() {
    local port
    for ((port = 2300 + $$ % 500; port < 2900; port++)); do
        (exec 3<> "/dev/tcp/127.0.0.1/$port") 2> /dev/null || { echo "$port"; return 0; }
    done
    return 1
}

# vm_boot <disk> <log prefix> [<seed.iso>]: starts the VM in the background, waits for ssh.
vm_boot() {
    local disk=$1 prefix=$2 seed=${3:-} i
    local -a args
    VM_PORT=$(vm_free_port) || return 1
    VM_PIDFILE=$prefix.pid
    rm -f "$VM_PIDFILE"
    args=(-name "$VM_NAME" -enable-kvm -cpu host -m "$VM_MEMORY" -smp "$VM_CPUS"
        -drive "file=$disk,if=virtio,format=qcow2"
        -vga none -device virtio-gpu-gl-pci -display egl-headless
        -nic "user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:$VM_PORT-:22"
        -serial "file:$prefix-serial.log" -pidfile "$VM_PIDFILE" -daemonize)
    [ -z "$seed" ] || args+=(-drive "file=$seed,if=virtio,format=raw,readonly=on")
    qemu-system-x86_64 "${args[@]}" > "$prefix-qemu.log" 2>&1 || { cat "$prefix-qemu.log" >&2; return 1; }
    for ((i = 0; i < 90; i++)); do
        vm_ssh true 2> /dev/null && return 0
        sleep 2
    done
    vm_log "no ssh after 180 s; see $prefix-serial.log"
    return 1
}

# vm_stop: powers the VM off (60 s), then sends SIGTERM to QEMU (10 s), then SIGKILL.
# Returns 1 if QEMU still runs after that. QEMU runs with -daemonize, so it is not a
# child of this shell: vm_stop polls the pid of the pid file.
vm_stop() {
    local pid
    [ -n "$VM_PIDFILE" ] && [ -f "$VM_PIDFILE" ] || return 0
    pid=$(cat "$VM_PIDFILE")
    # The VM can close the connection before ssh gets the status, so ssh fails (255).
    # run.sh has set -e: without "|| true", a failed ssh ends the EXIT trap here, the
    # run disk stays, and the run fails after all checks passed.
    if [ -n "$VM_PORT" ]; then
        vm_ssh sudo systemctl poweroff > /dev/null 2>&1 || true
    fi
    vm_gone "$pid" 60 || { kill -TERM "$pid" 2> /dev/null; vm_gone "$pid" 10; } ||
        { kill -KILL "$pid" 2> /dev/null; vm_gone "$pid" 10; } || {
        vm_log "QEMU (pid $pid) still runs after SIGKILL"
        return 1
    }
    rm -f "$VM_PIDFILE"
}

# vm_gone <pid> <seconds>: waits until the process is gone. Returns 1 at the deadline.
vm_gone() {
    local i
    for ((i = 0; i < $2 * 5; i++)); do
        kill -0 "$1" 2> /dev/null || return 0
        sleep 0.2
    done
    return 1
}

# The disk with the packages. Made again when vm-provision.sh, the user data or the
# base image change.
vm_provisioned() {
    local stamp
    stamp=$( { cat "$here/vm-provision.sh"; vm_user_data; echo "$VM_IMAGE_SHA256"; } | sha256sum | cut -d' ' -f1)
    if [ -f "$VM_CACHE/provisioned.qcow2" ] && [ "$(cat "$VM_CACHE/provisioned.stamp" 2> /dev/null)" = "$stamp" ]; then
        return 0
    fi
    vm_log "provisioning the VM image (log: $out/vm-provision.log)"
    rm -f "$VM_CACHE/provisioned.qcow2" "$VM_CACHE/provisioned.stamp" "$VM_CACHE/provisioning.qcow2"
    (cd "$VM_CACHE" && qemu-img create -q -f qcow2 -b base.qcow2 -F qcow2 provisioning.qcow2 16G) || return 1
    vm_seed || return 1
    if ! vm_boot "$VM_CACHE/provisioning.qcow2" "$VM_CACHE/provision" "$VM_CACHE/seed.iso"; then
        vm_stop
        return 1
    fi
    # cloud-init can still run (the user exists before sshd starts): wait for its end.
    vm_ssh 'cloud-init status --wait > /dev/null 2>&1; true'
    if ! vm_ssh 'sudo bash -s' < "$here/vm-provision.sh" > "$out/vm-provision.log" 2>&1; then
        vm_log "vm-provision.sh failed; see $out/vm-provision.log"
        tail -n 20 "$out/vm-provision.log" >&2
        vm_stop
        return 1
    fi
    vm_stop
    mv "$VM_CACHE/provisioning.qcow2" "$VM_CACHE/provisioned.qcow2"
    echo "$stamp" > "$VM_CACHE/provisioned.stamp"
}

# vm_run <compositor> <backend> <scenario ...>: boots a VM from a new overlay, copies the
# repository to /repo, runs session-<compositor>.sh as root, copies /out back to $out.
# Prints the TAP lines of the session.
vm_run() {
    local compositor=$1 backend=$2 disk status=0 name
    local -a env=()
    shift 2
    mkdir -p "$VM_CACHE"
    vm_kvm_ok || { vm_log "/dev/kvm is not writable: add the user to the group kvm"; return 1; }
    # vm_run runs in a pipeline (a subshell): the trap ends only this subshell. It is set
    # before the provisioning, so it also stops the QEMU of the provisioning (vm_stop
    # uses the pid file of the last vm_boot).
    trap 'vm_cleanup' EXIT
    trap 'exit 130' INT TERM
    vm_base && vm_seed && vm_provisioned || return 1
    disk=$VM_CACHE/run-$$.qcow2
    (cd "$VM_CACHE" && qemu-img create -q -f qcow2 -b provisioned.qcow2 -F qcow2 "run-$$.qcow2") || return 1
    vm_boot "$disk" "$out/vm" || return 1
    # WAYLAND_TEST_MACHINE_FILE (run.sh): tests/leak/soak.sh finds the VM there.
    [ -z "${WAYLAND_TEST_MACHINE_FILE:-}" ] || echo "vm $VM_PORT $VM_PIDFILE $disk" > "$WAYLAND_TEST_MACHINE_FILE"
    echo "# vm: ssh port $VM_PORT, $(vm_ssh uname -r), memory $VM_MEMORY MiB, $VM_CPUS CPUs"
    VM_RECORDED=1
    tar -C "$repo" --exclude=./.git --exclude=./tests/wayland/out --exclude=./tests/wayland/.cache \
        --exclude=./tests/leak/.cache --exclude=./tests/leak/out --exclude=./.superpowers --exclude=./.worktrees -cf - . |
        vm_ssh 'sudo rm -rf /repo /out && sudo mkdir -p /repo /out && sudo tar -C /repo -xf - && sudo chown -R root:root /repo' ||
        return 1
    env+=("FLICKER_RUNS=${FLICKER_RUNS:-100}")
    for name in $(compgen -e | grep '^WAYLAND_TEST_' || true); do
        env+=("$name=${!name}")
    done
    vm_ssh "sudo env $(printf '%q ' "${env[@]}") /repo/tests/wayland/session-$compositor.sh $(printf '%q ' "$backend" "$@")" ||
        status=$?
    vm_ssh 'sudo tar -C /out -cf - .' | tar -C "$out" -xf - || vm_log "cannot copy /out from the VM"
    return $status
}

vm_kvm_ok() {
    [ -c /dev/kvm ] && [ -w /dev/kvm ]
}

# The EXIT trap of vm_run. WAYLAND_TEST_KEEP=1 keeps only a VM that has its ssh port line:
# a VM whose boot failed after QEMU started would stay with no record.
vm_cleanup() {
    if [ "${WAYLAND_TEST_KEEP:-}" = 1 ]; then
        if [ "$VM_RECORDED" = 1 ]; then
            vm_log "VM kept: ssh -i $VM_CACHE/key -p $VM_PORT tester@127.0.0.1 (pid file $VM_PIDFILE)"
            return
        fi
        vm_log "the VM did not start: it is not kept (WAYLAND_TEST_KEEP=1)"
    fi
    vm_stop
    rm -f "$VM_CACHE/run-$$.qcow2"
}
