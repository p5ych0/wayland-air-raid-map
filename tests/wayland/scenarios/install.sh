# SPDX-License-Identifier: MIT
# shellcheck shell=bash
# Scenario: install (spec 5.8, 7.3, plan Tasks 11 and 12). Sourced by session-lib.sh.
# The session is the login of the compositor (start_session):
# - SESSION_TARGET=0 (Sway): no graphical-session.target, and the user manager does not
#   have the session variables. install.sh must show the start line.
# - SESSION_TARGET=1 (Hyprland, niri): the compositor starts graphical-session.target
#   and gives its variables to the user manager. install.sh must say that no start
#   line is necessary (spec 5.8, step 2).
# The real install.sh runs in the session, as the test user does it in a terminal.
# Checks: install.sh exits 0 and shows the start line decision; the timer is active;
# the timer starts 3 runs and they exit 0 (systemd properties and journalctl --user -u
# wayland-air-raid-map); the wallpaper program shows the picture of the last run on
# OUTPUT1; the screenshot (grim -o OUTPUT1) shows that picture (compare.js).
# The install gets the arguments of WAYLAND_TEST_INSTALL_ARGS (session-lib.sh).
# WAYLAND_TEST_EXPECT_REFUSAL=1: the wallpaper program is a hyprpaper without the in-place
# fix (0.8.5), and WAYLAND_TEST_INSTALL_ARGS has no --allow-hyprpaper-fade. The checks are
# then: install.sh exits 1, it shows the refusal "<hyprpaper> shows a short fade at each
# change of the map. Choose one: ..." with --allow-hyprpaper-fade, and nothing is
# installed.
# Files: install.stdout, install.stderr, install-picture.png, install-shot.png,
# install-journal.txt.

install_start_line() {
    local expected
    expected="Add this line to $START_FILE. It starts the map at each login (the timer runs now):
    $START_LINE"
    ! grep -q '^No start line is necessary' "$OUT/install.stdout" &&
        [ "$(grep -A1 -xF "Add this line to $START_FILE. It starts the map at each login (the timer runs now):" "$OUT/install.stdout")" = "$expected" ]
}

install_no_start_line() {
    grep -qxF 'No start line is necessary: graphical-session.target is active; the timer starts with it.' "$OUT/install.stdout" &&
        ! grep -q '^Add this line' "$OUT/install.stdout"
}

# The compositor gave its variables to the user manager (spec 5.8, step 2).
install_manager_has() {
    local variable
    case $COMPOSITOR in
        hyprland) variable=HYPRLAND_INSTANCE_SIGNATURE ;;
        sway) variable=SWAYSOCK ;;
        niri) variable=NIRI_SOCKET ;;
    esac
    user_systemctl show-environment | grep -q "^$variable="
}

install_run() {
    in_session /repo/install.sh "${INSTALL_ARGS[@]}" > "$OUT/install.stdout" 2> "$OUT/install.stderr"
}

install_refused() {
    local code=0
    install_run || code=$?
    echo "#   install.sh exit status: $code"
    [ "$code" = 1 ]
}

# The refusal of resolveHyprpaper (backends/index.js), on stderr.
install_refusal_text() {
    grep -qE '^wayland-air-raid-map: hyprpaper .* shows a short fade at each change of the map\. Choose one: ' "$OUT/install.stderr" &&
        grep -qF -- 'run ./install.sh --allow-hyprpaper-fade to accept the fade' "$OUT/install.stderr"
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
    picture=$(picture_of "$OUTPUT1")
    now=$(shown "$OUTPUT1")
    echo "#   state: $picture; $BACKEND: $now"
    [ -n "$picture" ] && [ "$picture" != null ] && [ "$picture" = "$now" ] && cp "$picture" "$OUT/install-picture.png"
}

install_since=$(date +%s)
install_before=$(invocation "$SERVICE")
check "the program is not installed before the install" test ! -e "$UNITDIR/$TIMER"
if [ "$SESSION_HAS_TARGET" = 1 ]; then
    check "graphical-session.target is active (the login of $COMPOSITOR_TITLE starts it)" \
        test "$(user_systemctl is-active graphical-session.target)" = active
    check "the user manager has the variable of $COMPOSITOR_TITLE" install_manager_has
else
    check "graphical-session.target is not active (a session without the target)" \
        test "$(user_systemctl is-active graphical-session.target)" != active
fi
if [ "${WAYLAND_TEST_EXPECT_REFUSAL:-}" = 1 ]; then
    check "install.sh exits 1 (hyprpaper without the in-place fix, no --allow-hyprpaper-fade)" install_refused
    sed 's/^/#   install: /' "$OUT/install.stdout" "$OUT/install.stderr"
    check "install.sh shows the fade refusal with --allow-hyprpaper-fade" install_refusal_text
    check "the program is not installed after the refusal" test ! -e "$UNITDIR/$TIMER"
    return 0
fi
check "install.sh exits 0" install_run
sed 's/^/#   install: /' "$OUT/install.stdout" "$OUT/install.stderr"
if [ "$SESSION_HAS_TARGET" = 1 ]; then
    check "install.sh says that no start line is necessary" install_no_start_line
else
    check "install.sh shows the start line for $COMPOSITOR_TITLE" install_start_line
fi
check "the timer is active" test "$(user_systemctl is-active "$TIMER")" = active
check "the timer starts 3 runs; each exits 0 and has a MemoryPeak" install_three_runs "$install_before"
check "journalctl --user -u $APP: 3 good runs, no failure" install_journal "$install_since"
check "$BACKEND shows the picture of the last run on $OUTPUT1" install_shows_picture
check "grim -o $OUTPUT1 succeeds" screenshot "$OUTPUT1" "$OUT/install-shot.png"
check "the screenshot shows the picture (compare.js)" \
    indented gjs -m "$HERE/compare.js" "$OUT/install-picture.png" "$OUT/install-shot.png"
