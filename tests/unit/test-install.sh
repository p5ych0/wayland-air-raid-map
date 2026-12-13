#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Tests for install.sh. HOME and the XDG folders are in a temporary folder. PATH holds
# fake commands and a folder with the basic tools only, so the real gjs, systemctl and
# compositor commands are never found. The fake gjs gives canned install-cli.js
# results and runs the real gjs only for "gjs -c" (install.sh reads JSON with it).
# The full install runs in the container of tests/wayland.
# shellcheck disable=SC2016,SC2088 # Config text and messages hold a literal $ and ~.
set -u
export LC_ALL=C
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
n=0
bad_n=0

ok() { n=$((n + 1)); echo "ok $n - $1"; }
nok() { n=$((n + 1)); echo "not ok $n - $1"; [ -z "${2:-}" ] || echo "# $2"; fail=1; }
check() { # check <name> <expected> <actual>
    if [ "$2" = "$3" ]; then ok "$1"; else nok "$1" "expected [$2] got [$3]"; fi
}
check_true() { # check_true <name> <command...>
    local name=$1; shift
    if "$@"; then ok "$name"; else nok "$name" "false: $*"; fi
}

real_gjs=$(command -v gjs) || { echo "1..0 # skip: gjs is not installed"; exit 0; }

# The basic tools, without gjs and without the session commands.
sys="$tmp/sys"; mkdir -p "$sys"
for tool in bash sh cat sed awk grep cp mv rm mkdir dirname basename readlink chmod mktemp \
    tr touch head tail id ls env printf test cmp sort wc date flock; do
    path=$(command -v "$tool") || continue
    [[ $path == /* ]] && ln -s "$path" "$sys/$tool"
done

# The fake gjs. FAKE is the folder of one case: detect.json or detect.err, save.json,
# startline-for.json, os-release, restore.fail, restore.json, clear-own.json,
# clear-own.fail. startline.file and startline.line give
# the startline result: present is true when a line-based config ("#" marker) has the
# line. With target.active, the line is not needed when the manager has SWAYSOCK
# (manager.SWAYSOCK, from the fake systemctl) and SWAYSOCK is not a name after startline. startline-for <the start command> gives the
# same result without the target check; startline-for of another command gives
# startline-for.json. Each call is logged.
fakes="$tmp/fakes"; mkdir -p "$fakes"
cat > "$fakes/gjs" <<EOF
#!/bin/bash
echo "gjs \$*" >> "\$FAKE/log"
if [ "\$1" = -c ]; then exec "$real_gjs" "\$@"; fi
[ "\$1" = -m ] || exit 9
case \$2 in
    */updater/check-deps.js) exit 0 ;;
    */updater/own-picture.js) exec "$real_gjs" "\$@" ;;
    */updater/banner.js)
        dir=\$(dirname "\$3"); : > "\$3"; shift 3
        for size in "\$@"; do : > "\$dir/banner-\$size.png"; done
        exit 0 ;;
    */updater/install-cli.js) [ "\$3" != disabled-pairs ] || exec "$real_gjs" "\$@" ;;
    *) exit 9 ;;
esac
case \$3 in
    detect)
        if [ -e "\$FAKE/detect.err" ]; then cat "\$FAKE/detect.err" >&2; exit 1; fi
        cat "\$FAKE/detect.json" ;;
    save) cat "\$FAKE/save.json" ;;
    banner-sizes)
        if [ -e "\$FAKE/banner-sizes.fail" ]; then echo "wayland-air-raid-map: hyprctl -j monitors failed" >&2; exit 1; fi
        cat "\$FAKE/banner-sizes.json" ;;
    startline|startline-for)
        if [ "\$3" = startline-for ] && [[ \$4 != */wayland-air-raid-map/start ]]; then
            cat "\$FAKE/startline-for.json"; exit 0
        fi
        if [ -e "\$FAKE/startline.fail" ]; then echo "wayland-air-raid-map: HOME is not set." >&2; exit 1; fi
        if [ -e "\$FAKE/startline.bad" ]; then echo "not json"; exit 0; fi
        if [ "\$3" = startline ] && [ -e "\$FAKE/target.active" ] && [ -e "\$FAKE/manager.SWAYSOCK" ] &&
            [[ " \${*:4} " != *" SWAYSOCK "* ]]; then
            echo '{"needed":false,"reason":"graphical-session.target is active; the timer starts with it"}'
            exit 0
        fi
        file=\$(cat "\$FAKE/startline.file"); line=\$(cat "\$FAKE/startline.line")
        marker='# added by wayland-air-raid-map'
        [ ! -e "\$FAKE/startline.marker" ] || marker=\$(cat "\$FAKE/startline.marker")
        present=false
        if [ "\${marker:0:1}" = '#' ] && [ -f "\$file" ] && grep -qxF -- "\$line" "\$file"; then present=true; fi
        json() { printf '%s' "\$1" | sed 's/[\\\\"]/\\\\&/g'; }
        printf '{"needed":true,"file":"%s","marker":"%s","line":"%s","present":%s}\n' \
            "\$(json "\$file")" "\$(json "\$marker")" "\$(json "\$line")" "\$present" ;;
    restore)
        if [ -e "\$FAKE/restore.fail" ]; then echo "wayland-air-raid-map: awww img failed" >&2; exit 1; fi
        if [ -e "\$FAKE/restore.json" ]; then cat "\$FAKE/restore.json"; else echo '{"restored":["eDP-1"],"cleared":[]}'; fi ;;
    clear-own)
        if [ -e "\$FAKE/clear-own.fail" ]; then echo "wayland-air-raid-map: No supported wallpaper program runs." >&2; exit 1; fi
        if [ -e "\$FAKE/clear-own.json" ]; then cat "\$FAKE/clear-own.json"; else echo '{"cleared":[]}'; fi ;;
    *) exit 9 ;;
esac
EOF
cat > "$fakes/systemctl" <<'EOF'
#!/bin/bash
echo "systemctl $*" >> "$FAKE/log"
case " $* " in
    *" is-active --quiet wayland-air-raid-map.timer "*) [ -e "$FAKE/timer.active" ] ;;
    *" is-active "*) exit 3 ;;
    *" daemon-reload "*)
        # NESTED_INSTALL: run that install.sh once from here, while the caller holds
        # its lock. Its status goes to nested.code.
        if [ -n "${NESTED_INSTALL:-}" ] && [ ! -e "$FAKE/nested.started" ]; then
            : > "$FAKE/nested.started"
            code=0
            bash "$NESTED_INSTALL" > "$FAKE/nested.out" 2>&1 || code=$?
            echo "$code" > "$FAKE/nested.code"
        fi
        [ ! -e "$FAKE/reload.fail" ] ;;
    *" start wayland-air-raid-map.timer "*)
        [ ! -e "$FAKE/start.fail" ] || exit 1
        # track: the timer is active after a start, until a stop.
        [ ! -e "$FAKE/track" ] || : > "$FAKE/timer.active"
        # start.term: the start works, then install.sh gets SIGTERM (once).
        if [ -e "$FAKE/start.term" ]; then
            rm -f "$FAKE/start.term"
            kill -TERM "$PPID"
        fi ;;
    *" stop "*)
        # As systemctl: a unit without a unit file is not loaded, and stop fails.
        for unit in "${@:3}"; do
            if [ ! -e "$HOME/.config/systemd/user/$unit" ]; then
                echo "Failed to stop $unit: Unit $unit not loaded." >&2
                exit 5
            fi
        done
        [[ " $* " != *" wayland-air-raid-map.timer "* ]] || [ ! -e "$FAKE/track" ] || rm -f "$FAKE/timer.active"
        # stop.signals: the first stop of the recovery (the timer and the service
        # together) sends the signals in the file to its process group, as a Ctrl-C in
        # the terminal does, and then goes on. stop.survived: this call did not die.
        if [ -e "$FAKE/stop.signals" ] && [ "${*:3}" = 'wayland-air-raid-map.timer wayland-air-raid-map.service' ]; then
            read -ra signals < "$FAKE/stop.signals"
            rm -f "$FAKE/stop.signals"
            for signal in "${signals[@]}"; do kill "-$signal" 0; done
            : > "$FAKE/stop.survived"
        fi
        # Did the stop of the timer and the service come before the recovery changed
        # the files?
        if [ "${*:3}" = 'wayland-air-raid-map.timer wayland-air-raid-map.service' ]; then
            # The new units: there, and without the "# old unit" line of a test.
            timer=$HOME/.config/systemd/user/wayland-air-raid-map.timer
            if [ -e "$timer" ] && ! grep -qx '# old unit' "$timer"; then : > "$FAKE/stop.saw-units"; fi
            [ ! -e "$HOME/.local/share/wayland-air-raid-map/start" ] || : > "$FAKE/stop.saw-program"
        fi ;;
    *" show-environment "*)
        [ ! -e "$FAKE/no-systemd" ] || exit 1
        for file in "$FAKE"/manager.*; do
            [ ! -e "$file" ] || echo "${file##*/manager.}=x"
        done ;;
    *" import-environment "*)
        for name in "${@:3}"; do : > "$FAKE/manager.$name"; done ;;
    *) exit 0 ;;
