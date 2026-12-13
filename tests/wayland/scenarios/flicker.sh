# SPDX-License-Identifier: MIT
# shellcheck shell=bash
# Scenario: flicker (spec 5.6, "Risk: flicker"; spec 7.3). Sourced by session-lib.sh.
# FLICKER_RUNS forced updates (default 100) on one 1920x1080 output (OUTPUT1), with
# AIR_RAID_MAP_LABEL_MODE=updated. The fixture server sends a red and a yellow alert
# in turn, so each run draws the square of the map in the other color.
# During each update, a sampler takes a 1x1 screenshot (grim -g) of a point inside
# the square every 50 ms: from before the run starts (the run starts after the first
# sample, which must come within 5 s) until 1 s after the run ends.
# Pass criteria of spec 5.6, for each update:
#   - the new color appears within 2 s after the updater wrote the picture (the time
#     of the picture file that the state names after the run: awww keeps one file
#     name, hyprpaper gets a new file at each update);
#   - each sample is the old color or the new color: no black, empty or background
#     frame, no other color;
#   - after the first sample of the new color, no sample of the old color;
#   - each sample has RGB data: a failed capture fails the update ("capture failed");
#   - the run exits 0.
# All updates must pass.
# WAYLAND_TEST_FLICKER_RULE=one-black (for hyprpaper with the in-place fix): the same
# criteria, but an update can have one (0,0,0) sample (the black background of
# hyprpaper for one frame). Other wrong colors, for example the Hyprland background
# (17,17,17) or a blend of the two pictures, still fail the update. The scenario
# prints how many updates had the (0,0,0) sample. Without the variable, no wrong
# sample is allowed (awww).
# The timer is stopped during the scenario; it starts again at the end.
# WAYLAND_TEST_FLICKER_INFO=1 (info mode, for hyprpaper 0.8.5 in fade mode): the label
# mode is the one of the install (fade mode: unchanged), not updated. The updates are
# forced as above. The counts of the pass criteria are "#" lines only, with one line for
# each update that has samples of another color (all their colors). The only check is
# that no update has a (0,0,0) sample: the black background of hyprpaper.
# Files: flicker-samples/<n>.txt ("<ms> <r> <g> <b>" lines), flicker.txt (one line
# for each update).

flicker_n=${FLICKER_RUNS:-100}
flicker_red='207 70 85'
flicker_yellow='198 146 53'
flicker_dir=/tmp/flicker
flicker_last=0
flicker_info=${WAYLAND_TEST_FLICKER_INFO:-}
flicker_rule=${WAYLAND_TEST_FLICKER_RULE:-}
# The number of other colors that an update line lists: all of them in info mode.
flicker_list=3
[ "$flicker_info" != 1 ] || flicker_list=1000

# flicker_sampler <file> <stop file> <x> <y>: runs in the session until the stop file exists.
flicker_sampler() {
    # shellcheck disable=SC2016 # The script is for the inner shell.
    in_session bash -c '
        stop=$1 region=$2
        # A failed grim gives a line with no RGB data: flicker_judge fails the update.
        set -o pipefail
        next=$(date +%s%3N)
        while [ ! -e "$stop" ]; do
            rgb=$(grim -g "$region" -t ppm - | tail -c 3 | od -An -tu1) || rgb=
            echo "$(date +%s%3N) $rgb"
            next=$((next + 50))
            wait=$((next - $(date +%s%3N)))
            if [ $wait -gt 0 ]; then sleep "0.$(printf %03d "$wait")"; else next=$(date +%s%3N); fi
        done' sh "$2" "$3,$4 1x1" > "$1"
}

# flicker_first_sample <samples>: waits until the sampler wrote its first line. Deadline 5 s.
flicker_first_sample() {
    local i
    for ((i = 0; i < 100; i++)); do
        [ -s "$1" ] && return 0
        sleep 0.05
    done
    return 1
}

