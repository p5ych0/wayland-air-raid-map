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

# disabled <compositor/backend>: the install wrote the pairs of BACKEND_DISABLED
# (backends/index.js) next to the banner, one in a line. A pair that is turned off is not
# used. No pair is turned off in this version. The updater can still refuse hyprpaper
# (hyprpaper 0.8.5 without --allow-hyprpaper-fade) and fail at each run: the hyprpaper
# part below sends the banner only to an output that does not show it yet, so that the
# banner does not come again (a fade on 0.8.5) every 30 s.
disabled() {
    [ -f "${banner%/*}/disabled-pairs" ] && grep -qxF "$1" "${banner%/*}/disabled-pairs"
}

if ! disabled "$compositor/awww"; then
    for pair in awww-daemon:awww swww-daemon:swww; do
        if running "${pair%%:*}"; then
            message=$("${pair##*:}" img --resize no --fill-color 0e1722 --transition-type none "$banner" 2>&1) ||
                fail "${pair##*:} img failed: $(oneline "$message")"
            exit 0
        fi
    done
fi

# hyprpaper has no fill color: "contain" fills the rest of the monitor with black. The
# install draws banner-<W>x<H>.png next to the banner for each monitor size (physical
# pixels after rotation), so show that file with "cover". A monitor without such a file
# (added after the install) gets the small banner with "contain". An output that shows
# that file already (hyprctl hyprpaper listactive, one "<output>: <path>" line for each
# output) gets no new call: on hyprpaper 0.8.5 each call is a fade.
if [ "$compositor" = hyprland ] && ! disabled hyprland/hyprpaper && running hyprpaper; then
    case $banner in
        *,*) fail "the banner path has a comma: $banner" 2 ;;
    esac
    monitors=$(hyprctl monitors 2>&1) || fail "hyprctl monitors failed: $(oneline "$monitors")"
    # One "<name> <W>x<H>" line for each monitor. The mode line comes after the
    # "Monitor" line; an odd transform turns the monitor by 90 or 270 degrees.
    sizes=$(printf '%s\n' "$monitors" | awk '
        function flush() { if (name != "") print name, (transform % 2 ? h "x" w : w "x" h) }
        /^Monitor [^ ]* \(ID [0-9]*\):/ { flush(); name = $2; w = ""; h = ""; transform = 0; next }
        name != "" && w == "" && match($0, /^[ \t]*[0-9]+x[0-9]+@/) {
            split(substr($0, RSTART, RLENGTH - 1), size, "x"); sub(/^[ \t]*/, "", size[1])
            w = size[1]; h = size[2]; next
        }
        name != "" && /^[ \t]*transform: [0-9]+/ { transform = $2 + 0 }
        END { flush() }')
    dir=${banner%/*}
    # A failed listactive shows nothing: each output gets the banner.
    active=$(hyprctl hyprpaper listactive 2>/dev/null) || active=
    # hyprctl resolves the symbolic links of the path, so listactive shows the resolved
    # folder. The banner files themselves are not links.
    real=$(cd -P "$dir" 2>/dev/null && pwd -P) || real=$dir
    errors=
    while read -r output size; do
        [ -n "$output" ] || continue
        if [ -f "$dir/banner-$size.png" ]; then
            file=$dir/banner-$size.png fit=cover
        else
            file=$banner fit=contain
        fi
        printf '%s\n' "$active" | grep -qxF -e "$output: $file" -e "$output: $real/${file##*/}" && continue
        request="$output, $file, $fit"
        message=$(hyprctl hyprpaper wallpaper "$request" 2>&1) ||
            errors="$errors $output: $(oneline "$message");"
    done <<SIZES
$sizes
SIZES
    [ -z "$errors" ] || fail "hyprctl hyprpaper wallpaper failed:$errors"
fi
exit 0