esac
EOF
chmod +x "$fakes/gjs" "$fakes/systemctl"
# The fakes without gjs.
nogjs="$tmp/nogjs"; mkdir -p "$nogjs"
cp "$fakes/systemctl" "$nogjs/"
# The basic tools without flock.
noflock="$tmp/noflock"; mkdir -p "$noflock"
for tool in "$sys"/*; do
    [ "${tool##*/}" = flock ] || ln -s "$(readlink "$tool")" "$noflock/${tool##*/}"
done

# The marker line of one addition: the base text, the UTC time and 4 hex characters.
MARKER_RE='^# added by wayland-air-raid-map [0-9]{8}T[0-9]{6}Z-[0-9a-f]{4}$'
# added_marker: the unique marker line in $config.
added_marker() { grep -E "$MARKER_RE" "$config"; }

# new_case <name>: a fresh HOME and XDG folders in $c, and a Sway session with awww.
new_case() {
    extra_env=()
    launcher=()
    c="$tmp/$1"
    mkdir -p "$c/home" "$c/run"
    : > "$c/log"
    printf 'ID=arch\n' > "$c/os-release"
    echo '{"compositor":"sway","backend":"awww"}' > "$c/detect.json"
    echo '{"backend":"awww","outputs":{"eDP-1":"/p/first.png"}}' > "$c/save.json"
    echo '{"sizes":"1920x1080 2560x1440"}' > "$c/banner-sizes.json"
    printf '%s' "$c/home/.config/sway/config" > "$c/startline.file"
    printf '%s' "exec $c/home/.local/share/wayland-air-raid-map/start" > "$c/startline.line"
    app="$c/home/.local/share/wayland-air-raid-map"
    state="$c/home/.local/state/wayland-air-raid-map"
    units="$c/home/.config/systemd/user"
    config="$c/home/.config/sway/config"
}

# run_install [args...]: install.sh with the fakes first in PATH. Sets out, err, code.
run_install() {
    run_with "$fakes:$sys" "$@"
}
# run_with <PATH> [args...]. launcher: a command that runs install.sh, for example setsid.
run_with() {
    local path=$1; shift
    code=0
    "${launcher[@]}" env -i "${extra_env[@]}" PATH="$path" HOME="$c/home" FAKE="$c" AIR_RAID_MAP_OS_RELEASE="$c/os-release" \
        XDG_RUNTIME_DIR="$c/run" SWAYSOCK="$c/sway.sock" \
        "$sys/bash" "$root/install.sh" "$@" > "$c/out" 2> "$c/err" || code=$?
    out=$(cat "$c/out"); err=$(cat "$c/err")
}

# --- gjs is missing ---
new_case no-gjs-arch
run_with "$sys"
check 'no gjs prints the arch command: status' 1 "$code"
check 'no gjs prints the arch command' "gjs is not installed. Install it with:
    sudo pacman -S --needed gjs libsoup3 pango gobject-introspection-runtime
Then run ./install.sh again." "$err"
check_true 'no gjs changes nothing' test ! -e "$c/home/.local"

new_case no-gjs-arch-like
printf 'ID=endeavouros\nID_LIKE="arch"\n' > "$c/os-release"
run_with "$sys"
check 'no gjs on an Arch derivative prints the arch command' "    sudo pacman -S --needed gjs libsoup3 pango gobject-introspection-runtime" "$(sed -n 2p "$c/err")"

new_case no-gjs-fedora
printf 'NAME="Fedora Linux"\nID=fedora\n' > "$c/os-release"
run_with "$sys"
check 'no gjs prints the fedora command' "gjs is not installed. Install it with:
    sudo dnf install gjs libsoup3 pango gobject-introspection
Then run ./install.sh again." "$err"

new_case no-gjs-ubuntu
printf 'ID=ubuntu\nID_LIKE=debian\n' > "$c/os-release"
run_with "$sys"
check 'no gjs prints the debian command' "    sudo apt install gjs gir1.2-soup-3.0 gir1.2-pango-1.0 gir1.2-freedesktop" "$(sed -n 2p "$c/err")"

new_case no-gjs-unknown
printf 'ID=gentoo\n' > "$c/os-release"
run_with "$sys"
check 'no gjs on unknown family lists names: status' 1 "$code"
check 'no gjs on unknown family lists names' "gjs is not installed. Install these items:
    gjs, libsoup 3, Pango, the cairo typelib (cairo-1.0.typelib)
Then run ./install.sh again." "$err"

# The packages of the gjs hint are gjs and the packages of updater/deps.js (the README
# table has the same packages): one list for each family.
printf '%s\n' "import {CHECKS} from 'file://$root/updater/deps.js';" \
    "for (let i = 0; i < 3; i++) print(['gjs', ...new Set(CHECKS.map(check => check.packages[i]))].join(' '));" \
    > "$tmp/deps-list.js"
mapfile -t deps_lists < <("$real_gjs" -m "$tmp/deps-list.js")
i=0
for id in arch fedora debian; do
    new_case "no-gjs-deps-$id"
    printf 'ID=%s\n' "$id" > "$c/os-release"
    run_with "$sys"
    check "no gjs on $id: the packages of updater/deps.js" "${deps_lists[i]:-none}" \
        "$(sed -n 2p "$c/err" | sed 's/^ *sudo \(pacman -S --needed\|dnf install\|apt install\) //')"
    i=$((i + 1))
done

# --- options ---
new_case options
run_install --bad
check 'unknown option: status 2' 2 "$code"
check_true 'unknown option: usage on stderr' grep -q '^Usage: ' "$c/err"
check 'unknown option: nothing on stdout' '' "$out"
run_install --help
check 'help: status 0' 0 "$code"
check_true 'help: usage on stdout' grep -q -- '--add-start-line' "$c/out"
help_text=$(tr -s ' \n' '  ' < "$c/out")
check_true 'help: the option edits only the Sway config and hyprland.conf' \
    grep -qF 'It edits only the Sway config and hyprland.conf' <<< "$help_text"
check_true 'help: the option prints the line for hyprland.lua and config.kdl' \
    grep -qF 'For hyprland.lua and the niri config.kdl, it prints the line' <<< "$help_text"
run_install --uninstall --add-start-line
check 'two modes: status 2' 2 "$code"
check_true 'options change nothing' test ! -e "$c/home/.local"

# --- --allow-hyprpaper-fade ---
FADE_LINE='hyprpaper 0.8.5 shows a short fade at each change of the map. The map changes only when the data changes. A hyprpaper after 0.8.5 ends the fade with no new install, after hyprpaper starts again (for example at the next login).'
new_case fade-flag
echo '{"compositor":"hyprland","backend":"hyprpaper","covers":[],"fade":true,"detail":"hyprpaper 0.8.5"}' > "$c/detect.json"
echo '{"sizes":"1920x1080"}' > "$c/banner-sizes.json"
run_install --allow-hyprpaper-fade
check 'fade flag: status' 0 "$code"
check 'fade flag: passed to detect' "gjs -m $root/updater/install-cli.js detect --allow-hyprpaper-fade" \
    "$(grep ' detect' "$c/log")"
check_true 'fade true: the marker is written' test -e "$app/allow-hyprpaper-fade"
check 'fade true: the line is printed once' 1 "$(grep -cF "wayland-air-raid-map: $FADE_LINE" "$c/out")"
echo '{"compositor":"hyprland","backend":"hyprpaper","covers":[],"fade":false}' > "$c/detect.json"
: > "$c/log"
run_install --allow-hyprpaper-fade
check_true 'fade false with the flag: the marker is written' test -e "$app/allow-hyprpaper-fade"
check 'fade false: no fade line' 0 "$(grep -c 'short fade' "$c/out")"
: > "$c/log"
run_install
check 'no flag: detect has no flag' "gjs -m $root/updater/install-cli.js detect" "$(grep ' detect' "$c/log")"
check_true 'no flag: a new install leaves no marker' test ! -e "$app/allow-hyprpaper-fade"
run_install --allow-hyprpaper-fade --add-start-line
check 'fade flag with --add-start-line: status' 0 "$code"
run_install --uninstall --allow-hyprpaper-fade
check 'fade flag with --uninstall: status' 0 "$code"
check_true 'fade flag with --uninstall: the program is gone' test ! -e "$app"
run_install --help
check_true 'help lists the fade flag' grep -qF -- '  --allow-hyprpaper-fade  accept hyprpaper 0.8.5, which shows a short fade at' "$c/out"
check_true 'help wraps the fade flag line' grep -qxF -- '                          each change of the map' "$c/out"

# --- swaybg ---
new_case swaybg-sway
rm "$c/detect.json"
echo 'wayland-air-raid-map: swaybg is not supported: it cannot change the picture without a restart. Use awww instead. Run ./install.sh for the steps.' > "$c/detect.err"
printf '{"compositor":"sway","needed":true,"file":"%s","line":"exec awww-daemon","present":false}\n' "$c/home/.config/sway/config" > "$c/startline-for.json"
run_install
check 'swaybg prints awww steps for sway: status' 1 "$code"
check 'swaybg prints awww steps for sway' 'swaybg is not supported: it cannot change the picture without a restart.
Use awww instead:
1. Install awww:
    sudo pacman -S --needed awww
2. In ~/.config/sway/config, remove the "output * bg" line or comment it out. Add this line, so that awww-daemon starts at each login:
    exec awww-daemon
3. Stop swaybg and start awww-daemon now:
    swaymsg reload
    swaymsg exec awww-daemon
4. Run ./install.sh again.' "$err"
check_true 'swaybg asks for the awww-daemon line' grep -q 'install-cli.js startline-for awww-daemon$' "$c/log"
check_true 'swaybg changes nothing' test ! -e "$c/home/.local"
check 'swaybg does not touch systemd' '' "$(grep -E 'enable|start |daemon-reload' "$c/log")"

# swaybg or hyprpaper next to awww: awww is chosen, but the other program can cover it.
# The install goes on and prints the steps to stop it (the steps 2 and 3 of the swaybg
# steps, without the start of awww-daemon, which runs).
new_case cover-swaybg-sway
echo '{"compositor":"sway","backend":"awww","covers":["swaybg"]}' > "$c/detect.json"
printf '{"compositor":"sway","needed":true,"file":"%s","line":"exec awww-daemon","present":false}\n' "$c/home/.config/sway/config" > "$c/startline-for.json"
run_install
check 'swaybg next to awww: the install goes on' 0 "$code"
check_true 'swaybg next to awww: installed' grep -q ': installed\.' "$c/out"
check 'swaybg next to awww: the steps' 'wayland-air-raid-map: warning: swaybg runs too. The map goes to awww, but swaybg covers it when swaybg starts after awww-daemon (Sway starts swaybg again at each reload). Stop swaybg:
1. In ~/.config/sway/config, remove the "output * bg" line or comment it out. Add this line, so that awww-daemon starts at each login:
    exec awww-daemon
2. Stop swaybg now:
    swaymsg reload' "$err"

new_case cover-hyprpaper
echo '{"compositor":"hyprland","backend":"awww","covers":["hyprpaper"]}' > "$c/detect.json"
printf '%s\n' "{\"compositor\":\"hyprland\",\"needed\":true,\"file\":\"$c/home/.config/hypr/hyprland.conf\",\"marker\":\"# added by wayland-air-raid-map\",\"line\":\"exec-once = awww-daemon\",\"present\":true}" > "$c/startline-for.json"
run_install
check 'hyprpaper next to awww: the install goes on' 0 "$code"
check 'hyprpaper next to awww: the steps' 'wayland-air-raid-map: warning: hyprpaper runs too. The map goes to awww, but hyprpaper can cover it. Stop hyprpaper:
1. In ~/.config/hypr/hyprland.conf, remove the line that starts hyprpaper. The file already starts awww-daemon at each login.
2. Stop hyprpaper now:
    pkill -x hyprpaper' "$(grep -v 'banner\|monitor sizes' "$c/err")"

new_case swaybg-niri
rm "$c/detect.json"
printf 'ID=fedora\n' > "$c/os-release"
echo 'wayland-air-raid-map: swaybg is not supported: it cannot change the picture without a restart. Use awww instead. Run ./install.sh for the steps.' > "$c/detect.err"
echo '{"compositor":"niri","needed":true,"file":"/etc/niri/my.kdl","marker":"// added by wayland-air-raid-map","line":"spawn-at-startup \"awww-daemon\"","present":false}' > "$c/startline-for.json"
run_install
check 'swaybg prints awww steps for niri on fedora' 'swaybg is not supported: it cannot change the picture without a restart.
Use awww instead:
1. Install awww:
    awww is not packaged; see https://codeberg.org/LGFae/awww
2. In /etc/niri/my.kdl, remove the line that starts swaybg. If the file does not start awww-daemon yet, add this line, so that awww-daemon starts at each login:
    spawn-at-startup "awww-daemon"
3. Stop swaybg and start awww-daemon now:
    pkill -x swaybg
    niri msg action spawn -- awww-daemon
4. Run ./install.sh again.' "$err"

new_case swaybg-hyprland
rm "$c/detect.json"
echo 'wayland-air-raid-map: swaybg is not supported: it cannot change the picture without a restart. Use awww instead. Run ./install.sh for the steps.' > "$c/detect.err"
printf '%s\n' "{\"compositor\":\"hyprland\",\"needed\":true,\"file\":\"$c/home/.config/hypr/hyprland.conf\",\"marker\":\"# added by wayland-air-raid-map\",\"line\":\"exec-once = awww-daemon\",\"present\":true}" > "$c/startline-for.json"
run_install
check 'swaybg prints awww steps for hyprland, line already present' 'swaybg is not supported: it cannot change the picture without a restart.
Use awww instead:
1. Install awww:
    sudo pacman -S --needed awww
2. In ~/.config/hypr/hyprland.conf, remove the line that starts swaybg. The file already starts awww-daemon at each login.
3. Stop swaybg and start awww-daemon now:
    pkill -x swaybg
    hyprctl dispatch exec awww-daemon
4. Run ./install.sh again.' "$err"

# Hyprland with hyprland.lua: hyprctl dispatch takes Lua there, so hyprctl eval starts
# awww-daemon.
new_case swaybg-hyprland-lua
rm "$c/detect.json"
echo 'wayland-air-raid-map: swaybg is not supported: it cannot change the picture without a restart. Use awww instead. Run ./install.sh for the steps.' > "$c/detect.err"
printf '%s\n' "{\"compositor\":\"hyprland\",\"needed\":true,\"file\":\"$c/home/.config/hypr/hyprland.lua\",\"marker\":\"-- added by wayland-air-raid-map\",\"line\":\"hl.on(\\\"hyprland.start\\\", function() hl.exec_cmd(\\\"awww-daemon\\\") end)\",\"present\":false}" > "$c/startline-for.json"
run_install
check 'swaybg, hyprland.lua: hyprctl eval starts awww-daemon' "3. Stop swaybg and start awww-daemon now:
    pkill -x swaybg
    hyprctl eval 'hl.exec_cmd(\"awww-daemon\")'" "$(grep -A2 '^3\. ' "$c/err")"

for bad in 'not json' '{"compositor":"sway"}'; do
    new_case "swaybg-bad-result-$((++bad_n))"
    rm "$c/detect.json"
    echo 'wayland-air-raid-map: swaybg is not supported: it cannot change the picture without a restart. Use awww instead. Run ./install.sh for the steps.' > "$c/detect.err"
    echo "$bad" > "$c/startline-for.json"
    run_install
    check "swaybg, bad startline-for result ($bad): status" 1 "$code"
    check "swaybg, bad startline-for result ($bad): one clear line" \
        'wayland-air-raid-map: cannot read the result of install-cli.js startline-for awww-daemon' "$(tail -n 1 "$c/err")"
done

new_case other-detect-error
rm "$c/detect.json"
echo 'wayland-air-raid-map: mpvpaper is not supported. Use awww.' > "$c/detect.err"
run_install
check 'another detect error is shown as it is: status' 1 "$code"
check 'another detect error is shown as it is' 'wayland-air-raid-map: mpvpaper is not supported. Use awww.' "$err"

new_case no-systemd
: > "$c/no-systemd"
run_install
check 'no systemd user session: status' 1 "$code"
check_true 'no systemd user session: message' grep -q 'systemctl --user does not answer' "$c/err"
check_true 'no systemd user session changes nothing' test ! -e "$c/home/.local"

# --- install ---
new_case install
run_install
check 'install: status' 0 "$code"
check 'install copies only runtime files, and draws the small banner' \
    'LICENSE backends banner.png compositors core disabled-pairs failed.sh start updater' \
    "$(cd "$app" && echo *)"
check 'install writes the turned-off pairs for failed.sh: none in this version' '' "$(cat "$app/disabled-pairs" 2>&1)"
check 'install on Sway: no monitor sizes, no full-size banners' \
    "gjs -m $app.new/updater/banner.js $app.new/banner.png" \
    "$(grep -e 'banner-sizes' -e 'banner.js' "$c/log")"
check 'install: start is executable' '-rwxr-xr-x' "$(stat -c %A "$app/start")"
check 'install: start is start.sh.in' '' "$(cmp "$root/start.sh.in" "$app/start" 2>&1)"
check 'install: units' 'wayland-air-raid-map-failed.service wayland-air-raid-map.service wayland-air-raid-map.timer' \
    "$(cd "$units" && echo *)"
check 'install: no placeholder is left' '' "$(grep -l '@[A-Z_]*@' "$units"/* 2>&1)"
check_true 'install: ExecStart has the gjs and the program' \
    grep -qxF "ExecStart=$fakes/gjs -m $app/updater/main.js" "$units/wayland-air-raid-map.service"
check_true 'install: the cache line' \
    grep -qxF "Environment=\"XDG_CACHE_HOME=$c/home/.cache\"" "$units/wayland-air-raid-map.service"
check_true 'install: the failure unit' \
    grep -qxF "ExecStart=/bin/sh $app/failed.sh $app/banner.png" "$units/wayland-air-raid-map-failed.service"
check 'install: saved wallpaper' "$(cat "$c/save.json")" "$(cat "$state/saved-wallpaper.json")"
check 'install: systemd calls in order' 'systemctl --user show-environment
systemctl --user is-active --quiet wayland-air-raid-map.timer
systemctl --user daemon-reload
systemctl --user enable wayland-air-raid-map.timer
systemctl --user show-environment
systemctl --user import-environment SWAYSOCK
systemctl --user unset-environment HYPRLAND_INSTANCE_SIGNATURE NIRI_SOCKET
systemctl --user start wayland-air-raid-map.timer' "$(grep '^systemctl' "$c/log")"
check 'install: start line message' "Add this line to ~/.config/sway/config. It starts the map at each login (the timer runs now):
    exec $c/home/.local/share/wayland-air-raid-map/start" "$(grep -A1 '^Add this line' "$c/out")"
check_true 'install: the config is not created' test ! -e "$config"
check_true 'install: no start-line record' test ! -e "$state/start-line"
check_true 'install: no new or old program left' test ! -e "$app.new" -a ! -e "$app.old"

# hyprpaper has no fill color ("contain" fills with black), so the install on Hyprland
# draws a banner of the full size of each monitor for failed.sh.
new_case install-hyprland-banners
echo '{"compositor":"hyprland","backend":"awww"}' > "$c/detect.json"
printf '%s' "$c/home/.config/hypr/hyprland.lua" > "$c/startline.file"
run_install
check 'install on Hyprland: status' 0 "$code"
check 'install on Hyprland: the small banner and one banner for each monitor size' \
    'banner-1920x1080.png banner-2560x1440.png banner.png' "$(cd "$app" && echo banner*)"
check 'install on Hyprland: one full-size banner for each monitor size (hyprpaper "contain" fills with black)' \
    "gjs -m $root/updater/install-cli.js banner-sizes
gjs -m $app.new/updater/banner.js $app.new/banner.png 1920x1080 2560x1440" \
    "$(grep -e 'banner-sizes' -e 'banner.js' "$c/log")"

# Only hyprpaper needs the full-size banners, and it runs only on Hyprland.
new_case install-niri-banner
echo '{"compositor":"niri","backend":"awww"}' > "$c/detect.json"
run_install
check 'install on niri: status' 0 "$code"
check 'install on niri: only the small banner' 'banner.png' "$(cd "$app" && echo banner*)"
check 'install on niri: no monitor sizes' '' "$(grep 'banner-sizes' "$c/log")"

# Without the monitor sizes, the install draws only the small banner, and goes on.
new_case banner-sizes-fail
echo '{"compositor":"hyprland","backend":"awww"}' > "$c/detect.json"
printf '%s' "$c/home/.config/hypr/hyprland.lua" > "$c/startline.file"
touch "$c/banner-sizes.fail"
run_install
check 'banner sizes fail: status' 0 "$code"
check 'banner sizes fail: only the small banner' 'banner.png' "$(cd "$app" && echo banner*)"
check 'banner sizes fail: a warning' \
    'wayland-air-raid-map: warning: cannot read the monitor sizes; the failure banner uses one size' \
    "$(grep 'monitor sizes' "$c/err")"

# The start line works from the next login: no compositor reload runs it.
new_case hyprland-message
echo '{"compositor":"hyprland","backend":"awww"}' > "$c/detect.json"
printf '%s' "$c/home/.config/hypr/hyprland.lua" > "$c/startline.file"
run_install
check 'hyprland: start line message' "Add this line to ~/.config/hypr/hyprland.lua. It starts the map at each login (the timer runs now):" \
    "$(grep '^Add this line' "$c/out")"

# The timer starts now, so its runs need the session variables in the user manager now
# (spec 5.8, step 6). The start command gives them only at the next login.
new_case install-session-variables
extra_env=(WAYLAND_DISPLAY=wayland-1 XDG_CURRENT_DESKTOP=sway NIRI_SOCKET=)
run_install
check 'session variables: status' 0 "$code"
check 'session variables: imported, the others removed, before the timer starts' 'systemctl --user import-environment WAYLAND_DISPLAY XDG_CURRENT_DESKTOP SWAYSOCK NIRI_SOCKET
systemctl --user unset-environment HYPRLAND_INSTANCE_SIGNATURE
systemctl --user start wayland-air-raid-map.timer' "$(grep -A2 '^systemctl --user import-environment' "$c/log")"
check 'session variables: the same list as the start command' \
    "$(sed -n 's/^for name in \(.*\); do$/\1/p' "$root/start.sh.in" | sed -n 1p)" \
    "$(sed -n 's/^SESSION_VARIABLES=(\(.*\))$/\1/p' "$root/install.sh")"
check 'socket variables: the same list as the start command' \
    "$(sed -n 's/^for name in \(.*\); do$/\1/p' "$root/start.sh.in" | sed -n 2p)" \
    "$(sed -n 's/^SOCKET_VARIABLES=(\(.*\))$/\1/p' "$root/install.sh")"
check 'socket variables: only the compositor sockets' 'HYPRLAND_INSTANCE_SIGNATURE SWAYSOCK NIRI_SOCKET' \
    "$(sed -n 's/^SOCKET_VARIABLES=(\(.*\))$/\1/p' "$root/install.sh")"

new_case second-install
run_install
echo '{"backend":"awww","outputs":{"eDP-1":"/run/map.png"}}' > "$c/save.json"
: > "$app/marker"
: > "$c/log"
run_install
check 'second install: status' 0 "$code"
check 'second install keeps the first saved wallpaper' '{"backend":"awww","outputs":{"eDP-1":"/p/first.png"}}' \
    "$(cat "$state/saved-wallpaper.json")"
check_true 'second install replaces the program' test ! -e "$app/marker"
check_true 'second install stops the old service' grep -qx 'systemctl --user stop wayland-air-raid-map.service' "$c/log"
check 'second install stops the service, then the failure unit, then builds and swaps the program' \
    'systemctl --user stop wayland-air-raid-map.service
systemctl --user stop wayland-air-raid-map-failed.service
banner' "$(grep -E 'stop wayland-air-raid-map(-failed)?\.service$|banner\.js' "$c/log" | sed 's/^gjs .*banner\.js.*/banner/')"

new_case failed-update
run_install
for unit in "$units"/wayland-air-raid-map*; do echo '# old unit' >> "$unit"; done
cp -R "$units" "$c/units-before"
: > "$app/marker"
: > "$c/reload.fail"
: > "$c/timer.active"
: > "$c/log"
run_install
check_true 'a failed update: status not 0' test "$code" -ne 0
check_true 'a failed update keeps the old program' test -e "$app/marker"
check 'a failed update keeps the old units' '' "$(diff -r "$c/units-before" "$units" 2>&1)"
check_true 'a failed update leaves no new or old program' test ! -e "$app.new" -a ! -e "$app.old"
check 'a failed update leaves no unit copies' '' "$(find "$state" "$units" -name '*old*' -o -name '*.new' 2>&1)"
check_true 'a failed update starts the timer again' grep -qx 'systemctl --user start wayland-air-raid-map.timer' "$c/log"
check_true 'a failed update: message' grep -qxF 'The install failed. The previous install is back.' "$c/err"

# The old program cannot be deleted after the new one is complete: keep the new one.
if [ "$(id -u)" -ne 0 ]; then
    new_case old-not-deleted
    run_install
    : > "$app/marker"
    chmod 555 "$app/core"
    run_install
    chmod -R u+w "$c/home/.local/share"
    check 'old program not deleted: status' 0 "$code"
    check_true 'old program not deleted: the new program stays' test ! -e "$app/marker" -a -f "$app/start"
    check_true 'old program not deleted: warning' grep -q "warning: cannot delete $app.old" "$c/err"
    check_true 'old program not deleted: the units stay' test -f "$units/wayland-air-raid-map.service"
fi

# The timer does not start at the end: the old program and units come back.
new_case failed-timer-start
run_install
for unit in "$units"/wayland-air-raid-map*; do echo '# old unit' >> "$unit"; done
cp -R "$units" "$c/units-before"
: > "$app/marker"
: > "$c/start.fail"
: > "$c/timer.active"
run_install
check_true 'a failed timer start: status not 0' test "$code" -ne 0
check_true 'a failed timer start restores the old program' test -e "$app/marker"
check 'a failed timer start restores the old units' '' "$(diff -r "$c/units-before" "$units" 2>&1)"
check_true 'a failed timer start leaves no old program' test ! -e "$app.old"
check 'a failed timer start leaves no unit copies' '' "$(find "$state" "$units" -name '*old*' -o -name '*.new' 2>&1)"
check_true 'a failed timer start: message' grep -qxF 'The install failed. The previous install is back.' "$c/err"
check_true 'a failed timer start: the wait message' \
    grep -qxF 'Restoring the previous install; please wait (Ctrl-C is ignored until this ends).' "$c/err"

# The fade marker is part of the program folder: a failed reinstall puts back the old
# folder with its marker, and an old folder without the marker stays without it.
new_case failed-reinstall-marker
run_install --allow-hyprpaper-fade
: > "$app/marker"
: > "$c/start.fail"
: > "$c/timer.active"
run_install
check_true 'a failed reinstall without the flag: status not 0' test "$code" -ne 0
check_true 'a failed reinstall puts back the old program' test -e "$app/marker"
check_true 'a failed reinstall puts back the fade marker' test -e "$app/allow-hyprpaper-fade"
rm -f "$c/start.fail" "$c/timer.active"
run_install
check_true 'a new install without the flag: no fade marker' test ! -e "$app/allow-hyprpaper-fade"
: > "$app/marker"
: > "$c/start.fail"
: > "$c/timer.active"
run_install --allow-hyprpaper-fade
check_true 'a failed reinstall with the flag: status not 0' test "$code" -ne 0
check_true 'a failed reinstall with the flag puts back the old program' test -e "$app/marker"
check_true 'a failed reinstall with the flag: the old program stays without the marker' \
    test ! -e "$app/allow-hyprpaper-fade"

# SIGTERM right after the timer starts, before the install is complete: the recovery
# stops the units first, then deletes them. Nothing stays active.
new_case term-after-start-first
: > "$c/track"
: > "$c/start.term"
run_install
check 'TERM after the start, first install: status' 143 "$code"
# The failure unit in a later call: a run that fails while it stops queues it.
stop_all='systemctl --user stop wayland-air-raid-map.timer wayland-air-raid-map.service
systemctl --user stop wayland-air-raid-map-failed.service'
check 'TERM after the start, first install: the start, then the stop of the timer and the service, then of the failure unit' \
    "systemctl --user start wayland-air-raid-map.timer
$stop_all" "$(grep -A2 -xF 'systemctl --user start wayland-air-raid-map.timer' "$c/log")"
check_true 'TERM after the start, first install: the stop comes before the units are deleted' test -e "$c/stop.saw-units"
check_true 'TERM after the start, first install: the stop comes before the program is deleted' test -e "$c/stop.saw-program"
check 'TERM after the start, first install: no unit is left' '' "$(find "$units" -name 'wayland-air-raid-map*' 2>&1)"
check_true 'TERM after the start, first install: no program is left' test ! -e "$app"
check_true 'TERM after the start, first install: nothing is active' test ! -e "$c/timer.active"
check 'TERM after the start, first install: no start after the stop' '' \
    "$(sed -n '\|^systemctl --user stop wayland-air-raid-map.timer wayland-air-raid-map.service$|,$p' "$c/log" |
        grep -xF 'systemctl --user start wayland-air-raid-map.timer')"

