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
# The timer is stopped during the scenario; it starts again at the end.
# Files: flicker-samples/<n>.txt ("<ms> <r> <g> <b>" lines), flicker.txt (one line
# for each update).

flicker_n=${FLICKER_RUNS:-100}
flicker_red='207 70 85'
flicker_yellow='198 146 53'
flicker_dir=/tmp/flicker
flicker_last=0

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
    awk -v red="$flicker_red" -v yellow="$flicker_yellow" -v written="$2" '
        function near(c, k, i) { split(c, k, " "); for (i = 1; i <= 3; i++) if ($(i + 1) - k[i] > 12 || k[i] - $(i + 1) > 12) return 0; return 1 }
        function color() { return near(red) ? "red" : near(yellow) ? "yellow" : "other" }
        # A line without exactly one RGB value: the capture failed (grim gave no picture).
        NF == 0 { next }
        NF != 4 { captures++; if (captures <= 3) bad = bad sprintf(" [capture failed at %d]", $1 - written); next }
        NF == 4 {
            n++
            c = color()
            if (n == 1) { old = c; next_color = old == "red" ? "yellow" : "red" }
            if (c == "other") { others++; if (others <= 3) bad = bad sprintf(" [%s %s %s at %d]", $2, $3, $4, $1 - written) }
            else if (c == next_color) { if (!first) first = $1; news++; last = c }
            else { if (first) back++; last = c }
        }
        END {
            delay = first ? first - written : -1
            ok = n > 0 && old != "other" && first && delay <= 2000 && !others && !back && last == next_color && !captures
            printf "%s old=%s new=%s samples=%d new_samples=%d delay_ms=%d other=%d back=%d capture_failed=%d%s\n",
                ok ? "pass" : "fail", old, next_color, n, news, delay, others, back, captures, bad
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
    grep -v ' pass ' "$OUT/flicker.txt" | head -n 5 | sed 's/^/#   failed update /'
    awk '{ for (k = 2; k <= NF; k++) if ($k ~ /^delay_ms=/) { split($k, a, "="); if (a[2] > max) max = a[2]; sum += a[2]; n++ }
           for (k = 2; k <= NF; k++) if ($k ~ /^samples=/) { split($k, a, "="); s += a[2] } }
         END { if (n) printf "#   delay from the picture write to the first new frame: mean %d ms, max %d ms; %d samples\n", sum / n, max, s }' \
        "$OUT/flicker.txt"
    echo "#   $passed of $flicker_n updates pass"
    [ "$failed" -eq 0 ] && [ "$passed" -eq "$flicker_n" ]
}

flicker_setup() {
    layout_set 1 || return 1
    wait_outputs "$OUTPUT1 1920x1080@1" || return 1
    user_systemctl set-environment AIR_RAID_MAP_LABEL_MODE=updated || return 1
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
check "set up: one 1920x1080 output, label mode updated, the data changes at each run" flicker_setup
check "$flicker_n updates in a row: the new picture within 2 s, no other frame between the pictures" flicker_all
fixture same
user_systemctl unset-environment AIR_RAID_MAP_LABEL_MODE
user_systemctl start "$TIMER"
