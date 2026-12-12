# Decision: the update method of each compositor and backend pair

Date: 2026-12-12. Plan Task 12. Spec sections 5.6 ("Risk: flicker", "A pair that fails", "Time labels") and 5.7.

## Context

Spec 5.6 gives the pass criteria for a change of the picture:

- The new picture appears within 2 seconds.
- No black, empty, or background-color frame appears between the pictures.
- 100 updates in a row pass.

The `flicker` scenario of `tests/wayland` measures this.
It forces 100 runs of the service on one 1920x1080 output.
The map square is red and yellow in turn.
During each update, a sampler takes a 1x1 screenshot of a point in the square every 50 ms.
Each sample must be the old color or the new color.
After the first sample of the new color, no sample can show the old color.

The test machines are in `2026-12-12-test-environment.md`.
The versions: Sway 1.12, Hyprland 0.57.2, niri 26.04, awww 0.12.1, hyprpaper 0.8.5, gjs 1.90.2 and systemd 262.

## Results

| Pair | Flicker result | Method | Label mode | Status |
|---|---|---|---|---|
| Sway and awww | 100 of 100 pass (delay mean 103 ms, max 159 ms) | `awww img -o OUT --resize crop --transition-type none FILE`, one stable file name for each picture group | `updated` | supported |
| Hyprland and awww | 100 of 100 pass (delay mean 138 ms, max 318 ms) | the same as Sway | `updated` | supported |
| niri and awww | 100 of 100 pass (delay mean 108 ms, max 203 ms) | the same as Sway | `updated` | supported |
| Hyprland and hyprpaper | 0 of 100 pass | `hyprctl hyprpaper wallpaper "OUT, FILE, cover"`, a new file name at each update | `updated` | turned off (`BACKEND_DISABLED`) |

The delay is the time from the write of the picture file to the first sample of the new color.

The label mode `updated` is mode A of the GNOME spec: the time label changes at each run.
Spec 5.6 says that a backend that fails the gate of check 5 (spec 7.4) uses mode B (`unchanged`).
Check 5 is the 24-hour resource run. That run is not part of this task, so all pairs keep mode A for now.

## hyprpaper on Hyprland flickers

hyprpaper 0.8.5 makes a new layer surface at each change.
`CUI::targetChanged` (`src/ui/UI.cpp`) removes the old `CWallpaperTarget`, and then makes a new one with a new window.
The IPC call `wallpaper`, the `hyprpaper_core` protocol, and a config change all go through `targetChanged`.
So no method of hyprpaper 0.8.5 changes the picture in place.
The slideshow mode (a folder and a `timeout`) changes the image in place, but only on its own timer. The updater cannot start that change.

The flicker scenario found the gap between the two surfaces:

- With the default animations of Hyprland, every update fails.
  The samples show a fade: the old surface fades out, and the new surface fades in.
  Example (update 2): yellow (198,146,53), then (108,82,35), (153,68,61) and (173,68,70), then red (207,70,85).
  Most updates have 7 or 8 such samples.
- With `animations { enabled = false }` (a diagnosis run, 20 updates), every update fails.
  The 20 updates have 25 wrong samples between the two pictures (1 to 3 in each update, at 50 ms intervals):
  - 22 samples are (17,17,17), the background color of Hyprland. The old surface is gone, and the new surface is not yet drawn.
  - 3 samples are (0,0,0), in updates 11, 14 and 18. Each comes after a (17,17,17) sample.
    This is the black background rectangle of hyprpaper (`0xFF000000` in `UI.cpp`): the new surface shows it before the image is in place.
- The gap was measured only in the test VM, where virgl draws with the GL of the host.
  The length of the gap on a real GPU is not measured. A faster GPU can make the gap shorter, but the new surface still comes after the old one is gone.

The update method cannot change the animation config of the user, and the gap stays without animations.
So the pair fails after the harness was ruled out:

- awww on the same Hyprland VM passes 100 of 100.
- The other checks of the hyprpaper run pass (132 of 133).

