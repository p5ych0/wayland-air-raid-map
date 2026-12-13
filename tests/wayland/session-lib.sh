# SPDX-License-Identifier: MIT
# shellcheck shell=bash
# The part of the test session that does not depend on the compositor. Sourced by
# session-sway.sh, session-niri.sh and session-hyprland.sh. Adapted from
# gnome-air-raid-map 0.1.1 tests/gnome/session-systemd.sh.
# It runs as root inside the test machine (a container or a VM), where systemd is
# PID 1. The test user "tester" has linger, so systemd starts its user manager and its
# session D-Bus at boot. session_main starts the fixture server, logs in (a compositor
# of tester, started under the user manager, with the wallpaper program in its config),
# sets a known wallpaper, and then sources each scenarios/<name>.sh in the given order.
# The scenarios share the machine and the session: install comes first, uninstall last.
# A scenario can log out and log in again (start_session, start_session_with_line).
# Output: TAP lines without numbers ("ok - <scenario>: <check>", "not ok - ...",
# "# ..."); run.sh numbers them and adds the plan line.
#
# The session script of a compositor defines these variables and functions:
#   COMPOSITOR COMPOSITOR_TITLE  for example "sway" and "Sway"
#   OUTPUT1                      the first output (one 1920x1080 output at login)
#   OUTPUT2                      the second output of the layouts with two outputs
#   COMPOSITOR_UNIT              the user unit of the compositor
#   SESSION_TARGET               1 if a login starts graphical-session.target
#   START_FILE START_LINE        the config file (with ~) and the start line that
#                                install.sh shows
#   compositor_start <target 0|1> [<config line> ...]
#                                log in; sets COMPOSITOR_PID; the config starts the
#                                wallpaper program (daemon_line) and has the extra lines
#   compositor_socket            the socket path of the running compositor
#   compositor_outputs           "<name> <W>x<H>@<scale>" for each active output:
#                                physical pixels after rotation, sorted
#   compositor_exec <command>    the compositor starts a program
#   compositor_version           one line
#   layout_set <n>               sets the outputs of a layout of scenarios/layouts.sh
#   layout_skip <n>              prints a reason and exits 0 if the layout cannot run
#   bar_zone <n>                 "<name> <logical rows>": the top zone of a bar, per output
#
# The scenarios can use these functions and variables:
#   check <name> <command ...>     prints "ok - <scenario>: <name>" if the command exits 0,
#                                  else "not ok - ..."; the scenario then fails
#   skip <name> <reason>           prints "ok - <scenario>: <name> # SKIP <reason>"
#   indented <command ...>         the output of the command as "#" lines; keeps its status
#   as_user_bare <command ...>     a command as tester, with only HOME, PATH,
#                                  XDG_RUNTIME_DIR and DBUS_SESSION_BUS_ADDRESS
#   in_session <command ...>       a command as tester, with the environment that the
#                                  compositor gives the programs that it starts
#   user_systemctl, user_journal   systemctl --user, journalctl --user --no-pager of tester
#   start_session [<config line> ...]
#                                  log in as a user of this compositor does (with
#                                  graphical-session.target if SESSION_TARGET=1)
#   start_session_with_line        log in without graphical-session.target, with the
#                                  start line in the compositor config
#   stop_session                   log out: SIGTERM to the compositor, wait until it is
#                                  gone (10 s; fails after that)
#   compositor_running             true if the compositor of the session runs
#   screenshot <output> <file>     grim -o <output>, saved to <file>
#   shown <output>                 the file that the wallpaper program shows on the output
#   wait_outputs <"<name> <W>x<H>@<scale>" ...>
#                                  physical sizes; waits until the compositor and the
#                                  wallpaper program have these outputs (10 s)
#   prop <unit> <property>, invocation <unit>
#   wait_run <unit> <old invocation> <seconds>
#                                  waits for a run that is not <old invocation> to end;
#                                  prints its record line (also in $OUT/runs.txt)
#   wait_idle                      waits until no run of the service is active (30 s;
#                                  fails after that; force_run then fails)
#   force_run                      starts one run of the service now, waits for its end,
#                                  exits with the status of the run, prints one line
#   ensure_installed               installs the program if it is not installed
#   INSTALL_ARGS                   the arguments of WAYLAND_TEST_INSTALL_ARGS: give them
#                                  to each install.sh run that installs
#   state_value <key ...>          a value of the state file of the updater, as JSON
#   picture_of <output>            the picture file of the output in the state file
#   fixture <same | flip>          rewrites the data of the fixture server
#   APP SERVICE TIMER FAILED APPDIR UNITDIR RUNDIR STATEFILE KNOWN KNOWN_RGB API
#   TEST_USER TEST_UID TEST_HOME TEST_RUNTIME OUT HERE SCENARIO BACKEND DAEMON
#   COMPOSITOR_PID WAYLAND_DISPLAY SESSION_HAS_TARGET (of the current session)
# The scenarios use these variables and functions; shellcheck does not see that.
# shellcheck disable=SC2034,SC2120,SC2329
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
OUT=/out
BACKEND=${1:?usage: session-<compositor>.sh <backend> <scenario ...>}
shift
SCENARIOS=("$@")
case $BACKEND in
    awww) DAEMON=awww-daemon ;;
    hyprpaper) DAEMON=hyprpaper ;;
    *) echo "unknown backend: $BACKEND" >&2; exit 2 ;;
