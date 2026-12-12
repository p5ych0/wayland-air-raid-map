# SPDX-License-Identifier: MIT
# shellcheck shell=bash
# Scenario: the five monitor layouts of the GNOME spec, section 5.6 (spec 7.3), and
# the status bar rule of spec 6. Sourced by session-lib.sh.
# For each layout: the compositor sets the outputs (layout_set of the session script:
# mode, scale, transform, position), one run of the service starts, and for each output:
# the picture has the physical size of the output, awww shows it, and the screenshot
# (grim -o) shows it 1:1 (compare.js). So each output shows one whole map, centered,
# not cut, not stretched. A direct check too: the bounding box of the red fill of the
# map square (probe.js fill-box) does not touch an edge of the screenshot, and its
# center is the center of the map area of core/render.js mapTransform, within 2 px.
# The 64 px text margin of spec 6 is not checked here: tests/unit/test-render.js:207
# ("text stays inside the margins, and right of the Ubuntu Dock") covers it, for
# 1920x1080@1, 3840x2160@2, 2560x1080@1 and 1080x1920@1.
# Then a default Waybar (the config of the package) starts at the top of each output.
# The zone of the bar comes from the compositor (bar_zone of the session script). For
# each output: the bar takes a zone at the top, the bar is drawn there, the
# picture has no text and no map in the rows under the bar (only the background
# color), and below the bar the screenshot shows the picture.
# The timer is stopped during the scenario, so that only the runs of the scenario
# change the screen. It starts again at the end.
# Layouts (OUTPUT1 and OUTPUT2 of the session script):
#   1  OUTPUT1 1920x1080 scale 1
#   2  OUTPUT1 3840x2160 scale 2
#   3  OUTPUT1 1920x1080 scale 1, transform 90 (portrait)
#   4  OUTPUT1 1920x1080 and OUTPUT2 2560x1080, both scale 1
#   5  OUTPUT1 1920x1080 scale 1 and OUTPUT2 3840x2160 scale 2
# A session script can skip a layout that its test machine cannot make (layout_skip):
# the check is then "ok ... # SKIP <reason>".
# WAYLAND_TEST_LAYOUTS: the layouts to run (default "1 2 3 4 5").
# Files: layout-<n>-outputs.json (the JSON of the compositor), layout-<n>-outputs.txt, layout-<n>-<output>-picture.png,
# layout-<n>-<output>.png (screenshot), layout-<n>-<output>-bar.png (with Waybar).

# The outputs that each layout must give: "<name> <W>x<H>@<scale>", physical pixels.
layouts_expected() {
    case $1 in
        1) echo "$OUTPUT1 1920x1080@1" ;;
        2) echo "$OUTPUT1 3840x2160@2" ;;
        3) echo "$OUTPUT1 1080x1920@1" ;;
        4) printf '%s\n' "$OUTPUT1 1920x1080@1" "$OUTPUT2 2560x1080@1" ;;
        5) printf '%s\n' "$OUTPUT1 1920x1080@1" "$OUTPUT2 3840x2160@2" ;;
    esac | sort
}

layouts_has_outputs() {
    local got
    compositor_outputs > "$OUT/layout-$1-outputs.txt" || return 1
    cp "$OUT/outputs.json" "$OUT/layout-$1-outputs.json"
    got=$(cat "$OUT/layout-$1-outputs.txt")
    echo "#   $COMPOSITOR_TITLE outputs: $(tr '\n' ',' <<< "$got")"
    [ "$got" = "$(layouts_expected "$1")" ]
}

layouts_run() {
    indented force_run
}

# layouts_picture <n> <output> <WxH>: the picture of the output has its physical
# size, and the wallpaper program shows it.
layouts_picture() {
    local picture size now
    picture=$(picture_of "$2")
    [ -n "$picture" ] && [ "$picture" != null ] && [ -f "$picture" ] || { echo "#   no picture for $2"; return 1; }
    cp "$picture" "$OUT/layout-$1-$2-picture.png"
    size=$(gjs -m "$HERE/probe.js" size "$OUT/layout-$1-$2-picture.png" | tr ' ' x)
    now=$(shown "$2")
    echo "#   $2: picture $(basename "$picture") $size, $BACKEND shows $(basename "$now")"
    [ "$size" = "$3" ] && [ "$now" = "$picture" ]
}

