# SPDX-License-Identifier: MIT
# shellcheck shell=bash
# Scenario: the uninstall after an install on a new awww-daemon, which shows a color and
# no picture (the README path for hyprpaper and swaybg users). Sourced by session-lib.sh.
# 1. A new awww-daemon, filled with the color of the known wallpaper (awww clear).
#    install.sh saves the color; the uninstall puts the color back, and the map is gone.
# 2. The same without a saved file: the uninstall fills the output that shows the map
#    with black, and says so.
# Files: uninstall-color-*.stdout, uninstall-color-*.stderr, uninstall-color-shot.png.

uc_color() { # uc_color <RRGGBB>: awww shows this color on OUTPUT1.
    local line
    line=$(in_session awww query | grep -F "$OUTPUT1: ")
    echo "#   $line"
    [[ $line == *"currently displaying: color: $1" ]]
}

uc_fresh_daemon() {
    local i
    pkill -u "$TEST_UID" -x awww-daemon
    for ((i = 0; i < 40; i++)); do pgrep -u "$TEST_UID" -x awww-daemon > /dev/null || break; sleep 0.25; done
    # awww-daemon shows the last picture of its cache at start: a new install of awww has
    # no cache.
    rm -rf "$TEST_HOME/.cache/awww"
    compositor_exec awww-daemon
    for ((i = 0; i < 40; i++)); do backend_ready && return 0; sleep 0.25; done
    return 1
}

uc_install() { # uc_install <name>: install, and a run shows the map.
    in_session /repo/install.sh > "$OUT/uninstall-color-$1-install.stdout" 2> "$OUT/uninstall-color-$1-install.stderr" &&
        force_run > /dev/null && [[ $(shown "$OUTPUT1") == "$RUNDIR"/picture*.png ]]
}

uc_uninstall() { # uc_uninstall <name> <expected line>
    in_session /repo/install.sh --uninstall > "$OUT/uninstall-color-$1.stdout" 2> "$OUT/uninstall-color-$1.stderr" || return 1
    sed 's/^/#   uninstall: /' "$OUT/uninstall-color-$1.stdout" "$OUT/uninstall-color-$1.stderr"
    grep -qxF "$2" "$OUT/uninstall-color-$1.stdout"
}

uc_pixel() {
    local rgb
    screenshot "$OUTPUT1" "$OUT/uninstall-color-shot.png" || return 1
    rgb=$(gjs -m "$HERE/probe.js" pixel "$OUT/uninstall-color-shot.png" 100 100)
    echo "#   pixel $rgb, the known color is $KNOWN_RGB"
    awk -v a="$rgb" -v b="$KNOWN_RGB" 'BEGIN { split(a, x, " "); split(b, y, " ");
        for (i = 1; i <= 3; i++) if (x[i] - y[i] > 12 || y[i] - x[i] > 12) exit 1 }'
}

if [ "$BACKEND" != awww ]; then
    skip "the uninstall on a new awww-daemon" "the backend is $BACKEND"
    return 0
fi
if [ -e "$UNITDIR/$TIMER" ]; then
    check "uninstall the earlier install" uc_uninstall earlier "$APP: uninstalled."
fi
check "a new awww-daemon starts and answers" uc_fresh_daemon
check "the new awww-daemon shows a color" uc_color 000000
check "awww clear 3a6b35 (the color of the known wallpaper)" in_session awww clear 3a6b35
check "install, and a run shows the map" uc_install saved
check "the saved file has the color" grep -q '"colors":{[^}]*"3a6b35"' "$TEST_HOME/.local/state/$APP/saved-wallpaper.json"
check "the uninstall restores the color" uc_uninstall saved "Restored the saved wallpaper on $OUTPUT1."
check "awww shows the saved color" uc_color 3A6B35
check "the screenshot shows the saved color" uc_pixel
check "install again, and a run shows the map" uc_install nothing
check "remove the saved file" rm "$TEST_HOME/.local/state/$APP/saved-wallpaper.json"
check "the uninstall clears the map and says so" uc_uninstall nothing "Nothing was saved; cleared the map from $OUTPUT1."
check "awww shows black, not the map" uc_color 000000