esac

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
START_COMMAND=$TEST_HOME/.local/share/$APP/start
PORT=8765
API=http://127.0.0.1:$PORT
FIXTURE=/srv/fixture
# The wallpaper from before the install: a solid picture.
KNOWN=/srv/known.png
KNOWN_RGB='58 107 53'
SESSION_ENV=()
COMPOSITOR_PID=
WAYLAND_DISPLAY=
SESSION_HAS_TARGET=0
SCENARIO=
SCENARIO_FAILED=0
# WAYLAND_TEST_INSTALL_ARGS: more arguments for each install.sh run that installs (for
# example --allow-hyprpaper-fade), separated by spaces.
read -ra INSTALL_ARGS <<< "${WAYLAND_TEST_INSTALL_ARGS:-}"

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

skip() {
    echo "ok - $SCENARIO: $1 # SKIP $2"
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

picture_of() {
    gjs -m "$HERE/probe.js" picture "$STATEFILE" "$1" 2> /dev/null
}

fixture() {
    gjs -m "$HERE/fixture.js" "$FIXTURE" "$1"
}

# The compositor cannot write to /out (another owner): write to /tmp first.
screenshot() {
    local temporary
    temporary=$(as_user_bare mktemp --suffix=.png /tmp/shot-XXXXXX) || return 1
    in_session grim -o "$1" "$temporary" || { rm -f "$temporary"; return 1; }
    cp "$temporary" "$2"
    rm -f "$temporary"
}

# The wallpaper program. awww: awww query lines are
# "[<namespace>: ]<name>: <W>x<H>, scale: <s>, currently displaying: ...", with the
# logical size after rotation (awww 0.12.1: 3840x2160 at scale 2 is 1920x1080, scale 2).
# hyprpaper: hyprctl hyprpaper listactive lines are "<name>: <path>".

# shown <output>: the file that the wallpaper program shows on the output.
shown() {
    case $BACKEND in
        awww)
            in_session awww query |
                sed -n "s|^\(.*: \)\{0,1\}$1: .*currently displaying: image: \(.*\)$|\2|p" | tail -n 1 ;;
        hyprpaper)
            in_session hyprctl hyprpaper listactive | sed -n "s|^$1: \(/.*\)$|\1|p" | tail -n 1 ;;
    esac
}

# show <output> <file>: the user sets a wallpaper with the wallpaper program.
show() {
    case $BACKEND in
        awww) in_session awww img -o "$1" --transition-type none "$2" ;;
        hyprpaper) hyprctl_ok hyprctl hyprpaper wallpaper "$1, $2, cover" ;;
    esac
}

# hyprctl_ok <hyprctl args ...>: hyprctl in the session; fails on a status other than 0
# and on an "error" answer (hyprctl can print it with status 0).
hyprctl_ok() {
    local out
    out=$(in_session "$@" 2>&1) || { echo "#   $*: $out" >&2; return 1; }
    ! grep -qiE '^error|couldn.t|invalid' <<< "$out" || { echo "#   $*: $out" >&2; return 1; }
}

backend_ready() {
    case $BACKEND in
        awww) in_session awww query > /dev/null 2>&1 ;;
        hyprpaper) hyprctl_ok hyprctl hyprpaper listactive 2> /dev/null ;;
    esac
}

# The outputs that the wallpaper program knows: "<name> <W>x<H>@<scale>", physical pixels,
# sorted. hyprpaper does not tell sizes: it follows the compositor.
backend_outputs() {
    case $BACKEND in
        awww)
            in_session awww query |
                sed -n 's|^\(.*: \)\{0,1\}\([^ :]*\): \([0-9]*\)x\([0-9]*\), scale: \([0-9.]*\),.*|\2 \3 \4 \5|p' |
                awk '{ printf "%s %dx%d@%g\n", $1, $2 * $4 + 0.5, $3 * $4 + 0.5, $4 }' | sort ;;
        hyprpaper) compositor_outputs ;;
    esac
}

# wait_outputs <"<name> <W>x<H>@<scale>" ...>: physical sizes. Waits until the compositor
# and the wallpaper program have these outputs, with these sizes and scales, and no others.
# The compositor sends a new output size to the wallpaper program after the change.
# Deadline 10 s.
wait_outputs() {
    local i want got from
    want=$(printf '%s\n' "$@" | sort)
    for ((i = 0; i < 40; i++)); do
        from=$COMPOSITOR_TITLE
        got=$(compositor_outputs)
        if [ "$got" = "$want" ]; then
            from=$BACKEND
            got=$(backend_outputs)
            [ "$got" = "$want" ] && return 0
        fi
        sleep 0.25
    done
    echo "#   $from outputs after 10 s: $(tr '\n' ',' <<< "$got") (expected: $(tr '\n' ',' <<< "$want"))"
    return 1
}

