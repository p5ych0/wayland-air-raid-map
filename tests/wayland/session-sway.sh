#!/bin/bash
# SPDX-License-Identifier: MIT
# Runs as root inside the test container, where systemd is PID 1
# (tests/wayland/run.sh starts it with podman exec). Adapted from
# gnome-air-raid-map 0.1.1 tests/gnome/session-systemd.sh.
# The test user "tester" has linger, so systemd starts its user manager and its
# session D-Bus at boot. This script starts the fixture server, logs in (a headless
# Sway of tester, started under the user manager, with "exec awww-daemon" in its
# config), sets a known wallpaper, and then sources each scenarios/<name>.sh in the
# given order. The scenarios share the container and the session: install comes first,
# uninstall last. A scenario can log out and log in again (start_session).
# Sway runs as the user unit test-sway.service, as a login from a text console: no
# graphical-session.target, and no import of the session variables into the user
# manager.
# Usage: session-sway.sh <backend> <scenario ...>
# Output: TAP lines without numbers ("ok - <scenario>: <check>", "not ok - ...",
# "# ..."); run.sh numbers them and adds the plan line.
#
# The scenarios can use these functions and variables:
#   check <name> <command ...>     prints "ok - <scenario>: <name>" if the command exits 0,
#                                  else "not ok - ..."; the scenario then fails
#   indented <command ...>         the output of the command as "#" lines; keeps its status
#   as_user_bare <command ...>     a command as tester, with only HOME, PATH,
#                                  XDG_RUNTIME_DIR and DBUS_SESSION_BUS_ADDRESS
#   in_session <command ...>       a command as tester, with the environment that Sway
#                                  gives the programs that it starts (a terminal in Sway)
#   user_systemctl, user_journal   systemctl --user, journalctl --user --no-pager of tester
#   start_session [<config line> ...]
#                                  log in: start Sway with the config, wait for awww
#   stop_session                   log out: SIGTERM to Sway, wait until it is gone (10 s;
#                                  fails after that)
#   sway_running                   true if the Sway of the session runs
#   swaymsg_ <args ...>            swaymsg in the session
#   screenshot <output> <file>     grim -o <output>, saved to <file>
#   shown <output>                 the file that awww shows on the output (awww query)
#   awww_outputs                   "<name> <W>x<H>@<scale>" (logical size) for each output
#                                  of awww-daemon
#   wait_awww <"<name> <W>x<H>@<scale>" ...>
#                                  waits until awww-daemon has these outputs (10 s)
#   prop <unit> <property>, invocation <unit>
#   wait_run <unit> <old invocation> <seconds>
#                                  waits for a run that is not <old invocation> to end;
#                                  prints its record line (also in $OUT/runs.txt)
#   wait_idle                      waits until no run of the service is active (30 s;
#                                  fails after that; force_run then fails)
#   force_run                      starts one run of the service now, waits for its end,
#                                  exits with the status of the run, prints one line
#   ensure_installed               installs the program if it is not installed
#   state_value <key ...>          a value of the state file of the updater, as JSON
#   fixture <same | flip>          rewrites the data of the fixture server
#   APP SERVICE TIMER FAILED APPDIR UNITDIR RUNDIR STATEFILE KNOWN KNOWN_RGB API
#   TEST_USER TEST_UID TEST_HOME TEST_RUNTIME OUT HERE SCENARIO BACKEND
#   SWAY_PID SWAYSOCK WAYLAND_DISPLAY (of the current session)
# The scenarios use these variables and functions; shellcheck does not see that.
# shellcheck disable=SC2034,SC2120,SC2329
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
OUT=/out
BACKEND=${1:?usage: session-sway.sh <backend> <scenario ...>}
shift
SCENARIOS=("$@")

