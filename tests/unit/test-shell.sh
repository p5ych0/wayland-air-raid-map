#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Tests for failed.sh, start.sh.in and the unit files. Fake commands log their argv,
# one "name [arg1] [arg2]" line per call.
set -u
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
n=0

ok() { n=$((n + 1)); echo "ok $n - $1"; }
nok() { n=$((n + 1)); echo "not ok $n - $1"; [ -z "${2:-}" ] || echo "# $2"; fail=1; }
check() { # check <name> <expected> <actual>
    if [ "$2" = "$3" ]; then ok "$1"; else nok "$1" "expected [$2] got [$3]"; fi
}

bin="$tmp/bin"; mkdir -p "$bin"
log="$tmp/log"
for name in awww swww hyprctl systemctl logger; do
    cat > "$bin/$name" <<EOF2
#!/bin/sh
printf '%s' "$name" >> "$log"
for a in "\$@"; do printf ' [%s]' "\$a" >> "$log"; done
echo >> "$log"
[ "$name" != hyprctl ] || [ "\$1" != monitors ] || cat "$tmp/monitors.txt"
[ "$name" != hyprctl ] || [ "\${2:-}" != listactive ] || [ ! -f "$tmp/listactive.txt" ] || cat "$tmp/listactive.txt"
[ "$name" != systemctl ] || [ -z "\${FAKE_SYSTEMCTL_FAIL:-}" ] || exit 1
exit 0
EOF2
    chmod +x "$bin/$name"
