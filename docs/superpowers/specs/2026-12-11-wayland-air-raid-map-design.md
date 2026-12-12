# Wayland Air Raid Map: design

- Date: 2026-12-11
- Status: draft, waiting for the owner's approval
- Repository: `p5ych0/wayland-air-raid-map`, public (decision of the owner; created after approval)
- Local folder: `~/Work/wayland-air-raid-map`
- Sibling projects:
  - `p5ych0/plasma-air-raid-map` (KDE Plasma 6), local folder `~/Work/map`
  - `p5ych0/gnome-air-raid-map` 0.1.1 (GNOME), local folder `~/Work/gnome-air-raid-map`
- Base design: [the GNOME design](https://github.com/p5ych0/gnome-air-raid-map/blob/main/docs/superpowers/specs/2026-10-23-gnome-air-raid-map-design.md),
  called "the GNOME spec" below. This document gives only the differences.
  Where this document says nothing, the GNOME spec applies.

## 1. Intent

This project shows live air-raid alerts across Ukraine as the desktop
wallpaper on the Wayland compositors **Hyprland, Sway, and niri**.

The GNOME version does not work there. It reads the monitors from the Mutter
D-Bus interface and sets `org.gnome.desktop.background`. Hyprland, Sway, and
niri have neither. A user who runs Hyprland on an Arch laptop asked for this
version on 2026-10-26.

The product is the same kind as the GNOME version: an **updater**. A short
GJS program draws the map, gives the pictures to the wallpaper program that
the user already runs, and exits. A systemd user timer starts it every
30 seconds. The GNOME spec, section 1.1, gives the measurements that made us
choose a native updater over a web map.

## 2. Users and scope

The first release is for people who use Hyprland, Sway, or niri on Linux and
want the alert map as their wallpaper. Most of them use Arch Linux.

Usage on Arch (pkgstats, about 32,000 machines, 2026-10-26):

| Compositor | Share |
|---|---|
| hyprland | 21.1 % |
| sway | 12.0 % |
| niri | 8.2 % |

| Wallpaper program | Share | Supported |
|---|---|---|
| swaybg | 15.5 % | no: the install script recommends awww (section 5.6) |
| awww (the renamed swww) | 12.0 % | yes, also the old `swww` name |
| hyprpaper | 9.8 % | no in this version: turned off, because it flickers at each update (section 5.6). Hyprland uses awww. |
| waypaper | 4.6 % | when it drives awww |
| mpvpaper | 2.2 % | no |
| wpaperd | 0.75 % | no |

**Supported versions (decision of the designer):** the versions in Arch on
the release day. Only Arch gets integration tests. The dependency table
(section 5.9) also covers Fedora and Debian and Ubuntu, so that Sway users
there can install. The README says that these systems are not tested. The
builder records the tested versions in the README.

## 3. Goals, non-goals, anti-goals

### 3.1 Goals

1. The picture shows the same content as the GNOME version 0.1.1
   (GNOME spec, section 6).
2. Each monitor gets its own picture, at the exact physical size of that
   monitor (section 5.5).
3. The updater uses the wallpaper program that the user already runs:
   awww on all three compositors (section 5.6). hyprpaper on Hyprland is
   turned off in this version, because it flickers at each update. Hyprland
   uses awww.
4. **Startup without a config edit when possible (decision of the owner).**
   The install script checks the compositor and the session. When no edit is
   necessary, it adds nothing. When a start line is necessary, the script
   shows the exact line for the user to add. An automatic edit happens only
   when the user asks for it with an option (section 5.8).
5. **The install script checks for GJS (decision of the owner).** If GJS or a
   library is missing, the script shows the exact install command for the
   distribution (section 5.9).
6. The goals 3 to 6, 8, and 9 of the GNOME spec (section 3.1) also apply:
   nothing stays in memory between runs, the CPU and memory limits of a run,
   the NEPTUN attribution, and no root access.
7. Uninstall puts back the wallpaper that the user had before (section 5.9).

### 3.2 Non-goals for the first release

- Compositors other than Hyprland, Sway, and niri (for example river,
  labwc, Wayfire, COSMIC). The monitor and backend modules must make a later
  addition simple.
- Wallpaper programs other than awww and hyprpaper. swaybg is not supported
  (decision of the owner, section 5.6). hyprpaper is turned off in this
  version (section 5.6).
- X11 window managers.
- Systems without a systemd user session (for example Artix, Void).
- The lock screen (hyprlock, swaylock).
- Video wallpapers or animation.
- A settings window.
- Distribution packages, including the AUR. A later release can add an AUR
  package.
- Two compositor sessions at the same time for one user.
- The other non-goals of the GNOME spec, section 3.2.

### 3.3 Anti-goals

The anti-goals of the GNOME spec, section 3.3, apply. Also these results are
failures, even if the program works:

- The install script changes a compositor config file without the user's
  request.
- The updater changes the wallpaper config file of the user (for example
  `hyprpaper.conf`).
- A picture update makes the wallpaper flash: a black, empty, or
  background-color frame between two pictures.
- After the compositor exits, the timer keeps running and fills the
  journal with errors.
- The updater starts a second wallpaper program next to the program of the
  user, and both stay alive.

## 4. Constraints

### 4.1 NEPTUN API and terms

The same as the GNOME spec, section 4.1.

### 4.2 Platform

These facts come from upstream source and documents (research of
2026-12-11). Tools for these compositors change fast. The builder checks
each fact against the installed versions before relying on it.

**Monitor lists.**

| Compositor | Command | Notes |
|---|---|---|
| Hyprland | `hyprctl monitors -j` | `width`, `height`: physical mode size, before the transform. `x`, `y`: logical. `scale`, `transform` (0–7). No logical size field. |
| Sway | `swaymsg -r -t get_outputs` | `current_mode`: physical. `rect`: logical. `transform` is a string. A disabled output has `active: false` and `scale: -1`. |
| niri | `niri msg --json outputs` | A map from output name to output. `logical{x,y,width,height,scale,transform}`. A disabled output has `logical: null`. |

**Session variables.** Hyprland sets `HYPRLAND_INSTANCE_SIGNATURE`. Sway sets
`SWAYSOCK`. niri sets `NIRI_SOCKET`.

**`graphical-session.target`.**

- Hyprland starts `hyprland-session.target` when it runs with a seat session.
  That target binds `graphical-session.target`. Under uwsm, uwsm starts it.
  Hyprland also imports its environment into the systemd user manager.
- niri started by `niri-session` runs `niri.service`, which binds
  `graphical-session.target`. niri imports `WAYLAND_DISPLAY` and
  `NIRI_SOCKET`.
- Sway does not start `graphical-session.target`. The Arch package imports
  `SWAYSOCK` and `WAYLAND_DISPLAY` into the systemd user manager
  (`/etc/sway/config.d/50-systemd-user.conf`).

**Start lines.**

| Compositor | Config file | Line |
|---|---|---|
| Hyprland 0.55 and newer | `~/.config/hypr/hyprland.lua` | `hl.on("hyprland.start", function() hl.exec_cmd("CMD") end)` |
| Hyprland before 0.55 | `~/.config/hypr/hyprland.conf` | `exec-once = CMD` |
| Sway | `~/.config/sway/config` | `exec CMD` |
| niri | `~/.config/niri/config.kdl` | `spawn-at-startup "CMD"` |

Hyprland 0.57 removed the old `hyprland.conf` format.

**Wallpaper programs.**

- **awww** 0.12 (renamed from swww): `awww img -o OUT --resize crop
  --transition-type none FILE`. The client reads the file on each call, so
  one file name can stay the same. `awww query` fails when the daemon does not
  run. The process is `awww-daemon`, or `swww-daemon` on old installs.
- **hyprpaper** 0.8 (a rewrite, released 2025-12-29): `hyprctl hyprpaper
  wallpaper 'OUT, FILE, cover'` and `hyprctl hyprpaper listactive`. The old
  `preload` and `unload` commands are gone. hyprpaper keeps decoded pictures
  by file name and does not check the file time. **Each update therefore
  needs a new file name.** Open issues report high memory use (#383, #345).
- **swaybg**: no IPC. `swaybg -o OUT -i FILE -m fill`. On Sway,
  `swaymsg output OUT bg FILE fill` stops the swaybg process of Sway and
  starts a new one for all outputs. That can show the background color for a
  moment.

## 5. Decided design

### 5.1 Repository layout

```
core/        Copied from gnome-air-raid-map: data rules, projection, drawing, symbols
updater/     The GJS program that one timer run starts
backends/    One module for each wallpaper program
compositors/ One module for each compositor (monitor list)
systemd/     User service and timer units
tests/       Unit tests, visual fixtures, integration scripts
docs/        Design, plans, decisions, screenshots
```

The builder can merge `backends/` and `compositors/` into `updater/`. The
rule is one module for each compositor and one module for each wallpaper
program, with the same small interface.

### 5.2 Languages and libraries

The same as the GNOME spec, section 5.2. The updater runs the compositor and
wallpaper commands with `Gio.Subprocess`, with a timeout. It does not use
D-Bus or gsettings.

### 5.3 Code reuse (decision of the owner: option A, a copy)

| Source in gnome-air-raid-map 0.1.1 (`82b0d9a`) | Use in this project |
|---|---|
| `core/` | Copy without changes. `core/ORIGIN` names the source commit. |
| `updater/net.js`, `store.js`, `writer.js`, `version.js` | Copy. Change the app name in the paths. |
| `updater/run.js`, `main.js` | Copy, then change for one picture per monitor and the backends. |
| `updater/deps.js`, `check-deps.js` | Copy, then remove the gsettings check and add Arch (section 5.9). |
| `updater/banner.js` | Copy. |
| `updater/display.js`, `wallpaper.js`, `failed.sh` | Do not copy. Write new modules. |
| `tests/lib/`, `tests/unit/` for the copied modules | Copy. |
| `tests/leak/` | Copy, then change for the backends. |
| `tests/gnome/` | Do not copy. Write new integration tests (section 7). |

A map fix in one repository is ported to the other by hand. The README of
each project links to the other projects.

Other options that the owner did not choose:

- **B, a git subtree of `core/`:** fixes come with one command, but the two
  repositories are coupled, and contributors must know subtrees.
- **C, a rewrite in Python or Rust:** loses the tested drawing code and its
  tests for no gain.

### 5.4 One run of the updater

The steps of the GNOME spec, section 5.4, with these changes:

- **Step 0, new:** find the compositor (section 5.5). If its socket does not
  exist, the session ended: stop the timer and exit with success. The journal
  gets one line, not an error.
- **Login wait, new:** if no wallpaper program runs and the compositor
  socket is younger than 20 s (its mtime), the run prints "waiting for the
  wallpaper program" and exits with success. The first run at login can come
  before the compositor starts the wallpaper program; the next run (30 s
  later) tries again, and the failure banner does not start. After 20 s, no
  wallpaper program is a run error, as before.
- **Step 7:** the render key covers all monitors.
- **Step 9:** draw one picture for each enabled monitor.
- **Step 10:** give each new picture to the wallpaper program (section 5.6).
  If the wallpaper program shows another picture (for example after the
  failure banner, or after the user changed the wallpaper), give it the
  current picture again.

### 5.5 Monitors and pictures

**Requirement (from the owner): the picture uses the actual screen size and
aspect ratio.** The GNOME spec, section 5.6, gives the full rule.

- Each run reads the monitor list from the compositor that runs (section
  4.2). The environment variable of the compositor selects the module.
- Disabled monitors get no picture.
- **One picture for each monitor (decision of the designer).** The picture
  has the physical size of the monitor after rotation: the mode size, with
  width and height swapped for a 90° or 270° transform. The layout scale is
  the monitor scale. The wallpaper program shows the picture 1:1.
- Monitors with the same physical size and scale share one picture file.
  This copies the idea of `monitorPlan` in `core/render.js`.
- **Size cap:** each picture has 16.6 megapixels or fewer. A larger monitor
  (for example 8K) gets a smaller picture with the same aspect ratio, and the
  wallpaper program scales it up.
- **No monitor list:** the same rule as the GNOME spec: use the last list from
  the state file, or fail.
- `AIR_RAID_MAP_DISPLAY` overrides the monitor list for tests, as in the
  GNOME version.

### 5.6 Wallpaper programs (backends)

Each backend has three operations: **detect**, **show** (output name to
picture file), and **save** (the current wallpaper, for uninstall).

**hyprpaper only on Hyprland (decision of the designer).** The updater
drives hyprpaper through `hyprctl`, the Hyprland client. On Sway and niri,
the updater does not use hyprpaper and the message says so. The test matrix
therefore has 4 pairs of compositor and backend: awww on Hyprland, Sway,
and niri, and hyprpaper on Hyprland.

**hyprpaper on Hyprland is turned off in this version.** The pair failed
the flicker test (0 of 100 updates pass): hyprpaper 0.8.5 makes a new
surface at each change, so Hyprland shows its background color, or a fade,
between two pictures. No method of hyprpaper 0.8.5 changes the picture in
place. See [`docs/decisions/2026-12-12-backend-update-method.md`](../../decisions/2026-12-12-backend-update-method.md). The pair is in `BACKEND_DISABLED` (`backends/index.js`).
The detection refuses it with a message that names awww. Hyprland uses
awww. hyprpaper runs only on Hyprland, so no compositor uses hyprpaper in
this version. The backend code and its unit tests stay. The hyprpaper text
in this spec applies when the pair is turned on again.

**Detection order:** the first program that runs: `awww-daemon` (or
`swww-daemon`), then `hyprpaper`. If none runs, the run fails with a message
that names the supported programs. If swaybg, mpvpaper, or wpaperd runs, the
message says that it is not supported. While hyprpaper is turned off, the
detection refuses hyprpaper, and the messages name only awww.

When swaybg or hyprpaper runs next to `awww-daemon`, the detection chooses
awww. The other program can still cover it: the compositor draws a
background surface that is made later above an earlier one (Sway starts its
swaybg again at each reload). The install goes on and prints the steps to
stop the program and to remove its start line. Each run prints the same
warning in the journal, and the run does not fail. See
[`docs/decisions/2026-12-12-backend-update-method.md`](../../decisions/2026-12-12-backend-update-method.md).

**awww:** `awww img -o OUT --resize crop --transition-type none FILE`. The
picture keeps one file name for each picture group. The writer uses an atomic
rename, as in the GNOME version.

**hyprpaper (when the pair is turned on again):** `hyprctl hyprpaper wallpaper 'OUT, FILE, cover'`. Each update
writes a new file name. After hyprpaper shows the new file, the updater
deletes the old file. The runtime folder keeps two files for each picture
group or fewer.

**swaybg is not supported (decision of the owner).** swaybg has no IPC. To
change the picture, the updater must start its own swaybg and stop the
swaybg of the user. Sway starts its swaybg again at each config reload, and
`exec_always` or a systemd service with `Restart=` do the same. The updater
would then stop a process of the user again and again. Instead, when swaybg
runs, the install script stops and shows how to change to awww. Example for
Sway on Arch:

```
swaybg is not supported: it cannot change the picture without a restart.
Use awww instead:
    sudo pacman -S --needed awww
In ~/.config/sway/config, remove the "output * bg" line and add:
    exec awww-daemon
Reload Sway, then run ./install.sh again.
```

Note (install.sh, Task 10): the steps also start awww-daemon now, because
`exec` lines run only at login. For Sway: `swaymsg reload`, then
`swaymsg exec awww-daemon`. For Hyprland and niri: `pkill -x swaybg`, then
the start command. Hyprland with `hyprland.lua` (0.55 and newer):
`hyprctl eval 'hl.exec_cmd("awww-daemon")'`, because `hyprctl dispatch` takes a
Lua expression there. Hyprland with `hyprland.conf`:
`hyprctl dispatch exec awww-daemon`. niri: `niri msg action spawn -- awww-daemon`.

The script shows the line for the compositor and the config file of the user
(section 4.2). It does not change the config. Before the update, the user
can save the current picture with the same `awww img` command.

**Risk: flicker.** hyprpaper 0.8.5 destroys and creates its surface again at
each change, and awww can show a transition. The builder tests each pair and
records the result in
`docs/decisions/<date>-backend-update-method.md`. Pass criteria:

- The new picture appears within 2 seconds.
- No black, empty, or background-color frame appears between pictures.
- 100 updates in a row all pass.

Result: the three awww pairs pass. hyprpaper on Hyprland fails, so it is
turned off (see above and [`docs/decisions/2026-12-12-backend-update-method.md`](../../decisions/2026-12-12-backend-update-method.md)).

**A pair that fails (decision of the designer).** If no method passes for one
pair of compositor and backend, the release ships without that pair. The
detection refuses the pair with a message, and the README states the limit.
Other pairs do not wait. If a whole backend or a whole compositor fails, the
builder reports to the owner before the release.

**Time labels (decision of the designer).** Mode A of the GNOME spec (the
picture changes each minute) stays the default. The gate of the GNOME spec
(check 5) applies to each backend separately. A backend that fails the gate
uses mode B. The backend interface therefore names the label mode.

**Risk: hyprpaper memory.** Section 7.4, check 5, measures it when the
pair is turned on again.

### 5.7 Scheduling

The GNOME spec, section 5.7, applies, with these changes:

- The timer is `WantedBy=graphical-session.target` and
  `PartOf=graphical-session.target`. On Hyprland with a seat session and on
  niri with `niri-session`, the timer starts and stops with the session. No
  config edit is necessary.
- The start command `~/.local/share/wayland-air-raid-map/start` imports the
  session variables (`WAYLAND_DISPLAY`, `HYPRLAND_INSTANCE_SIGNATURE`,
  `SWAYSOCK`, `NIRI_SOCKET`, `XDG_CURRENT_DESKTOP`) into the systemd user
  manager, then starts the timer. The start line of section 5.8 runs it.
- On a session without `graphical-session.target`, the run stops the timer
  when the compositor socket is gone (section 5.4, step 0).
- The service has `ConditionEnvironment=|HYPRLAND_INSTANCE_SIGNATURE`,
  `ConditionEnvironment=|SWAYSOCK` and `ConditionEnvironment=|NIRI_SOCKET`.
  Another desktop of the same user (KDE Plasma, GNOME) also starts
  `graphical-session.target` and the timer, but the manager has no compositor
  variable. Then systemd skips the run: GJS does not start, the run does not
  fail, and `OnFailure=` does not start the banner. systemd checks the
  conditions at each start of the service, so the first run after the start
  command imports the variables works. The journal gets one line for each
  skipped run, at the info level ("... skipped, no trigger condition checks
  were met."). A manual run of `updater/main.js` without a compositor variable
  still exits 1.

**Failure banner:** the `OnFailure=` unit runs a POSIX shell script. It does
not start GJS. The script finds the backend again and shows the banner from
the GNOME version (1200×360) in the center of each monitor, on the map
background color `#0e1722`:

- awww: `--resize no --fill-color 0e1722`.
- hyprpaper (when the pair is turned on again): `contain`. The builder
  checks the fill color. If hyprpaper fills with black, the install script
  draws a banner for each monitor size. hyprpaper 0.8.5 fills with black, so
  on Hyprland the install draws `banner-<W>x<H>.png` for each monitor size,
  and `failed.sh` shows it with `cover` ([`docs/decisions/2026-12-12-backend-update-method.md`](../../decisions/2026-12-12-backend-update-method.md)). While the pair is turned off,
  Hyprland uses awww, which has a fill color.

The script does not use a pair of `BACKEND_DISABLED`: the install writes
the pairs to `~/.local/share/wayland-air-raid-map/disabled-pairs`, one
`compositor/backend` in a line (`install-cli.js disabled-pairs`), and
`failed.sh` skips a pair that is listed there. So while hyprpaper on Hyprland
is turned off, a failed run does not put the banner on hyprpaper.

The service has `After=wayland-air-raid-map-failed.service`, with no `Wants=`
or `Requires=`. A next run waits for a queued or running banner job, so the
banner cannot replace the next map.

### 5.8 Startup and the start line

The install script decides at install time. It runs inside the compositor
session.

1. Find the compositor from its environment variable.
2. If `graphical-session.target` is active, and the compositor variable is in
   `systemctl --user show-environment`, no start line is necessary. The
   script says so. The script reads the environment before it imports the
   session variables (section 5.9), because the import can add the compositor
   variable. The import records the names that the manager did not have
   before in `~/.local/state/wayland-air-raid-map/imported-vars`. The
   session does not give them, so a later install counts them as absent.
   Uninstall deletes the record.
3. Else, the script shows the start line for that compositor and version
   (section 4.2), with the config file path. Example for Sway:

   ```
   Add this line to ~/.config/sway/config. It starts the map at each login (the timer runs now):
       exec ~/.local/share/wayland-air-raid-map/start
   ```

4. If a line-based config file (the Sway config or `hyprland.conf`) already
   has the line, the script says so and shows nothing more. The path counts
   only as the program of a start line. The script joins continued lines as
   the parser does. Sway (`sway/config.c`, `getline_with_cont`): a line that
   ends with `\` goes on in the next line, unless the line starts with `#` in
   column 1. `hyprland.conf` (hyprlang `src/config.cpp`, `getNextLine`): a line
   that ends with `\` goes on, also a comment. A line that ends with `\` and
   CR does not go on. The script does not look for
   the line in `hyprland.lua` or the niri `config.kdl`: it always prints the
   line, with "If <file> already starts the map, you need not add it again."
5. With `--add-start-line`, the script appends the line to a line-based
   config file only: the Sway config and `hyprland.conf`. The option is the
   request of the user: the script adds the line when it is not present, also
   when step 2 finds that no line is necessary. It writes a backup
   first and tells the user the backup path. Each addition has its own marker
   comment, and uninstall removes the line only if the script added it. If the
   last line of the file goes on in the next line (the rule of step 4), the
   script does not append: it prints the line, and the user adds it on its own
   line. The script does not edit
   `hyprland.lua` or the niri `config.kdl`: it prints the line, and the user
   adds it at the top level. The uninstall does not remove a line that the user
   adds by hand.
6. The script starts the timer now, so the user does not need to log out.
   The script decides (steps 1, 2 and 4) before it imports the session
   variables. It prints or adds the line (steps 3 and 5) after the timer
   starts, so a failed install does not leave a start line that points at a
   deleted program.

### 5.9 Install and uninstall

Install (`./install.sh`):

1. Check the commands and libraries (the dependency check below).
2. Check for a systemd user session and for `flock` (util-linux). Before the
   first change, take the lock `$XDG_RUNTIME_DIR/wayland-air-raid-map.install.lock`
   (`flock -n`): one install or uninstall at a time. The lock file is next to the
   runtime folder of the program. No step deletes it, and it goes away at
   logout. Uninstall takes the same lock. Without `flock`, uninstall goes on
   without the lock and warns; install stops.
3. Find the compositor and the wallpaper program. If either is not
   supported, stop with a message. If the socket of the compositor is not
   live (for example in a tmux or ssh shell of an earlier session), stop with
   "the <compositor> socket is not live; run ./install.sh from a terminal in
   the running session": the import of step 8 would give the manager a dead
   socket.
4. Save the current wallpaper:
   - awww: the output and file of each monitor, from `awww query`, and the
     color of each monitor that shows a color. A new `awww-daemon` shows a
     color, not a picture. awww 0.12.1 writes the color in `awww query --json`
     as `#` and the hex of a little-endian u32 of [r, g, b, a] (`3a6b35` is
     `#ff356b3a`; a new daemon is `#0`), and in the text form as `3A6B35`.
     The colors are saved only when `awww --version` is 0.12.x. With another
     version, or a value that does not parse, no color is saved for that
     output (no guessed byte order); the uninstall then fills the output with
     black if it shows the map.
   - hyprpaper (when the pair is turned on again): `hyprctl hyprpaper listactive`.
5. Copy the program to `~/.local/share/wayland-air-raid-map/`. Draw the
   failure banner there. Before the swap, stop the timer, the service and then
   the failure unit.
6. Copy the units to `~/.config/systemd/user/`. Enable the timer.
7. Decide if the start line is necessary (section 5.8, steps 1, 2 and 4).
8. Import the session variables into the systemd user manager, and record the
   names that it did not have before.
9. Start the timer.
10. Print or add the start line (section 5.8, steps 3 and 5).

**Dependency check (decision of the owner: check GJS and show the install
command).** The table of `updater/deps.js` gets one more family: Arch and its
derivatives (`ID` or `ID_LIKE` is `arch`), as the first family. The script
checks for `gjs` before it starts GJS. If `gjs` is missing, the script prints
the full install command and stops. Example:

```
gjs is not installed. Install it with:
    sudo pacman -S --needed gjs libsoup3 pango gobject-introspection-runtime
Then run ./install.sh again.
```

The script prints the command. It does not run `sudo`. The families are Arch,
Fedora, and Debian and Ubuntu. For another family, the script lists the
missing items without a command. The builder checks each package name: each
package must have the file that the check loads, as in the GNOME version.

Uninstall (`./install.sh --uninstall`):

1. Stop and disable the timer.
2. Put back the saved wallpaper with the same wallpaper program: the
   pictures with `awww img --resize crop`, the colors with
   `awww clear <rrggbb> -o OUT`. Then fill each output that still shows a file
   in a folder of the program with black (`awww clear 000000 -o OUT`), also
   when nothing was saved, so that the frozen map does not stay. The script
   names the outputs: "Restored the saved wallpaper on <outputs>.",
   "Cleared <output>: it showed the map.", or "Nothing was saved; cleared the
   map from <outputs>.".
3. If the script added the start line, remove it.
4. Delete the program, the units, the cache, the state, and the pictures.
5. If step 2 fails, tell the user that the next login restores the wallpaper
   from their own config. The updater never changed that config.

## 6. Picture content

The same as the GNOME spec, section 6. The "top bar and Ubuntu Dock" rule
becomes a rule for status bars (Waybar and others): all text stays at least
64 px from each screen edge at scale 1. The builder checks this with a
default Waybar at the top of the screen.

## 7. Tests and leak checks

### 7.1 Unit tests

- The copied tests of `core/` and the copied updater modules.
- Parsers for the three monitor lists, with saved JSON from real compositors.
  Cover rotation, scale 1.25 and 2, disabled monitors, and two monitors.
- Each backend with a fake command runner: the exact command lines, the
  hyprpaper file names.
- The dependency table for Arch.
- The start-line decision of section 5.8 for each compositor and state.

### 7.2 Visual fixtures

The same as the GNOME spec, section 7.2.

### 7.3 Compositor integration tests

The development machine runs KDE Plasma on Fedora 44 with an NVIDIA GPU.
The tests run in disposable environments. Nothing changes on the host.

- **Sway (required):** an Arch Podman container with headless Sway
  (`WLR_BACKENDS=headless WLR_RENDERER=pixman`). `swaymsg create_output`
  and `swaymsg output … mode … scale …` make the monitor layouts. Test awww.
- **Hyprland and niri:** neither has a headless mode that works without a GPU
  device. The builder tries, in this order, and uses the first that works:
  1. Nested inside the headless Sway of the container, with Mesa llvmpipe.
  2. A QEMU virtual machine with Arch and virtio-gpu (the method of the
     Hyprland upstream tests).
  3. If both fail, or a step needs root access on the host (for example
     loading `vkms`), the builder asks the owner.
- **Steps:** install, check the start-line decision, wait for 3 runs, take a
  screenshot (`grim`), run the flicker test of section 5.6, kill the
  compositor and check that the timer stops, uninstall, and check that the
  old wallpaper is back.
- **Layouts:** the five layouts of the GNOME spec, section 5.6.

### 7.4 Resource and leak checks

Checks 1 to 4 of the GNOME spec, section 7.4, apply without changes. Check 5
becomes:

5. During the 24-hour run, record the PSS and CPU time of the wallpaper
   program every minute: `awww-daemon` or `hyprpaper`. Compare with a 24-hour run that sets a picture the same number of
   times with the wallpaper program alone, without the updater. Pass: the
   updater adds no memory growth beyond the control run, and less than 1 % of
   one core on average. If the control run itself grows (for example hyprpaper
   issue #383), the README states it, and the issue gets a link.

The builder runs the 24-hour check with awww on Sway in the container, and
with hyprpaper on Hyprland in the environment of section 7.3. The other pairs
get a 1-hour run. hyprpaper on Hyprland is turned off in this version
([`docs/decisions/2026-12-12-backend-update-method.md`](../../decisions/2026-12-12-backend-update-method.md)), so the 24-hour check runs awww on Hyprland in its place. A short
hyprpaper control run is information only
(`docs/decisions/2026-12-12-resources.md`).

## 8. Development process

The same as the GNOME spec, section 8. The GitHub repository is created after
the design is approved. It is public (decision of the owner).

**Update of the sibling READMEs (decision of the owner):** after the first
release, one update of the Plasma README names the GNOME project and this
project. The GNOME README gets a link to this project.

## 9. Left to the builder

- The module interface for compositors and backends.
- The state file format and the runtime file names.
- The method to know that hyprpaper shows the new picture before the old
  file is deleted (for example `hyprctl hyprpaper listactive`). This applies
  when hyprpaper on Hyprland is turned on again (section 5.6).
- The hyprpaper fill color for the failure banner (section 5.7).
- The package names for each family (section 5.9).
- The Hyprland version check for the start line (section 4.2).
- The test environment for Hyprland and niri (section 7.3).