TEST_USER=tester
TEST_UID=$(id -u "$TEST_USER") || exit 1
TEST_HOME=$(getent passwd "$TEST_USER" | cut -d: -f6)
TEST_RUNTIME=/run/user/$TEST_UID
APP=wayland-air-raid-map
SERVICE=$APP.service
TIMER=$APP.timer
FAILED=$APP-failed.service
APPDIR=$TEST_HOME/.local/share/$APP
UNITDIR=$TEST_HOME/.config/systemd/user
RUNDIR=$TEST_RUNTIME/$APP
STATEFILE=$RUNDIR/state.json
PORT=8765
API=http://127.0.0.1:$PORT
FIXTURE=/srv/fixture
# The wallpaper from before the install: a solid picture.
KNOWN=/srv/known.png
KNOWN_RGB='58 107 53'
SESSION_ENV=()
SWAY_PID=
SWAYSOCK=
WAYLAND_DISPLAY=
SCENARIO=
SCENARIO_FAILED=0

as_user_bare() {
    runuser -u "$TEST_USER" -- env -i HOME="$TEST_HOME" PATH=/usr/local/bin:/usr/bin:/bin \
        XDG_RUNTIME_DIR="$TEST_RUNTIME" DBUS_SESSION_BUS_ADDRESS="unix:path=$TEST_RUNTIME/bus" "$@"
}

in_session() {
    runuser -u "$TEST_USER" -- env -i "${SESSION_ENV[@]}" "$@"
}

user_systemctl() {
    as_user_bare systemctl --user "$@"
}

user_journal() {
    as_user_bare journalctl --user --no-pager "$@"
}

check() {
    local name=$1
    shift
    if "$@"; then
        echo "ok - $SCENARIO: $name"
    else
        echo "not ok - $SCENARIO: $name"
        SCENARIO_FAILED=1
    fi
}

indented() {
    "$@" 2>&1 | sed 's/^/#   /'
    return "${PIPESTATUS[0]}"
}

prop() {
    user_systemctl show -p "$2" --value "$1"
}

invocation() {
    prop "$1" InvocationID
}

# One line for the last run of a unit, from its systemd properties.
RUN_PROPS=(InvocationID Result ExecMainStatus ExecMainStartTimestampMonotonic ExecMainExitTimestampMonotonic
    MemoryPeak CPUUsageNSec)
record() {
    local -A p=()
    local key value
    while IFS='=' read -r key value; do p[$key]=$value; done < <(user_systemctl show "${RUN_PROPS[@]/#/-p}" "$1")
    local start=${p[ExecMainStartTimestampMonotonic]:-0} end=${p[ExecMainExitTimestampMonotonic]:-0}
    printf '%s %s result=%s status=%s start_us=%s seconds=%s peak=%s cpu_ns=%s\n' \
        "$1" "${p[InvocationID]:--}" "${p[Result]:--}" "${p[ExecMainStatus]:--}" "$start" \
        "$(awk -v a="$start" -v b="$end" 'BEGIN { printf "%.2f", (b - a) / 1e6 }')" \
        "${p[MemoryPeak]:--}" "${p[CPUUsageNSec]:--}" | tee -a "$OUT/runs.txt"
}

# field <record> <name>: one value of a record line.
field() {
    sed -n "s/.* $2=\([^ ]*\).*/\1/p" <<< "$1"
}

result_is() {
    [ "$(field "$1" result)" = "$2" ] && [ "$(field "$1" status)" = 0 ]
}

# wait_run <unit> <old invocation> <seconds>
wait_run() {
    local unit=$1 old=$2 i id
    for ((i = 0; i < $3 * 4; i++)); do
        id=$(invocation "$unit")
        if [ -n "$id" ] && [ "$id" != "$old" ]; then
            case $(prop "$unit" ActiveState) in
                inactive | failed) record "$unit"; return 0 ;;
            esac
        fi
        sleep 0.25
    done
    echo "# timeout: no new run of $unit in $3 s" >&2
    return 1
}

wait_idle() {
    local i
    for ((i = 0; i < 120; i++)); do
        [ "$(prop "$SERVICE" ActiveState)" != activating ] && return 0
        sleep 0.25
    done
    return 1
}

