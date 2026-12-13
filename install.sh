#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Installs wayland-air-raid-map for the current user, or uninstalls it (spec 5.9).
# It never needs root: all files go to the folders of the user. It prints sudo
# commands, but it never runs them.
# AIR_RAID_MAP_OS_RELEASE is a test hook: the os-release file to read.
set -euo pipefail

APP=wayland-air-raid-map
SOURCE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
APPDIR=${XDG_DATA_HOME:-$HOME/.local/share}/$APP
UNITDIR=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
STATEDIR=${XDG_STATE_HOME:-$HOME/.local/state}/$APP
# The cache folder of this shell. The service unit gets the same value: the systemd
# user manager does not read a shell profile, so it can have another value.
CACHE_HOME=${XDG_CACHE_HOME:-$HOME/.cache}
CACHEDIR=$CACHE_HOME/$APP
SAVED=$STATEDIR/saved-wallpaper.json
# Where the uninstall keeps the saved wallpaper if it cannot put it back: outside
# STATEDIR, which it deletes. There is one such file: a later failed restore replaces
# it with the newer wallpaper. The install does not read it.
KEPT=${XDG_STATE_HOME:-$HOME/.local/state}/$APP-saved-wallpaper.json
# The record of the start lines that --add-start-line added: entries of three lines,
# the config file, the marker line and the start line. The marker line is the "#" marker
# from install-cli.js startline, a space and the addition id (addition_id). No release
# has written another format, so there is no migration.
START_RECORD=$STATEDIR/start-line
# The entries that an uninstall could not remove, outside STATEDIR, in the same
# format. The next install takes them into its record, and the next uninstall tries
# them again.
START_LEFT=${XDG_STATE_HOME:-$HOME/.local/state}/$APP-start-line.left
# The session variables that an install imported into the user manager, one name in a
# line: the manager did not have them before. The session does not give them at a
# later login, so the start line decision counts them as absent.
IMPORTED=$STATEDIR/imported-vars
# The lock of the installs and uninstalls (take_lock). It is next to the runtime folder
# of the program, so the uninstall never deletes it; it goes away at logout.
LOCK=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/$APP.install.lock
TIMER=$APP.timer
UNITS=("$APP.service" "$APP.timer" "$APP-failed.service")
# The unit templates in systemd/, in the order of UNITS.
UNIT_SOURCES=("$APP.service.in" "$APP.timer" "$APP-failed.service.in")
# The link that systemctl enable makes for the timer.
WANTS_LINK=$UNITDIR/graphical-session.target.wants/$APP.timer
# The files of the program in APPDIR. Not tests/ and docs/.
PROGRAM=(core updater compositors backends failed.sh LICENSE)
SWAYBG_PREFIX='swaybg is not supported'

usage() {
    cat <<'EOF'
Usage: ./install.sh [--add-start-line] [--allow-hyprpaper-fade]
       ./install.sh --uninstall
Installs wayland-air-raid-map for the current user, or uninstalls it.
  --add-start-line        add the start line to the compositor config. It edits
                          only the Sway config and hyprland.conf (the script
                          writes a backup first). For hyprland.lua and the niri
                          config.kdl, it prints the line that you must add by
                          hand.
  --allow-hyprpaper-fade  accept hyprpaper 0.8.5, which shows a short fade at
                          each change of the map
  --uninstall             stop the timer, put back the saved wallpaper, and
                          delete all files
  --help                  show this help
EOF
}

die() {
    printf '%s: %s\n' "$APP" "$*" >&2
    exit 1
}

warn() {
    printf '%s: warning: %s\n' "$APP" "$*" >&2
}

