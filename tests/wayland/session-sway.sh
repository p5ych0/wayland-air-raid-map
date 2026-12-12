#!/bin/bash
# SPDX-License-Identifier: MIT
# The test session for Sway. Runs as root inside the test container, where systemd is
# PID 1 (tests/wayland/run.sh starts it with podman exec). session-lib.sh has the
# common part and the list of the functions that the scenarios use.
# Sway runs headless (pixman) as the user unit test-sway.service, as a login from a
# text console: no graphical-session.target, and no import of the session variables
# into the user manager. Sway does not start graphical-session.target (spec 4.2).
# Usage: session-sway.sh <backend> <scenario ...>
# shellcheck disable=SC2034,SC2329
# shellcheck source=session-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/session-lib.sh"

COMPOSITOR=sway
COMPOSITOR_TITLE=Sway
COMPOSITOR_UNIT=test-sway.service
OUTPUT1=HEADLESS-1
OUTPUT2=HEADLESS-2
SESSION_TARGET=0
# shellcheck disable=SC2088 # The ~ is text in a message.
START_FILE='~/.config/sway/config'
START_LINE="exec $START_COMMAND"
SWAYSOCK=

swaymsg_() {
    in_session swaymsg "$@"
}

compositor_setup() {
    :
}

compositor_socket() {
    echo "$SWAYSOCK"
}

# compositor_start <target> [<config line> ...]: the config has the line of the brief
# ("exec awww-daemon"), no Xwayland, one 1920x1080 output, and the extra lines. Sway has
# no graphical-session.target, so <target> does not change anything.
compositor_start() {
    local i
    shift
    as_user_bare mkdir -p "$TEST_HOME/.config/sway"
    as_user_bare sh -c 'printf "%s\n" "$@" > "$HOME/.config/sway/config"' sh \
        'xwayland disable' 'output HEADLESS-1 mode 1920x1080 scale 1' "exec $DAEMON" "$@"
    user_systemctl reset-failed test-sway.service 2> /dev/null
    # A unit gets the environment of the user manager. After an install, that has the
    # variables of the last session (the start command imports them), and Sway would
    # reuse the old SWAYSOCK path. A login from a text console has none of them.
    as_user_bare systemd-run --user --quiet --unit=test-sway --collect \
        -E WLR_BACKENDS=headless -E WLR_RENDERER=pixman -E WLR_LIBINPUT_NO_DEVICES=1 \
        env -u SWAYSOCK -u WAYLAND_DISPLAY -u XDG_CURRENT_DESKTOP -u HYPRLAND_INSTANCE_SIGNATURE \
        -u NIRI_SOCKET sway || return 1
    for ((i = 0; i < 100; i++)); do
        COMPOSITOR_PID=$(prop test-sway.service MainPID)
        [ "$COMPOSITOR_PID" != 0 ] && [ -S "$TEST_RUNTIME/sway-ipc.$TEST_UID.$COMPOSITOR_PID.sock" ] && break
        sleep 0.1
    done
    SWAYSOCK=$TEST_RUNTIME/sway-ipc.$TEST_UID.$COMPOSITOR_PID.sock
    [ -S "$SWAYSOCK" ] || { echo "# Sway did not start" >&2; return 1; }
}

compositor_outputs() {
    local file
    file=$(mktemp) || return 1
    in_session swaymsg -r -t get_outputs > "$file" && cp "$file" "$OUT/outputs.json" && gjs -m "$HERE/probe.js" outputs sway "$file" | cut -d' ' -f1,2
    rm -f "$file"
}

compositor_exec() {
    swaymsg_ exec "$1" > /dev/null
}

compositor_version() {
    sway --version
}

layout_set() {
    local h1='output HEADLESS-1 enable pos 0 0 transform normal'
    # HEADLESS-2 for the layouts with two outputs. Sway creates HEADLESS-1 at start.
    if [ "$1" -ge 4 ] && ! in_session swaymsg -r -t get_outputs | grep -q '"name": "HEADLESS-2"'; then
        swaymsg_ create_output > /dev/null || return 1
    fi
    case $1 in
        1) swaymsg_ "$h1 mode 1920x1080 scale 1; output HEADLESS-2 disable" ;;
        2) swaymsg_ "$h1 mode 3840x2160 scale 2; output HEADLESS-2 disable" ;;
        3) swaymsg_ "$h1 mode 1920x1080 scale 1 transform 90; output HEADLESS-2 disable" ;;
        4) swaymsg_ "$h1 mode 1920x1080 scale 1; output HEADLESS-2 enable mode 2560x1080 scale 1 transform normal pos 1920 0" ;;
        5) swaymsg_ "$h1 mode 1920x1080 scale 1; output HEADLESS-2 enable mode 3840x2160 scale 2 transform normal pos 1920 0" ;;
        *) return 1 ;;
    esac > /dev/null
}

layout_skip() {
    return 1
}

# bar_zone <n>: the workspace rect y minus the output rect y.
bar_zone() {
    in_session swaymsg -r -t get_outputs > "$OUT/bar-outputs.json" &&
        in_session swaymsg -r -t get_workspaces > "$OUT/bar-workspaces.json" &&
        gjs -m "$HERE/probe.js" bar-zone "$OUT/bar-outputs.json" "$OUT/bar-workspaces.json"
}

session_main
