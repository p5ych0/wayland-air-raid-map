# SPDX-License-Identifier: MIT
# shellcheck shell=bash
# Scenario: log in again with the start line, then uninstall (spec 5.8, 5.9, 7.3).
# Sourced by session-lib.sh.
# 1. Log in to a new session without graphical-session.target, whose config has the
#    start line that install.sh shows (START_LINE; for Sway
#    "exec ~/.local/share/wayland-air-raid-map/start"). The start command gives the new
#    session variables to the user manager and starts the timer; a run shows the map.
# 2. ./install.sh --uninstall in the session: the wallpaper from before the install is
#    back (the wallpaper program and a screenshot), and the files and units of the
#    program are gone. 5 s later the wallpaper is still the old one.
# Files: uninstall.stdout, uninstall.stderr, uninstall-shot.png.

uninstall_timer_inactive() {
    local i
    for ((i = 0; i < 160; i++)); do
        [ "$(user_systemctl is-active "$TIMER")" != active ] && return 0
        sleep 0.25
    done
    return 1
}

uninstall_timer_active() {
    local i
    for ((i = 0; i < 40; i++)); do
        [ "$(user_systemctl is-active "$TIMER")" = active ] && return 0
        sleep 0.25
    done
    return 1
}

# A run of the new session shows the map: the wallpaper program shows a picture of the program.
uninstall_map_shown() {
    local i now
    for ((i = 0; i < 160; i++)); do
        now=$(shown "$OUTPUT1")
        [[ $now == "$RUNDIR"/picture*.png ]] && { echo "#   $BACKEND shows $now"; return 0; }
        sleep 0.25
    done
    echo "#   $BACKEND shows $now"
    return 1
}

uninstall_run() {
    in_session /repo/install.sh --uninstall > "$OUT/uninstall.stdout" 2> "$OUT/uninstall.stderr"
}

uninstall_known() {
    local now
    now=$(shown "$OUTPUT1")
    echo "#   $BACKEND shows $now"
    [ "$now" = "$KNOWN" ]
}

uninstall_known_pixel() {
    local rgb
    screenshot "$OUTPUT1" "$OUT/uninstall-shot.png" || return 1
    rgb=$(gjs -m "$HERE/probe.js" pixel "$OUT/uninstall-shot.png" 960 540)
    echo "#   center pixel $rgb, the known wallpaper is $KNOWN_RGB"
    awk -v a="$rgb" -v b="$KNOWN_RGB" 'BEGIN { split(a, x, " "); split(b, y, " ");
        for (i = 1; i <= 3; i++) if (x[i] - y[i] > 12 || y[i] - x[i] > 12) exit 1 }'
}

uninstall_no_files() {
    local left
    left=$(ls -d "$APPDIR" "$RUNDIR" "$TEST_HOME/.local/state/$APP" "$TEST_HOME/.cache/$APP" \
        "$UNITDIR/$SERVICE" "$UNITDIR/$TIMER" "$UNITDIR/$FAILED" 2> /dev/null)
    [ -z "$left" ] || { echo "#   left: $left"; return 1; }
}

check "the program is installed" ensure_installed
# Log out first if the session runs. Wait until its timer stops: a run with the
# variables of the old session must not stop the timer of the new session.
if compositor_running; then
    check "log out of the old session ($COMPOSITOR_TITLE stops after SIGTERM)" stop_session
    check "the old session ended, and its timer stopped" uninstall_timer_inactive
fi
check "log in again with the start line in the $COMPOSITOR_TITLE config" start_session_with_line
check "the start line starts the timer" uninstall_timer_active
check "a run of the new session shows the map" uninstall_map_shown
check "install.sh --uninstall exits 0" uninstall_run
sed 's/^/#   uninstall: /' "$OUT/uninstall.stdout" "$OUT/uninstall.stderr"
check "install.sh --uninstall restores the saved wallpaper" grep -qxF "Restored the saved wallpaper on $OUTPUT1." "$OUT/uninstall.stdout"
check "$BACKEND shows the wallpaper from before the install" uninstall_known
check "the screenshot shows the wallpaper from before the install" uninstall_known_pixel
check "the timer is not loaded or not active" test "$(user_systemctl is-active "$TIMER")" != active
check "no file or unit of the program is left" uninstall_no_files
sleep 5
check "5 s later, $BACKEND still shows the wallpaper from before the install" uninstall_known