done
# FAKE_RUNNING: space-separated names of the daemons that "run".
cat > "$bin/pgrep" <<EOF2
#!/bin/sh
printf 'pgrep' >> "$log"
for a in "\$@"; do printf ' [%s]' "\$a" >> "$log"; done
echo >> "$log"
for name in \$FAKE_RUNNING; do
    [ "\$name" != "\$(eval echo "\\\${\$#}")" ] || exit 0
done
exit 1
EOF2
chmod +x "$bin/pgrep"
# Text form of `hyprctl monitors` (Hyprland 0.57.2 format, two monitors).
{
    for m in DP-1:0 HDMI-A-1:1; do
        set -- "${m%%:*}" "${m##*:}"
        printf 'Monitor %s (ID %s):\n\t1920x1080@60.00000 at 0x0\n\tdescription: Fake %s\n' "$1" "$2" "$1"
        printf '\tactive workspace: 1 (1)\n\tspecial workspace: 0 ()\n\tscale: 1\n\n'
    done
} > "$tmp/monitors.txt"
mkdir -p "$tmp/run/hypr/sig"
: > "$tmp/run/hypr/sig/.socket.sock"
: > "$tmp/sway.sock"
hypr_env=(XDG_RUNTIME_DIR="$tmp/run" HYPRLAND_INSTANCE_SIGNATURE=sig)

# run_failed <running> <banner> [VAR=value...]: failed.sh with a clean environment.
run_failed() {
    : > "$log"
    local running=$1 banner=$2; shift 2
    env -i PATH="$bin:/usr/bin:/bin" FAKE_RUNNING="$running" "$@" /bin/sh "$root/failed.sh" "$banner" \
        > "$tmp/out" 2> "$tmp/err"
    echo $? > "$tmp/code"
}
calls() { grep -v '^pgrep' "$log"; }

run_failed "awww-daemon" /b/banner.png "${hypr_env[@]}"
check "failed.sh with awww: exit" 0 "$(cat "$tmp/code")"
check "failed.sh with awww" \
    "awww [img] [--resize] [no] [--fill-color] [0e1722] [--transition-type] [none] [/b/banner.png]" "$(calls)"
check "failed.sh with awww: quiet" "" "$(cat "$tmp/out" "$tmp/err")"
if grep -q '^pgrep \[-u\] \[[0-9]*\] \[-x\]' "$log"; then ok "failed.sh checks only own processes"; else nok "failed.sh checks only own processes"; fi

run_failed "swww-daemon" /b/banner.png "${hypr_env[@]}"
check "failed.sh with swww-daemon uses swww" \
    "swww [img] [--resize] [no] [--fill-color] [0e1722] [--transition-type] [none] [/b/banner.png]" "$(calls)"

run_failed "hyprpaper" /b/banner.png "${hypr_env[@]}"
check "failed.sh with hyprpaper sets each output: exit" 0 "$(cat "$tmp/code")"
check "failed.sh with hyprpaper sets each output" \
    "hyprctl [monitors]
hyprctl [hyprpaper] [listactive]
hyprctl [hyprpaper] [wallpaper] [DP-1, /b/banner.png, contain]
hyprctl [hyprpaper] [wallpaper] [HDMI-A-1, /b/banner.png, contain]" "$(calls)"

# hyprpaper 0.8.5 "contain" fills the rest of the monitor with black. The install draws a
# full-size banner for each monitor size next to banner.png (banner-<W>x<H>.png, the
# physical size after the transform); failed.sh shows it with "cover" (spec 5.7).
mkdir -p "$tmp/app"
: > "$tmp/app/banner.png"
: > "$tmp/app/banner-1920x1080.png"
run_failed "hyprpaper" "$tmp/app/banner.png" "${hypr_env[@]}"
check "failed.sh with hyprpaper shows the banner of the monitor size with cover" \
    "hyprctl [monitors]
hyprctl [hyprpaper] [listactive]
hyprctl [hyprpaper] [wallpaper] [DP-1, $tmp/app/banner-1920x1080.png, cover]
hyprctl [hyprpaper] [wallpaper] [HDMI-A-1, $tmp/app/banner-1920x1080.png, cover]" "$(calls)"
check "failed.sh with hyprpaper and full-size banners: exit" 0 "$(cat "$tmp/code")"
# A rotated monitor (transform 1, 3 or odd) has the size with width and height swapped. A
# size without a banner (a monitor added after the install) gets banner.png with contain.
cp "$tmp/monitors.txt" "$tmp/monitors-two.txt"
{
    printf 'Monitor DP-2 (ID 0):\n\t2560x1440@59.95100 at 0x0\n\tdescription: Fake\n\tscale: 1.25\n\ttransform: 1\n\n'
    printf 'Monitor DP-3 (ID 1):\n\t1920x1080@60.00000 at 1152x0\n\tscale: 1\n\ttransform: 2\n\n'
    printf 'Monitor DP-4 (ID 2):\n\t3840x2160@60.00000 at 3072x0\n\tscale: 2\n\ttransform: 0\n\n'
} > "$tmp/monitors.txt"
: > "$tmp/app/banner-1440x2560.png"
run_failed "hyprpaper" "$tmp/app/banner.png" "${hypr_env[@]}"
check "failed.sh with hyprpaper: rotated monitors and sizes without a banner" \
    "hyprctl [monitors]
hyprctl [hyprpaper] [listactive]
hyprctl [hyprpaper] [wallpaper] [DP-2, $tmp/app/banner-1440x2560.png, cover]
hyprctl [hyprpaper] [wallpaper] [DP-3, $tmp/app/banner-1920x1080.png, cover]
hyprctl [hyprpaper] [wallpaper] [DP-4, $tmp/app/banner.png, contain]" "$(calls)"
mv "$tmp/monitors-two.txt" "$tmp/monitors.txt"

# While the updater keeps failing (for example a hyprpaper 0.8.5 that is refused with no
# marker), failed.sh runs every 30 s. On 0.8.5 each wallpaper call is a fade, so failed.sh
# sends the banner only to an output that does not show it yet (hyprctl hyprpaper
# listactive). The first failure sends it to each output.
: > "$tmp/listactive.txt"
run_failed "hyprpaper" "$tmp/app/banner.png" "${hypr_env[@]}"
check "failed.sh with hyprpaper: the first failure sends the banner" \
    "hyprctl [monitors]
hyprctl [hyprpaper] [listactive]
hyprctl [hyprpaper] [wallpaper] [DP-1, $tmp/app/banner-1920x1080.png, cover]
hyprctl [hyprpaper] [wallpaper] [HDMI-A-1, $tmp/app/banner-1920x1080.png, cover]" "$(calls)"
printf 'DP-1: %s\nHDMI-A-1: %s\n' "$tmp/app/banner-1920x1080.png" "$tmp/app/banner-1920x1080.png" > "$tmp/listactive.txt"
run_failed "hyprpaper" "$tmp/app/banner.png" "${hypr_env[@]}"
check "failed.sh with hyprpaper: a second failure with the banner shown sends nothing" \
    "0|hyprctl [monitors]
hyprctl [hyprpaper] [listactive]" "$(cat "$tmp/code")|$(calls)"
printf 'DP-1: %s\nHDMI-A-1: /home/u/wall.png\n' "$tmp/app/banner-1920x1080.png" > "$tmp/listactive.txt"
run_failed "hyprpaper" "$tmp/app/banner.png" "${hypr_env[@]}"
check "failed.sh with hyprpaper: an output without the banner still gets it" \
    "hyprctl [monitors]
hyprctl [hyprpaper] [listactive]
hyprctl [hyprpaper] [wallpaper] [HDMI-A-1, $tmp/app/banner-1920x1080.png, cover]" "$(calls)"
# hyprctl resolves the symbolic links of the path, so listactive shows the resolved path.
ln -s "$tmp/app" "$tmp/applink"
printf 'DP-1: %s\nHDMI-A-1: %s\n' "$(cd -P "$tmp/app" && pwd -P)/banner-1920x1080.png" \
    "$(cd -P "$tmp/app" && pwd -P)/banner-1920x1080.png" > "$tmp/listactive.txt"
run_failed "hyprpaper" "$tmp/applink/banner.png" "${hypr_env[@]}"
check "failed.sh with hyprpaper: the resolved path counts as the banner" \
    "hyprctl [monitors]
hyprctl [hyprpaper] [listactive]" "$(calls)"
# The small banner with "contain" (no banner of the monitor size) is checked the same way.
printf 'DP-1: /b/banner.png\n' > "$tmp/listactive.txt"
run_failed "hyprpaper" /b/banner.png "${hypr_env[@]}"
check "failed.sh with hyprpaper: the small banner is not sent again" \
    "hyprctl [monitors]
hyprctl [hyprpaper] [listactive]
hyprctl [hyprpaper] [wallpaper] [HDMI-A-1, /b/banner.png, contain]" "$(calls)"
rm -f "$tmp/listactive.txt" "$tmp/applink"

# The install writes the pairs of BACKEND_DISABLED (backends/index.js) next to the
# banner. failed.sh does not use a pair that is turned off: hyprpaper on Hyprland would
# get the banner every 30 s, with flicker, over the wallpaper of the user.
echo 'hyprland/hyprpaper' > "$tmp/app/disabled-pairs"
run_failed "hyprpaper" "$tmp/app/banner.png" "${hypr_env[@]}"
check "failed.sh skips hyprpaper while hyprland/hyprpaper is turned off" "0|" "$(cat "$tmp/code")|$(calls)"
run_failed "awww-daemon hyprpaper" "$tmp/app/banner.png" "${hypr_env[@]}"
check "failed.sh still uses awww while hyprland/hyprpaper is turned off" \
    "awww [img] [--resize] [no] [--fill-color] [0e1722] [--transition-type] [none] [$tmp/app/banner.png]" "$(calls)"
echo 'sway/awww' > "$tmp/app/disabled-pairs"
run_failed "awww-daemon" "$tmp/app/banner.png" SWAYSOCK="$tmp/sway.sock"
check "failed.sh skips awww on Sway while sway/awww is turned off" "0|" "$(cat "$tmp/code")|$(calls)"
rm "$tmp/app/disabled-pairs"

run_failed "hyprpaper" /b/banner.png SWAYSOCK="$tmp/sway.sock"
check "failed.sh with hyprpaper on sway does nothing" "0|" "$(cat "$tmp/code")|$(calls)"

run_failed "hyprpaper" /b/ba,nner.png "${hypr_env[@]}"
check "failed.sh with a comma in the banner path: exit 2" 2 "$(cat "$tmp/code")"
check "failed.sh with a comma in the banner path: message" "1" \
    "$(grep -c '^wayland-air-raid-map-failed: ' "$tmp/err")"

run_failed "" /b/banner.png "${hypr_env[@]}"
check "failed.sh without daemon exits 0" "0|" "$(cat "$tmp/code")|$(calls)"
check "failed.sh without daemon is quiet" "" "$(cat "$tmp/out" "$tmp/err")"

run_failed "awww-daemon hyprpaper" /b/banner.png HYPRLAND_INSTANCE_SIGNATURE=gone XDG_RUNTIME_DIR="$tmp/run"
check "failed.sh after session end exits 0" "0|" "$(cat "$tmp/code")|$(calls)"
check "failed.sh after session end is quiet" "" "$(cat "$tmp/out" "$tmp/err")"
run_failed "awww-daemon" /b/banner.png
check "failed.sh without session variables exits 0" "0|" "$(cat "$tmp/code")|$(calls)"

# A socket that exists wins over a variable that points to a dead socket.
run_failed "awww-daemon" /b/banner.png HYPRLAND_INSTANCE_SIGNATURE=gone XDG_RUNTIME_DIR="$tmp/run" SWAYSOCK="$tmp/sway.sock"
check "failed.sh uses the compositor whose socket exists" 1 "$(calls | grep -c '^awww')"

# A real command failure: exit 1, one line.
cat > "$bin/awww" <<'EOF2'
#!/bin/sh
echo boom >&2
exit 3
EOF2
run_failed "awww-daemon" /b/banner.png "${hypr_env[@]}"
check "failed.sh command failure: exit 1" 1 "$(cat "$tmp/code")"
check "failed.sh command failure: one prefixed line" "1|1" \
    "$(wc -l < "$tmp/err" | tr -d ' ')|$(grep -c '^wayland-air-raid-map-failed: ' "$tmp/err")"

# /proc fallback: a PATH without pgrep. A process named awww-daemon of this user is found.
nopgrep="$tmp/nopgrep"; mkdir -p "$nopgrep"
cat > "$nopgrep/awww" <<EOF2
#!/bin/sh
printf awww >> "$log"
for a in "\$@"; do printf ' [%s]' "\$a" >> "$log"; done
echo >> "$log"
EOF2
chmod +x "$nopgrep/awww"
for tool in id sed tr; do ln -s "$(command -v $tool)" "$nopgrep/$tool"; done
ln -s "$(command -v sleep)" "$nopgrep/awww-daemon"
"$nopgrep/awww-daemon" 30 & sleeper=$!
: > "$log"
env -i PATH="$nopgrep" "${hypr_env[@]}" /bin/sh "$root/failed.sh" /b/banner.png > "$tmp/out" 2> "$tmp/err"
code=$?
kill "$sleeper" 2>/dev/null
check "failed.sh finds the daemon through /proc without pgrep" \
    "0|awww [img] [--resize] [no] [--fill-color] [0e1722] [--transition-type] [none] [/b/banner.png]" "$code|$(calls)"

# start script
run_start() {
    : > "$log"
    cp "$root/start.sh.in" "$tmp/start"
    env -i PATH="${start_path:-$bin:/usr/bin:/bin}" "$@" /bin/sh "$tmp/start" > "$tmp/out" 2> "$tmp/err"
    echo $? > "$tmp/code"
}
run_start WAYLAND_DISPLAY=wayland-1 XDG_CURRENT_DESKTOP=Hyprland HYPRLAND_INSTANCE_SIGNATURE=sig
check "start script imports variables then starts timer" \
    "systemctl [--user] [import-environment] [WAYLAND_DISPLAY] [XDG_CURRENT_DESKTOP] [HYPRLAND_INSTANCE_SIGNATURE]
systemctl [--user] [unset-environment] [SWAYSOCK] [NIRI_SOCKET]
systemctl [--user] [start] [wayland-air-raid-map.timer]" "$(calls)"
check "start script exits 0" 0 "$(cat "$tmp/code")"
run_start
check "start script with no variables only starts the timer" \
    "systemctl [--user] [unset-environment] [HYPRLAND_INSTANCE_SIGNATURE] [SWAYSOCK] [NIRI_SOCKET]
systemctl [--user] [start] [wayland-air-raid-map.timer]" "$(calls)"
FAKE_SYSTEMCTL_FAIL=1 run_start WAYLAND_DISPLAY=wayland-1 FAKE_SYSTEMCTL_FAIL=1
check "start script exits 0 when systemctl fails" 0 "$(cat "$tmp/code")"
check "start script logs each error with logger" 3 "$(grep -c '^logger \[-t\] \[wayland-air-raid-map\]' "$log")"
rm "$bin/logger"
start_path=$bin
FAKE_SYSTEMCTL_FAIL=1 run_start WAYLAND_DISPLAY=wayland-1 FAKE_SYSTEMCTL_FAIL=1
check "start script without logger: exit 0, message on stderr" "0|3" \
    "$(cat "$tmp/code")|$(grep -c 'wayland-air-raid-map' "$tmp/err")"

# units
svc=$(sed -e 's|@GJS@|/usr/bin/gjs|g' -e 's|@APPDIR@|/app|g' -e 's|@XDG_CACHE_HOME@|/c|g' \
    "$root/systemd/wayland-air-raid-map.service.in")
timer=$(cat "$root/systemd/wayland-air-raid-map.timer")
failed=$(sed -e 's|@APPDIR@|/app|g' "$root/systemd/wayland-air-raid-map-failed.service.in")
has() {
    if printf '%s\n' "$2" | grep -qxF -- "$3"; then ok "$1: $3"; else nok "$1: $3"; fi
}
for line in Type=oneshot MemoryMax=300M MemorySwapMax=0 TimeoutStartSec=25s SuccessExitStatus=SIGTERM \
    OnFailure=wayland-air-raid-map-failed.service After=wayland-air-raid-map-failed.service \
    'ExecStart=/usr/bin/gjs -m /app/updater/main.js'; do
    has "units have the limits (service)" "$svc" "$line"
done
# The run needs a compositor variable in the manager environment. Without one (a KDE
# Plasma or GNOME session of the same user starts graphical-session.target too), systemd
# skips the run: no GJS start, no failure, no OnFailure (spec 5.7). On the service, not on
# the timer: the condition is checked at each start, so the next run after the start
# command imports the variables works.
svc_unit=$(printf '%s\n' "$svc" | awk '/^\[/ { section = $0; next } section == "[Unit]"')
for line in 'ConditionEnvironment=|HYPRLAND_INSTANCE_SIGNATURE' 'ConditionEnvironment=|SWAYSOCK' \
    'ConditionEnvironment=|NIRI_SOCKET'; do
    has "the service [Unit] skips a run without a compositor" "$svc_unit" "$line"
done
check "the service has exactly 3 conditions" 3 "$(printf '%s\n' "$svc" | grep -c '^Condition')"
check "the timer has no condition" 0 "$(printf '%s\n' "$timer" | grep -c '^Condition')"
# The order only: the service does not pull in the failure unit.
check "the service does not want or require the failure unit" 0 \
    "$(printf '%s\n' "$svc" | grep -cE '^(Wants|Requires|Requisite|BindsTo)=.*wayland-air-raid-map-failed\.service')"
for line in OnActiveSec=1s OnUnitActiveSec=30s AccuracySec=1s PartOf=graphical-session.target \
    After=graphical-session.target WantedBy=graphical-session.target; do
    has "units have the limits (timer)" "$timer" "$line"
done
for line in Type=oneshot TimeoutStartSec=15s \
    'ExecStart=/bin/sh /app/failed.sh /app/banner.png'; do
    has "units have the limits (failed)" "$failed" "$line"
done
check "units have no unrendered placeholder" 0 "$(printf '%s\n%s\n%s\n' "$svc" "$timer" "$failed" | grep -c '@[A-Z_]*@')"

exit $fail
