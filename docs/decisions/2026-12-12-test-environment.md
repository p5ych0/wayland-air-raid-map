# Decision: the test environment for Hyprland, Sway and niri

Date: 2026-12-12. Plan Tasks 11 and 12. Spec sections 7.3 and 7.4.

## Context

The development machine runs KDE Plasma on Fedora 44 with an NVIDIA GPU.
The integration tests must not change the host.
Spec 7.3 gives the order of the methods to try:

1. Nested in the headless Sway of the test container, with Mesa llvmpipe.
2. A QEMU VM with Arch Linux and virtio-gpu.
3. Ask the owner.

A spike on 2026-12-11 tried each method for each compositor.
The versions were Arch Linux packages of 2026-12-11: Sway 1.12, Hyprland 0.57.2, niri 26.04, awww 0.12.1, hyprpaper 0.8.5 and Mesa 26.3.1.

## Decision

`tests/wayland/run.sh <compositor> <backend>` uses one test machine for each compositor.

| Compositor | Test machine | Display |
|---|---|---|
| Sway | Podman container, systemd as PID 1 (`Containerfile.arch`) | headless wlroots, pixman renderer |
| niri | the same container | nested: a Wayland client (winit backend) of a headless Sway, Mesa llvmpipe |
| Hyprland | QEMU/KVM VM, Arch Linux cloud image (`vm.sh`) | virtio-gpu with virgl (`-device virtio-gpu-gl-pci -display egl-headless`) |

In each machine, the test user `tester` (uid 2000) has linger.
So systemd starts its user manager at boot.
The real `install.sh`, the units, the timer and `journalctl --user` run in the machine.
The same scenario scripts run on each machine (`tests/wayland/scenarios/`).
The session script of each compositor (`session-<compositor>.sh`) gives the scenarios the same functions (`session-lib.sh`).

## Why: what failed

- **Hyprland nested.** Aquamarine 0.16 binds `xdg_wm_base` version 6, `wl_compositor` version 6 and `zwp_linux_dmabuf_v1` version 4.
  Sway 1.12 has `xdg_wm_base` version 5.
  niri 26.04 has `zwp_linux_dmabuf_v1` version 3.
  Weston 15 has `wl_compositor` version 5.
  No headless parent has all three versions.
- **Hyprland and niri on vkms.** The owner allowed `sudo modprobe vkms` on the host.
  Hyprland stopped with "no matching devices found": Aquamarine cannot pair a software EGL device with a KMS device that has no render node.
  niri skips software EGL renderers and found no allocator.
  The vkms and vgem modules stayed loaded on the host after the spike, because the host compositor opened the devices.
- **hyprpaper without virgl.** On plain virtio-gpu (llvmpipe in the guest), hyprpaper cannot allocate its FP16 buffer.
  It draws nothing, but `listactive` still reports the path.
  With virgl, hyprpaper draws the correct pixels.

## The Hyprland VM

- `vm.sh` downloads the Arch Linux cloud image `v20261201.633489` from `geo.mirror.pkgbuild.com` and checks its published SHA-256.
- cloud-init makes the user `tester` with sudo and an ssh key.
- `vm-provision.sh` installs the packages, adds `tester` to the group `seat`, enables `seatd`, and gives `tester` linger.
- The provisioned disk is an overlay of the base image. Each run boots a new overlay of the provisioned disk, and deletes it after the run.
- All VM files are in `tests/wayland/.cache/vm/`. Git ignores this folder.
- `/dev/kvm` must be writable. On this host it has mode 0666, so no group change was necessary.
- The VM has no second virtio-gpu head: QEMU with `egl-headless` connects only the first connector (`Virtual-1`).
  The layouts with two monitors add a headless output of Hyprland (`hyprctl output create headless HEADLESS-2`).
- Hyprland 0.57 reads `~/.config/hypr/hyprland.lua`. Runtime monitor changes use `hyprctl eval 'hl.monitor({...})'`.
- The test config sets `cursor = { invisible = true }`. Without a pointer, Hyprland draws its cursor in the middle of the screen, and the cursor is in the screenshots.

## hyprpaper from git in the VM (2026-12-13)

- `vm-provision.sh` also installs `base-devel`, `cmake`, `git`, `hyprwayland-scanner` and `wayland-protocols`.
- It builds the package `hyprpaper-git` at commit `c642b4101c01fa735752c3e747b5b41139c1cb17` with makepkg, as the AUR package does. The version is `0.8.5.r6.gc642b41-1`.
  The package goes to `/srv/hyprpaper-git/` with its build log. It is not installed: the provisioned disk keeps the hyprpaper 0.8.5 package.
- The package and not a binary in `/usr/local/bin`: the build prints `hyprpaper v0.8.5`, and the updater finds the fix only with `pacman -Q hyprpaper-git`.
- `WAYLAND_TEST_HYPRPAPER=git`: before the login, `session-hyprland.sh` removes the hyprpaper package and installs `hyprpaper-git`. This changes only the disk of the run, which vm.sh deletes after the run.
  `hyprpaper-build.txt` in the output folder has the commit, the package version and `hyprpaper --version`.
