#!/bin/bash
# SPDX-License-Identifier: MIT
# The test session for niri. Runs as root inside the test container, where systemd is
# PID 1 (tests/wayland/run.sh starts it with podman exec). session-lib.sh has the
# common part and the list of the functions that the scenarios use.
# niri has no headless backend. It runs nested as a Wayland client (winit backend,
# Mesa llvmpipe: LIBGL_ALWAYS_SOFTWARE=1) in a headless Sway (pixman): the "parent",
# which is part of the test machine and not of the session. The parent shows the niri
# window over its whole output (no border, no gaps), so the size of the niri output
# "winit" is the size of the parent output.
# - start_session (the normal login): niri.service, the unit of the niri package
#   ("niri --session"), as niri-session or a session manager starts it. niri gives its
#   variables to the user manager, and the unit binds graphical-session.target.
#   "niri --session" removes WAYLAND_DISPLAY and starts on a TTY, except on WSL
#   (niri src/main.rs). The drop-in /etc/systemd/user/niri.service.d/test.conf sets
#   WSL_DISTRO_NAME, so niri keeps WAYLAND_DISPLAY (the parent) and uses winit. Nothing
#   else in niri 26.04 reads WSL_DISTRO_NAME.
# - start_session_with_line: plain "niri" (the user unit test-niri.service): no
#   target and no variables. The start line in config.kdl starts the timer.
# Usage: session-niri.sh <backend> <scenario ...>
# shellcheck disable=SC2034,SC2329
# shellcheck source=session-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/session-lib.sh"

COMPOSITOR=niri
COMPOSITOR_TITLE=niri
COMPOSITOR_UNIT=niri.service
OUTPUT1=winit
OUTPUT2=
SESSION_TARGET=1
# shellcheck disable=SC2088 # The ~ is text in a message.
START_FILE='~/.config/niri/config.kdl'
START_LINE="spawn-at-startup \"$START_COMMAND\""
NIRI_SOCK=
PARENT_SOCK=
PARENT_DISPLAY=
DROPIN=/etc/systemd/user/niri.service.d/test.conf

parent_msg() {
    runuser -u "$TEST_USER" -- env -i XDG_RUNTIME_DIR="$TEST_RUNTIME" SWAYSOCK="$PARENT_SOCK" swaymsg "$@"
}

# The parent: a headless Sway, as in session-sway.sh, without a wallpaper program.
compositor_setup() {
    local i pid before after
    before=$(ls "$TEST_RUNTIME" 2> /dev/null)
    as_user_bare mkdir -p "$TEST_HOME/.config/niri" "$TEST_HOME/.config/test-parent"
    as_user_bare sh -c 'printf "%s\n" "$@" > "$HOME/.config/test-parent/config"' sh \
        'xwayland disable' 'output HEADLESS-1 mode 1920x1080 scale 1' 'default_border none' \
        'gaps inner 0' 'gaps outer 0'
    as_user_bare systemd-run --user --quiet --unit=test-parent --collect \
        -E WLR_BACKENDS=headless -E WLR_RENDERER=pixman -E WLR_LIBINPUT_NO_DEVICES=1 \
        env -u SWAYSOCK -u WAYLAND_DISPLAY -u XDG_CURRENT_DESKTOP -u HYPRLAND_INSTANCE_SIGNATURE \
        -u NIRI_SOCKET sway -c "$TEST_HOME/.config/test-parent/config" || return 1
    for ((i = 0; i < 100; i++)); do
        pid=$(prop test-parent.service MainPID)
        [ "$pid" != 0 ] && [ -S "$TEST_RUNTIME/sway-ipc.$TEST_UID.$pid.sock" ] && break
        sleep 0.1
    done
    PARENT_SOCK=$TEST_RUNTIME/sway-ipc.$TEST_UID.$pid.sock
    [ -S "$PARENT_SOCK" ] || { echo "# the parent Sway did not start" >&2; return 1; }
    after=$(ls "$TEST_RUNTIME")
    PARENT_DISPLAY=$(comm -13 <(sort <<< "$before") <(sort <<< "$after") | grep -x 'wayland-[0-9]*' | head -n 1)
    [ -n "$PARENT_DISPLAY" ] || { echo "# no Wayland socket of the parent Sway" >&2; return 1; }
    mkdir -p "${DROPIN%/*}"
    printf '%s\n' '[Service]' \
        "Environment=WAYLAND_DISPLAY=$PARENT_DISPLAY LIBGL_ALWAYS_SOFTWARE=1 WSL_DISTRO_NAME=wayland-air-raid-map-test" \
        > "$DROPIN"
    user_systemctl daemon-reload
    echo "# parent: sway pid $pid, WAYLAND_DISPLAY $PARENT_DISPLAY"
}