# The path with ~ for the home folder, for messages.
show_path() {
    # shellcheck disable=SC2088 # The ~ is text in a message.
    case $1 in
        "$HOME"/*) printf '~/%s\n' "${1#"$HOME"/}" ;;
        *) printf '%s\n' "$1" ;;
    esac
}

# The value goes into a unit file. systemd splits ExecStart at spaces and expands
# % and $. Stop on these characters, and on quotes, \ and ;.
check_unit_value() {
    case $1 in
        *[[:space:][:cntrl:]\"\'\\%\$\;]*)
            die "cannot use the path '$1' in a systemd unit: it has a space or one of the characters \" ' \\ % \$ ;" ;;
    esac
}

# The value goes into a quoted Environment= line. systemd ends the value at " and reads
# \ as an escape. Stop on these characters and on control characters. A space is
# allowed. The caller writes % as %%.
check_quoted_value() {
    case $1 in
        *[[:cntrl:]\"\\]*)
            die "cannot use the path '$1' in a systemd unit: it has a control character or one of the characters \" \\" ;;
    esac
}

# The distribution family from os-release, as family() in updater/deps.js: arch,
# fedora, debian, or nothing.
os_family() {
    local file=${AIR_RAID_MAP_OS_RELEASE:-/etc/os-release} key value ids='' id
    if [ -z "${AIR_RAID_MAP_OS_RELEASE:-}" ] && [ ! -r "$file" ]; then
        file=/usr/lib/os-release
    fi
    [ -r "$file" ] || return 0
    while IFS='=' read -r key value; do
        case $key in
            ID | ID_LIKE)
                value=${value#[\"\']}
                ids+=" ${value%[\"\']}" ;;
        esac
    done < "$file"
    for id in $ids; do
        [ "$id" != arch ] || { echo arch; return 0; }
    done
    for id in $ids; do
        case $id in fedora | rhel | centos) echo fedora; return 0 ;; esac
    done
    for id in $ids; do
        case $id in debian | ubuntu) echo debian; return 0 ;; esac
    done
}

# Step 1: stop with the install command for gjs if it is missing. The packages are gjs
# and the packages of updater/deps.js for the family (the README table has the same).
# cairo-1.0.typelib, which the cairo module of gjs loads, is in
# gobject-introspection-runtime (Arch), gobject-introspection (Fedora) and
# gir1.2-freedesktop (Debian, Ubuntu); not in the cairo packages.
require_gjs() {
    local path
    if ! path=$(command -v gjs); then
        case $(os_family) in
            arch) printf 'gjs is not installed. Install it with:\n    sudo pacman -S --needed gjs libsoup3 pango gobject-introspection-runtime\n' >&2 ;;
            fedora) printf 'gjs is not installed. Install it with:\n    sudo dnf install gjs libsoup3 pango gobject-introspection\n' >&2 ;;
            debian) printf 'gjs is not installed. Install it with:\n    sudo apt install gjs gir1.2-soup-3.0 gir1.2-pango-1.0 gir1.2-freedesktop\n' >&2 ;;
            *) printf 'gjs is not installed. Install these items:\n    gjs, libsoup 3, Pango, the cairo typelib (cairo-1.0.typelib)\n' >&2 ;;
        esac
        printf 'Then run ./install.sh again.\n' >&2
        exit 1
    fi
    [[ $path == /* ]] || die "gjs is not a program file: $path"
    check_unit_value "$path"
    GJS=$path
}

# cli <command> [args...]: runs updater/install-cli.js. Its JSON goes to stdout and
# its one-line message to stderr.
cli() {
    "$GJS" -m "$SOURCE/updater/install-cli.js" "$@"
}

# json_fields <json> <key...>: the value of each key on one line, or nothing if it is
# missing or null. Fails if the text is not a JSON object or a value has a newline.
json_fields() {
    "$GJS" -c '
        const [text, ...keys] = ARGV;
        const object = JSON.parse(text);
        if (object === null || typeof object !== "object")
            throw new Error("not a JSON object");
        const values = keys.map(key => {
            const value = object[key];
            return value === undefined || value === null ? "" : String(value);
        });
        if (values.some(value => value.includes("\n")))
            throw new Error("a value has a newline");
        print(values.join("\n"));' "$@"
}

# The awww-daemon start line: sets AWWW_COMPOSITOR, AWWW_FILE, AWWW_LINE, AWWW_PRESENT
# and AWWW_MARKER from install-cli.js startline-for awww-daemon. On a failure, it sets
# AWWW_ERROR and returns 1.
AWWW_COMPOSITOR='' AWWW_FILE='' AWWW_LINE='' AWWW_PRESENT='' AWWW_MARKER='' AWWW_ERROR=''
awww_start_line() {
    local json fields
    local -a values
    AWWW_ERROR='cannot find the config file for the awww-daemon line'
    json=$(cli startline-for awww-daemon) || return 1
    AWWW_ERROR='cannot read the result of install-cli.js startline-for awww-daemon'
    fields=$(json_fields "$json" compositor file line present marker 2> /dev/null) || return 1
    mapfile -t values <<< "$fields"
    AWWW_COMPOSITOR=${values[0]:-} AWWW_FILE=${values[1]:-} AWWW_LINE=${values[2]:-} AWWW_PRESENT=${values[3]:-}
    AWWW_MARKER=${values[4]:-}
    [ -n "$AWWW_COMPOSITOR" ] && [ -n "$AWWW_FILE" ] && [ -n "$AWWW_LINE" ]
}

# remove_line_step <n> <program>: the step that removes the start line of the program
# (swaybg or hyprpaper) and adds the awww-daemon line. Needs awww_start_line.
remove_line_step() {
    if [ "$2" = swaybg ] && [ "$AWWW_COMPOSITOR" = sway ]; then
        printf '%s. In %s, remove the "output * bg" line or comment it out.' "$1" "$(show_path "$AWWW_FILE")"
    else
        printf '%s. In %s, remove the line that starts %s.' "$1" "$(show_path "$AWWW_FILE")" "$2"
    fi
    if [ "$AWWW_PRESENT" = true ]; then
        echo ' The file already starts awww-daemon at each login.'
    elif [ -n "$(config_format "$AWWW_MARKER")" ]; then
        # The install does not look for the line in a Lua or KDL config.
        echo ' If the file does not start awww-daemon yet, add this line, so that awww-daemon starts at each login:'
        echo "    $AWWW_LINE"
    else
        echo ' Add this line, so that awww-daemon starts at each login:'
        echo "    $AWWW_LINE"
    fi
}

# stop_swaybg_commands: the commands that stop swaybg now. Sway starts its swaybg again
# at a reload, and stops it when the config has no "output * bg" line.
stop_swaybg_commands() {
    case $AWWW_COMPOSITOR in
        sway) echo '    swaymsg reload' ;;
        *) echo '    pkill -x swaybg' ;;
    esac
}

# Step 4, swaybg runs: print the steps to change to awww (spec 5.6) and stop. The
# config line starts awww-daemon at the next logins only, so a step starts it now.
swaybg_steps() {
    awww_start_line || die "$AWWW_ERROR"
    {
        echo 'swaybg is not supported: it cannot change the picture without a restart.'
        echo 'Use awww instead:'
        echo '1. Install awww:'
        if [ "$(os_family)" = arch ]; then
            echo '    sudo pacman -S --needed awww'
        else
            echo '    awww is not packaged; see https://codeberg.org/LGFae/awww'
        fi
        remove_line_step 2 swaybg
        echo '3. Stop swaybg and start awww-daemon now:'
        stop_swaybg_commands
        case $AWWW_COMPOSITOR in
            sway) echo '    swaymsg exec awww-daemon' ;;
            hyprland)
                # With hyprland.lua, hyprctl dispatch takes a Lua expression.
                if [ "$(config_format "$AWWW_MARKER")" = Lua ]; then
                    echo "    hyprctl eval 'hl.exec_cmd(\"awww-daemon\")'"
                else
                    echo '    hyprctl dispatch exec awww-daemon'
                fi ;;
            *) echo '    niri msg action spawn -- awww-daemon' ;;
        esac
        echo '4. Run ./install.sh again.'
    } >&2
    exit 1
}

# cover_steps <program>: swaybg or hyprpaper runs next to awww. awww is chosen, but a
# background surface that is made later is drawn above it: print the steps to stop the
# program (the steps 2 and 3 of swaybg_steps; awww-daemon runs already). The install
# goes on. updater/main.js prints the same warning in each run.
cover_steps() {
    if ! awww_start_line; then
        warn "$1 runs too and can cover the map of awww; stop it and remove its start line ($AWWW_ERROR)"
        return 0
    fi
    {
        case $1 in
            swaybg)
                echo "$APP: warning: swaybg runs too. The map goes to awww, but swaybg covers it when swaybg starts after awww-daemon (Sway starts swaybg again at each reload). Stop swaybg:"
                remove_line_step 1 swaybg
                echo '2. Stop swaybg now:'
                stop_swaybg_commands ;;
            *)
                echo "$APP: warning: $1 runs too. The map goes to awww, but $1 can cover it. Stop $1:"
                remove_line_step 1 "$1"
                echo "2. Stop $1 now:"
                echo "    pkill -x $1" ;;
        esac
    } >&2
}

# The XDG_CACHE_HOME in the installed service unit, or nothing. In a unit, %% is one %.
unit_cache_home() {
    local value=
    if [ -f "$UNITDIR/$APP.service" ]; then
        value=$(sed -n '/^Environment="XDG_CACHE_HOME=/{s/^Environment="XDG_CACHE_HOME=\(.*\)"$/\1/p;q}' \
            "$UNITDIR/$APP.service") || value=
    fi
    printf '%s\n' "${value//%%/%}"
}

# The folders with pictures of the program: the banner, the live map, the cache. Also
# the black picture that the uninstall shows with hyprpaper (CLEARED in
# backends/hyprpaper.js): it goes away at logout, so the install must not save it (#14).
# install-cli.js save leaves out each output that shows it; only when every output shows
# it does this check see it.
own_folders() {
    local unit_cache
    printf '%s\n' "$APPDIR" "$NEW" "$OLD" "$CACHEDIR"
    [ -z "${XDG_RUNTIME_DIR:-}" ] || printf '%s\n' "$XDG_RUNTIME_DIR/$APP" "$XDG_RUNTIME_DIR/$APP-cleared.png"
    unit_cache=$(unit_cache_home)
    [[ $unit_cache != /* ]] || printf '%s\n' "$unit_cache/$APP"
}

# shows_own_picture <saved.json>: exit 10 if a saved output shows a file in a folder
# of the program, 11 if not. Any other status is an error (for example gjs failed or
# the file is not a saved wallpaper).
shows_own_picture() {
    local folders=()
    mapfile -t folders < <(own_folders)
    # updater/own-picture.js resolves symbolic links on both sides (canonicalPath).
    "$GJS" -m "$SOURCE/updater/own-picture.js" "$1" "${folders[@]}"
}

# Step 5: save the current wallpaper. A saved file is never replaced: after a second
# install, the uninstall must still put back the wallpaper from before the first install.
# A picture of the program is not the wallpaper of the user, so save nothing then. If
# the check fails, save nothing too: a saved picture of the program is worse than none.
save_wallpaper() {
    local temporary=$SAVED.tmp status=0
    [ -e "$SAVED" ] && return 0
    mkdir -p "$STATEDIR"
    cli save > "$temporary" || {
        rm -f "$temporary"
        die "cannot save the current wallpaper"
    }
    shows_own_picture "$temporary" 2> /dev/null || status=$?
    case $status in
        11)
            mv "$temporary" "$SAVED" ;;
        10)
            rm -f "$temporary"
            warn "the wallpaper now is a picture of $APP: no wallpaper is saved, and the uninstall cannot put one back" ;;
        *)
            rm -f "$temporary"
            warn "cannot check the result of install-cli.js save (status $status): no wallpaper is saved, and the uninstall cannot put one back" ;;
    esac
}

# backup_path <file>: <file>.wayland-air-raid-map.bak, or .bak.<n> if that exists.
backup_path() {
    local path=$1.$APP.bak n=1
    if [ -e "$path" ] || [ -L "$path" ]; then
        while [ -e "$path.$n" ] || [ -L "$path.$n" ]; do
            n=$((n + 1))
        done
        path=$path.$n
    fi
    printf '%s\n' "$path"
}

# record_has <file> <marker> <line>: the record has this entry.
record_has() {
    [ -f "$START_RECORD" ] || return 1
    FILE=$1 MARKER=$2 LINE=$3 awk '
        NR % 3 == 1 { file = $0; next }
        NR % 3 == 2 { marker = $0; next }
        file == ENVIRON["FILE"] && marker == ENVIRON["MARKER"] && $0 == ENVIRON["LINE"] { found = 1 }
        END { exit !found }' "$START_RECORD"
}

# Takes the entries that an earlier uninstall could not remove into the record.
adopt_left_pairs() {
    local file marker line failed=0
    [ -f "$START_LEFT" ] || return 0
    mkdir -p "$STATEDIR"
    while IFS= read -r -u 3 file && IFS= read -r -u 3 marker && IFS= read -r -u 3 line; do
        if ! record_has "$file" "$marker" "$line" &&
            ! printf '%s\n%s\n%s\n' "$file" "$marker" "$line" >> "$START_RECORD"; then
            failed=1
            break
        fi
    done 3< "$START_LEFT"
    if [ "$failed" -eq 1 ]; then
        warn "cannot write $START_RECORD: the list of start lines to remove stays in $START_LEFT"
        return 0
    fi
    rm -f -- "$START_LEFT"
}

# config_format <marker>: Lua or KDL for a config that --add-start-line does not edit,
# from the comment syntax of its marker; nothing for a line-based config.
config_format() {
    case $1 in
        --*) echo Lua ;;
        //*) echo KDL ;;
    esac
}

# last_line_goes_on <file>: true if a line appended to the file joins its last line,
# by the rule of the parser. Only "\n" ends a line, so a line that ends with "\\\r"
# does not go on.
# - Sway (sway/config.c, getline_with_cont): a line that ends with "\\" goes on, unless
#   the logical line starts with "#" in column 1.
# - hyprland.conf (hyprlang src/config.cpp, getNextLine): a line that ends with "\\"
#   goes on, also a comment.
last_line_goes_on() {
    local rule=sway
    case $1 in
        */hypr/hyprland.conf) rule=hyprlang ;;
    esac
    RULE=$rule awk '
        { if (!goes_on) first = substr($0, 1, 1)
          goes_on = /\\$/ && (ENVIRON["RULE"] == "hyprlang" || first != "#") }
        END { exit !goes_on }' "$1"
}

