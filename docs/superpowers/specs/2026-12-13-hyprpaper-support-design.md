# Design: hyprpaper support on Hyprland

Date: 2026-12-13. Status: approved by the owner on 2026-12-13.
Extends `2026-12-11-wayland-air-raid-map-design.md` and changes `docs/decisions/2026-12-12-backend-update-method.md`.

## Intent

An Arch Linux user runs Hyprland with hyprpaper today and does not want to switch to awww.
The map must work with the wallpaper program that this user already has.

## What changed upstream

hyprpaper 0.8.5 makes a new layer surface at each picture change.
Between the two surfaces, Hyprland shows a fade, or a background-colored frame when animations are off.
So the flicker test failed 0 of 100, and the pair `hyprland/hyprpaper` is in `BACKEND_DISABLED`.

hyprpaper commit `c642b41` ("ui: update wallpapers directly via the element", 2026-12-07, 6 commits after the tag v0.8.5) changes the picture in place.
It keeps drawing the old picture until the new one is ready.
No release has it yet: the latest release is 0.8.5.
A build from git still prints `hyprpaper v0.8.5` for `hyprpaper --version`.

## Goals

- **A hyprpaper with the fix** is a supported backend on Hyprland, with the same pass criteria as awww: the flicker test passes 100 of 100.
- **hyprpaper 0.8.5** works when the user asks for it at install. The user accepts a short fade at each picture change.
- **Without the request**, the install refuses 0.8.5, as today, with a message that names the three ways out.

## Non-goals

- hyprpaper on Sway or niri (hyprpaper runs only on Hyprland).
- Any change to the awww backends.
- Any change to the Hyprland animation settings of the user.

## Anti-goals

- A flicker without the user's request.
- Old map data shown as current.
- A hyprpaper that covers awww without a warning. The existing warning stays.

## Approaches

1. **Support only a hyprpaper with the fix, and recognize Arch's `hyprpaper-git`.** Refuse 0.8.5.
   - Cost: the user must install an AUR package today, or wait.
2. **Option 1, plus an opt-in for 0.8.5 that accepts the fade.** The owner chose this one: "the issue is minor".
3. **Wait for the hyprpaper release.**
   - Cost: no help for the user until a release of unknown date.

## The design (option 2)

**The hyprpaper check.** A hyprpaper "has the fix" when either of these is true:
- `hyprpaper --version` reports a version above 0.8.5;
- `pacman -Q hyprpaper-git` succeeds with a version `X.Y.Z.rN.gHASH`, and either X.Y.Z is above 0.8.5, or X.Y.Z is 0.8.5 and N is 6 or more.

When neither command answers, the hyprpaper is treated as 0.8.5, without the fix.

**The three states of the pair `hyprland/hyprpaper`:**

| hyprpaper | Install without the flag | Install with `--allow-hyprpaper-fade` |
|---|---|---|
| has the fix | supported | supported (the flag changes nothing) |
| 0.8.5 or older | refused, with the message below | supported with a fade |

The refusal message for 0.8.5 says that hyprpaper 0.8.5 shows a short fade at each map change, and names the three ways out:
1. install `hyprpaper-git` from the AUR, or wait for the next hyprpaper release;
2. run `./install.sh --allow-hyprpaper-fade`;
3. use awww.

**The choice persists.** The install records the choice. The runs and `failed.sh` follow it, and the uninstall removes it.
Each run checks hyprpaper again only when the hyprpaper binary changes, for example after a package update. So an update to a fixed hyprpaper ends the fade mode without a new install.

**Label mode** (my call):
- A hyprpaper with the fix uses mode A (`updated`), like awww.
- 0.8.5 with the fade uses mode B (`unchanged`): the picture changes only when the data changes, so there are fewer fades.
- Spec 5.6 already gives mode B to a pair that fails a gate.

**Detection is unchanged otherwise:**
- When awww-daemon runs too, awww is chosen. The warning that hyprpaper can cover awww stays.
- `BACKEND_DISABLED` no longer holds `hyprland/hyprpaper`. Its job moves to the check above.

**The README** states which hyprpaper versions work, the flag, and the fade on 0.8.5.

## Tests (the gate)

- **Unit tests:**
  - the version and pacman parsing, including `0.8.5.r5` (no fix), `0.8.5.r6` (fix), `0.8.6` (fix), and garbage or a missing command (no fix);
  - the three states;
  - the recorded choice, and the new check after the binary changes;
  - the label mode of each state.
- **Integration, in the Hyprland VM:**
  - **hyprpaper built from git** at `c642b41` or later: the full scenario list. The flicker test must pass 100 of 100. **This is the gate: if it fails, the fixed state is not supported, and I come back to the owner.**
  - **hyprpaper 0.8.5 with `--allow-hyprpaper-fade`:** the full scenario list. The flicker test runs for information only. It records the fade and asserts no black (0,0,0) frame.
  - **0.8.5 without the flag:** the install refuses with the message above.
- **Resources:** a 24-hour soak of hyprpaper from git on Hyprland, with a hyprpaper-only control, checks 4 and 5 (spec 7.4).
  - hyprpaper has a known memory risk (issue #383), and the in-place update is new code.
  - The PR can merge before the soak ends. The release tag waits for the soak to pass.

## Release

Version 0.2.0: a new supported backend.

## Left to the builder

- The name and the location of the file that records the choice.
- How a run notices that the hyprpaper binary changed.
- The exact wording of the messages, in the style of the existing ones.

## Change after the gate (owner, 2026-12-13)

The flicker test with hyprpaper from git at `c642b41` passed 85 of 100 updates in the Hyprland VM.
In the 15 other updates, one sample was (0,0,0) between the two pictures, 159 to 378 ms after the write: the black background of hyprpaper for one frame.
There was no fade and no Hyprland background frame.

The owner chose to support the fixed hyprpaper with fewer changes:

- **A hyprpaper with the fix** needs no flag, but uses label mode `unchanged`. The picture changes only when the data changes, so the rare black frame comes rarely.
- **hyprpaper 0.8.5** still needs `--allow-hyprpaper-fade`, in label mode `unchanged`.
- **The flicker gate for the fixed hyprpaper** is: each update shows the new picture within 2 seconds; no sample shows the Hyprland background or a blend of the two pictures; a wrong sample can only be (0,0,0), and at most one in each update. The test reports the count.
- **The check runs once for each hyprpaper process.** A running process does not change its binary. So a hyprpaper update ends the fade only after hyprpaper restarts, for example at the next login.
- **A replaced, running binary counts as no fix.** After an update with no restart, the old hyprpaper still runs. Its `/proc/<pid>/exe` link then ends in " (deleted)". The check gives "no fix", with the detail `hyprpaper (updated, not restarted)`. The refusal tells the user to restart hyprpaper and run `./install.sh` again.
- **Upstream:** a draft bug report for hyprpaper goes to the owner, who files it.
- The README states the rare black frame.