# flicker_judge <samples> <written ms>: prints "pass|fail <details>".
flicker_judge() {
    awk -v red="$flicker_red" -v yellow="$flicker_yellow" -v written="$2" -v list="$flicker_list" -v rule="$flicker_rule" '
        function near(c, k, i) { split(c, k, " "); for (i = 1; i <= 3; i++) if ($(i + 1) - k[i] > 12 || k[i] - $(i + 1) > 12) return 0; return 1 }
        function color() { return near(red) ? "red" : near(yellow) ? "yellow" : "other" }
        # A line without exactly one RGB value: the capture failed (grim gave no picture).
        NF == 0 { next }
        NF != 4 { captures++; if (captures <= 3) bad = bad sprintf(" [capture failed at %d]", $1 - written); next }
        NF == 4 {
            n++
            c = color()
            if (n == 1) { old = c; next_color = old == "red" ? "yellow" : "red" }
            if ($2 == 0 && $3 == 0 && $4 == 0) black++
            if (c == "other") { others++; if (others <= list) bad = bad sprintf(" [%s %s %s at %d]", $2, $3, $4, $1 - written) }
            else if (c == next_color) { if (!first) first = $1; news++; last = c }
            else { if (first) back++; last = c }
        }
        END {
            delay = first ? first - written : -1
            # one-black: one (0,0,0) sample is allowed, and no other wrong sample.
            wrong = rule == "one-black" ? (others - black > 0 || black > 1) : others > 0
            ok = n > 0 && old != "other" && first && delay <= 2000 && !wrong && !back && last == next_color && !captures
            printf "%s old=%s new=%s samples=%d new_samples=%d delay_ms=%d other=%d back=%d capture_failed=%d black=%d%s\n",
                ok ? "pass" : "fail", old, next_color, n, news, delay, others, back, captures, black, bad
        }' "$1"
}

flicker_update() {
    local i=$1 samples=$flicker_dir/$1.txt stop=$flicker_dir/$1.stop pid code=0 written verdict started picture
    flicker_sampler "$samples" "$stop" "${flicker_point% *}" "${flicker_point#* }" &
    pid=$!
    if ! flicker_first_sample "$samples"; then
        as_user_bare touch "$stop"
        wait "$pid"
        echo "$i fail no-sample-in-5-s" >> "$OUT/flicker.txt"
        return 1
    fi
    # systemd refuses a 6th start of a unit in 10 s (StartLimitBurst=5), fails the unit
    # and starts the failure unit. The timer starts a run every 30 s, so keep the forced
    # starts at least 2.1 s apart.
    while [ "$(date +%s%3N)" -lt $((flicker_last + 2100)) ]; do sleep 0.05; done
    started=$(date +%s%3N)
    flicker_last=$started
    force_run > /dev/null || code=$?
    picture=$(picture_of "$OUTPUT1")
    written=$(stat -c %.3Y "$picture" 2> /dev/null | tr -d .)
    sleep 1
    as_user_bare touch "$stop"
    wait "$pid"
    cp "$samples" "$OUT/flicker-samples/$i.txt"
    verdict=$(flicker_judge "$samples" "${written:-0}")
    [ $code -eq 0 ] || verdict="fail run-status=$code ${verdict#* }"
    [ -n "$written" ] && [ "$written" -ge "$started" ] || verdict="fail picture-not-written ${verdict#* }"
    echo "$i $verdict written_after_start_ms=$((${written:-0} - started))" >> "$OUT/flicker.txt"
    [ "${verdict%% *}" = pass ]
}

flicker_all() {
    local i passed=0 failed=0
    : > "$OUT/flicker.txt"
    for ((i = 1; i <= flicker_n; i++)); do
        if flicker_update "$i"; then passed=$((passed + 1)); else failed=$((failed + 1)); fi
    done
    [ "$flicker_info" = 1 ] || grep -v ' pass ' "$OUT/flicker.txt" | head -n 5 | sed 's/^/#   failed update /'
    awk '{ for (k = 2; k <= NF; k++) if ($k ~ /^delay_ms=/) { split($k, a, "="); if (a[2] > max) max = a[2]; sum += a[2]; n++ }
           for (k = 2; k <= NF; k++) if ($k ~ /^samples=/) { split($k, a, "="); s += a[2] } }
         END { if (n) printf "#   delay from the picture write to the first new frame: mean %d ms, max %d ms; %d samples\n", sum / n, max, s }' \
        "$OUT/flicker.txt"
    # Info mode: the pass and fail of the judge do not apply.
    if [ "$flicker_info" = 1 ]; then
        flicker_info_counts
        return
    fi
    echo "#   $passed of $flicker_n updates pass"
    [ "$flicker_rule" != one-black ] ||
        echo "#   rule one-black: $(grep -c ' black=[1-9]' "$OUT/flicker.txt") updates had a (0,0,0) sample"
    [ "$failed" -eq 0 ] && [ "$passed" -eq "$flicker_n" ]
}