# The same in an update: the stop comes before the restore, and the old timer runs again.
new_case term-after-start-update
: > "$c/track"
run_install
for unit in "$units"/wayland-air-raid-map*; do echo '# old unit' >> "$unit"; done
cp -R "$units" "$c/units-before"
: > "$app/marker"
: > "$c/start.term"
: > "$c/log"
run_install
check 'TERM after the start, update: status' 143 "$code"
check_true 'TERM after the start, update: the stop comes before the restore' test -e "$c/stop.saw-units"
check_true 'TERM after the start, update: the old program is back' test -e "$app/marker"
check 'TERM after the start, update: the old units are back' '' "$(diff -r "$c/units-before" "$units" 2>&1)"
check 'TERM after the start, update: the stops, then the old timer starts again at the end' \
    "$stop_all
systemctl --user start wayland-air-raid-map.timer" \
    "$(grep -E '^systemctl --user (stop wayland-air-raid-map.timer wayland|stop wayland-air-raid-map-failed|start wayland-air-raid-map.timer)' "$c/log" | tail -n 3)"
check 'TERM after the start, update: the last systemctl call starts the timer' \
    'systemctl --user start wayland-air-raid-map.timer' "$(grep '^systemctl' "$c/log" | tail -n 1)"
check_true 'TERM after the start, update: the timer is active' test -e "$c/timer.active"

