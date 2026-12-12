# SPDX-License-Identifier: MIT
# shellcheck shell=bash
# Scenario: the session ends (spec 5.4, step 0; spec 5.7; spec 7.3). Sourced by
# session-sway.sh. Two cases:
#   TERM  Sway gets SIGTERM, as at a normal exit; Sway deletes its socket.
#   KILL  Sway gets SIGKILL, as at a crash; the socket file stays, but nothing
#         listens on it. Before this case, a new session starts with the start line
#         in the Sway config ("exec ~/.local/share/wayland-air-raid-map/start"), so
#         that the timer runs with the variables of that session.
# In each case, the session ends right after a timer run. Within 35 s the next timer
# run finds that the session ended, writes "the session ended" to the journal, exits 0
# and stops the timer. No run fails, and the failure unit does not run.
# Files: session-end-TERM-journal.txt, session-end-KILL-journal.txt.

# session_end_timer_stops <end ms>: the timer is inactive within 35 s on the wall clock
# from <end ms> (date +%s%3N at the signal to Sway). Prints the measured time.
session_end_timer_stops() {
    local now state
    while :; do
        state=$(user_systemctl is-active "$TIMER")
        now=$(date +%s%3N)
        if [ "$state" = inactive ]; then
            echo "#   timer inactive $(session_end_seconds $((now - $1))) s after the signal"
            [ $((now - $1)) -le 35000 ]
            return
        fi
        [ $((now - $1)) -le 35000 ] || break
        sleep 0.25
    done
    echo "#   timer state $state $(session_end_seconds $((now - $1))) s after the signal"
    return 1
}

session_end_seconds() {
    printf '%d.%03d' $(($1 / 1000)) $(($1 % 1000))
}

# Sway is gone: test-sway.service is not active and the process does not exist.
# Deadline 10 s.
session_end_sway_gone() {
    local i
    for ((i = 0; i < 40; i++)); do
        [ "$(prop test-sway.service ActiveState)" != active ] && ! kill -0 "$1" 2> /dev/null && return 0
        sleep 0.25
    done
    echo "#   test-sway.service: $(prop test-sway.service ActiveState) 10 s after SIGKILL"
    return 1
}

session_end_timer_active() {
    local i
    for ((i = 0; i < 40; i++)); do
        [ "$(user_systemctl is-active "$TIMER")" = active ] && return 0
        sleep 0.25
    done
    return 1
}

# session_end_journal <signal> <since>
session_end_journal() {
    user_journal -o short-iso-precise --since "@$2" -u "$APP" -u "$FAILED" > "$OUT/session-end-$1-journal.txt" 2>&1 ||
        return 1
    sed 's/^/#   journal: /' "$OUT/session-end-$1-journal.txt"
}

session_end_failed() {
    ! grep -qE 'Failed|failed|status=[1-9]' "$OUT/session-end-$1-journal.txt" &&
        ! grep -q "$FAILED" "$OUT/session-end-$1-journal.txt"
}

# The next timer run of the session exits 0. Ending the session right after it
# gives the longest wait: the run after the end comes about 30 s later.
session_end_one_run() {
    local rec
    rec=$(wait_run "$SERVICE" "$(invocation "$SERVICE")" 40) || return 1
    echo "#   $rec"
    result_is "$rec" success
}

# session_end_case <TERM | KILL>
session_end_case() {
    local signal=$1 since socket=$SWAYSOCK ended pid=$SWAY_PID
    check "$signal: the timer is active before the end of the session" test "$(user_systemctl is-active "$TIMER")" = active
    check "$signal: a timer run of the session exits 0" session_end_one_run
    # journalctl --since has whole seconds: it can show some lines of the run before.
    since=$(date +%s)
    ended=$(date +%s%3N)
    if [ "$signal" = TERM ]; then
        check "TERM: Sway stops after SIGTERM" stop_session
        check "TERM: Sway is gone, and its socket too" test ! -e "$socket"
    else
        kill -KILL "$pid"
        check "KILL: Sway is gone" session_end_sway_gone "$pid"
        check "KILL: the socket file of Sway stays" test -S "$socket"
        SWAY_PID=
    fi
    check "$signal: within 35 s the timer is inactive" session_end_timer_stops "$ended"
    check "$signal: journalctl --user: the units of the program" session_end_journal "$signal" "$since"
    check "$signal: the journal has 'the session ended'" grep -q 'the session ended' "$OUT/session-end-$signal-journal.txt"
    check "$signal: no run failed, and the failure unit did not run" session_end_failed "$signal"
}

check "the program is installed" ensure_installed
session_end_case TERM
check "KILL: log in again with the start line in the Sway config" \
    start_session "exec $TEST_HOME/.local/share/$APP/start"
check "KILL: the start line starts the timer" session_end_timer_active
session_end_case KILL
