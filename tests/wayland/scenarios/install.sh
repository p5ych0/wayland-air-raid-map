# SPDX-License-Identifier: MIT
# shellcheck shell=bash
# Scenario: install (spec 7.3, plan Task 11). Sourced by session-sway.sh.
# The session is a Sway without graphical-session.target, and the user manager does
# not have the session variables. The real install.sh runs in the session, as the
# test user does it in a terminal.
# Checks: install.sh exits 0 and shows the start line for Sway; the timer is active;
# the timer starts 3 runs and they exit 0 (systemd properties and journalctl --user -u
# wayland-air-raid-map); awww shows the picture of the last run on HEADLESS-1; the
# screenshot (grim -o HEADLESS-1) shows that picture (compare.js).
# Files: install.stdout, install.stderr, install-picture.png, install-shot.png,
# install-journal.txt.

install_start_line() {
    local expected
    expected="Add this line to ~/.config/sway/config. It starts the map at each login (the timer runs now):
    exec $TEST_HOME/.local/share/$APP/start"
    ! grep -q '^No start line is necessary' "$OUT/install.stdout" &&
        [ "$(grep -A1 -xF 'Add this line to ~/.config/sway/config. It starts the map at each login (the timer runs now):' "$OUT/install.stdout")" = "$expected" ]
}

install_run() {
    in_session /repo/install.sh > "$OUT/install.stdout" 2> "$OUT/install.stderr"
}

install_three_runs() {
    local n rec before=$1
    for n in 1 2 3; do
        rec=$(wait_run "$SERVICE" "$before" 45) || return 1
        echo "#   run $n: $rec"
        result_is "$rec" success || return 1
        # MemoryMax= applies only if the memory controller counts the run.
        [[ $(field "$rec" peak) =~ ^[0-9]+$ ]] || { echo "#   no MemoryPeak: the memory controller does not apply"; return 1; }
        before=$(awk '{ print $2 }' <<< "$rec")
    done
}

# The journal of the service since the install: 3 good runs or more, and no failure.
install_journal() {
    local good
    user_journal -o short-iso-precise --since "@$1" -u "$APP" > "$OUT/install-journal.txt" 2>&1 || return 1
    sed 's/^/#   journal: /' "$OUT/install-journal.txt" | tail -n 12
    good=$(grep -c "Finished Air raid map wallpaper update" "$OUT/install-journal.txt")
    echo "#   good runs in the journal: $good"
    [ "$good" -ge 3 ] && ! grep -qE 'Failed|failed|status=[1-9]' "$OUT/install-journal.txt"
}

install_shows_picture() {
    local picture now
    picture=$(state_value wanted HEADLESS-1 | tr -d '"')
    now=$(shown HEADLESS-1)
    echo "#   state: $picture; awww query: $now"
    [ -n "$picture" ] && [ "$picture" != null ] && [ "$picture" = "$now" ] && cp "$picture" "$OUT/install-picture.png"
}

install_since=$(date +%s)
install_before=$(invocation "$SERVICE")
check "the program is not installed before the install" test ! -e "$UNITDIR/$TIMER"
check "graphical-session.target is not active (a session without the target)" \
    test "$(user_systemctl is-active graphical-session.target)" != active
check "install.sh exits 0" install_run
sed 's/^/#   install: /' "$OUT/install.stdout" "$OUT/install.stderr"
check "install.sh shows the start line for Sway" install_start_line
check "the timer is active" test "$(user_systemctl is-active "$TIMER")" = active
check "the timer starts 3 runs; each exits 0 and has a MemoryPeak" install_three_runs "$install_before"
check "journalctl --user -u $APP: 3 good runs, no failure" install_journal "$install_since"
check "awww shows the picture of the last run on HEADLESS-1" install_shows_picture
check "grim -o HEADLESS-1 succeeds" screenshot HEADLESS-1 "$OUT/install-shot.png"
check "the screenshot shows the picture (compare.js)" \
    indented gjs -m "$HERE/compare.js" "$OUT/install-picture.png" "$OUT/install-shot.png"
