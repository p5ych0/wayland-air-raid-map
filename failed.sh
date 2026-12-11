#!/bin/sh
# SPDX-License-Identifier: MIT
# The failure banner (spec 5.7): wayland-air-raid-map-failed.service runs this script
# when a run of the updater fails. It needs no GJS, Cairo or Pango, so it cannot fail
# for the same reason as the updater. The next good run puts the live map back.
# Usage: failed.sh <banner.png>
# It exits 0 when no wallpaper daemon runs or the session is gone. A command that
# fails gives exit 1 and one line on stderr.

fail() {
    echo "wayland-air-raid-map-failed: $1" >&2
    exit "${2:-1}"
}

# oneline <text>: the text on one line.
oneline() { printf '%s' "$1" | tr '\n' ' '; }

[ $# -eq 1 ] || fail 'usage: failed.sh <banner.png>' 2
banner=$1

# The sockets are the same as socketPath() in compositors/*.js.
compositor=
if [ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ] && [ -n "${XDG_RUNTIME_DIR:-}" ] &&
    [ -e "$XDG_RUNTIME_DIR/hypr/$HYPRLAND_INSTANCE_SIGNATURE/.socket.sock" ]; then
    compositor=hyprland
elif [ -n "${SWAYSOCK:-}" ] && [ -e "$SWAYSOCK" ]; then
    compositor=sway
elif [ -n "${NIRI_SOCKET:-}" ] && [ -e "$NIRI_SOCKET" ]; then
    compositor=niri
fi
# The session is gone.
[ -n "$compositor" ] || exit 0

uid=$(id -u)

# running <name>: true if a process of the current user has this name.
running() {
    if command -v pgrep >/dev/null 2>&1; then
        pgrep -u "$uid" -x "$1" >/dev/null 2>&1
        return
    fi
    for dir in /proc/[0-9]*; do
        [ -r "$dir/comm" ] || continue
        read -r comm < "$dir/comm" 2>/dev/null || continue
        [ "$comm" = "$1" ] || continue
        while read -r key value _; do
            if [ "$key" = "Uid:" ]; then
                [ "$value" = "$uid" ] && return 0
                break
            fi
        done < "$dir/status" 2>/dev/null
    done
    return 1
}

for pair in awww-daemon:awww swww-daemon:swww; do
    if running "${pair%%:*}"; then
        message=$("${pair##*:}" img --resize no --fill-color 0e1722 --transition-type none "$banner" 2>&1) ||
            fail "${pair##*:} img failed: $(oneline "$message")"
        exit 0
    fi
done

if [ "$compositor" = hyprland ] && running hyprpaper; then
    case $banner in
        *,*) fail "the banner path has a comma: $banner" 2 ;;
    esac
    monitors=$(hyprctl monitors 2>&1) || fail "hyprctl monitors failed: $(oneline "$monitors")"
    names=$(printf '%s\n' "$monitors" | sed -n 's/^Monitor \([^ ]*\) (ID [0-9]*):.*/\1/p')
    errors=
    for output in $names; do
        message=$(hyprctl hyprpaper wallpaper "$output, $banner, contain" 2>&1) ||
            errors="$errors $output: $(oneline "$message");"
    done
    [ -z "$errors" ] || fail "hyprctl hyprpaper wallpaper failed:$errors"
fi
exit 0