# layouts_bar_drawn <name> <rows> <file>: waits until a screenshot shows the first
# frame of Waybar (something not the background in the rows of its zone). The bar
# sets its zone before it draws. Deadline 10 s.
layouts_bar_drawn() {
    local i
    for ((i = 0; i < 20; i++)); do
        screenshot "$1" "$3" || return 1
        gjs -m "$HERE/probe.js" drawn-band "$3" "$2" > /dev/null && return 0
        sleep 0.5
    done
    gjs -m "$HERE/probe.js" drawn-band "$3" "$2" | sed 's/^/#   /'
    return 1
}

# Waits until the bar takes a zone at the top of each output. Sets layouts_zone (the
# lines "<name> <rows>").
layouts_bar_zone() {
    local i
    for ((i = 0; i < 40; i++)); do
        layouts_zone=$(bar_zone "$1")
        [ -n "$layouts_zone" ] && ! grep -q ' 0$' <<< "$layouts_zone" && return 0
        sleep 0.25
    done
    echo "#   bar zones: $(tr '\n' ',' <<< "$layouts_zone")"
    return 1
}

layouts_no_bar() {
    local i
    for ((i = 0; i < 40; i++)); do
        pgrep -u "$TEST_UID" -x waybar > /dev/null || return 0
        sleep 0.25
    done
    return 1
}

layouts_bar() {
    local n=$1 name size scale rows line
    compositor_exec waybar
    check "layout $n: Waybar takes a zone at the top of each output" layouts_bar_zone "$n" || return 1
    while read -r -u 3 name size _; do
        scale=${size#*@}
        line=$(grep "^$name " <<< "$layouts_zone")
        rows=$(awk -v r="${line#* }" -v s="$scale" 'BEGIN { printf "%d", r * s + 0.999 }')
        echo "#   $name: bar ${line#* } logical rows, $rows rows in the picture"
        check "layout $n: $name: grim -o shows the bar drawn in its zone (10 s)" \
            layouts_bar_drawn "$name" "$rows" "$OUT/layout-$n-$name-bar.png" || continue
        check "layout $n: $name: no map text under the bar (the picture rows there are background)" \
            indented gjs -m "$HERE/probe.js" clear-band "$OUT/layout-$n-$name-picture.png" "$rows"
        check "layout $n: $name: below the bar the screenshot shows the picture" \
            indented gjs -m "$HERE/compare.js" --skip-top "$rows" "$OUT/layout-$n-$name-picture.png" "$OUT/layout-$n-$name-bar.png"
    done 3< "$OUT/layout-$n-outputs.txt"
    pkill -u "$TEST_UID" -x waybar
    check "layout $n: Waybar stops" layouts_no_bar
}

layouts_one() {
    local n=$1 name size reason
    if reason=$(layout_skip "$n"); then
        skip "layout $n" "$reason"
        return
    fi
    check "layout $n: $COMPOSITOR_TITLE sets the outputs" layout_set "$n" || return
    mapfile -t layouts_lines < <(layouts_expected "$n")
    check "layout $n: $COMPOSITOR_TITLE and $BACKEND have the new outputs and sizes (10 s)" \
        wait_outputs "${layouts_lines[@]}" || return
    check "layout $n: $COMPOSITOR_TITLE has the outputs $(layouts_expected "$n" | tr '\n' ' ')" layouts_has_outputs "$n" || return
    check "layout $n: one run of the service exits 0" layouts_run || return
    while read -r -u 3 name size _; do
        check "layout $n: $name: the picture is $size and $BACKEND shows it" layouts_picture "$n" "$name" "${size%@*}" || continue
        check "layout $n: grim -o $name" screenshot "$name" "$OUT/layout-$n-$name.png" || continue
        check "layout $n: $name: the screenshot shows the whole picture 1:1 (compare.js)" \
            indented gjs -m "$HERE/compare.js" "$OUT/layout-$n-$name-picture.png" "$OUT/layout-$n-$name.png"
        check "layout $n: $name: the map square is not cut, and it is centered (fill-box)" \
            indented gjs -m "$HERE/probe.js" fill-box "$OUT/layout-$n-$name.png" "${size#*@}"
    done 3< "$OUT/layout-$n-outputs.txt"
    layouts_bar "$n"
}

check "the program is installed" ensure_installed
user_systemctl stop "$TIMER"
check "no run of the service is active (30 s)" wait_idle
for layouts_n in ${WAYLAND_TEST_LAYOUTS:-1 2 3 4 5}; do
    layouts_one "$layouts_n"
done
# Back to layout 1 for the next scenarios.
layout_set 1
check "layout 1 again: $COMPOSITOR_TITLE and $BACKEND have the output and its size (10 s)" \
    wait_outputs "$OUTPUT1 1920x1080@1"
user_systemctl start "$TIMER"
