#!/bin/bash
# SPDX-License-Identifier: MIT
# The test session for Hyprland. Runs as root inside the test VM (tests/wayland/vm.sh
# boots it; run.sh starts this script over ssh). session-lib.sh has the common part and
# the list of the functions that the scenarios use.
# Hyprland 0.57 cannot run nested or on vkms: it runs on the virtio-gpu of the VM with
# virgl (docs/decisions/2026-12-12-test-environment.md). It runs as the user unit
# test-hyprland.service, with the seat of seatd (the test user is in the group "seat").
# - start_session (the normal login): Hyprland starts as from a text console or a
#   display manager. It gives its variables to the user manager and starts
#   hyprland-session.target, which binds graphical-session.target (Hyprland does this
#   only when MANAGERPID is not set, so the unit removes it).
# - start_session_with_line: HYPRLAND_NO_SD_TARGET=1 and HYPRLAND_NO_SD_VARS=1: no
#   target and no variables. The start line in hyprland.lua starts the timer.
# The config (~/.config/hypr/hyprland.lua, Lua: Hyprland 0.55 and newer) has one
# 1920x1080 output, no logo or default wallpaper, an invisible cursor (no pointer; else
# Hyprland draws it in the middle of the screenshots), the line that starts the
# wallpaper program, and the extra lines.
# WAYLAND_TEST_HYPRLAND_LUA: more Lua lines for the config, for a diagnosis (for example
# 'hl.config({ animations = { enabled = false } })'). The release runs do not set it.
# WAYLAND_TEST_HYPRPAPER: the hyprpaper of the session.
#   (empty)  the hyprpaper package of Arch (0.8.5 on 2026-12-13): no in-place fix.
#   git      the package hyprpaper-git that vm-provision.sh built (the in-place fix). It
#            takes the place of the hyprpaper package before the login. The disk of the
#            run is deleted after the run, so the next run has the package again.
#            hyprpaper-build.txt in $OUT has the commit and the versions.
# Usage: session-hyprland.sh <backend> <scenario ...>
# shellcheck disable=SC2034,SC2329
# shellcheck source=session-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/session-lib.sh"

COMPOSITOR=hyprland
COMPOSITOR_TITLE=Hyprland
COMPOSITOR_UNIT=test-hyprland.service
# The connector of the virtio-gpu (-vga none: the only card).
OUTPUT1=Virtual-1
# A headless output of Hyprland (hyprctl output create headless): virtio-gpu with
# egl-headless connects only its first head.
OUTPUT2=HEADLESS-2
SESSION_TARGET=1
# shellcheck disable=SC2088 # The ~ is text in a message.
START_FILE='~/.config/hypr/hyprland.lua'
START_LINE="hl.on(\"hyprland.start\", function() hl.exec_cmd(\"$START_COMMAND\") end)"
HYPR_SOCKET=

# Puts hyprpaper-git in the place of the hyprpaper package (WAYLAND_TEST_HYPRPAPER=git).
hyprpaper_git() {
    local build=/srv/hyprpaper-git
    pacman -Q hyprpaper-git > /dev/null 2>&1 ||
        { pacman -Rdd --noconfirm hyprpaper && pacman -U --noconfirm "$build"/hyprpaper-git-*.pkg.tar.zst; } > "$OUT/hyprpaper-install.log" 2>&1 ||
        { sed 's/^/#   /' "$OUT/hyprpaper-install.log" >&2; return 1; }
    {
        echo "commit $(cat "$build/commit")"
        pacman -Q hyprpaper-git
        echo "$(command -v hyprpaper): $(hyprpaper --version 2>&1 | head -n 1)"
    } > "$OUT/hyprpaper-build.txt" || return 1
    cp "$build/build.log" "$OUT/hyprpaper-build.log" || return 1
    sed 's/^/# hyprpaper from git: /' "$OUT/hyprpaper-build.txt"
    return 0
}

compositor_setup() {
    case ${WAYLAND_TEST_HYPRPAPER:-} in
        '') ;;
        git) hyprpaper_git || return 1 ;;
        *) echo "# WAYLAND_TEST_HYPRPAPER must be empty or git" >&2; return 1 ;;
    esac
    as_user_bare mkdir -p "$TEST_HOME/.config/hypr"
    # hyprpaper 0.8: no splash text on the wallpaper; IPC on (hyprctl hyprpaper).
    as_user_bare sh -c 'printf "%s\n" "splash = false" "ipc = true" > "$HOME/.config/hypr/hyprpaper.conf"'
}

compositor_socket() {
    echo "$HYPR_SOCKET"
}

