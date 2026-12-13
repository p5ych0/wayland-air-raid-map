# SPDX-License-Identifier: MIT
# shellcheck shell=bash
# Scenario: one machine of the 24-hour soak (spec 7.4, checks 4 and 5; plan Task 13).
# Sourced by session-lib.sh. tests/leak/soak.sh starts one machine for each role with
# tests/wayland/run.sh <compositor> <backend> soak, and WAYLAND_TEST_KEEP=1: the
# scenario returns when the sampler runs, and the machine stays.
# Roles (WAYLAND_TEST_SOAK_ROLE):
# - updater: the real install.sh, as the test user. The real timer then runs the updater
#   every 30 s against NEPTUN: the scenario removes the fixture override
#   AIR_RAID_MAP_API_BASE from the user manager before the install. The label mode is
#   the default of the backend, or WAYLAND_TEST_SOAK_LABEL_MODE (updated or unchanged):
#   the scenario sets AIR_RAID_MAP_LABEL_MODE in the user manager before the install.
#   soak-info.txt records the mode. The backend can be awww or hyprpaper; for hyprpaper from
#   git, set WAYLAND_TEST_HYPRPAPER=git (session-hyprland.sh). The install gets the
#   arguments of WAYLAND_TEST_INSTALL_ARGS.
# - control: the same session without the updater. tests/leak/soak-sampler.sh sets a
#   picture with the wallpaper program alone: two 1920x1080 pictures of
#   tests/render-fixtures.js in turn, with the same arguments as the backend (awww: one
#   stable file name, rewritten with a rename; hyprpaper: a new file name for each
#   change). It sets as many pictures as the number in $OUT/target (tests/leak/soak.sh
#   writes the picture changes of the updater there), or, without that file, one every
#   WAYLAND_TEST_SOAK_PERIOD s (default 60).
# Both roles start tests/leak/soak-sampler.sh as a system service of the machine
# (test-soak-sampler.service). It samples for WAYLAND_TEST_SOAK_SECONDS (default 86400).
# Files in $OUT: soak-info.txt, session.env (the environment of the wallpaper program,
# NUL-separated, for the sampler), install.stdout and install.stderr (updater), and
# the files of the sampler.

soak_role=${WAYLAND_TEST_SOAK_ROLE:-updater}
soak_seconds=${WAYLAND_TEST_SOAK_SECONDS:-86400}
soak_period=${WAYLAND_TEST_SOAK_PERIOD:-60}
soak_label=${WAYLAND_TEST_SOAK_LABEL_MODE:-}
soak_pictures=/srv/soak-pictures

soak_valid() {
    case $soak_role in updater | control) ;; *) echo "#   WAYLAND_TEST_SOAK_ROLE must be updater or control"; return 1 ;; esac
    [[ $soak_seconds =~ ^[1-9][0-9]*$ ]] || { echo "#   WAYLAND_TEST_SOAK_SECONDS must be a number of seconds"; return 1; }
    [[ $soak_period =~ ^[1-9][0-9]*$ ]] || { echo "#   WAYLAND_TEST_SOAK_PERIOD must be a number of seconds"; return 1; }
    case $soak_label in '' | updated | unchanged) ;; *) echo "#   WAYLAND_TEST_SOAK_LABEL_MODE must be empty, updated or unchanged"; return 1 ;; esac
}

soak_info() {
    {
        echo "role $soak_role, $soak_seconds s, compositor $COMPOSITOR, backend $BACKEND, period $soak_period s, start $(date -Is)"
        echo "$(compositor_version), $(backend_version), $(gjs --version), $(systemctl --version | head -n 1)"
        echo "outputs: $(compositor_outputs | tr '\n' ' ')"
        echo "machine: $(nproc) CPUs, $(awk '/^MemTotal:/ { print $2 " KB" }' /proc/meminfo), kernel $(uname -r)"
    } > "$OUT/soak-info.txt"
    sed 's/^/#   /' "$OUT/soak-info.txt"
}

# The updater gets its data from NEPTUN: no fixture override in the user manager, and
# none in the environment of install.sh.
soak_neptun() {
    user_systemctl unset-environment AIR_RAID_MAP_API_BASE &&
        ! user_systemctl show-environment | grep -q '^AIR_RAID_MAP_API_BASE='
}