compositor_socket() {
    echo "$NIRI_SOCK"
}

# compositor_start <target 0|1> [<config line> ...]
compositor_start() {
    local i target=$1 unit
    shift
    as_user_bare sh -c 'printf "%s\n" "$@" > "$HOME/.config/niri/config.kdl"' sh \
        "spawn-at-startup \"$DAEMON\"" 'prefer-no-csd' 'hotkey-overlay { skip-at-startup; }' \
        'layout { gaps 0; }' "$@"
    if [ "$target" = 1 ]; then
        unit=niri.service
        user_systemctl reset-failed niri.service 2> /dev/null
        user_systemctl start niri.service || return 1
    else
        unit=test-niri.service
        user_systemctl reset-failed test-niri.service 2> /dev/null
        as_user_bare systemd-run --user --quiet --unit=test-niri --collect \
            -E WAYLAND_DISPLAY="$PARENT_DISPLAY" -E LIBGL_ALWAYS_SOFTWARE=1 \
            env -u SWAYSOCK -u XDG_CURRENT_DESKTOP -u HYPRLAND_INSTANCE_SIGNATURE -u NIRI_SOCKET niri || return 1
    fi
    COMPOSITOR_UNIT=$unit
    NIRI_SOCK=
    for ((i = 0; i < 100; i++)); do
        COMPOSITOR_PID=$(prop "$unit" MainPID)
        if [ "$COMPOSITOR_PID" != 0 ]; then
            NIRI_SOCK=$(ls "$TEST_RUNTIME"/niri.*."$COMPOSITOR_PID".sock 2> /dev/null | head -n 1)
            [ -n "$NIRI_SOCK" ] && [ -S "$NIRI_SOCK" ] && break
        fi
        sleep 0.1
    done
    [ -n "$NIRI_SOCK" ] || { echo "# niri did not start" >&2; return 1; }
}

compositor_outputs() {
    local file
    file=$(mktemp) || return 1
    in_session niri msg --json outputs > "$file" && cp "$file" "$OUT/outputs.json" && gjs -m "$HERE/probe.js" outputs niri "$file" | cut -d' ' -f1,2
    rm -f "$file"
}

compositor_exec() {
    in_session niri msg action spawn -- "$1" > /dev/null
}

compositor_version() {
    in_session niri msg version 2>&1 | tr '\n' ' '
}

# The size of the output is the size of the parent output. niri sets the scale.
# niri_layout <W>x<H> <scale>
niri_layout() {
    parent_msg "output HEADLESS-1 enable pos 0 0 transform normal mode $1 scale 1" > /dev/null &&
        in_session niri msg output winit scale "$2" > /dev/null
}

layout_set() {
    case $1 in
        1) niri_layout 1920x1080 1 ;;
        2) niri_layout 3840x2160 2 ;;
        # winit cannot turn its output (niri sets the transform "Flipped180" and keeps it):
        # a portrait parent output gives the portrait size.
        3) niri_layout 1080x1920 1 ;;
        *) return 1 ;;
    esac
}

layout_skip() {
    case $1 in
        4 | 5) echo "niri runs nested as one window (winit backend), so it has one output" ;;
        *) return 1 ;;
    esac
}

# bar_zone <n>: niri does not tell the zone of a layer surface (niri msg layers has no
# size). The zone is the rows at the top of a screenshot that do not show the picture,
# in logical rows.
bar_zone() {
    local shot rows scale
    shot=$OUT/bar-zone.png
    screenshot "$OUTPUT1" "$shot" || return 1
    rows=$(gjs -m "$HERE/probe.js" band-height "$OUT/layout-$1-$OUTPUT1-picture.png" "$shot") || return 1
    scale=$(compositor_outputs | sed -n "s/^$OUTPUT1 .*@//p")
    awk -v n="$OUTPUT1" -v r="$rows" -v s="$scale" 'BEGIN { printf "%s %d\n", n, r / s }'
}

session_main