# A unique id for one addition: the UTC time and 4 random hex characters.
addition_id() {
    printf '%s-%04x\n' "$(date -u +%Y%m%dT%H%M%SZ)" "$(( (RANDOM << 1 ^ RANDOM) & 0xffff ))"
}

# add_start_line <file> <marker> <line>: backs up the config and appends the marker,
# made unique with addition_id, and the line. It edits only the line-based configs
# (Sway, hyprland.conf): an append there is safe without a parser. For a Lua or KDL
# config it prints the lines.
# A missing config is not created: the compositor would then read only this line and
# lose its default config (for Sway, /etc/sway/config with all key bindings).
add_start_line() {
    local file=$1 marker=$2 line=$3 backup newline format
    [[ $file == /* ]] || { warn "the config path is not absolute: $file"; return 1; }
    format=$(config_format "$marker")
    if [ -n "$format" ]; then
        echo "Add this line to $(show_path "$file") at the top level (outside any function, block or comment). --add-start-line does not edit $format files. The uninstall does not remove a line that you add by hand."
        echo "    $line"
        echo "If $(show_path "$file") already starts the map, you need not add it again."
        return 0
    fi
    if [ ! -f "$file" ]; then
        echo "$(show_path "$file") does not exist, so the script did not add the start line."
        echo "Copy the default config of your compositor there, then add this line:"
        echo "    $line"
        return 0
    fi
    # An appended line would join a last line that continues on the next line.
    if last_line_goes_on "$file"; then
        echo "The last line of $(show_path "$file") ends with \\, so the script did not add the start line. Add it on its own line in $(show_path "$file"):"
        echo "    $line"
        return 0
    fi
    marker="$marker $(addition_id)"
    backup=$(backup_path "$file")
    cp -- "$file" "$backup" || { warn "cannot write the backup $backup"; return 1; }
    # A last line without a newline stays a line of its own.
    newline=
    if [ -s "$file" ] && [ -n "$(tail -c 1 -- "$file")" ]; then
        newline=$'\n'
    fi
    if ! printf '%s%s\n%s\n' "$newline" "$marker" "$line" >> "$file"; then
        warn "cannot add the start line to $file"
        return 1
    fi
    if ! record_has "$file" "$marker" "$line" &&
        ! { mkdir -p "$STATEDIR" && printf '%s\n%s\n%s\n' "$file" "$marker" "$line" >> "$START_RECORD"; }; then
        warn "cannot write $START_RECORD: the uninstall cannot remove the start line from $file"
    fi
    echo "Added the start line to $(show_path "$file")."
    echo "Backup of the old file: $(show_path "$backup")"
}

# Step 8, part 1: the start line decision (spec 5.8). --add-start-line is the request
# of the user: startline-for gives the line without the graphical-session.target
# check, so the line is added whenever it is not present. Without the option, the
# decision comes from the manager environment before import_session changes it, and
# the names in IMPORTED (an earlier install imported them) count as absent: the
# session does not give them at later logins.
start_decision=
decide_start_line() {
    local add=$1 imported=()
    if [ "$add" -eq 1 ]; then
        start_decision=$(cli startline-for "$APPDIR/start") || start_decision=
    else
        [ ! -f "$IMPORTED" ] || mapfile -t imported < "$IMPORTED" || imported=()
        start_decision=$(cli startline "${imported[@]}") || start_decision=
    fi
}

# Step 8, part 2: the start line, from the saved decision. It runs after the timer starts
# and the install is complete. A failure here does not stop the install. The caller
# ignores the status.
start_line() {
    local add=$1 json=$start_decision fields needed reason file marker line present
    local -a values
    if [ -z "$json" ] || ! fields=$(json_fields "$json" needed reason file marker line present); then
        warn "cannot find out if a start line is necessary: the map starts now, but maybe not at the next login"
        return 0
    fi
    mapfile -t values <<< "$fields"
    needed=${values[0]:-} reason=${values[1]:-} file=${values[2]:-} marker=${values[3]:-} line=${values[4]:-}
    present=${values[5]:-}
    if [ "$needed" = false ]; then
        echo "No start line is necessary: $reason."
        return 0
    fi
    if [ "$needed" != true ] || [ -z "$file" ] || [ -z "$marker" ] || [ -z "$line" ]; then
        warn "the start line result is not complete: the map starts now, but maybe not at the next login"
        return 0
    fi
    if [ "$present" = true ]; then
        echo "The start line is already in $(show_path "$file")."
        return 0
    fi
    if [ "$add" -eq 1 ]; then
        add_start_line "$file" "$marker" "$line" && return 0
    fi
    # The line runs at the next login. No reload runs an exec line, and the timer runs now.
    echo "Add this line to $(show_path "$file"). It starts the map at each login (the timer runs now):"
    echo "    $line"
    if [ -n "$(config_format "$marker")" ]; then
        # The install does not look for the line in a Lua or KDL config.
        echo "If $(show_path "$file") already starts the map, you need not add it again."
    fi
}

# The new program is built in NEW, next to APPDIR, and then renamed to APPDIR: the
# old program stays complete until the new one is complete. OLD holds the old
# program, and OLD_UNITS a copy of the old units, until the timer runs with the new
# units. If a step fails before that, the EXIT trap puts both back.
NEW=$APPDIR.new
OLD=$APPDIR.old
OLD_UNITS=$STATEDIR/units-old
# timer_stopped: the install stopped the timer, and the timer does not run again.
# program_broken: the program in APPDIR or the units are not complete.
# swapped_out: APPDIR is renamed to OLD. swapped_in: NEW is renamed to APPDIR.
# units_changed: the units in UNITDIR are new; OLD_UNITS has the old ones.
# installed: the install is complete.
# COMPOSITOR: the compositor that "install-cli.js detect" found (hyprland, sway, niri).
timer_stopped=0
program_broken=0
swapped_out=0
swapped_in=0
units_changed=0
installed=0
COMPOSITOR=

# Puts the old units back, after a failed step 7. A unit that did not exist before
# is removed. Fails if a unit cannot be put back.
restore_old_units() {
    local name status=0
    for name in "${UNITS[@]}"; do
        if [ -e "$OLD_UNITS/$name" ]; then
            mv -f -- "$OLD_UNITS/$name" "$UNITDIR/$name" || { warn "cannot put back $UNITDIR/$name"; status=1; }
        else
            rm -f -- "$UNITDIR/$name"
        fi
    done
    if [ ! -e "$UNITDIR/$TIMER" ]; then
        rm -f -- "$WANTS_LINK"
    fi
    [ "$status" -ne 0 ] || rm -rf -- "$OLD_UNITS"
    systemctl --user daemon-reload || warn "systemctl --user daemon-reload failed"
    return "$status"
}

# The EXIT trap of the install. If a step fails after the swap, put the old program
# and the old units back. If the install stopped the timer, start it again: the last
# map would stay on the screen with its old time. If the program is still broken, its
# runs fail and the failure unit shows the banner; show the banner now, if a failure
# script is there. If the swap stopped between its two renames, APPDIR is absent and
# OLD holds the old program: move it back.
# The traps for SIGHUP and SIGTERM make bash wait for a running child and exit with a
# non-zero status. So the trap uses installed, and not the status, to know that the
# install failed. set +e: the recovery must not stop at a warning that cannot be written.
# A second SIGHUP, SIGINT or SIGTERM must not stop the recovery half-way (#3), so the
# recovery ignores them until it exits. The commands that it starts (systemctl, rm, mv,
# failed.sh) get the ignored signals from it, so a Ctrl-C in the terminal, which goes to
# the full process group, does not stop them either. None of them starts a daemon that
# keeps the ignored signals. SIGKILL cannot be ignored: the next install puts a half
# restored install right (install_program and install_units).
recover_failed_install() {
    local status=$? name
    trap '' HUP INT TERM
    set +e
    trap - EXIT
    if [ "$installed" -eq 0 ]; then
        # Only when OLD holds a previous install to put back: not after a first install.
        if [ -e "$OLD" ] || [ -L "$OLD" ]; then
            echo "Restoring the previous install; please wait (Ctrl-C is ignored until this ends)." >&2
        fi
        # A signal can come after the timer started and before finish_install. Stop
        # the new timer and a run that it started before the files change; the
        # timer_stopped step below starts the old timer again. A run that fails while
        # it stops queues the failure unit (OnFailure=): stop it in a later call. Units
        # that are not written yet are not loaded: stop them quietly.
        if [ "$swapped_in" -eq 1 ] || [ "$swapped_out" -eq 1 ] || [ "$units_changed" -eq 1 ]; then
            if [ -e "$UNITDIR/$TIMER" ]; then
                systemctl --user stop "$TIMER" "$APP.service" ||
                    warn "cannot stop $TIMER and $APP.service before the recovery"
                systemctl --user stop "$APP-failed.service" ||
                    warn "cannot stop $APP-failed.service before the recovery"
            else
                systemctl --user stop "$TIMER" "$APP.service" 2> /dev/null || true
                systemctl --user stop "$APP-failed.service" 2> /dev/null || true
            fi
        fi
        rm -rf -- "$NEW"
        for name in "${UNITS[@]}"; do
            rm -f -- "$UNITDIR/$name.new"
        done
        if [ "$swapped_out" -eq 1 ]; then
            # APPDIR, if it is there, is the new program.
            if [ -e "$APPDIR" ] || [ -L "$APPDIR" ]; then
                rm -rf -- "$APPDIR"
            fi
            if mv -T -- "$OLD" "$APPDIR"; then
                program_broken=0
            else
                warn "cannot move $OLD back to $APPDIR"
            fi
        elif [ "$swapped_in" -eq 1 ]; then
            # A first install: no old program to put back.
            if [ -e "$APPDIR" ] || [ -L "$APPDIR" ]; then
                rm -rf -- "$APPDIR"
            fi
            program_broken=0
        elif { [ -e "$OLD" ] || [ -L "$OLD" ]; } && [ ! -e "$APPDIR" ] && [ ! -L "$APPDIR" ]; then
            mv -T -- "$OLD" "$APPDIR" || warn "cannot move $OLD back to $APPDIR"
        fi
        if [ "$units_changed" -eq 1 ]; then
            restore_old_units || program_broken=1
        fi
        if [ "$swapped_out" -eq 1 ] && [ "$program_broken" -eq 0 ]; then
            echo "The install failed. The previous install is back." >&2
        elif [ "$swapped_out" -eq 1 ]; then
            echo "The install failed. The previous install is not complete." >&2
        elif [ "$swapped_in" -eq 1 ]; then
            echo "The install failed. Nothing is installed." >&2
        fi
    fi
    if [ "$installed" -eq 0 ] && [ "$timer_stopped" -eq 1 ]; then
        warn "the install failed: starting $TIMER again"
        systemctl --user start "$TIMER" || warn "cannot start $TIMER: run $0 again"
        if [ "$program_broken" -eq 1 ]; then
            if [ -f "$APPDIR/failed.sh" ] && [ -f "$APPDIR/banner.png" ]; then
                /bin/sh "$APPDIR/failed.sh" "$APPDIR/banner.png" || warn "cannot show the failure banner"
            else
                warn "the program in $APPDIR is not complete: run $0 again to install it"
            fi
        fi
    fi
    exit "$status"
}

# The physical sizes of the monitors ("<W>x<H> ..."), for the full-size banners. Without
# them, failed.sh shows the small banner, and hyprpaper fills the rest with black.
banner_sizes() {
    local json sizes
    if ! json=$(cli banner-sizes 2> /dev/null) || ! sizes=$(json_fields "$json" sizes 2> /dev/null) ||
        [[ ! $sizes =~ ^[0-9x\ ]*$ ]]; then
        warn "cannot read the monitor sizes; the failure banner uses one size"
        return 0
    fi
    printf '%s\n' "$sizes"
}

# Step 6: build the program in NEW and swap it in with renames. Until the swap, the
# old program is not changed, so a failed copy (for example a full disk) leaves the
# old program working. A run that starts during the swap fails, so stop the timer and
# a run in progress first; step 9 starts the timer again, or the EXIT trap does.
install_program() {
    local item
    local -a sizes
    trap recover_failed_install EXIT
    # Without these traps, bash runs the EXIT trap at once on SIGHUP or SIGTERM, with a
    # child still running and with status 0.
    trap 'exit 129' HUP
    trap 'exit 143' TERM
    if systemctl --user is-active --quiet "$TIMER"; then
        timer_stopped=1
        systemctl --user stop "$TIMER"
    fi
    # A run in progress is not active, so stopping the timer does not stop it. A run
    # that fails while it stops queues the failure unit (OnFailure=): stop it in a later
    # call, as uninstall_app does, so that it does not read the program during the swap
    # or put its banner over the first new map.
    if [ -e "$UNITDIR/$APP.service" ]; then
        systemctl --user stop "$APP.service" || warn "cannot stop $APP.service"
        systemctl --user stop "$APP-failed.service" || warn "cannot stop $APP-failed.service"
    fi
    # A swap that a SIGKILL or a power loss stopped leaves APPDIR absent and the only
    # complete program in OLD: move it back before the next line deletes it.
    if [ ! -e "$APPDIR" ] && [ ! -L "$APPDIR" ] && { [ -e "$OLD" ] || [ -L "$OLD" ]; }; then
        mv -T "$OLD" "$APPDIR"
    fi
    rm -rf "$NEW" "$OLD" "$OLD_UNITS"
    mkdir -p "$(dirname "$APPDIR")" "$NEW"
    for item in "${PROGRAM[@]}"; do
        cp -R "$SOURCE/$item" "$NEW/"
    done
    cp "$SOURCE/start.sh.in" "$NEW/start"
    chmod 755 "$NEW/start"
    # The pairs of BACKEND_DISABLED (backends/index.js), one in a line: failed.sh does not
    # use them. One source of truth for the updater and the failure banner.
    cli disabled-pairs > "$NEW/disabled-pairs"
    # The user accepts the fade of hyprpaper 0.8.5 (updater/main.js reads the marker).
    # Kept also when hyprpaper has a fix now, so that a later downgrade still runs.
    if [ "$ALLOW_FADE" -eq 1 ]; then
        : > "$NEW/allow-hyprpaper-fade"
    fi
    # hyprpaper has no fill color ("contain" fills with black), so failed.sh shows a
    # banner of the full monitor size with "cover": draw one for each monitor size.
    # hyprpaper runs only on Hyprland; awww has a fill color.
    if [ "$COMPOSITOR" = hyprland ]; then
        read -ra sizes <<< "$(banner_sizes)"
    fi
    "$GJS" -m "$NEW/updater/banner.js" "$NEW/banner.png" "${sizes[@]}"
    # From here the program in APPDIR is not complete until the units are written.
    program_broken=1
    if [ -e "$APPDIR" ] || [ -L "$APPDIR" ]; then
        mv -T "$APPDIR" "$OLD"
        swapped_out=1
    fi
    # Set before the rename: a signal right after it must still make the EXIT trap
    # remove the new program.
    swapped_in=1
    mv -T "$NEW" "$APPDIR"
}

# render_unit <template>: the template with each @GJS@, @APPDIR@ and @XDG_CACHE_HOME@
# replaced, in one pass: a value that has a placeholder name in it is not read again.
# The placeholder check reads only the template text, not the values: it fails if the
# template has a placeholder (@NAME@) that is not known. An unknown one is copied
# through, and the scan goes on after it.
render_unit() {
    V_GJS=$GJS V_APPDIR=$APPDIR V_XDG_CACHE_HOME=${CACHE_HOME//%/%%} awk '
        BEGIN {
            value["@GJS@"] = ENVIRON["V_GJS"]
            value["@APPDIR@"] = ENVIRON["V_APPDIR"]
            value["@XDG_CACHE_HOME@"] = ENVIRON["V_XDG_CACHE_HOME"]
        }
        {
            out = ""
            rest = $0
            while (match(rest, /@[A-Z0-9_]+@/)) {
                name = substr(rest, RSTART, RLENGTH)
                if (name in value) {
                    name = value[name]
                } else {
                    unknown = 1
                }
                out = out substr(rest, 1, RSTART - 1) name
                rest = substr(rest, RSTART + RLENGTH)
            }
            print out rest
        }
        END { exit unknown }' "$1"
}

# Step 7: render the units, put them in place, and enable the timer. All units are
# rendered before the first one is replaced. In a unit file, %% is one %.
install_units() {
    local i name
    mkdir -p "$UNITDIR"
    for i in "${!UNIT_SOURCES[@]}"; do
        name=${UNITS[i]}
        render_unit "$SOURCE/systemd/${UNIT_SOURCES[i]}" > "$UNITDIR/$name.new" ||
            die "a value in $UNITDIR/$name is not replaced"
    done
    mkdir -p "$OLD_UNITS"
    for name in "${UNITS[@]}"; do
        if [ -e "$UNITDIR/$name" ]; then
            cp -p -- "$UNITDIR/$name" "$OLD_UNITS/$name"
        fi
    done
    units_changed=1
    for name in "${UNITS[@]}"; do
        mv -f -- "$UNITDIR/$name.new" "$UNITDIR/$name"
    done
    systemctl --user daemon-reload
    systemctl --user enable "$TIMER"
}

# After the timer started: the install is complete. Clear the flags first: a signal or
# a failure in the rm below must not make the EXIT trap remove the new install. A
# backup that cannot be deleted is only a warning.
finish_install() {
    timer_stopped=0 swapped_out=0 swapped_in=0 units_changed=0 program_broken=0
    installed=1
    rm -rf -- "$OLD" 2> /dev/null || warn "cannot delete $OLD: delete it by hand"
    rm -rf -- "$OLD_UNITS" 2> /dev/null || warn "cannot delete $OLD_UNITS: delete it by hand"
}

# The session variables that the start command (start.sh.in) gives to the systemd user
# manager, and the compositor sockets that it removes when they are not set. Keep the
# lists the same as in start.sh.in.
SESSION_VARIABLES=(WAYLAND_DISPLAY XDG_CURRENT_DESKTOP HYPRLAND_INSTANCE_SIGNATURE SWAYSOCK NIRI_SOCKET)
SOCKET_VARIABLES=(HYPRLAND_INSTANCE_SIGNATURE SWAYSOCK NIRI_SOCKET)

# Step 9: the timer starts now (spec 5.8, step 6), so its runs need the session
# variables in the user manager now. Without a graphical-session.target that imports
# them, only the start line gives them, and only at the next login. So do what the
# start command does: import the variables that are set, and remove the compositor
# sockets that are not set, so that a socket of another compositor session does not
# stay. WAYLAND_DISPLAY and XDG_CURRENT_DESKTOP are never removed: a session tool can
# set them for the portals.
import_session() {
    local name names=() unset_names=() before added=()
    before=$'\n'$(systemctl --user show-environment 2> /dev/null)
    for name in "${SESSION_VARIABLES[@]}"; do
        [ -z "${!name+x}" ] || names+=("$name")
    done
    for name in "${SOCKET_VARIABLES[@]}"; do
        [ -n "${!name+x}" ] || unset_names+=("$name")
    done
    if [ ${#names[@]} -gt 0 ]; then
        if systemctl --user import-environment "${names[@]}"; then
            for name in "${names[@]}"; do
                [[ $before == *$'\n'"$name="* ]] || added+=("$name")
            done
        else
            warn "cannot give the session variables to the systemd user manager: the map starts at the next login"
        fi
    fi
    if [ ${#added[@]} -gt 0 ] &&
        ! { mkdir -p "$STATEDIR" &&
            { cat -- "$IMPORTED" 2> /dev/null; printf '%s\n' "${added[@]}"; } | sort -u > "$IMPORTED.new" &&
            mv -f -- "$IMPORTED.new" "$IMPORTED"; }; then
        rm -f -- "$IMPORTED.new"
        warn "cannot write $IMPORTED: a later install can miss that the start line is necessary"
    fi
    if [ ${#unset_names[@]} -gt 0 ]; then
        systemctl --user unset-environment "${unset_names[@]}" ||
            warn "cannot remove old compositor sockets from the systemd user manager"
    fi
}

# Step 2: flock (util-linux) serializes the installs and uninstalls of the user.
require_flock() {
    command -v flock > /dev/null ||
        die "flock is not installed. Install the package util-linux, then run $0 again"
}

# One install or uninstall at a time: they share NEW, OLD and OLD_UNITS. The lock is
# held on fd 9 until the script ends, after the EXIT trap. The lock file is LOCK, which
# no step deletes: a lock on a deleted file would not stop a new run.
take_lock() {
    { exec 9> "$LOCK"; } 2> /dev/null || die "cannot open the lock file $LOCK"
    flock -n 9 || die "another install or uninstall is running"
}

install_app() {
    local add=$1 errors message detected covers program fade detail
    local -a detect_args=()
    if [ "$ALLOW_FADE" -eq 1 ]; then detect_args=(--allow-hyprpaper-fade); fi
    local -a programs
    # 1. to 4.: checks. A failure changes nothing.
    require_gjs
    "$GJS" -m "$SOURCE/updater/check-deps.js" || die "install the missing packages, then run ./install.sh again"
    { command -v systemctl > /dev/null && systemctl --user show-environment > /dev/null; } ||
        die "no systemd user session: systemctl --user does not answer"
    require_flock
    check_unit_value "$APPDIR"
    check_quoted_value "$CACHE_HOME"
    errors=$(mktemp)
    # The value now: the EXIT trap runs after the local variable is gone.
    # shellcheck disable=SC2064
    trap "rm -f -- $(printf '%q' "$errors")" EXIT
    if ! detected=$(cli detect ${detect_args[@]+"${detect_args[@]}"} 2> "$errors"); then
        message=$(cat "$errors")
        case ${message#"$APP: "} in
            "$SWAYBG_PREFIX"*) swaybg_steps ;;
        esac
        [ -n "$message" ] || message="$APP: cannot find the compositor and the wallpaper program"
        printf '%s\n' "$message" >&2
        exit 1
    fi
    rm -f "$errors"
    trap - EXIT
    COMPOSITOR=$(json_fields "$detected" compositor 2> /dev/null) || COMPOSITOR=
    # swaybg or hyprpaper next to awww: "swaybg,hyprpaper" (the steps come at the end).
    covers=$(json_fields "$detected" covers 2> /dev/null) || covers=
    fade=$(json_fields "$detected" fade 2> /dev/null) || fade=
    detail=$(json_fields "$detected" detail 2> /dev/null) || detail=

    # 5. to 9.
    take_lock
    save_wallpaper
    adopt_left_pairs
    install_program
    install_units
    decide_start_line "$add"
    import_session
    # The old program and units stay until the timer starts: if it does not, the EXIT
    # trap puts them back.
    systemctl --user start "$TIMER"
    finish_install
    # After the install is complete, so that a failed install leaves no start line
    # that points at a deleted program.
    start_line "$add" || warn "the start line step failed"
    echo "$APP: installed. The wallpaper shows the map within a few seconds."
    echo "$APP: to uninstall, run: ./install.sh --uninstall"
    if [ "$fade" = true ]; then
        echo "$APP: ${detail:-hyprpaper 0.8.5} shows a short fade at each change of the map. The map changes only when the data changes. A hyprpaper after 0.8.5 ends the fade with no new install, after hyprpaper starts again (for example at the next login)."
    fi
    IFS=',' read -ra programs <<< "$covers"
    for program in "${programs[@]}"; do
        case $program in
            swaybg | hyprpaper) cover_steps "$program" ;;
        esac
    done
}

# Clears the failed state of the units. A unit that is not loaded has no state:
# systemctl then prints "... not loaded." and that is not an error here.
reset_failed() {
    local line
    while IFS= read -r line; do
        case $line in
            *' not loaded'*) ;;
            *) warn "$line" ;;
        esac
    done < <(systemctl --user reset-failed "$@" 2>&1)
}

# remove_start_line <file> <marker> <line>: removes the marker line and the start line after
# it, once, and nothing else. Status 0: removed. 3: the file or the lines are not
# found, so there is nothing to try again. 1: the file cannot be written.
remove_start_line() {
    local file=$1 marker=$2 line=$3 target temporary message status=0
    if [ ! -f "$file" ]; then
        warn "$file is not found: the start line is not removed"
        return 3
    fi
    # Write the file behind a symbolic link. The temporary file is a copy with the
    # mode, owner and ACLs of the file; the new text then replaces its contents.
    target=$(readlink -f -- "$file") || target=$file
    temporary=$target.$APP.tmp
    # chmod u+w: the copy of a read-only config is read-only too. The mode of the
    # target goes back on after the write.
    if ! message=$({ cp -p -- "$target" "$temporary" && chmod u+w -- "$temporary"; } 2>&1); then
        rm -f -- "$temporary"
        warn "cannot write $file: ${message:-cp failed}. The start line is not removed"
        return 1
    fi
    MARKER=$marker LINE=$line awk '
        BEGIN { marker = ENVIRON["MARKER"]; line = ENVIRON["LINE"] }
        { lines[NR] = $0; if ($0 == marker) markers++ }
        END {
            # The marker is unique to one addition: a copy makes the match ambiguous.
            if (markers > 1) exit 4
            for (i = 1; i < NR; i++)
                if (lines[i] == marker && lines[i + 1] == line) { skip = i; break }
            if (!skip) exit 3
            for (i = 1; i <= NR; i++)
                if (i != skip && i != skip + 1) print lines[i]
        }' "$target" > "$temporary" || status=$?
    case $status in
        0) ;;
        3)
            rm -f -- "$temporary"
            warn "the start line that the install added is not found in $file: the file is not changed"
            return 3 ;;
        4)
            rm -f -- "$temporary"
            warn "the marker line of the start line is more than once in $file: the file is not changed. Remove the start line by hand"
            return 1 ;;
        *)
            rm -f -- "$temporary"
            warn "cannot write $file: the new text cannot be written (status $status). The start line is not removed"
            return 1 ;;
    esac
    if ! chmod --reference="$target" -- "$temporary" || ! mv -- "$temporary" "$target"; then
        rm -f -- "$temporary"
        warn "cannot write $file: remove the start line by hand"
        return 1
    fi
    echo "Removed the start line from $(show_path "$file")."
}

# Removes each entry of the record and of START_LEFT. The entries that cannot be
# written go to a new START_LEFT; an entry that is not found gets only its warning.
# fd 3: the commands in the loop cannot read the lists.
remove_start_lines() {
    local list file marker line key status left=()
    local -A seen=()
    for list in "$START_RECORD" "$START_LEFT"; do
        [ -f "$list" ] || continue
        while IFS= read -r -u 3 file; do
            if ! IFS= read -r -u 3 marker || ! IFS= read -r -u 3 line; then
                warn "$list ends after the file $file: remove its start line by hand"
                break
            fi
            key=$file$'\n'$marker$'\n'$line
            [ -z "${seen[$key]:-}" ] || continue
            seen[$key]=1
            status=0
            remove_start_line "$file" "$marker" "$line" || status=$?
            [ "$status" -ne 1 ] || left+=("$file" "$marker" "$line")
        done 3< "$list"
    done
    if [ ${#left[@]} -eq 0 ]; then
        rm -f -- "$START_LEFT"
        return 0
    fi
    if printf '%s\n' "${left[@]}" > "$START_LEFT.tmp" && mv -- "$START_LEFT.tmp" "$START_LEFT"; then
        echo "The start lines that are not removed are listed in $(show_path "$START_LEFT")."
        echo "The next uninstall tries again."
    else
        rm -f -- "$START_LEFT.tmp"
        warn "cannot write $START_LEFT: remove the start lines by hand"
    fi
}

# list_text <json> <key>: the array under key as "A, B", or nothing.
list_text() {
    "$GJS" -c '
        const value = JSON.parse(ARGV[0])[ARGV[1]];
        if (!Array.isArray(value) || value.some(item => typeof item !== "string" || item.includes("\n")))
            throw new Error("not a list of names");
        print(value.join(", "));' "$1" "$2"
}

# Puts back the saved wallpaper (pictures and colors). Then each output that still
# shows a picture of the program gets black (awww: the color; hyprpaper: a black
# picture in XDG_RUNTIME_DIR): a new awww-daemon shows a color, and an install that
# saved nothing (or only colors) must not leave the frozen map. If the
# restore fails, the saved file moves to KEPT, outside STATEDIR, and its path is
# printed. Fails (status 1) if SAVED must stay where it is.
restore_wallpaper() {
    local reason='' json='' errors restored='' cleared='' output
    local -a folders=() names=()
    if GJS=$(command -v gjs); then
        mapfile -t folders < <(own_folders)
        errors=$(mktemp) || errors=/dev/null
        if [ -f "$SAVED" ]; then
            json=$(cli restore "$SAVED" "${folders[@]}" 2> "$errors") || reason=$(cat "$errors" 2> /dev/null)
        else
            json=$(cli clear-own "${folders[@]}" 2> "$errors") || reason=$(cat "$errors" 2> /dev/null)
        fi
        [ "$errors" = /dev/null ] || rm -f -- "$errors"
        if [ -n "$reason" ]; then
            # The last line is the message of install-cli.js.
            reason=${reason##*$'\n'}
            reason=${reason#"$APP: "}
        elif [ -z "$json" ]; then
            reason='install-cli.js failed'
        else
            # clear-own gives no "restored" list.
            [ ! -f "$SAVED" ] || restored=$(list_text "$json" restored 2> /dev/null) ||
                reason='cannot read the result of install-cli.js restore'
            cleared=$(list_text "$json" cleared 2> /dev/null) ||
                reason='cannot read the result of install-cli.js'
        fi
    else
        reason='gjs is not installed'
    fi
    if [ -z "$reason" ]; then
        if [ -n "$restored" ]; then
            echo "Restored the saved wallpaper on $restored."
            if [ -n "$cleared" ]; then
                IFS=',' read -ra names <<< "$cleared"
                for output in "${names[@]}"; do
                    echo "Cleared ${output# }: it showed the map."
                done
            fi
        elif [ -n "$cleared" ]; then
            echo "Nothing was saved; cleared the map from $cleared."
        else
            echo "Nothing was saved, and no output shows the map."
        fi
        return 0
    fi
    if [ ! -f "$SAVED" ]; then
        echo "Nothing was saved. Could not clear the map: $reason"
        echo "If your config sets a wallpaper, your next login shows it."
        return 0
    fi
    echo "Could not restore the wallpaper: $reason"
    echo "If your config sets a wallpaper, your next login shows it."
    if mv -f -- "$SAVED" "$KEPT"; then
        echo "The saved wallpaper is in $(show_path "$KEPT")."
        return 0
    fi
    warn "cannot move the saved wallpaper to $KEPT"
    echo "The saved wallpaper is in $(show_path "$SAVED")."
    return 1
}

uninstall_app() {
    local unit unit_cache keep_saved=0
    # The uninstall is the way out: without flock it goes on, without the lock.
    if command -v flock > /dev/null; then
        take_lock
    else
        warn "flock is missing; uninstalling without the lock"
    fi
    # Stop the timer first: a run after the restore would set the map again.
    if [ -e "$UNITDIR/$TIMER" ]; then
        systemctl --user disable --now "$TIMER" || warn "cannot stop $TIMER"
        # A run that fails while it stops queues the failure unit (OnFailure=). So stop
        # the failure unit in a later call than the service: its wallpaper command
        # cannot come after the restore below.
        systemctl --user stop "$APP.service" || warn "cannot stop $APP.service"
        systemctl --user stop "$APP-failed.service" || warn "cannot stop $APP-failed.service"
    else
        # Not installed, or the unit files are gone: stop what can still run, quietly.
        systemctl --user stop "$TIMER" "$APP.service" "$APP-failed.service" 2>/dev/null || true
    fi
    reset_failed "$APP.service" "$APP-failed.service"

    restore_wallpaper || keep_saved=1
    if [ -f "$START_RECORD" ] || [ -f "$START_LEFT" ]; then
        remove_start_lines
    fi

    # The service writes its cache to the XDG_CACHE_HOME of its unit. The shell of the
    # uninstall can have another value, so delete both folders.
    unit_cache=$(unit_cache_home)
    for unit in "${UNITS[@]}"; do
        rm -f "$UNITDIR/$unit" "$UNITDIR/$unit.new"
    done
    # disable --now removes this link; it can stay if systemctl failed.
    rm -f "$WANTS_LINK"
    rm -rf "$APPDIR" "$NEW" "$OLD" "$CACHEDIR"
    if [ "$keep_saved" -eq 1 ]; then
        # Delete all of STATEDIR but the saved wallpaper.
        (
            shopt -s nullglob dotglob
            for item in "$STATEDIR"/*; do
                [ "$item" = "$SAVED" ] || rm -rf -- "$item"
            done
        )
    else
        rm -rf "$STATEDIR"
    fi
    # Only an absolute path: a damaged line must not delete a folder below the current one.
    if [[ $unit_cache == /* ]]; then
        rm -rf "${unit_cache:?}/$APP"
    fi
    if [ -n "${XDG_RUNTIME_DIR:-}" ]; then
        rm -rf "${XDG_RUNTIME_DIR:?}/$APP"
    fi
    systemctl --user daemon-reload || warn "systemctl --user daemon-reload failed"
    echo "$APP: uninstalled."
}

mode=install
add=0
ALLOW_FADE=0
for arg in "$@"; do
    case $arg in
        --help | -h) usage; exit 0 ;;
        --add-start-line) add=1 ;;
        --allow-hyprpaper-fade) ALLOW_FADE=1 ;;
        --uninstall) mode=uninstall ;;
        *) usage >&2; exit 2 ;;
    esac
done
if [ "$mode" = uninstall ] && [ "$add" -eq 1 ]; then
    usage >&2
    exit 2
fi
# A relative XDG folder would make the paths depend on the current folder.
for dir in "$APPDIR" "$UNITDIR" "$STATEDIR" "$CACHEDIR" "$LOCK"; do
    [[ $dir == /* ]] || die "the XDG folders must be absolute paths, not '$dir'"
done
case $mode in
    install) install_app "$add" ;;
    uninstall) uninstall_app ;;
esac