soak_install() {
    in_session env -u AIR_RAID_MAP_API_BASE /repo/install.sh "${INSTALL_ARGS[@]}" > "$OUT/install.stdout" 2> "$OUT/install.stderr" || {
        sed 's/^/#   /' "$OUT/install.stdout" "$OUT/install.stderr"
        return 1
    }
}

# WAYLAND_TEST_SOAK_LABEL_MODE: AIR_RAID_MAP_LABEL_MODE in the user manager, for the
# runs of the timer. Without it, no AIR_RAID_MAP_LABEL_MODE.
soak_set_label() {
    if [ -n "$soak_label" ]; then
        user_systemctl set-environment "AIR_RAID_MAP_LABEL_MODE=$soak_label"
    else
        user_systemctl unset-environment AIR_RAID_MAP_LABEL_MODE
    fi
}

# The service does not set the label mode, and the user manager has the requested mode.
soak_requested_label() {
    local environment
    environment=$(user_systemctl show -p Environment --value "$SERVICE")
    echo "#   service environment: $environment"
    [[ " $environment " != *AIR_RAID_MAP_LABEL_MODE* ]] &&
        user_systemctl show-environment | grep -qx "AIR_RAID_MAP_LABEL_MODE=$soak_label"
}

soak_default_label() {
    local environment
    environment=$(user_systemctl show -p Environment --value "$SERVICE")
    echo "#   service environment: $environment"
    [[ " $environment " != *AIR_RAID_MAP_LABEL_MODE* ]] &&
        ! user_systemctl show-environment | grep -q '^AIR_RAID_MAP_LABEL_MODE='
}

# The first timer run ends with success, and systemd records its MemoryPeak: else the
# soak would run for a day without the numbers of check 4.
soak_first_run() {
    local rec
    rec=$(wait_run "$SERVICE" "" 60) || return 1
    echo "#   first run: $rec"
    result_is "$rec" success && [[ $(field "$rec" peak) =~ ^[0-9]+$ ]]
}

soak_render() {
    mkdir -p "$soak_pictures" &&
        gjs -m /repo/tests/render-fixtures.js "$soak_pictures" > /dev/null &&
        [ -f "$soak_pictures/1920x1080@1-symbols.png" ] && [ -f "$soak_pictures/1920x1080@1-alerts-stale.png" ] &&
        chmod -R a+rX "$soak_pictures"
}

soak_start() {
    printf '%s\0' "${SESSION_ENV[@]}" > "$OUT/session.env"
    # A copy: in the container, /repo is the working tree of the host, and bash reads a
    # script while it runs it. An edit of the tree during the soak must not change it.
    mkdir -p /var/lib/soak && cp /repo/tests/leak/soak-sampler.sh /var/lib/soak/ || return 1
    systemctl reset-failed test-soak-sampler.service 2> /dev/null
    systemd-run --quiet --unit=test-soak-sampler \
        -E "SOAK_POWEROFF=${WAYLAND_TEST_SOAK_POWEROFF:-1}" -E "SOAK_OUT=$OUT" \
        bash /var/lib/soak/soak-sampler.sh "$soak_seconds" "$soak_role" "$BACKEND" "$OUTPUT1" "$soak_period" \
        "$soak_pictures/1920x1080@1-symbols.png" "$soak_pictures/1920x1080@1-alerts-stale.png" || return 1
    sleep 2
    [ "$(systemctl is-active test-soak-sampler.service)" = active ]
}

check "the soak variables are valid" soak_valid || return 1
soak_info
if [ "$soak_role" = updater ]; then
    check "the updater uses NEPTUN (no AIR_RAID_MAP_API_BASE)" soak_neptun || return 1
    check "the label mode is set in the user manager" soak_set_label || return 1
    check "install.sh exits 0" soak_install || return 1
    if [ -n "$soak_label" ]; then
        check "the label mode is $soak_label" soak_requested_label || return 1
    else
        check "the label mode is the default of the backend" soak_default_label || return 1
    fi
    check "the first timer run succeeds and has a MemoryPeak" soak_first_run || return 1
    if [ -n "$soak_label" ]; then
        echo "label mode: $soak_label (WAYLAND_TEST_SOAK_LABEL_MODE)" >> "$OUT/soak-info.txt"
    else
        echo "label mode: default ($BACKEND)" >> "$OUT/soak-info.txt"
    fi
fi
check "the control pictures are drawn" soak_render || return 1
check "the sampler runs" soak_start