# A run that starts after this call. systemctl start waits for the end of a oneshot run
# and fails if the run fails. When the timer is stopped, nothing holds the service unit,
# so systemd unloads it after the run and its properties (InvocationID) are empty; the
# status of systemctl start is then the result. Prints one line (also in $OUT/runs.txt).
force_run() {
    local code=0 started
    if ! wait_idle; then
        echo "$SERVICE forced status=timeout: a run stays activating for 30 s" | tee -a "$OUT/runs.txt"
        return 1
    fi
    started=$(date +%s%3N)
    user_systemctl start "$SERVICE" 2> /dev/null || code=$?
    echo "$SERVICE forced status=$code ms=$(($(date +%s%3N) - started))" | tee -a "$OUT/runs.txt"
    return $code
}

state_value() {
    gjs -m "$HERE/probe.js" state "$STATEFILE" "$@"
}

fixture() {
    gjs -m "$HERE/fixture.js" "$FIXTURE" "$1"
}

swaymsg_() {
    in_session swaymsg "$@"
}

# The compositor cannot write to /out (another owner): write to /tmp first.
screenshot() {
    local temporary
    temporary=$(as_user_bare mktemp --suffix=.png /tmp/shot-XXXXXX) || return 1
    in_session grim -o "$1" "$temporary" || { rm -f "$temporary"; return 1; }
    cp "$temporary" "$2"
    rm -f "$temporary"
}

# shown <output>: the file that awww shows on the output, from the text form of awww query.
shown() {
    in_session awww query | sed -n "s|^\(.*: \)\{0,1\}$1: .*currently displaying: image: \(.*\)$|\2|p" | tail -n 1
}

# The outputs of awww-daemon: "<name> <W>x<H>@<scale>", sorted. The size is in logical
# pixels after rotation (awww 0.12.1: 3840x2160 at scale 2 is 1920x1080@2). awww query
# lines are "[<namespace>: ]<name>: <W>x<H>, scale: <s>, currently displaying: ...".
awww_outputs() {
    in_session awww query |
        sed -n 's|^\(.*: \)\{0,1\}\([^ :]*\): \([0-9]*x[0-9]*\), scale: \([0-9.]*\),.*|\2 \3 \4|p' |
        awk '{ printf "%s %s@%g\n", $1, $2, $3 }' | sort
}

# wait_awww <"<name> <W>x<H>@<scale>" ...>: waits until awww-daemon has these outputs,
# with these logical sizes and scales, and no others. Sway sends a new output size to awww-daemon after swaymsg ends.
# Deadline 10 s.
wait_awww() {
    local i want got
    want=$(printf '%s\n' "$@" | sort)
    for ((i = 0; i < 40; i++)); do
        got=$(awww_outputs)
        [ "$got" = "$want" ] && return 0
        sleep 0.25
    done
    echo "#   awww outputs after 10 s: $(tr '\n' ',' <<< "$got") (expected: $(tr '\n' ',' <<< "$want"))"
    return 1
}

sway_running() {
    [ -n "$SWAY_PID" ] && kill -0 "$SWAY_PID" 2> /dev/null
}