# A second signal during the recovery (#3): the recovery ignores HUP, INT and TERM, and
# so do the commands that it starts. setsid: the signals go to the process group of
# install.sh only, not to the tests.
for signals in INT TERM HUP 'INT TERM'; do
    name="signals ${signals// /+} during the recovery"
    new_case "recovery-signals-${signals// /-}"
    : > "$c/track"
    run_install
    for unit in "$units"/wayland-air-raid-map*; do echo '# old unit' >> "$unit"; done
    cp -R "$units" "$c/units-before"
    : > "$app/marker"
    : > "$c/start.fail"
    echo "$signals" > "$c/stop.signals"
    launcher=(setsid)
    run_install
    check "$name: the status of the failed step" 1 "$code"
    check_true "$name: the signals were sent" test ! -e "$c/stop.signals"
    check_true "$name: the stop that got the signals did not die" test -e "$c/stop.survived"
    check_true "$name: the old program is back" test -e "$app/marker"
    check "$name: the old units are back" '' "$(diff -r "$c/units-before" "$units" 2>&1)"
    check_true "$name: no old program is left" test ! -e "$app.old"
    # start.fail makes this start fail too; the call is what counts here.
    check "$name: the last systemctl call starts the old timer again" \
        'systemctl --user start wayland-air-raid-map.timer' "$(grep '^systemctl' "$c/log" | tail -n 1)"
    check "$name: the messages" "Restoring the previous install; please wait (Ctrl-C is ignored until this ends).