compositor_running() {
    [ -n "$COMPOSITOR_PID" ] && kill -0 "$COMPOSITOR_PID" 2> /dev/null
}

# start_session [<config line> ...]: log in as a user of this compositor does.
start_session() {
    start_session_as "$SESSION_TARGET" "$@"
}

# A login without graphical-session.target, with the start line that install.sh shows.
start_session_with_line() {
    start_session_as 0 "$START_LINE"
}

# start_session_as <target 0|1> [<config line> ...]
start_session_as() {
    local i daemon target=$1
    shift
    # A login from a clean state: a target of an old session does not stay active.
    user_systemctl stop graphical-session.target 2> /dev/null
    compositor_start "$target" "$@" || return 1
    SESSION_HAS_TARGET=$target
    # The environment that the compositor gives to the programs that it starts: the one
    # of the wallpaper program.
    for ((i = 0; i < 100; i++)); do
        daemon=$(pgrep -u "$TEST_UID" -x -n "$DAEMON")
        [ -n "$daemon" ] && break
        sleep 0.1
    done
    [ -n "$daemon" ] || { echo "# $DAEMON did not start" >&2; return 1; }
    mapfile -d '' -t SESSION_ENV < "/proc/$daemon/environ"
    WAYLAND_DISPLAY=$(printf '%s\n' "${SESSION_ENV[@]}" | sed -n 's/^WAYLAND_DISPLAY=//p')
    for ((i = 0; i < 100; i++)); do
        backend_ready && break
        sleep 0.1
    done
    backend_ready || { echo "# $DAEMON does not answer" >&2; return 1; }
    if [ "$target" = 1 ]; then
        for ((i = 0; i < 100; i++)); do
            [ "$(user_systemctl is-active graphical-session.target)" = active ] && break
            sleep 0.1
        done
    fi
    echo "# session: $COMPOSITOR pid $COMPOSITOR_PID, socket $(compositor_socket)," \
        "WAYLAND_DISPLAY $WAYLAND_DISPLAY, graphical-session.target $(user_systemctl is-active graphical-session.target)"
}

# Log out: the compositor gets SIGTERM, as at a normal exit. The wallpaper program ends
# with the session.
stop_session() {
    local i
    compositor_running || return 0
    kill -TERM "$COMPOSITOR_PID"
    for ((i = 0; i < 100; i++)); do
        if [ "$(prop "$COMPOSITOR_UNIT" ActiveState)" != active ] && ! kill -0 "$COMPOSITOR_PID" 2> /dev/null; then
            COMPOSITOR_PID=
            return 0
        fi
        sleep 0.1
    done
    echo "# $COMPOSITOR_TITLE (pid $COMPOSITOR_PID) does not stop in 10 s after SIGTERM" >&2
    return 1
}

# The known wallpaper, set as a user does before the install, on each output.
set_known_wallpaper() {
    local name
    for name in $(compositor_outputs | cut -d' ' -f1); do
        show "$name" "$KNOWN" || return 1
    done
}

# Installs the program if it is not installed, and waits for the first run.
# WAYLAND_TEST_NO_INSTALL=1: do not install; the scenarios then show that their checks
# fail without the program (plan Task 11, step 2).
# The install gets the arguments of WAYLAND_TEST_INSTALL_ARGS (INSTALL_ARGS).
ensure_installed() {
    [ -e "$UNITDIR/$TIMER" ] && return 0
    if [ "${WAYLAND_TEST_NO_INSTALL:-}" = 1 ]; then
        echo "# not installed, and WAYLAND_TEST_NO_INSTALL=1"
        return 1
    fi
    echo "# not installed: installing first"
    in_session /repo/install.sh "${INSTALL_ARGS[@]}" > "$OUT/$SCENARIO-install.stdout" 2> "$OUT/$SCENARIO-install.stderr" || {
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
    local i
    wait_user_manager || return 1
    if ! delegated; then
        echo "# the user manager has no cpu and memory controllers: restarting user@$TEST_UID.service" >&2
        systemctl daemon-reload
        systemctl restart "user@$TEST_UID.service"
        wait_user_manager || return 1
        delegated || { echo "# the user manager of $TEST_USER has no cpu and memory controllers" >&2; return 1; }
    fi
    # The fixture server: a system service of the test machine.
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
    # The wallpaper programs store their cache there, as on a real desktop.
    as_user_bare mkdir -p "$TEST_HOME/.cache"
    compositor_setup || return 1
    start_session || return 1
    set_known_wallpaper || return 1
    echo "# $(compositor_version), $(backend_version), $(gjs --version), $(systemctl --version | head -n 1)"
}

backend_version() {
    case $BACKEND in
        awww) in_session awww --version 2>&1 | head -n 1 ;;
        hyprpaper) pacman -Q hyprpaper-git 2> /dev/null || pacman -Q hyprpaper 2> /dev/null || echo 'hyprpaper (version unknown)' ;;
    esac
}

session_main() {
    local status=0 started code
    SCENARIO=setup
    if ! setup; then
        echo "not ok - setup: the test session started"
        user_journal -o short-iso-precise > "$OUT/user-journal.txt" 2>&1
        exit 1
    fi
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
}
