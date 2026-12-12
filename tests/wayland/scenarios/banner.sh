# SPDX-License-Identifier: MIT
# shellcheck shell=bash
# Scenario: the failure banner (spec 5.7). Sourced by session-lib.sh.
# The failure unit (wayland-air-raid-map-failed.service, the OnFailure= unit of the
# service) shows the banner of the install on OUTPUT1 (1920x1080). Checks: the unit
# exits 0; the wallpaper program shows a banner file of the program; the screenshot
# shows the banner in the middle, and the rest of the screen is the map background
# #0e1722 (not black: hyprpaper "contain" fills with black). Then one run of the
# service puts the map back.
# The timer is stopped during the scenario; it starts again at the end.
# Files: banner-shot.png.

banner_shown() {
    local i now
    for ((i = 0; i < 40; i++)); do
        now=$(shown "$OUTPUT1")
        [[ $now == "$APPDIR"/banner*.png ]] && { echo "#   $BACKEND shows $now"; return 0; }
        sleep 0.25
    done
    echo "#   $BACKEND shows $now"
    return 1
}

# The screenshot shows the banner on the background. The wallpaper program can need a
# moment to draw: try for 5 s.
banner_screen() {
    local i
    for ((i = 0; i < 10; i++)); do
        screenshot "$OUTPUT1" "$OUT/banner-shot.png" || return 1
        gjs -m "$HERE/probe.js" banner "$OUT/banner-shot.png" > /dev/null && break
        sleep 0.5
    done
    gjs -m "$HERE/probe.js" banner "$OUT/banner-shot.png"
}

banner_map_back() {
    local picture now
    force_run > /dev/null || return 1
    picture=$(picture_of "$OUTPUT1")
    now=$(shown "$OUTPUT1")
    echo "#   state: $picture; $BACKEND: $now"
    [ -n "$picture" ] && [ "$picture" = "$now" ]
}

check "the program is installed" ensure_installed
user_systemctl stop "$TIMER"
check "no run of the service is active (30 s)" wait_idle
layout_set 1
check "one 1920x1080 output" wait_outputs "$OUTPUT1 1920x1080@1"
check "the failure unit exits 0" user_systemctl start "$FAILED"
check "$BACKEND shows the banner" banner_shown
check "the screenshot shows the banner on the map background #0e1722" indented banner_screen
check "one run of the service puts the map back" banner_map_back
user_systemctl start "$TIMER"