The install failed. The previous install is back." \
        "$(grep -xE 'Restoring .*|The install failed.*' "$c/err")"
done

# A SIGKILL cannot be ignored. It can stop the recovery after it deleted the new program
# and before it moved the old one back, with the unit backups half moved back. The next
# install puts the old program back first, so a failure of that install restores it,
# and it writes all units again.
for result in works fails; do
    name="the install after a SIGKILL in the recovery $result"
    new_case "after-kill-$result"
    run_install
    cp -R "$units" "$c/units-fresh"
    : > "$app/marker"
    mv "$app" "$app.old"
    mkdir -p "$state/units-old"
    echo '# old unit' > "$state/units-old/wayland-air-raid-map.timer"
    echo '# half' > "$units/wayland-air-raid-map.service"
    echo '# half' > "$units/wayland-air-raid-map.service.new"
    [ "$result" = works ] || : > "$c/start.fail"
    run_install
    if [ "$result" = works ]; then
        check "$name: status" 0 "$code"
        check "$name: all units are written again" '' "$(diff -r "$c/units-fresh" "$units" 2>&1)"
        check_true "$name: the new program is there" test -f "$app/start" -a ! -e "$app/marker"
    else
        check "$name: status" 1 "$code"
        check_true "$name: the old program is back" test -e "$app/marker"
    fi
    check_true "$name: no new or old program is left" test ! -e "$app.new" -a ! -e "$app.old"
    check_true "$name: no unit backups are left" test ! -e "$state/units-old"
done

new_case failed-first-install
: > "$c/reload.fail"
run_install
check_true 'a failed first install: status not 0' test "$code" -ne 0
check 'a failed first install leaves no unit' '' "$(find "$units" -name 'wayland-air-raid-map*' 2>&1)"
check_true 'a failed first install leaves no program' test ! -e "$app"
check_true 'a failed first install: message' grep -qxF 'The install failed. Nothing is installed.' "$c/err"
check_true 'a failed first install: no wait message (nothing to restore)' \
    test -z "$(grep -F 'Restoring the previous install' "$c/err")"

# The timer does not start on a first install with --add-start-line: the config does
# not get a line that points at the deleted program.
new_case failed-first-install-start-line
mkdir -p "$(dirname "$config")"
printf 'set $mod Mod4\n' > "$config"
cp "$config" "$c/original"
: > "$c/start.fail"
run_install --add-start-line
check_true 'a failed first install with a start line: status not 0' test "$code" -ne 0
check 'a failed first install keeps the config' "$(cat "$c/original")" "$(cat "$config")"
check_true 'a failed first install: no start-line record' test ! -e "$state/start-line"
check_true 'a failed first install: no config backup' test ! -e "$config.wayland-air-raid-map.bak"
check_true 'a failed first install with a start line leaves no program' test ! -e "$app"
check_true 'a failed first install with a start line: message' grep -qxF 'The install failed. Nothing is installed.' "$c/err"

# A value that has a placeholder name in it: the values are not read again.
new_case placeholder-in-path
extra_env=(XDG_DATA_HOME="$c/home/@XDG_CACHE_HOME@")
run_install
check 'a path with a placeholder name: status' 0 "$code"
check 'a path with a placeholder name: ExecStart keeps it' \
    "ExecStart=$fakes/gjs -m $c/home/@XDG_CACHE_HOME@/wayland-air-raid-map/updater/main.js" \
    "$(grep '^ExecStart=' "$units/wayland-air-raid-map.service")"
check 'a path with a placeholder name: the failure unit keeps it' \
    "ExecStart=/bin/sh $c/home/@XDG_CACHE_HOME@/wayland-air-raid-map/failed.sh $c/home/@XDG_CACHE_HOME@/wayland-air-raid-map/banner.png" \
    "$(grep '^ExecStart=' "$units/wayland-air-raid-map-failed.service")"

# A template placeholder that install.sh does not know stops the install.
for placeholder in @NEW_VALUE@ @V2@ @FOO@GJS@; do
    new_case "unknown-placeholder-$placeholder"
    mkdir -p "$c/src"
    cp -R "$root"/install.sh "$root"/start.sh.in "$root"/failed.sh "$root"/LICENSE "$root"/systemd \
        "$root"/core "$root"/updater "$root"/compositors "$root"/backends "$c/src/"
    echo "Environment=\"X=$placeholder\"" >> "$c/src/systemd/wayland-air-raid-map.service.in"
    code=0
    env -i PATH="$fakes:$sys" HOME="$c/home" FAKE="$c" AIR_RAID_MAP_OS_RELEASE="$c/os-release" \
        XDG_RUNTIME_DIR="$c/run" SWAYSOCK="$c/sway.sock" \
        "$sys/bash" "$c/src/install.sh" > "$c/out" 2> "$c/err" || code=$?
    check_true "unknown placeholder $placeholder: status not 0" test "$code" -ne 0
    check_true "unknown placeholder $placeholder: message" grep -qF 'wayland-air-raid-map.service is not replaced' "$c/err"
    check "unknown placeholder $placeholder: no unit is installed" '' "$(find "$units" -name 'wayland-air-raid-map*' 2>&1)"
    # The swap is done, the units are not written: a stop of units that are not there
    # is quiet.
    check "unknown placeholder $placeholder: no stop warning" '' "$(grep -E 'cannot stop|Failed to stop' "$c/err")"
done

# & and | are plain characters for the renderer.
new_case and-in-path
extra_env=(XDG_CACHE_HOME="$c/home/a&b|c" XDG_DATA_HOME="$c/home/d&e|f")
run_install
check 'a path with & and |: status' 0 "$code"
check 'a path with & and |: the cache line holds it' "Environment=\"XDG_CACHE_HOME=$c/home/a&b|c\"" \
    "$(grep '^Environment="XDG_CACHE_HOME=' "$units/wayland-air-raid-map.service")"
check 'a path with & and |: ExecStart holds it' "ExecStart=$fakes/gjs -m $c/home/d&e|f/wayland-air-raid-map/updater/main.js" \
    "$(grep '^ExecStart=' "$units/wayland-air-raid-map.service")"

new_case at-in-path
extra_env=(XDG_DATA_HOME="$c/d@AB@")
run_install
check 'a path with @AB@ is not a placeholder: status' 0 "$code"
check_true 'a path with @AB@: the unit has it' grep -qF "$c/d@AB@/wayland-air-raid-map/failed.sh" "$units/wayland-air-raid-map-failed.service"

# --- the start line ---
new_case add-start-line
mkdir -p "$(dirname "$config")"
printf 'set $mod Mod4\nbindsym $mod+Return exec foot\n' > "$config"
cp "$config" "$c/original"
line=$(cat "$c/startline.line")
run_install --add-start-line
check 'add-start-line: status' 0 "$code"
check 'add-start-line writes the backup' '' "$(cmp "$c/original" "$config.wayland-air-raid-map.bak" 2>&1)"
marker=$(added_marker)
check 'add-start-line appends a unique marker and the line' "$(cat "$c/original")
$marker
$line" "$(cat "$config")"
check_true 'add-start-line: the marker has the time and an id' test -n "$marker"
check 'add-start-line records the file, the exact marker and the line' "$config
$marker
$line" "$(cat "$state/start-line")"
check_true 'add-start-line prints the file' grep -qF '~/.config/sway/config' "$c/out"
check_true 'add-start-line prints the backup' grep -qF '~/.config/sway/config.wayland-air-raid-map.bak' "$c/out"
cp "$config" "$c/after-first"
run_install --add-start-line
check 'add-start-line writes the line once' "$(cat "$c/after-first")" "$(cat "$config")"
check_true 'add-start-line: no second backup' test ! -e "$config.wayland-air-raid-map.bak.1"
check_true 'add-start-line: present line is reported' grep -q 'already in ~/.config/sway/config' "$c/out"
check 'add-start-line: the record does not grow' 3 "$(wc -l < "$state/start-line")"

# The last line continues on the next line: an appended line would join it.
for end in newline none; do
    new_case "continued-line-$end"
    mkdir -p "$(dirname "$config")"
    printf 'set $mod Mod4\nbindsym $mod+Return exec foot %s' "\\" > "$config"
    [ "$end" = newline ] && echo >> "$config"
    cp "$config" "$c/original"
    line=$(cat "$c/startline.line")
    run_install --add-start-line
    check "continued line ($end): status" 0 "$code"
    check "continued line ($end): the config is not changed" "$(cat "$c/original")" "$(cat "$config")"
    check "continued line ($end): the line is printed" "The last line of ~/.config/sway/config ends with \\, so the script did not add the start line. Add it on its own line in ~/.config/sway/config:
    $line" "$(grep -A1 '^The last line of' "$c/out")"
    check_true "continued line ($end): no record" test ! -e "$state/start-line"
    check_true "continued line ($end): no backup" test ! -e "$config.wayland-air-raid-map.bak"
    check_true "continued line ($end): the timer starts" grep -qx 'systemctl --user start wayland-air-raid-map.timer' "$c/log"