# compositor_start <target 0|1> [<config line> ...]
compositor_start() {
    local i target=$1 dir lock
    local -a env=(-E LIBSEAT_BACKEND=seatd)
    shift
    as_user_bare sh -c 'printf "%s\n" "$@" > "$HOME/.config/hypr/hyprland.lua"' sh \
        'hl.monitor({ output = "", mode = "1920x1080@60", position = "0x0", scale = 1 })' \
        'hl.config({ misc = { force_default_wallpaper = 0, disable_hyprland_logo = true, disable_splash_rendering = true }, cursor = { invisible = true }, ecosystem = { no_update_news = true, no_donation_nag = true } })' \
        "hl.on(\"hyprland.start\", function() hl.exec_cmd(\"$DAEMON\") end)" \
        ${WAYLAND_TEST_HYPRLAND_LUA:+"$WAYLAND_TEST_HYPRLAND_LUA"} "$@"
    [ "$target" = 1 ] || env+=(-E HYPRLAND_NO_SD_TARGET=1 -E HYPRLAND_NO_SD_VARS=1)
    user_systemctl reset-failed test-hyprland.service 2> /dev/null
    # The variables of an old session must not reach the new one (see session-sway.sh).
    as_user_bare systemd-run --user --quiet --unit=test-hyprland --collect "${env[@]}" \
        env -u MANAGERPID -u SWAYSOCK -u WAYLAND_DISPLAY -u XDG_CURRENT_DESKTOP \
        -u HYPRLAND_INSTANCE_SIGNATURE -u NIRI_SOCKET Hyprland || return 1
    # The instance folder has hyprland.lock; its first line is the PID.
    HYPR_SOCKET=
    for ((i = 0; i < 100; i++)); do
        COMPOSITOR_PID=$(prop test-hyprland.service MainPID)
        for lock in "$TEST_RUNTIME"/hypr/*/hyprland.lock; do
            [ -f "$lock" ] && [ "$(head -n 1 "$lock")" = "$COMPOSITOR_PID" ] || continue
            dir=${lock%/hyprland.lock}
            [ -S "$dir/.socket.sock" ] && HYPR_SOCKET=$dir/.socket.sock
        done
        [ "$COMPOSITOR_PID" != 0 ] && [ -n "$HYPR_SOCKET" ] && break
        sleep 0.1
    done
    [ -n "$HYPR_SOCKET" ] || { echo "# Hyprland did not start" >&2; return 1; }
}

hyprctl_() {
    in_session hyprctl "$@"
}

compositor_outputs() {
    local file
    file=$(mktemp) || return 1
    hyprctl_ -j monitors > "$file" && cp "$file" "$OUT/outputs.json" && gjs -m "$HERE/probe.js" outputs hyprland "$file" | cut -d' ' -f1,2
    rm -f "$file"
}

compositor_exec() {
    hyprctl_ok hyprctl eval "hl.exec_cmd(\"$1\")"
}

compositor_version() {
    echo "Hyprland $(hyprctl_ version -j | sed -n 's/.*"tag": *"\([^"]*\)".*/\1/p' | head -n 1)"
}

# monitor <name> <mode> <x>x<y> <scale> <transform>
monitor() {
    hyprctl_ok hyprctl eval "hl.monitor({ output = \"$1\", mode = \"$2@60\", position = \"$3\", scale = $4, transform = $5 })"
}

has_output2() {
    hyprctl_ -j monitors all | grep -q "\"name\": \"$OUTPUT2\""
}

# A new headless output first overlaps the others, and Hyprland shows a notification
# about it in the top right corner. The rule for the output comes before the output,
# and the notifications are dismissed: they are not part of the wallpaper.
layout_set() {
    local code=0
    case $1 in
        4) monitor "$OUTPUT2" 2560x1080 1920x0 1 0 ;;
        5) monitor "$OUTPUT2" 3840x2160 1920x0 2 0 ;;
    esac || return 1
    if [ "$1" -ge 4 ]; then
        has_output2 || hyprctl_ok hyprctl output create headless "$OUTPUT2" || return 1
    elif has_output2; then
        hyprctl_ok hyprctl output remove "$OUTPUT2" || return 1
    fi
    case $1 in
        1) monitor "$OUTPUT1" 1920x1080 0x0 1 0 ;;
        2) monitor "$OUTPUT1" 3840x2160 0x0 2 0 ;;
        3) monitor "$OUTPUT1" 1920x1080 0x0 1 1 ;;
        4) monitor "$OUTPUT1" 1920x1080 0x0 1 0 && monitor "$OUTPUT2" 2560x1080 1920x0 1 0 ;;
        5) monitor "$OUTPUT1" 1920x1080 0x0 1 0 && monitor "$OUTPUT2" 3840x2160 1920x0 2 0 ;;
        *) return 1 ;;
    esac || code=1
    hyprctl_ dismissnotify > /dev/null
    return $code
}

layout_skip() {
    return 1
}

# bar_zone <n>: the rows that Hyprland reserves at the top of each monitor.
bar_zone() {
    hyprctl_ -j monitors > "$OUT/bar-monitors.json" && gjs -m "$HERE/probe.js" reserved-top "$OUT/bar-monitors.json"
}

session_main