Decision: `hyprland/hyprpaper` is in `BACKEND_DISABLED` (`backends/index.js`).
The detection refuses the pair with the message "hyprpaper on Hyprland is not supported in this version: it shows the background between two pictures. Use awww: start awww-daemon, remove the line that starts hyprpaper, and run pkill -x hyprpaper (hyprpaper can cover awww). See the README."
While the pair is off, the other detection messages name only awww. They come from `BACKEND_DISABLED`, so they name hyprpaper again when the pair is turned on.
hyprpaper runs only on Hyprland, so this turns off the whole hyprpaper backend.
The code of the backend stays, with its unit tests, for a later hyprpaper that changes the picture in place.
The README must state the limit (plan Task 14).

To test the pair again, remove it from `BACKEND_DISABLED` in the working tree, and run `tests/wayland/run.sh hyprland hyprpaper`.

## The failure banner of hyprpaper

Spec 5.7 asks for the map background color (#0e1722) around the failure banner.
`failed.sh` showed the 1200x360 banner with `contain`.
hyprpaper 0.8.5 has no fill color: its background rectangle is always black (`0xFF000000` in `UI.cpp`).
The `banner` scenario saw this in the Hyprland VM: 12 of 15 edge points were not #0e1722. The first of them was (0,0,0).

The fix (commit "fix: show the hyprpaper failure banner on the map background"):

- At install on Hyprland, `install.sh` asks `install-cli.js banner-sizes` for the physical size of each monitor. On Sway and niri, the install draws only the small banner (commit "fix: draw the full-size failure banners only on Hyprland").
  The size is after rotation, so a portrait monitor gets a portrait banner.
- `updater/banner.js` draws `banner-<W>x<H>.png` for each size: the banner in the middle, and #0e1722 around it.
- `failed.sh` shows `banner-<W>x<H>.png` with `cover` when the file exists.
  A monitor without such a file (for example, one connected after the install) gets the small banner with `contain`.
- If the sizes cannot be read, the install draws only the small banner and prints a warning.

After the fix, the `banner` scenario passes with hyprpaper: 15 of 15 edge points are #0e1722.
awww has a fill color (`--resize no --fill-color 0e1722`), so awww needs no change. It also passes.
The fix stays in the code while the pair is turned off.

## awww next to swaybg or hyprpaper

When `awww-daemon` runs, the detection chooses awww, also when swaybg or hyprpaper runs too.
That is true for the detection only. The compositor draws a background surface that is made later above an earlier one, so the other program can cover the map while `awww query` reports the map and each run succeeds.

Check in the Sway test container (Sway 1.12, awww 0.12.1, swaybg 1.2.2; one 1920x1080 headless output; center pixel of a `grim` screenshot):

| Step | Center pixel | Seen on the screen |
|---|---|---|
| Config `output * bg #00ff00 solid_color` and `exec awww-daemon`; then `awww clear ff0000` | 255 0 0 | awww (swaybg started first) |
| `swaymsg reload` (Sway starts its swaybg again) | 0 255 0 | swaybg covers awww |
| `awww clear 0000ff` after the reload | 0 255 0 | swaybg still covers awww |
| `pkill -x swaybg` | 0 0 255 | awww |
| `swaybg -c '#ffff00'` started after awww | 255 255 0 | swaybg covers awww |
| `swaymsg 'output * bg #00ffff solid_color'` | 0 255 255 | swaybg covers awww |

So swaybg covers awww when swaybg starts after `awww-daemon`: at each Sway reload with an `output * bg` line. Output hotplug can do the same (not checked).
hyprpaper was not checked in the VM; it makes new surfaces too (see above), so it can cover awww in the same way.

Fix (commit "fix: warn when swaybg or hyprpaper can cover awww"): `install-cli.js detect` returns the programs that can cover awww.
The install goes on, and prints the steps to stop the program and remove its start line: for swaybg, the steps 2 and 3 of the swaybg steps (Sway: remove the `output * bg` line, then `swaymsg reload`; other compositors: remove the line, then `pkill -x swaybg`); for hyprpaper, remove its start line, then `pkill -x hyprpaper`.
Each run prints the same warning in the journal; the run does not fail.

## Consequences

- All supported pairs use awww with no transition and with one stable file name.
- hyprpaper users get a refusal at install, with the README as the reference.
  They can install awww. When both programs run, the detection chooses awww, but hyprpaper can cover it: the install and each run print the steps to stop hyprpaper (see "awww next to swaybg or hyprpaper" below).
- The 24-hour run of spec 7.4 (check 5) was planned with hyprpaper on Hyprland. With the pair turned off, that run must use awww on Hyprland, or the owner can drop it.
