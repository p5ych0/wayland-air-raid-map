# Air Raid Map for Hyprland, Sway, and niri

This program shows the air-raid alerts across Ukraine as your desktop
wallpaper on the Wayland compositors Hyprland, Sway, and niri. It draws the
map from live NEPTUN data with GJS and Cairo, and it uses no browser. A
systemd user timer starts the updater every 30 seconds. Each run draws a new
picture only when the content changes, gives the picture to the wallpaper
program that you already run, and exits. Nothing stays in memory between
runs.

**Original idea:** [FullyRealist/LivelyAirRaidAlert](https://github.com/FullyRealist/LivelyAirRaidAlert)
shows a live alert map on Windows through Lively Wallpaper. Credit for the
original wallpaper idea belongs to FullyRealist. This project brings the idea
to Hyprland, Sway, and niri on Linux. It draws a native map from NEPTUN's
public alert, threat, and boundary data.

![The air-raid map as the Sway wallpaper](docs/images/wayland-air-raid-map.png)

Sway 1.12 with awww 0.12.1 in the headless test container, one 1920×1080
output, live NEPTUN data (12 December 2026, 04:00 UTC).

## Requirements

- Arch Linux or a derivative. We test only on Arch.
- Hyprland, Sway, or niri, with awww. On Hyprland, you can also use
  hyprpaper after 0.8.5, or `hyprpaper-git` on Arch. hyprpaper 0.8.5 works
  with `--allow-hyprpaper-fade` (see
  [hyprpaper on Hyprland](#hyprpaper-on-hyprland)).
- A systemd user session.
- Internet access to `neptun.in.ua` over HTTPS, and the system CA
  certificates (package `ca-certificates`).

The program needs no root access, no browser, no Node.js, and no API key.

The installer checks for the items in this table. If one is missing, the
install prints the package name and stops. It prints `sudo` commands, but it
never runs them.

| Item | Arch package | Fedora package | Debian and Ubuntu package |
|---|---|---|---|
| `gjs` | `gjs` | `gjs` | `gjs` |
| libsoup 3 | `libsoup3` | `libsoup3` | `gir1.2-soup-3.0` |
| Pango and PangoCairo | `pango` | `pango` | `gir1.2-pango-1.0` |
| Cairo | `gobject-introspection-runtime` | `gobject-introspection` | `gir1.2-freedesktop` |
| `flock` | `util-linux` | `util-linux` | `util-linux` |

The installer also finds the wallpaper program that runs. On Arch, awww is in
the package `awww`. hyprpaper is in the package `hyprpaper` (0.8.5), or in
the AUR package `hyprpaper-git` (from git).

To install these packages on Arch:

```sh
sudo pacman -S --needed gjs libsoup3 pango gobject-introspection-runtime util-linux awww ca-certificates
```

**Fedora, Debian, and Ubuntu are not tested.** The installer knows their
package names, so Sway users on these systems can use it. These systems have
no awww package. Build awww from [its source](https://codeberg.org/LGFae/awww).

### Supported compositors and wallpaper programs

The updater uses the wallpaper program that runs in your session. It does
not start a second wallpaper program.

| Compositor | Tested version | awww | hyprpaper |
|---|---|---|---|
| Hyprland | 0.57.2 | Supported and tested | Supported and tested: from git, or 0.8.5 with `--allow-hyprpaper-fade` |
| Sway | 1.12 | Supported and tested | Not supported |
| niri | 26.04 | Supported and tested | Not supported |

We tested with Arch Linux packages of December 2026. The versions were
awww 0.12.1, hyprpaper 0.8.5, GJS 1.90.2, and systemd 262. hyprpaper from git
was `hyprpaper-git 0.8.5.r6.gc642b41-1` (commit `c642b41`). The updater also
accepts `swww`, the old name of awww.

The tests ran in disposable test machines. Sway and niri ran in a Podman
container. Hyprland ran in a QEMU/KVM virtual machine. All checks pass for
the pairs sway/awww, hyprland/awww, and niri/awww. In each pair, 100 picture
changes in a row showed no black, empty, or background frame. For
hyprland/hyprpaper, see the next section.

The test machines are in
[docs/decisions/2026-12-12-test-environment.md](docs/decisions/2026-12-12-test-environment.md).
The results are in
[docs/decisions/2026-12-12-backend-update-method.md](docs/decisions/2026-12-12-backend-update-method.md).

#### hyprpaper on Hyprland

hyprpaper 0.8.5 makes a new surface for each new picture. You then see a
short fade, about half a second, at each change of the map. hyprpaper commit
`c642b41` changes the picture in place, with no new surface. No hyprpaper
release has this commit yet. On Arch, the AUR package `hyprpaper-git` builds
it.

The updater finds the fix by itself: a hyprpaper version after 0.8.5, or the
package `hyprpaper-git` at 0.8.5.r6 or later. For a hyprpaper with the fix,
you need no option.

With each hyprpaper, the map uses the label mode `unchanged`. The time at the
top right is the time of the last change of the data, with the words
**без змін з** (no change since). The picture does not change each minute.
It changes when the alerts or the threats change, when the data becomes
stale or valid again, after a program update, and when the failure banner
shows or goes. So a fade or a black frame comes mostly at a change of the
data.

**The rare black frame.** hyprpaper from git can show one black frame at a
change of the map. The test saw a black frame in 15 of 100 changes in the
first run, and in 0 of 100 in the second run. The test sees only some
frames, so the real number can be higher. No test showed the Hyprland
background or a fade. A black frame shows for about one frame of the monitor
(about 17 ms at 60 Hz).

**hyprpaper 0.8.5.** If hyprpaper 0.8.5 runs, the installer stops with this
message:

```
hyprpaper 0.8.5 shows a short fade at each change of the map. Choose one: install hyprpaper-git from the AUR, or wait for a hyprpaper release after 0.8.5; run ./install.sh --allow-hyprpaper-fade to accept the fade; or use awww (start awww-daemon). See the README.
```

If `hyprpaper-git` before 0.8.5.r6 runs, the message starts with its version,
for example `hyprpaper-git 0.8.5.r3`, and says `update hyprpaper-git from the
AUR to 0.8.5.r6 or later`.

To accept the fade, run `./install.sh --allow-hyprpaper-fade` (see
[Install](#install)). When hyprpaper gets the fix later, the fade stops after
hyprpaper starts again, for example at the next login. The updater checks
the version once for each hyprpaper process. You need not install again.

To use awww on Hyprland instead of hyprpaper:

1. Install awww: `sudo pacman -S --needed awww`.
2. Start `awww-daemon` from your Hyprland config.
3. Start `awww-daemon` now. The command depends on your config file:
   - `hyprland.lua`: `hyprctl eval 'hl.exec_cmd("awww-daemon")'`
   - `hyprland.conf`: `hyprctl dispatch exec awww-daemon`

   Hyprland 0.55 and newer reads `hyprland.lua`. With that file,
   `hyprctl dispatch` takes a Lua expression.
4. Remove the line that starts hyprpaper from your Hyprland config, then
   stop hyprpaper: `pkill -x hyprpaper`.
5. Run `./install.sh` again.

#### awww next to hyprpaper or swaybg

When `awww-daemon` runs, the updater uses awww, also when hyprpaper or
swaybg runs too. But the other program can cover the map: the compositor
shows a background that starts later above one that started earlier. Sway
starts its swaybg again at each `swaymsg reload`. In the Sway test, swaybg
then covered awww. In that case, `awww query` shows the map, each run
succeeds, and you see your old wallpaper.

So, when hyprpaper or swaybg runs next to awww, the installer continues and
prints the steps to stop it. Each run also writes the same warning to the
journal (`journalctl --user -u wayland-air-raid-map.service`). The steps:

- swaybg on Sway: remove the `output * bg` line from `~/.config/sway/config`,
  then run `swaymsg reload`.
- swaybg on Hyprland or niri: remove the line that starts swaybg, then run
  `pkill -x swaybg`.
- hyprpaper: remove the line that starts hyprpaper, then run
  `pkill -x hyprpaper`.

#### swaybg: not supported

swaybg cannot change the picture without a restart. So the updater does not
support it. When swaybg runs, the installer stops and prints the steps to
change to awww. For Sway on Arch, the steps are:

```
swaybg is not supported: it cannot change the picture without a restart.
Use awww instead:
1. Install awww:
    sudo pacman -S --needed awww
2. In ~/.config/sway/config, remove the "output * bg" line or comment it out. Add this line, so that awww-daemon starts at each login:
    exec awww-daemon
3. Stop swaybg and start awww-daemon now:
    swaymsg reload
    swaymsg exec awww-daemon
4. Run ./install.sh again.
```

On Hyprland and niri, step 2 tells you to remove the line that starts
swaybg. Step 3 gives the commands for your compositor:

| Compositor | Step 3 commands |
|---|---|
| Sway | `swaymsg reload`, then `swaymsg exec awww-daemon` |
| Hyprland with `hyprland.lua` | `pkill -x swaybg`, then `hyprctl eval 'hl.exec_cmd("awww-daemon")'` |
| Hyprland with `hyprland.conf` | `pkill -x swaybg`, then `hyprctl dispatch exec awww-daemon` |
| niri | `pkill -x swaybg`, then `niri msg action spawn -- awww-daemon` |

mpvpaper and wpaperd are also not supported.

## Install

Run the installer in your compositor session, as your normal user. Do not use
`sudo`.

```sh
git clone https://github.com/p5ych0/wayland-air-raid-map.git
cd wayland-air-raid-map
./install.sh
```

The installer prints `wayland-air-raid-map: installed.` The wallpaper shows
the map within a few seconds.

With hyprpaper 0.8.5 on Hyprland, add the option `--allow-hyprpaper-fade`:
`./install.sh --allow-hyprpaper-fade`. With this option, you accept a short
fade at each change of the map (see
[hyprpaper on Hyprland](#hyprpaper-on-hyprland)). The installer then prints
`hyprpaper 0.8.5 shows a short fade at each change of the map.` A hyprpaper
with the fix needs no option. Use the option again at each update.

Only one install or uninstall can run at a time. If another one runs, the
install stops with `another install or uninstall is running`. Wait until the
other one ends, then run the command again.

Run the installer in a terminal of the running session. A tmux or ssh shell of
an earlier session can keep the socket variable of a compositor that is gone.
Then the installer stops with
`the Sway socket is not live; run ./install.sh from a terminal in the running session`
(or the name of your compositor).

To see the timer and the last runs:

```sh
systemctl --user list-timers wayland-air-raid-map.timer
journalctl --user -u wayland-air-raid-map.service -n 20
```

### The start line

The installer starts the timer now. It also checks whether the timer starts at
your next login.

- If `graphical-session.target` is active and has the variables of your
  compositor, no start line is necessary. The installer prints
  `No start line is necessary: graphical-session.target is active; the timer starts with it.`
  This is usual for Hyprland 0.57 after a normal login, and for niri when
  `niri-session` starts it.
- Else, the installer prints one line for you to add to your compositor
  config. Sway has no session target, so Sway always needs the line.

Example for Sway:

```
Add this line to ~/.config/sway/config. It starts the map at each login (the timer runs now):
    exec /home/user/.local/share/wayland-air-raid-map/start
```

The line for each compositor:

| Compositor | Config file | Line |
|---|---|---|
| Sway | `~/.config/sway/config` | `exec /home/user/.local/share/wayland-air-raid-map/start` |
| Hyprland 0.55 and newer | `~/.config/hypr/hyprland.lua` | `hl.on("hyprland.start", function() hl.exec_cmd("/home/user/.local/share/wayland-air-raid-map/start") end)` |
| Hyprland older than 0.55 | `~/.config/hypr/hyprland.conf` | `exec-once = /home/user/.local/share/wayland-air-raid-map/start` |
| niri | `~/.config/niri/config.kdl`, or the file in `NIRI_CONFIG` | `spawn-at-startup "/home/user/.local/share/wayland-air-raid-map/start"` |

The installer prints the exact line, with your home folder. We did not test
Hyprland older than 0.55.

If the Sway config or `hyprland.conf` already has the line, the installer
says so. The installer does not look for the line in `hyprland.lua` or
`config.kdl`. For these files, it prints the line and this note: "If <file>
already starts the map, you need not add it again."

### Add the start line automatically

```sh
./install.sh --add-start-line
```

With this option, the installer adds the line for you, but only to the Sway
config and `hyprland.conf`. It adds the line also when
`graphical-session.target` makes the line unnecessary:

- It writes a backup of the file first, and prints the backup path.
- It adds a marker comment above the line.
- The uninstall removes only the lines that the installer added.
- It does not create a config file that does not exist.

The installer does not edit `hyprland.lua` or the niri `config.kdl`. For these
files, it prints the line. Add the line at the top level (outside any
function, block or comment). The uninstall does not remove a line that you
add by hand.

### Other desktops of the same user

KDE Plasma and GNOME also start `graphical-session.target`, so the timer
starts there too. The user manager then has no compositor variable
(`HYPRLAND_INSTANCE_SIGNATURE`, `SWAYSOCK`, or `NIRI_SOCKET`). systemd skips
each run: the updater does not start, nothing fails, and no banner shows.
In such a desktop, systemd logs one info line every 30 seconds, and there is
no run and no failure:
`Air raid map wallpaper update skipped, no trigger condition checks were met.`

### At login

The first run can come before the compositor starts `awww-daemon`. If no
wallpaper program runs and the session started less than 20 seconds ago, the
run prints `waiting for the wallpaper program` and ends without an error.
The next run shows the map.

### When the compositor exits

The timer stops when your session ends. With `graphical-session.target`,
systemd stops it. Without the target, the next run finds that the compositor
socket is gone and stops the timer.

### Update

```sh
cd wayland-air-raid-map
git pull
./install.sh
```

The installer replaces the program. It keeps the wallpaper that it saved at
the first install.

With hyprpaper 0.8.5, run `./install.sh --allow-hyprpaper-fade` again at
each update.

### Uninstall

```sh
./install.sh --uninstall
```

The uninstall:

1. Stops and disables the timer.
2. Puts back the wallpaper that awww or hyprpaper showed before the first
   install. With awww: the picture, or the color of a new `awww-daemon`. awww
   shows a saved picture with crop scaling (`awww img --resize crop`), also
   when you set it with another scaling. hyprpaper shows a saved picture
   with `cover`.
3. Fills each monitor that still shows the map with black. awww fills it
   with the color black. hyprpaper shows a black picture with `cover`. The
   picture is `$XDG_RUNTIME_DIR/wayland-air-raid-map-cleared.png`, and it
   goes away at logout.
4. Removes the start lines that `--add-start-line` added.
5. Deletes the program, the units, the cache, the state, and the pictures.

The uninstall prints what it did, for example
`Restored the saved wallpaper on DP-1.`,
`Cleared HDMI-A-1: it showed the map.`, or
`Nothing was saved; cleared the map from DP-1.`

If the uninstall cannot put back your wallpaper, it keeps the saved
wallpaper in `~/.local/state/wayland-air-raid-map-saved-wallpaper.json`. If
your config sets a wallpaper, your next login shows it.

The uninstall keeps these files:

- The backups of your config that `--add-start-line` made
  (`<file>.wayland-air-raid-map.bak`, or `.bak.<n>`). Delete them by hand.
- `~/.local/state/wayland-air-raid-map-start-line.left`, if the uninstall
  could not remove a start line. The next install or uninstall tries again.
- `~/.local/state/wayland-air-raid-map-saved-wallpaper.json`, if the
  uninstall could not put back your wallpaper (see above).

### What the program changes

The program writes only in your home folder and in your user session. It
does not change system files or the settings of other users. It never
changes your compositor config or your wallpaper config. The only exception
is the start line, and only with `--add-start-line`.

| Location | Written by | Content |
|---|---|---|
| `~/.local/share/wayland-air-raid-map/` | Installer | The program, the start command `start`, and the failure banner |
| `~/.config/systemd/user/` | Installer | The units `wayland-air-raid-map.service`, `wayland-air-raid-map.timer`, and `wayland-air-raid-map-failed.service` |
| `~/.local/state/wayland-air-raid-map/` | Installer | The saved wallpaper, the list of added start lines, and the names of the imported session variables |
| `~/.cache/wayland-air-raid-map/` | Updater | The NEPTUN boundary files |
| `$XDG_RUNTIME_DIR/wayland-air-raid-map/` | Updater | The pictures and the state file. This folder is in RAM, and the system deletes it at logout. |
| Your Sway config or `hyprland.conf` | Installer, only with `--add-start-line` | The start line, its marker comment, and a backup of the file (`<file>.wayland-air-raid-map.bak`). The uninstall keeps the backup. |
| `~/.local/state/wayland-air-raid-map-start-line.left` | Uninstall | The start lines that the uninstall could not remove. The next install or uninstall tries them again. |
| `~/.local/state/wayland-air-raid-map-saved-wallpaper.json` | Uninstall | The saved wallpaper, if the uninstall could not put it back |
| `$XDG_RUNTIME_DIR/wayland-air-raid-map.install.lock` | Install and uninstall | The lock: one install or uninstall at a time. The system deletes it at logout. |
| `$XDG_RUNTIME_DIR/wayland-air-raid-map-cleared.png` | Uninstall, only with hyprpaper | The black picture on each monitor that showed the map. The system deletes it at logout. |

These paths are the defaults. If you set `XDG_DATA_HOME`, `XDG_CONFIG_HOME`,
`XDG_STATE_HOME`, or `XDG_CACHE_HOME`, the program uses those folders.

The start command gives the variables of your session to the systemd user
manager. It imports each of these variables that your session has:
`WAYLAND_DISPLAY`, `XDG_CURRENT_DESKTOP`, `HYPRLAND_INSTANCE_SIGNATURE`,
`SWAYSOCK`, and `NIRI_SOCKET`. It removes the compositor socket variables
that your session does not have from the user manager. Then it starts the
timer.

While the timer runs, each run checks the file that awww or hyprpaper shows
on each monitor. If a monitor shows another file, the run shows the map there
again. So a wallpaper that you set with `awww img` or
`hyprctl hyprpaper wallpaper` stays only until the next run.
To use your own wallpaper again, uninstall the program.

## What the map shows

The picture is the same as in the GNOME version 0.1.1:

- The oblasts and raions (districts) of Ukraine, with the oblast names in
  Ukrainian.
- The red and yellow alert levels from NEPTUN.
- Small white threat icons at the positions that NEPTUN reports. A group
  shows only a small count, such as **×2**. Advisory icons are blue.
- Reports with a region but no position show in a list at the left, never on
  the map.
- Top left: the title **ПОВІТРЯНІ ТРИВОГИ**. Top right: the time of the last
  successful update of each feed.
- Bottom left: the legend. Bottom right: **Дані: neptun.in.ua** and
  **Дотримуйтеся офіційних сигналів тривоги.** (Follow official air-raid
  alerts.)

### Stale data

The picture never shows old data as current data. After a failed request,
or 90 seconds after the last valid response, the picture marks the data as
stale. The GNOME README gives
[the full rules](https://github.com/p5ych0/gnome-air-raid-map#stale-data).

### Failure banner

A run fails only on an error of its own. For example, a run fails at the
25-second time limit or at the 300 MB memory limit. Then a second unit shows
the failure banner from the GNOME version, on the map background color. The
banner says **НЕ ОНОВЛЮЄТЬСЯ** (not updating). The next good run puts the
live map back.

## Multiple monitors

- Each monitor gets its own picture, at the physical size of that monitor.
  Monitors with the same size and scale share one picture.
- Each run reads the monitors from the compositor. After you change the
  resolution, rotation, scale, or monitors, the next run draws new pictures.
  This takes 30 seconds or less.
- The text stays 64 logical pixels from the top, right, and bottom edges,
  and 96 logical pixels from the left edge. On a monitor with scale 2, that
  is 128 and 192 physical pixels. A default Waybar does not cover the text.

We tested these layouts:

| Layout | Monitors | Scales | Sway | Hyprland | niri |
|---|---|---|---|---|---|
| 1 | 1920×1080 | 1 | Pass | Pass | Pass |
| 2 | 3840×2160 | 2 | Pass | Pass | Pass |
| 3 | 1080×1920 (portrait) | 1 | Pass | Pass | Pass |
| 4 | 1920×1080 and 2560×1080 | 1 and 1 | Pass | Pass | Not tested |
| 5 | 1920×1080 and 3840×2160 | 1 and 2 | Pass | Pass | Not tested |

"Pass" means that the screenshot of each monitor shows the whole picture,
pixel for pixel. Each layout also passed with the default Waybar. The
nested niri of the tests has one output, so layouts 4 and 5 did not run on
niri. On niri, layout 3 used a portrait output, not a rotation.

## Limits

- **A picture, not a live map.** You cannot zoom, pan, or click the map.
  The picture has no animation and no sound.
- **Delay.** The timer starts a run 30 seconds after the start of the last
  run. A change in the NEPTUN data shows within 30 seconds plus the time of
  one run. On a slow network, each request can take up to 15 seconds
  (the time limit of a request).
- **Picture changes.** With awww, the status time changes each minute, so
  the picture changes at least once a minute. awww shows each new picture
  with no transition. With hyprpaper, the picture changes only when the data
  changes. hyprpaper 0.8.5 shows a short fade at each change. hyprpaper from
  git can show one black frame at a change (see
  [hyprpaper on Hyprland](#hyprpaper-on-hyprland)).
- **Size cap.** Each picture has 16,600,000 pixels or fewer. For a larger
  monitor, the updater scales the picture down, and the wallpaper program
  scales it up again.
- **Language.** The text on the picture is in Ukrainian only.
- **Not supported:** other compositors, X11 window managers, systems
  without a systemd user session, the lock screen, and two compositor
  sessions at the same time for one user.

### Resource use

We measured these values with 1,000 runs against a local fixture server.
The machine was a Dell Precision 7560 laptop with an Intel Core i7-11850H
and Fedora 44. The laptop also ran the KDE Plasma desktop and other work.
The details are in
[docs/decisions/2026-12-12-resources.md](docs/decisions/2026-12-12-resources.md).

- At 1920×1080, a run uses a median of 0.21 s of CPU time, and 0.39 s at
  most. Its peak memory is 77,240 KB or less. The limits are 1 s and
  120 MB.
- At the size cap, a run uses a median of 0.55 s of CPU time. Its peak
  memory is 134,572 KB or less. The memory limit is 200 MB.
- At the size cap, 3.4 % of the runs used 1 s or more of CPU time, at most
  1.08 s. The probable cause is other work on the loaded laptop. The CPU
  limit does not change. This follows the decision of the GNOME owner of
  24 October 2026.
- The program folders have the same entries after run 1,000 as after
  run 10. No updater process stays after the runs.
- The service limits each run to 300 MB of memory and 25 seconds.

The 24-hour runs with the real timer against NEPTUN measure the memory and
CPU time of the updater and of awww-daemon.

The 24-hour soak of 2026-12-12 passed every check, with awww on Sway and
on Hyprland. A 1-hour run on niri also passed. In the 24-hour soak of
2026-12-13 with hyprpaper from git on Hyprland, the memory of the updater
and of hyprpaper did not grow. That soak drew a new map at almost every run
(the default hyprpaper mode draws only when the data changes), and in this
stress mode the updater used 1.05 % of one core on a loaded host.

| Compositor | Runs | Failed runs | Updater CPU | awww-daemon memory growth | awww-daemon CPU |
| --- | --- | --- | --- | --- | --- |
| Sway, 24 h | 2,835 | 0 | 0.96 % of one core | none | 0.010 % of one core |
| Hyprland, 24 h | 2,789 | 0 | 0.90 % of one core | none | 0.012 % of one core |
| niri, 1 h | 118 | 0 | 0.85 % of one core | none | 0.008 % of one core |

Each run peaks at about 57 MB when it draws a new picture, and at about
29 MB when the picture does not change. The peaks did not rise during the
soak. The details are in
[`docs/decisions/2026-12-12-resources.md`](docs/decisions/2026-12-12-resources.md).

## Development

The program needs no build step. It uses GJS with ES modules, libsoup 3,
Cairo, Pango, and Gio. It has no npm packages, no Python, and no compiled
code. `core/` is a copy of `core/` from the GNOME version.
`core/ORIGIN` names the GNOME commit. Port a map fix to the other repository by
hand.

Change `VERSION` in `updater/version.js` for each release.

Run the unit tests with the GJS of your computer:

```sh
tests/run.sh
```

The compositor tests run the real install, units, and timer in a disposable
test machine. They do not change your computer.

```sh
tests/wayland/run.sh sway awww
tests/wayland/run.sh niri awww
tests/wayland/run.sh hyprland awww
WAYLAND_TEST_HYPRPAPER=git WAYLAND_TEST_FLICKER_RULE=one-black tests/wayland/run.sh hyprland hyprpaper
```

Sway and niri need Podman. Hyprland needs QEMU, KVM, and a host GPU with
OpenGL. `WAYLAND_TEST_HYPRPAPER=git` uses hyprpaper from git in the test
machine. The header of `tests/wayland/run.sh` gives the scenarios and the
variables.

The leak checks are in `tests/leak/`. The resources decision gives the
commands.

`tests/check-labels.sh` downloads the NEPTUN boundaries and checks the
oblast labels against them. It needs the network.

These environment variables change a run for tests:

- `AIR_RAID_MAP_API_BASE`: another server instead of `https://neptun.in.ua`.
- `AIR_RAID_MAP_DISPLAY`: a fixed layout, for example `1920x1080@1`.
- `AIR_RAID_MAP_LABEL_MODE`: `updated` (the default with awww) or
  `unchanged` (the default with hyprpaper).

The design is in
[docs/superpowers/specs/](docs/superpowers/specs/2026-12-11-wayland-air-raid-map-design.md).
The test results that decided the design are in [docs/decisions/](docs/decisions/).

## Data and terms

- The data comes from [NEPTUN](https://neptun.in.ua/): the alerts, the
  threats, and the oblast and raion boundaries.
- The updater sends only GET requests, and it runs at most once every
  30 seconds. Each run requests `/api/v1/alerts` and `/api/v1/threats`.
- The updater keeps the boundary files in `~/.cache/wayland-air-raid-map/`.
  Normally it checks them once an hour, with a conditional request. After an
  error, or when it cannot save its cache, it can check them at every run,
  every 30 seconds.
- This repository does not contain NEPTUN's GeoJSON files. The boundary
  data belongs to its owners (OpenStreetMap and others).
- Each map shows the attribution **Дані: neptun.in.ua**.

See [NEPTUN's API documentation](https://neptun.in.ua/developers) and
[terms](https://neptun.in.ua/api-terms).

NEPTUN is an information aggregator, not an official alert system. The
provider controls the availability and the accuracy of the data.
**Follow official air-raid alerts.**

## Other desktops

- KDE Plasma 6: [plasma-air-raid-map](https://github.com/p5ych0/plasma-air-raid-map),
  a native wallpaper plugin.
- GNOME: [gnome-air-raid-map](https://github.com/p5ych0/gnome-air-raid-map),
  a live GNOME Shell extension and a wallpaper updater with a systemd user
  timer.
- Hyprland, Sway, and niri: this project, a wallpaper updater with a systemd user timer and awww
  (or hyprpaper on Hyprland).

## Credits and license

- Original live-wallpaper idea: [FullyRealist/LivelyAirRaidAlert](https://github.com/FullyRealist/LivelyAirRaidAlert).
- The map, the data rules, and the threat icons come from the KDE Plasma 6
  version, [p5ych0/plasma-air-raid-map](https://github.com/p5ych0/plasma-air-raid-map).
  The GNOME version, [p5ych0/gnome-air-raid-map](https://github.com/p5ych0/gnome-air-raid-map),
  ports them. The Hyprland, Sway, and niri version,
  [p5ych0/wayland-air-raid-map](https://github.com/p5ych0/wayland-air-raid-map),
  copies the map code of the GNOME version 0.2.0.
- Alert, threat, and map-boundary data: [NEPTUN](https://neptun.in.ua/),
  under its provider terms.
- This project: MIT license. See [LICENSE](LICENSE).

The MIT license of this repository does not relicense provider content or
services.
