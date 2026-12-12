# SPDX-License-Identifier: MIT
# shellcheck shell=bash
# Scenario: the user manager has no compositor variable, as in a KDE Plasma or GNOME
# session of the same user (spec 5.7). The timer fires, systemd skips the run
# (ConditionEnvironment=), and the failure unit does not start. Then the variables come
# back, and the next run works. Sourced by session-lib.sh. File: no-compositor-journal.txt.
nc_skipped() {
    local i
    for ((i = 0; i < 160; i++)); do
        [ "$(invocation "$SERVICE")" != "$nc_before" ] && return 1
        [ "$(prop "$SERVICE" ConditionResult)" = no ] && return 0
        sleep 0.25
    done
    return 1
}
nc_next_run_ok() {
    local rec
    rec=$(wait_run "$SERVICE" "$nc_before" 45) && echo "#   $rec" && result_is "$rec" success
}
check "the program is installed" ensure_installed
nc_saved=$(user_systemctl show-environment | grep -E '^(HYPRLAND_INSTANCE_SIGNATURE|SWAYSOCK|NIRI_SOCKET)=')
nc_since=$(date +%s)
user_systemctl unset-environment HYPRLAND_INSTANCE_SIGNATURE SWAYSOCK NIRI_SOCKET
wait_idle
nc_before=$(invocation "$SERVICE") nc_failed=$(invocation "$FAILED")
check "the timer fires and systemd skips the run (ConditionResult=no, no new run)" nc_skipped
check "the failure unit does not start" test "$(invocation "$FAILED")" = "$nc_failed"
user_journal -o short-iso-precise --since "@$nc_since" -u "$APP" -u "$APP-failed" -p debug > "$OUT/no-compositor-journal.txt"
indented grep -i 'skip\|fail' "$OUT/no-compositor-journal.txt"
# The log level of the skip line (job.c: a skipped start job logs at LOG_INFO, 6).
indented user_journal --since "@$nc_since" -u "$APP" -g skipped -o verbose | grep -E 'PRIORITY=|MESSAGE='
check "the journal has no failure" test "$(grep -cE 'Failed|status=[1-9]|Triggering' "$OUT/no-compositor-journal.txt")" = 0
# shellcheck disable=SC2086 # One NAME=value in a line, without spaces.
user_systemctl set-environment $nc_saved
check "with the variables back, the next timer run exits 0" nc_next_run_ok