# start_session [<config line> ...]: log in. The config has the line of the brief
# ("exec awww-daemon"), no Xwayland, one 1920x1080 output, and the extra lines.
start_session() {
    local i daemon
    as_user_bare mkdir -p "$TEST_HOME/.config/sway"
    as_user_bare sh -c 'printf "%s\n" "$@" > "$HOME/.config/sway/config"' sh \
        'xwayland disable' 'output HEADLESS-1 mode 1920x1080 scale 1' 'exec awww-daemon' "$@"
    user_systemctl reset-failed test-sway.service 2> /dev/null
    # A unit gets the environment of the user manager. After an install, that has the
    # variables of the last session (the start command imports them), and Sway would
    # reuse the old SWAYSOCK path. A login from a text console has none of them.
    as_user_bare systemd-run --user --quiet --unit=test-sway --collect \
        -E WLR_BACKENDS=headless -E WLR_RENDERER=pixman -E WLR_LIBINPUT_NO_DEVICES=1 \
        env -u SWAYSOCK -u WAYLAND_DISPLAY -u XDG_CURRENT_DESKTOP -u HYPRLAND_INSTANCE_SIGNATURE \
        -u NIRI_SOCKET sway || return 1
    for ((i = 0; i < 100; i++)); do
        SWAY_PID=$(prop test-sway.service MainPID)
        [ "$SWAY_PID" != 0 ] && [ -S "$TEST_RUNTIME/sway-ipc.$TEST_UID.$SWAY_PID.sock" ] && break
        sleep 0.1
    done
    SWAYSOCK=$TEST_RUNTIME/sway-ipc.$TEST_UID.$SWAY_PID.sock
    [ -S "$SWAYSOCK" ] || { echo "# Sway did not start" >&2; return 1; }
    # The environment that Sway gives to the programs that it starts: the one of awww-daemon.
    for ((i = 0; i < 100; i++)); do
        daemon=$(pgrep -u "$TEST_UID" -x -P "$SWAY_PID" awww-daemon | head -n 1)
        [ -z "$daemon" ] && daemon=$(pgrep -u "$TEST_UID" -x awww-daemon | head -n 1)
        [ -n "$daemon" ] && break
        sleep 0.1
    done
    [ -n "$daemon" ] || { echo "# awww-daemon did not start" >&2; return 1; }
    mapfile -d '' -t SESSION_ENV < "/proc/$daemon/environ"
    WAYLAND_DISPLAY=$(printf '%s\n' "${SESSION_ENV[@]}" | sed -n 's/^WAYLAND_DISPLAY=//p')
    for ((i = 0; i < 100; i++)); do
        in_session awww query > /dev/null 2>&1 && break
        sleep 0.1
    done
    in_session awww query > /dev/null 2>&1 || { echo "# awww query does not answer" >&2; return 1; }
    echo "# session: sway pid $SWAY_PID, SWAYSOCK $SWAYSOCK, WAYLAND_DISPLAY $WAYLAND_DISPLAY"
}

# Log out: Sway gets SIGTERM, as at a normal exit. awww-daemon is in its unit and stops too.
stop_session() {
    local i
    sway_running || return 0
    kill -TERM "$SWAY_PID"
    for ((i = 0; i < 100; i++)); do
        if [ "$(prop test-sway.service ActiveState)" != active ] && ! kill -0 "$SWAY_PID" 2> /dev/null; then
            SWAY_PID=
            return 0
        fi
        sleep 0.1
    done
    echo "# Sway (pid $SWAY_PID) does not stop in 10 s after SIGTERM" >&2
    return 1
}

# The known wallpaper, set as a user does before the install.
set_known_wallpaper() {
    in_session awww img --transition-type none "$KNOWN"
}

# Installs the program if it is not installed, and waits for the first run.
# WAYLAND_TEST_NO_INSTALL=1: do not install; the scenarios then show that their checks
# fail without the program (plan Task 11, step 2).
ensure_installed() {
    [ -e "$UNITDIR/$TIMER" ] && return 0
    if [ "${WAYLAND_TEST_NO_INSTALL:-}" = 1 ]; then
        echo "# not installed, and WAYLAND_TEST_NO_INSTALL=1"
        return 1
    fi
    echo "# not installed: installing first"
    in_session /repo/install.sh > "$OUT/$SCENARIO-install.stdout" 2> "$OUT/$SCENARIO-install.stderr" || {
        sed 's/^/#   /' "$OUT/$SCENARIO-install.stdout" "$OUT/$SCENARIO-install.stderr"
        return 1
    }
    force_run > /dev/null
}

wait_user_manager() {
    local i state=
    for ((i = 0; i < 120; i++)); do
        state=$(as_user_bare systemctl --user is-system-running 2> /dev/null)
        case $state in running | degraded) return 0 ;; esac
        sleep 0.5
    done
    echo "# the user manager of $TEST_USER does not answer (state: ${state:-none})" >&2
    return 1
}