done

# The append refusal follows the parser (sway/config.c getline_with_cont; hyprlang
# src/config.cpp getNextLine). <case> <config file> <text> <refused: yes or no>
while IFS='|' read -r name where text refused; do
    new_case "last-line-$name"
    if [ "$where" = hypr ]; then
        config="$c/home/.config/hypr/hyprland.conf"
        printf '%s' "$config" > "$c/startline.file"
        printf '%s' "exec-once = $app/start" > "$c/startline.line"
    fi
    mkdir -p "$(dirname "$config")"
    printf '%b' "$text" > "$config"
    cp "$config" "$c/original"
    run_install --add-start-line
    if [ "$refused" = yes ]; then
        check "last line ($name): not appended" "$(cat "$c/original")" "$(cat "$config")"
        check_true "last line ($name): message" grep -q '^The last line of' "$c/out"
    else
        check_true "last line ($name): appended" test -n "$(added_marker)"
    fi
    config="$c/home/.config/sway/config"
done <<'EOF_CASES'
sway-comment|sway|set $a 1\n# note \\\n|no
sway-comment-in-continued|sway|bindsym $mod+x exec \\\n# note \\\n|yes
sway-crlf|sway|set $a 1 \\\r\n|no
hypr-comment|hypr|# note \\\n|yes
hypr-crlf|hypr|$a = 1 \\\r\n|no
EOF_CASES

# graphical-session.target is active, but the session does not give SWAYSOCK to the
# manager: the install imports it. The start line is still necessary at later logins.
new_case target-without-socket
mkdir -p "$(dirname "$config")"
printf 'set $mod Mod4\n' > "$config"
: > "$c/target.active"
run_install --add-start-line
check 'target without socket: status' 0 "$code"
check_true 'target without socket: the install imports SWAYSOCK' test -e "$c/manager.SWAYSOCK"
check_true 'target without socket: --add-start-line adds the line' test -n "$(added_marker)"
check_true 'target without socket: the line is in the config' grep -qxF "$(cat "$c/startline.line")" "$config"

# Without the option, the decision comes from the manager before the import.
new_case target-without-socket-print
: > "$c/target.active"
run_install
check_true 'target without socket, no option: the line is suggested' grep -qF 'Add this line to ~/.config/sway/config.' "$c/out"

# A second run in the same session: the manager has SWAYSOCK from the first import, so
# no line is necessary. An explicit --add-start-line still adds it.
new_case second-run-same-session
mkdir -p "$(dirname "$config")"
printf 'set $mod Mod4\n' > "$config"
: > "$c/target.active"
run_install
check_true 'second run: the first run imports SWAYSOCK' test -e "$c/manager.SWAYSOCK"
check 'second run: the first run records SWAYSOCK' SWAYSOCK "$(cat "$state/imported-vars")"
run_install
check_true 'second run, no option: the line is still suggested' grep -qF 'Add this line to ~/.config/sway/config.' "$c/out"
check 'second run, no option: the config is not changed' 'set $mod Mod4' "$(cat "$config")"
check 'second run: the record has each name once' SWAYSOCK "$(cat "$state/imported-vars")"
run_install --add-start-line
check 'second run with --add-start-line: status' 0 "$code"
check_true 'second run with --add-start-line adds the line' test -n "$(added_marker)"
check_true 'second run with --add-start-line: the line is in the config' grep -qxF "$(cat "$c/startline.line")" "$config"

# The session gives SWAYSOCK to the manager: the install records no name, and no line
# is necessary at the first or a second install.
new_case target-with-socket
: > "$c/target.active"
: > "$c/manager.SWAYSOCK"
extra_env=(WAYLAND_DISPLAY=wayland-1)
run_install
check_true 'target with socket: no line is necessary' grep -q '^No start line is necessary' "$c/out"
check 'target with socket: only the absent names are recorded' WAYLAND_DISPLAY "$(cat "$state/imported-vars")"
run_install
check_true 'target with socket, second install: no line is necessary' grep -q '^No start line is necessary' "$c/out"
run_install --uninstall
check_true 'uninstall deletes the record of the imported names' test ! -e "$state/imported-vars"

# --add-start-line edits only the line-based configs (Sway, hyprland.conf). A Lua or KDL
# config is never edited: only the line is printed. The Lua config has a
# final return after a "--" in a string, which a comment stripper would miss.
for format in lua kdl; do
    new_case "no-edit-$format"
    case $format in
        lua)
            config="$c/home/.config/hypr/hyprland.lua"
            show='~/.config/hypr/hyprland.lua'
            name=Lua
            marker='-- added by wayland-air-raid-map'
            line="hl.on(\"hyprland.start\", function() hl.exec_cmd(\"$app/start\") end)"
            text='local label = "--"; return {}' ;;
        kdl)
            config="$c/home/.config/niri/config.kdl"
            show='~/.config/niri/config.kdl'
            name=KDL
            marker='// added by wayland-air-raid-map'
            line="spawn-at-startup \"$app/start\""
            text='input { keyboard { xkb { layout "us"; } } }' ;;
    esac
    mkdir -p "$(dirname "$config")"
    echo "$text" > "$config"
    cp "$config" "$c/original"
    printf '%s' "$config" > "$c/startline.file"
    printf '%s' "$line" > "$c/startline.line"
    printf '%s' "$marker" > "$c/startline.marker"
    run_install --add-start-line
    check "$format: status" 0 "$code"
    check "a $format config is never edited by --add-start-line" "$(cat "$c/original")" "$(cat "$config")"
    check "$format: only the line is printed" "Add this line to $show at the top level (outside any function, block or comment). --add-start-line does not edit $name files. The uninstall does not remove a line that you add by hand.
    $line
If $show already starts the map, you need not add it again." "$(grep -A2 '^Add this line' "$c/out")"
    check_true "$format: no record" test ! -e "$state/start-line"
    check_true "$format: no backup" test ! -e "$config.wayland-air-raid-map.bak"
    check_true "$format: the timer starts" grep -qx 'systemctl --user start wayland-air-raid-map.timer' "$c/log"
    # The line is printed even when the config has it: the install does not look.
    echo "$line" >> "$config"
    run_install
    check "$format, no option, line in the config: the line is printed" "Add this line to $show. It starts the map at each login (the timer runs now):
    $line
If $show already starts the map, you need not add it again." "$(grep -A2 '^Add this line' "$c/out")"
done
config="$c/home/.config/sway/config"

new_case backup-kept
mkdir -p "$(dirname "$config")"
echo 'old backup' > "$config.wayland-air-raid-map.bak"
echo 'first' > "$config"
run_install --add-start-line
check 'an existing backup is kept' 'old backup' "$(cat "$config.wayland-air-raid-map.bak")"
check 'the new backup gets a number' 'first' "$(cat "$config.wayland-air-raid-map.bak.1")"

new_case no-newline
mkdir -p "$(dirname "$config")"
printf 'last line without newline' > "$config"
run_install --add-start-line
check 'a last line without a newline stays a line' 'last line without newline' "$(head -n 1 "$config")"
check_true 'a last line without a newline: the marker is line 2' bash -c "sed -n 2p '$config' | grep -qE '$MARKER_RE'"

new_case missing-config
run_install --add-start-line
check 'missing config: status' 0 "$code"
check_true 'missing config is not created' test ! -e "$config"
check_true 'missing config: no record' test ! -e "$state/start-line"
check_true 'missing config: the message names the file' grep -qF 'does not exist' "$c/out"
check_true 'missing config: the timer starts anyway' grep -qx 'systemctl --user start wayland-air-raid-map.timer' "$c/log"

new_case startline-fails
: > "$c/startline.fail"
run_install --add-start-line
check 'start line: a failed install-cli: status' 0 "$code"
check_true 'start line: a failed install-cli warns' grep -q 'warning: ' "$c/err"
check_true 'start line: a failed install-cli still starts the timer' \
    grep -qx 'systemctl --user start wayland-air-raid-map.timer' "$c/log"
check_true 'start line: a failed install-cli: installed' grep -q 'installed' "$c/out"

new_case startline-bad-json
: > "$c/startline.bad"
run_install --add-start-line
check 'start line: bad JSON: status' 0 "$code"
check_true 'start line: bad JSON warns' grep -q 'warning: ' "$c/err"
check_true 'start line: bad JSON still starts the timer' \
    grep -qx 'systemctl --user start wayland-air-raid-map.timer' "$c/log"

new_case data-home
extra_env=(XDG_DATA_HOME="$c/data")
run_install
check 'XDG_DATA_HOME: status' 0 "$code"
check_true 'XDG_DATA_HOME: the program is there' test -x "$c/data/wayland-air-raid-map/start"
check_true 'XDG_DATA_HOME: the unit runs it' grep -qxF "ExecStart=$fakes/gjs -m $c/data/wayland-air-raid-map/updater/main.js" \
    "$units/wayland-air-raid-map.service"
run_install --uninstall
check_true 'XDG_DATA_HOME: uninstall deletes it' test ! -e "$c/data/wayland-air-raid-map"

# --- uninstall ---
new_case uninstall
mkdir -p "$(dirname "$config")"
printf 'set $mod Mod4\n# added by wayland-air-raid-map\n' > "$config"
cp "$config" "$c/original"
run_install --add-start-line
echo 'bindsym $mod+d exec fuzzel' >> "$config"
mkdir -p "$c/run/wayland-air-raid-map" "$c/home/.cache/wayland-air-raid-map" "$units/graphical-session.target.wants"
ln -s ../wayland-air-raid-map.timer "$units/graphical-session.target.wants/wayland-air-raid-map.timer"
: > "$c/log"
run_install --uninstall
check 'uninstall: status' 0 "$code"
check 'uninstall removes only the added line' "$(cat "$c/original")
bindsym \$mod+d exec fuzzel" "$(cat "$config")"
check_true 'uninstall restores the saved wallpaper and gives the folders of the program' \
    grep -qF "install-cli.js restore $state/saved-wallpaper.json $app $app.new $app.old $c/home/.cache/wayland-air-raid-map $c/run/wayland-air-raid-map" "$c/log"