# Info mode: for each update with other samples, their colors ("[r g b at <ms after the
# write>]"); the counts of the other samples; the check for (0,0,0) samples.
flicker_info_counts() {
    awk '/ other=[1-9]/ { n = split($0, f, " \\["); line = ""; for (k = 2; k <= n; k++) line = line " [" f[k]; sub(/ written_after_start_ms=.*/, "", line)
                         match($0, / other=[0-9]+/); printf "#   update %s: %s samples of another color:%s\n", $1, substr($0, RSTART + 7, RLENGTH - 7), line }
         { for (k = 2; k <= NF; k++) if (split($k, a, "=") == 2 && a[1] ~ /^(other|back|capture_failed|black)$/) { sum[a[1]] += a[2]; if (a[1] == "black" && a[2] > 0) black_updates++; if (a[1] == "other" && a[2] > 0) other_updates++ } }
         END { printf "#   info: %d samples of another color in %d updates; %d samples of the old color after the new one; %d failed captures\n", sum["other"], other_updates, sum["back"], sum["capture_failed"]
               printf "#   info: %d samples (0,0,0) in %d updates\n", sum["black"], black_updates
               exit sum["black"] > 0 }' "$OUT/flicker.txt"
}

flicker_setup() {
    case $flicker_rule in
        '' | one-black) ;;
        *) echo "#   WAYLAND_TEST_FLICKER_RULE must be empty or one-black"; return 1 ;;
    esac
    layout_set 1 || return 1
    wait_outputs "$OUTPUT1 1920x1080@1" || return 1
    if [ "$flicker_info" = 1 ]; then
        user_systemctl unset-environment AIR_RAID_MAP_LABEL_MODE || return 1
        echo "#   info mode: the label mode of the install; fade marker: $(test -e "$APPDIR/allow-hyprpaper-fade" && echo yes || echo no)"
    else
        user_systemctl set-environment AIR_RAID_MAP_LABEL_MODE=updated || return 1
    fi
    fixture flip || return 1
    rm -rf "$flicker_dir" "$OUT/flicker-samples"
    mkdir -m 1777 "$flicker_dir"
    mkdir -p "$OUT/flicker-samples"
    # The point inside the square, clear of the threat markers.
    flicker_point=$(gjs -m "$HERE/probe.js" point 1920 1080 24 50.5) || return 1
    echo "#   sample point (${flicker_point/ /, })"
    # The first picture for this layout.
    force_run > /dev/null || return 1
    flicker_last=$(date +%s%3N)
}

check "the program is installed" ensure_installed
user_systemctl stop "$TIMER"
if [ "$flicker_info" = 1 ]; then
    check "set up: one 1920x1080 output, the label mode of the install, the data changes at each run" flicker_setup
    check "$flicker_n updates (info mode): no (0,0,0) sample" flicker_all
else
    check "set up: one 1920x1080 output, label mode updated, the data changes at each run" flicker_setup
    if [ "$flicker_rule" = one-black ]; then
        check "$flicker_n updates in a row: the new picture within 2 s, no other frame between the pictures except one (0,0,0) frame" flicker_all
    else
        check "$flicker_n updates in a row: the new picture within 2 s, no other frame between the pictures" flicker_all
    fi
fi
fixture same
user_systemctl unset-environment AIR_RAID_MAP_LABEL_MODE
user_systemctl start "$TIMER"