# The user manager must be able to use the cpu and memory controllers, as on a real
# desktop: else MemoryMax= of the service does not apply. The controllers must be in
# cgroup.controllers of user@<uid>.service. The user manager adds them to its
# cgroup.subtree_control only when a unit needs them, so do not check that file.
delegated() {
    local i cgroup=/sys/fs/cgroup/user.slice/user-$TEST_UID.slice/user@$TEST_UID.service
    for ((i = 0; i < 20; i++)); do
        grep -qw memory "$cgroup/cgroup.controllers" 2> /dev/null &&
            grep -qw cpu "$cgroup/cgroup.controllers" && return 0
        sleep 0.5
    done
    return 1
}

setup() {
    wait_user_manager || return 1
    if ! delegated; then
        echo "# the user manager has no cpu and memory controllers: restarting user@$TEST_UID.service" >&2
        systemctl daemon-reload
        systemctl restart "user@$TEST_UID.service"
        wait_user_manager || return 1
        delegated || { echo "# the user manager of $TEST_USER has no cpu and memory controllers" >&2; return 1; }
    fi
    # The fixture server: a system service of the container.
    mkdir -p "$FIXTURE"
    fixture same || return 1
    systemd-run --quiet --unit=test-fixture gjs -m /repo/tests/lib/fixture-server.js "$PORT" "$FIXTURE" || return 1
    for ((i = 0; ; i++)); do
        (exec 5<> "/dev/tcp/127.0.0.1/$PORT") 2> /dev/null && break
        [ $i -lt 40 ] || { echo "# the fixture server does not listen on port $PORT in 10 s" >&2; return 1; }
        sleep 0.25
    done
    # The updater gets its data from the fixture server, not from NEPTUN (net.js).
    user_systemctl set-environment "AIR_RAID_MAP_API_BASE=$API" || return 1
    gjs -c '
        const Cairo = imports.cairo;
        const [r, g, b] = ARGV[1].split(" ").map(Number);
        const surface = new Cairo.ImageSurface(Cairo.Format.RGB24, 64, 64);
        const cr = new Cairo.Context(surface);
        cr.setSourceRGB(r / 255, g / 255, b / 255);
        cr.paint();
        cr.$dispose();
        surface.writeToPNG(ARGV[0]);
        surface.finish();' "$KNOWN" "$KNOWN_RGB" || return 1
    chmod 644 "$KNOWN"
    # awww stores its cache there, as on a real desktop.
    as_user_bare mkdir -p "$TEST_HOME/.cache"
    start_session || return 1
    set_known_wallpaper || return 1
    echo "# $(sway --version), awww $(in_session awww --version 2>&1 | head -n 1), $(gjs --version)," \
        "$(systemctl --version | head -n 1)"
}

SCENARIO=setup
if ! setup; then
    echo "not ok - setup: the test session started"
    user_journal -o short-iso-precise > "$OUT/user-journal.txt" 2>&1
    exit 1
fi

status=0
for SCENARIO in "${SCENARIOS[@]}"; do
    echo "# scenario $SCENARIO"
    SCENARIO_FAILED=0
    started=$(date +%s)
    # The scenario runs in this shell, so that it can change the session (start_session).
    # Its own variables use the prefix of its name.
    # shellcheck source=/dev/null
    . "$HERE/scenarios/$SCENARIO.sh"
    code=$?
    if [ $code -ne 0 ] && [ $SCENARIO_FAILED -eq 0 ]; then
        echo "not ok - $SCENARIO: the scenario ended with status $code"
        SCENARIO_FAILED=1
    fi
    [ $SCENARIO_FAILED -eq 0 ] || status=1
    echo "# scenario $SCENARIO: $(($(date +%s) - started)) s"
done
user_journal -o short-iso-precise > "$OUT/user-journal.txt" 2>&1
exit $status