check_true 'uninstall names the restored outputs' grep -qxF 'Restored the saved wallpaper on eDP-1.' "$c/out"
check_true 'uninstall stops the timer before the restore' \
    test "$(grep -n 'disable --now wayland-air-raid-map.timer' "$c/log" | cut -d: -f1)" -lt \
    "$(grep -n 'install-cli.js restore' "$c/log" | cut -d: -f1)"
check_true 'uninstall deletes the program' test ! -e "$app"
check 'uninstall deletes the units and the wants link' '' "$(find "$units" -name 'wayland-air-raid-map*')"
check_true 'uninstall deletes the state' test ! -e "$state"
check_true 'uninstall deletes the cache' test ! -e "$c/home/.cache/wayland-air-raid-map"
check_true 'uninstall deletes the runtime folder' test ! -e "$c/run/wayland-air-raid-map"
check_true 'uninstall: daemon-reload' grep -qx 'systemctl --user daemon-reload' "$c/log"
check_true 'uninstall keeps the backup' test -e "$config.wayland-air-raid-map.bak"
check 'uninstall: the restore worked, so no saved file is kept' '' "$(find "$c/home/.local/state" -name '*saved*')"

new_case uninstall-two-lines
mkdir -p "$(dirname "$config")"
echo 'a' > "$config"
run_install --add-start-line
other="$c/home/.config/sway/other"
echo 'b' > "$other"
printf '%s' "$other" > "$c/startline.file"
printf '%s' 'exec /somewhere/start' > "$c/startline.line"
run_install --add-start-line
check 'two start lines: the record has both entries' "$config
$(added_marker)
exec $app/start
$other
$(grep -E "$MARKER_RE" "$other")
exec /somewhere/start" "$(cat "$state/start-line")"
sed -i -E 's/^# added by wayland-air-raid-map .*$/# changed/' "$config"
cp "$config" "$c/changed"
run_install --uninstall
check 'two start lines: uninstall removes the pair it finds' 'b' "$(cat "$other")"
check 'two start lines: the changed file is left alone' "$(cat "$c/changed")" "$(cat "$config")"
check 'two start lines: one warning for the pair not found' 1 "$(grep -c 'warning: .*not found' "$c/err")"
check_true 'two start lines: the warning names the file' grep -qF "$config" "$c/err"

# Each addition has a unique marker: uninstall removes only its own pair.
new_case unique-marker
mkdir -p "$(dirname "$config")"
echo 'a' > "$config"
run_install --add-start-line
line=$(cat "$c/startline.line")
{ printf '# added by wayland-air-raid-map\n%s\n' "$line"; cat "$config"; } > "$c/with-copy"
cp "$c/with-copy" "$config"
run_install --uninstall
check 'unique marker: a copy of the marker and line earlier in the file stays' \
    "# added by wayland-air-raid-map
$line
a" "$(cat "$config")"

new_case duplicate-marker
mkdir -p "$(dirname "$config")"
echo 'a' > "$config"
run_install --add-start-line
marker=$(added_marker)
line=$(cat "$c/startline.line")
printf '%s\n%s\n' "$marker" "$line" >> "$config"
cp "$config" "$c/before"
run_install --uninstall
check 'a duplicate unique marker: status' 0 "$code"
check 'a duplicate unique marker is refused: the file is not changed' "$(cat "$c/before")" "$(cat "$config")"
check_true 'a duplicate unique marker: warning' grep -q "warning: .*more than once in $config" "$c/err"
check 'a duplicate unique marker: the entry is kept in .left' "$config
$marker
$line" "$(cat "$c/home/.local/state/wayland-air-raid-map-start-line.left" 2>&1)"

new_case uninstall-nothing
run_install --uninstall
check 'uninstall with nothing installed: status' 0 "$code"
check_true 'uninstall with nothing installed: one calm line' \
    grep -qxF 'Nothing was saved, and no output shows the map.' "$c/out"
check 'uninstall with nothing installed: no restore call' '' "$(grep 'install-cli.js restore' "$c/log")"
check_true 'uninstall with nothing saved: clear-own with the folders of the program' \
    grep -qF "install-cli.js clear-own $app $app.new" "$c/log"
check 'uninstall with nothing installed: no error' '' "$err"

# A fresh awww-daemon showed a color at the install: the saved file has no picture, or
# there is no saved file. The map must not stay (the README path for hyprpaper and
# swaybg users).
new_case uninstall-cleared
echo '{"cleared":["HEADLESS-1","DP-2"]}' > "$c/clear-own.json"
run_install --uninstall
check 'nothing saved, the map shown: the outputs are named' 'Nothing was saved; cleared the map from HEADLESS-1, DP-2.' "$(grep -v uninstalled "$c/out")"
echo '{"restored":[],"cleared":["HEADLESS-1"]}' > "$c/restore.json"
mkdir -p "$state"; echo '{"backend":"awww","outputs":{}}' > "$state/saved-wallpaper.json"
run_install --uninstall
check 'an empty saved file: the map is cleared' 'Nothing was saved; cleared the map from HEADLESS-1.' "$(grep -v uninstalled "$c/out")"
echo '{"restored":["eDP-1","HDMI-A-1"],"cleared":["DP-2"]}' > "$c/restore.json"
mkdir -p "$state"; echo '{"backend":"awww","outputs":{}}' > "$state/saved-wallpaper.json"
run_install --uninstall
check 'restored, and one output still showed the map' 'Restored the saved wallpaper on eDP-1, HDMI-A-1.
Cleared DP-2: it showed the map.' "$(grep -v uninstalled "$c/out")"
: > "$c/clear-own.fail"
run_install --uninstall
check 'nothing saved, clear-own fails: status 0' 0 "$code"
check 'nothing saved, clear-own fails: the reason' 'Nothing was saved. Could not clear the map: No supported wallpaper program runs.
If your config sets a wallpaper, your next login shows it.' "$(grep -v uninstalled "$c/out")"

new_case uninstall-changed
mkdir -p "$(dirname "$config")"
echo 'a' > "$config"
run_install --add-start-line
sed -i -E 's/^# added by wayland-air-raid-map .*$/# my own comment/' "$config"
cp "$config" "$c/changed"
run_install --uninstall
check 'uninstall: lines not found: status' 0 "$code"
check 'uninstall: lines not found leaves the file alone' "$(cat "$c/changed")" "$(cat "$config")"
check_true 'uninstall: lines not found warns' grep -q 'warning: .*not found' "$c/err"
check 'uninstall: lines not found: one warning' 1 "$(grep -c 'not found' "$c/err")"
check_true 'uninstall: a pair not found is not kept' test ! -e "$c/home/.local/state/wayland-air-raid-map-start-line.left"

# An uninstall without an install still tries the kept pairs.
new_case left-only
mkdir -p "$(dirname "$config")" "$c/home/.local/state"
printf 'a\n# added by wayland-air-raid-map\nexec /x/start\n' > "$config"
printf '%s\n%s\n%s\n' "$config" '# added by wayland-air-raid-map' 'exec /x/start' > "$c/home/.local/state/wayland-air-raid-map-start-line.left"
run_install --uninstall
check 'kept pairs alone: the line is removed' 'a' "$(cat "$config")"
check_true 'kept pairs alone: the file is gone' test ! -e "$c/home/.local/state/wayland-air-raid-map-start-line.left"

# The config keeps its mode.
new_case config-mode
mkdir -p "$(dirname "$config")"
echo 'a' > "$config"
chmod 640 "$config"
run_install --add-start-line
run_install --uninstall
check 'uninstall keeps the mode of the config' '640|a' "$(stat -c %a "$config")|$(cat "$config")"

# The folder of the config cannot be written: "cannot write", not "not found".
if [ "$(id -u)" -ne 0 ]; then
    new_case config-read-only
    mkdir -p "$(dirname "$config")"
    echo 'a' > "$config"
    run_install --add-start-line
    cp "$config" "$c/before"
    chmod 555 "$(dirname "$config")"
    run_install --uninstall
    chmod 755 "$(dirname "$config")"
    check 'read-only config folder: status' 0 "$code"
    check_true 'read-only config folder: cannot write' grep -qF "warning: cannot write $config" "$c/err"
    check 'read-only config folder: not "not found"' '' "$(grep 'not found' "$c/err")"
    check 'read-only config folder: the file is not changed' "$(cat "$c/before")" "$(cat "$config")"
    check_true 'read-only config folder: no temporary file' test ! -e "$config.wayland-air-raid-map.tmp"
    left="$c/home/.local/state/wayland-air-raid-map-start-line.left"
    check 'read-only config folder: the entry is kept' "$config
$(added_marker)
exec $app/start" "$(cat "$left" 2>&1)"
    check_true 'read-only config folder: the kept pairs file is printed' \
        grep -qF '~/.local/state/wayland-air-raid-map-start-line.left' "$c/out"
    # A later install takes the kept pairs into its record; the next uninstall removes the line.
    run_install
    check 'a later install records the kept entry' "$config
$(added_marker)
exec $app/start" "$(cat "$state/start-line" 2>&1)"
    check_true 'a later install: the kept pairs file is gone' test ! -e "$left"
    run_install --uninstall
    check 'the next uninstall removes the kept pair' 'a' "$(cat "$config")"
    check_true 'the next uninstall: no kept pairs file' test ! -e "$left"
fi

# A read-only config (0444) loses the line and keeps its mode.
new_case config-0444
mkdir -p "$(dirname "$config")"
echo 'a' > "$config"
run_install --add-start-line
chmod 444 "$config"
run_install --uninstall
check 'read-only config: the line is removed' 'a' "$(cat "$config")"
check 'read-only config: the mode stays' 444 "$(stat -c %a "$config")"
check 'read-only config: no warning' '' "$(grep warning "$c/err")"