- The Arch packages of 2026-12-13 are new enough for `c642b41` (it needs hyprlang 0.6.0, hyprutils 0.2.4 and hyprtoolkit 0.4.1 or newer). No other library is built from git.
- A new provisioning on 2026-12-13 got: Hyprland 0.57.2, hyprpaper 0.8.5, awww 0.12.1, hyprtoolkit 0.8.0, hyprutils 0.14.5, hyprlang 0.6.8, hyprwire 0.3.1, Mesa 26.3.1, Linux 7.3.8. The base image `v20261201.633489` did not change.

## The session target

- **Hyprland 0.57 ships `hyprland-session.target`.** The target binds `graphical-session.target`.
  Hyprland starts it and imports its variables into the user manager only if the process has a seat session and `MANAGERPID` is not set (`src/Compositor.cpp`, `CCompositor::startCompositor`).
  systemd sets `MANAGERPID` for every unit, so the test unit removes it.
  Then Hyprland behaves as after a login from a text console or a display manager.
  The `install` scenario checks that `install.sh` says that no start line is necessary.
- **Hyprland without the target.** The start-line sessions set `HYPRLAND_NO_SD_TARGET=1` and `HYPRLAND_NO_SD_VARS=1`.
  The `session-end` KILL case and the `uninstall` scenario use them.
  So the test also runs the Lua start line `hl.on("hyprland.start", function() hl.exec_cmd("...") end)`.
- **niri `--session`.** `niri --session` removes `WAYLAND_DISPLAY` and starts on a TTY, except on WSL (niri `src/main.rs`).
  In the container it failed: "Error creating a session. This might mean that you're trying to run niri on a TTY that is already busy" and "Failed to open session: Function not implemented (os error 38)".
  The test drop-in `/etc/systemd/user/niri.service.d/test.conf` sets `WSL_DISTRO_NAME`.
  Then `niri.service` (the unit of the niri package) keeps `WAYLAND_DISPLAY`, uses winit, imports its variables, and binds `graphical-session.target`.
  Nothing else in niri 26.04 reads `WSL_DISTRO_NAME`.
  The test starts `niri.service` directly, as a session manager does. It does not run the `niri-session` script.
- **niri without the target.** The start-line sessions run plain `niri`, so the test also runs the KDL start line `spawn-at-startup "..."`.
- **Sway** has no session target (spec 4.2). Every Sway session runs without the target.

## Limits of the environment

- **niri has one output.** A nested niri is one window, so the layouts with two monitors (4 and 5) are skipped on niri (`# SKIP` in TAP).
- **niri cannot rotate.** winit keeps its transform `Flipped180` and ignores `niri msg output winit transform 90`.
  Layout 3 on niri makes the portrait size with a portrait parent output (1080x1920), not with a transform.
  The unit tests cover the transform rule of the niri parser.
- **niri does not report the bar zone.** `niri msg layers` has no size.
  On niri the bar zone is the rows at the top of the screenshot that do not show the picture.
  On Sway the zone comes from the workspace rectangle. On Hyprland it comes from `reserved` in `hyprctl -j monitors`.
- **The Hyprland VM needs a host with OpenGL** for virgl. A CI runner without a GPU can test Hyprland with awww and `hyprctl` state, but not hyprpaper pixels.
- **The VM packages are not pinned.** The base image has a fixed version and a checked SHA-256, but `vm-provision.sh` runs `pacman -Sy` and `pacman -Su` against the current Arch mirrors.
  So a new cache (an empty `tests/wayland/.cache/vm/`, or a change to the provisioning inputs) gets the newest packages, not the versions of 2026-12-12.
  `vm-provision.log` lists the installed versions (`pacman -Q`), and each run prints the versions of the compositor, the wallpaper program, gjs and systemd.
  Compare them with this decision when a result changes.
- **niri output size.** The size of the niri output is the size of the parent output. The parent Sway draws no border and no gaps.

## Consequences

- The Sway and niri runs need only Podman. The Hyprland runs need QEMU, KVM and a host GPU with OpenGL.
- Full runs (100 updates in the flicker scenario) on 2026-12-12: Sway and awww 365 s, niri and awww 331 s, Hyprland and awww 420 s, Hyprland and hyprpaper 398 s.
  The flicker scenario takes about 215 to 227 s of each run.
- The first Hyprland run downloads 545 MB and provisions the VM (about 5 minutes). Later runs boot in about 20 seconds.
- Hyprland shows a notification when a new headless output overlaps another output.
  `session-hyprland.sh` sets the position of `HEADLESS-2` before it makes the output, and dismisses the notifications. Otherwise the notification is in the screenshots.
- A new Arch package version can change the results. Each run prints the versions of the compositor, the wallpaper program, gjs and systemd.