# A relative config path is refused before the existence check.
new_case relative-config
printf '%s' 'relative/config' > "$c/startline.file"
run_install --add-start-line
check 'relative config path: status' 0 "$code"
check_true 'relative config path: warning' grep -q 'warning: the config path is not absolute' "$c/err"
check 'relative config path: no "does not exist"' '' "$(grep 'does not exist' "$c/out")"

new_case uninstall-restore-fails
run_install
: > "$c/restore.fail"
run_install --uninstall
check 'uninstall: restore fails: status' 0 "$code"
check 'uninstall: restore fails prints the reason and what happens next' 'Could not restore the wallpaper: awww img failed
If your config sets a wallpaper, your next login shows it.' "$(grep -A1 '^Could not restore' "$c/out")"
check_true 'uninstall: restore fails still deletes the program' test ! -e "$app"
kept="$c/home/.local/state/wayland-air-raid-map-saved-wallpaper.json"
check 'uninstall: restore fails keeps the saved wallpaper' "$(cat "$c/save.json")" "$(cat "$kept" 2>&1)"
check_true 'uninstall: restore fails prints the kept path' grep -qxF 'The saved wallpaper is in ~/.local/state/wayland-air-raid-map-saved-wallpaper.json.' "$c/out"
check 'uninstall: restore fails: no extra error line' '' "$(grep 'awww img failed' "$c/err")"

# There is one kept file. A later failed restore replaces it with the newer wallpaper.
new_case kept-replaced
run_install
echo 'x' > "$c/home/.local/state/wayland-air-raid-map-saved-wallpaper.json"
: > "$c/restore.fail"
run_install --uninstall
check 'kept file: a later failed restore replaces it' "$(cat "$c/save.json")" \
    "$(cat "$c/home/.local/state/wayland-air-raid-map-saved-wallpaper.json")"
check_true 'kept file: its path is printed' \
    grep -qxF 'The saved wallpaper is in ~/.local/state/wayland-air-raid-map-saved-wallpaper.json.' "$c/out"
check 'kept file: no numbered file' '' "$(find "$c/home/.local/state" -name '*saved-wallpaper.[0-9]*')"

# The next install does a fresh save; it does not use the kept file.
new_case kept-not-used
run_install
: > "$c/restore.fail"
run_install --uninstall
rm "$c/restore.fail"
echo '{"backend":"awww","outputs":{"eDP-1":"/p/later.png"}}' > "$c/save.json"
run_install
check 'kept file: the next install saves the wallpaper now' '{"backend":"awww","outputs":{"eDP-1":"/p/later.png"}}' \
    "$(cat "$state/saved-wallpaper.json")"
check_true 'kept file: no "earlier uninstall" message' test -z "$(grep -i 'earlier uninstall' "$c/out")"

# The own-picture check fails: nothing is saved.
new_case save-unreadable
echo 'not json' > "$c/save.json"
run_install
check 'an unreadable save result: status' 0 "$code"
check_true 'an unreadable save result: nothing is saved' test ! -e "$state/saved-wallpaper.json"
check_true 'an unreadable save result: warning' grep -q 'warning: .*no wallpaper is saved' "$c/err"

# The wallpaper now is a picture of the program: nothing is saved.
for folder in run cache banner; do
    new_case "ours-$folder"
    case $folder in
        run) picture="$c/run/wayland-air-raid-map/1920x1080@1.png" ;;
        cache) picture="$c/home/.cache/wayland-air-raid-map/x.png" ;;
        banner) picture="$app/banner.png" ;;
    esac
    printf '{"backend":"awww","outputs":{"eDP-1":"%s"}}\n' "$picture" > "$c/save.json"
    run_install
    check "a picture of the program ($folder): status" 0 "$code"
    check_true "a picture of the program ($folder) is not saved" test ! -e "$state/saved-wallpaper.json"
    check_true "a picture of the program ($folder): warning" grep -q 'warning: .*no wallpaper is saved' "$c/err"
done

# hyprpaper shows the black picture of an earlier uninstall on every output (#14). The
# picture goes away at logout, so it is not the wallpaper of the user: nothing is saved.
# (An output with the black picture next to a wallpaper of the user: install-cli.js save
# leaves out that output alone, see test-startline.js.)
new_case ours-cleared
echo '{"compositor":"hyprland","backend":"hyprpaper","covers":[],"fade":false}' > "$c/detect.json"
printf '{"backend":"hyprpaper","outputs":{"eDP-1":"%s"}}\n' "$c/run/wayland-air-raid-map-cleared.png" > "$c/save.json"
run_install
check 'the black picture of hyprpaper: status' 0 "$code"
check_true 'the black picture of hyprpaper is not saved' test ! -e "$state/saved-wallpaper.json"
check_true 'the black picture of hyprpaper: warning' grep -q 'warning: .*no wallpaper is saved' "$c/err"
mkdir -p "$state"; echo '{"backend":"hyprpaper","outputs":{}}' > "$state/saved-wallpaper.json"
run_install --uninstall
check_true 'the black picture of hyprpaper: the restore gets its path as a picture of the program' \
    grep -qF " $c/run/wayland-air-raid-map-cleared.png" <(grep 'install-cli.js restore' "$c/log")

# The data folder is a symbolic link, and the backend reports the resolved path
# (hyprpaper does): the picture is still ours.
new_case ours-symlink
mkdir -p "$c/realdata"
ln -s "$c/realdata" "$c/datalink"
extra_env=(XDG_DATA_HOME="$c/datalink")
printf '{"backend":"hyprpaper","outputs":{"eDP-1":"%s"}}\n' "$c/realdata/wayland-air-raid-map/banner.png" > "$c/save.json"
run_install
check 'a resolved path in a linked data folder: status' 0 "$code"
check_true 'a resolved path in a linked data folder is ours: not saved' test ! -e "$state/saved-wallpaper.json"
check_true 'a resolved path in a linked data folder: warning' grep -q 'warning: .*picture of wayland-air-raid-map' "$c/err"

# The saved file cannot be moved out of the state folder: it stays there.
if [ "$(id -u)" -ne 0 ]; then
    new_case keep-fails
    run_install
    : > "$c/restore.fail"
    chmod 555 "$c/home/.local/state"
    run_install --uninstall
    chmod 755 "$c/home/.local/state"
    check 'keep fails: status' 0 "$code"
    check 'keep fails: the saved file stays' "$(cat "$c/save.json")" "$(cat "$state/saved-wallpaper.json" 2>&1)"
    check_true 'keep fails: its path is printed' \
        grep -qxF 'The saved wallpaper is in ~/.local/state/wayland-air-raid-map/saved-wallpaper.json.' "$c/out"
    check 'keep fails: the rest of the state is gone' 'saved-wallpaper.json' "$(ls -A "$state")"
fi

# One install or uninstall at a time: a second one stops and changes nothing.
new_case locked
run_install
: > "$app/marker"
cp -R "$c/home" "$c/home-before"
exec 8> "$c/run/wayland-air-raid-map.install.lock"
flock -n 8
: > "$c/log"
run_install
check 'locked: install status' 1 "$code"
check_true 'locked: install message' grep -qxF 'wayland-air-raid-map: another install or uninstall is running' "$c/err"
run_install --uninstall
check 'locked: uninstall status' 1 "$code"
check_true 'locked: uninstall message' grep -qxF 'wayland-air-raid-map: another install or uninstall is running' "$c/err"
exec 8>&-
check 'locked: nothing is changed' '' "$(diff -r "$c/home-before" "$c/home" 2>&1)"
check 'locked: no systemctl change' '' "$(grep '^systemctl' "$c/log" | grep -vE 'show-environment|is-active')"
run_install
check 'unlocked: install status' 0 "$code"

new_case no-flock
run_with "$fakes:$noflock"
check 'no flock: status' 1 "$code"
check_true 'no flock: message' grep -qF 'flock is not installed' "$c/err"
check_true 'no flock changes nothing' test ! -e "$c/home/.local"
run_install
run_with "$fakes:$noflock" --uninstall
check 'uninstall, no flock: status' 0 "$code"
check_true 'uninstall, no flock: warning' \
    grep -qxF 'wayland-air-raid-map: warning: flock is missing; uninstalling without the lock' "$c/err"
check_true 'uninstall, no flock: the program is deleted' test ! -e "$app"

# The lock file is outside the folders that the uninstall deletes: a run that starts
# during the last uninstall steps (here, from its daemon-reload) is still blocked.
new_case lock-late-uninstall
run_install
extra_env=(NESTED_INSTALL="$root/install.sh")
run_install --uninstall
check 'late uninstall: status' 0 "$code"
check 'late uninstall: the install in the daemon-reload is refused' 1 "$(cat "$c/nested.code" 2>&1)"
check_true 'late uninstall: the refused install says why' \
    grep -qxF 'wayland-air-raid-map: another install or uninstall is running' "$c/nested.out"
check_true 'late uninstall: the lock file stays' test -f "$c/run/wayland-air-raid-map.install.lock"
check_true 'late uninstall: the program stays deleted' test ! -e "$app"

# The lock file cannot be opened: the reason, not a bash redirection error.
new_case lock-not-open
mkdir -p "$c/run/wayland-air-raid-map.install.lock"
run_install
check 'lock not open: install status' 1 "$code"
check 'lock not open: install message' \
    "wayland-air-raid-map: cannot open the lock file $c/run/wayland-air-raid-map.install.lock" "$err"
run_install --uninstall
check 'lock not open: uninstall status' 1 "$code"
check 'lock not open: uninstall message' \
    "wayland-air-raid-map: cannot open the lock file $c/run/wayland-air-raid-map.install.lock" "$err"

new_case uninstall-no-gjs
run_install
run_with "$nogjs:$sys" --uninstall
check 'uninstall without gjs: status' 0 "$code"
check_true 'uninstall without gjs prints the reason' \
    grep -qxF 'Could not restore the wallpaper: gjs is not installed' "$c/out"
check_true 'uninstall without gjs deletes the program' test ! -e "$app"
check_true 'uninstall without gjs keeps the saved wallpaper' \
    test -f "$c/home/.local/state/wayland-air-raid-map-saved-wallpaper.json"

[ $fail -eq 0 ] || exit 1
echo "1..$n"
