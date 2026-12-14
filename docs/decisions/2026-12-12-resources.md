# Decision: the resource and leak checks

Date: 2026-12-12. Plan Task 13. Spec section 7.4 (checks 1 to 5), and checks 1 to 4 of the GNOME spec, section 7.4.

## Context

Spec 7.4 asks for five checks:

1. 1,000 runs against the fixture server, at 1920×1080 and at the size cap. Every run is below the limits, and the trend is flat.
2. The file counts after run 10 and after run 1,000 are equal.
3. No updater process stays after the runs.
4. 24 hours of the real timer against NEPTUN. `MemoryPeak` of each run is flat, and each journal error has a known cause.
5. The PSS and the CPU time of the wallpaper program every minute for 24 hours, against a 24-hour control run that sets a picture with the wallpaper program alone.
   Pass: no growth beyond the control, and less than 1 % of one core on average.

The limits of one run (global constraints): less than 1 s of CPU time; peak memory less than 120 MB at 1920×1080 and less than 200 MB at the size cap.

For the v0.1.0 soak, hyprpaper was turned off (`2026-12-12-backend-update-method.md`).
So that soak ran awww on Sway and awww on Hyprland, and a short hyprpaper control was information only.
hyprpaper is on since #12; its 24-hour soak is in "The hyprpaper soak (2026-12-13)" below.

## The tools

All tools are in `tests/leak/`. They are copies of `gnome-air-raid-map` v0.1.1 `tests/leak/`, adapted.

| File | What it does |
|---|---|
| `fetch-geometry.sh` | Downloads the NEPTUN boundaries and threats once into `tests/leak/.cache/` (git-ignored), and writes two alert files. |
| `run-once.js` | The test entry of checks 1 to 3. One run of `runOnce` (updater/run.js) with a fake wallpaper program and `SWAYSOCK` set to a file that exists. The production code has no fake backend. |
| `run-many.sh <runs> <display>` | Starts `run-once.js` many times against the fixture server, with its own XDG folders. It records the peak RSS and the CPU time of each run, the folders after run 10 and after the last run, the processes that stay, and the 1-minute load every 100 runs. |
| `summarize.js` | Evaluates the output of `run-many.sh` (checks 1 to 3), and the soak folder (`--soak`, checks 4 and 5). |
| `soak.sh <seconds>` | The 24-hour soak: one test machine for each role, watched until the samplers end. |
| `soak-sampler.sh` | Runs in each test machine as a system service: samples, runs, control sets. |
| `soak-report.sh [<folder>]` | The collector. It works while the soak runs and after the end. |

`tests/wayland/scenarios/soak.sh` sets up one machine of the soak.
`tests/unit/test-summarize.js` and `tests/unit/test-soak.js` test the evaluation, the watcher and the sampler with made-up data and fake commands.

## Checks 1 to 3: results

Host: Dell Precision 7560 laptop on AC power, Intel Core i7-11850H (8 cores, 16 threads, `performance` governor), 62 GB, Fedora 44, kernel 7.3.7, GJS 1.88.1.
The host also ran the desktop (KDE Plasma) and the tools of other work. No test machine ran.

Commands:

```
tests/leak/fetch-geometry.sh
tests/leak/run-many.sh 1000 1920x1080@1 > tests/leak/out/leak-1080.txt
tests/leak/run-many.sh 1000 7680x4320@2 > tests/leak/out/leak-cap.txt
gjs -m tests/leak/summarize.js --peak-limit 122880 tests/leak/out/leak-1080.txt
gjs -m tests/leak/summarize.js --peak-limit 204800 tests/leak/out/leak-cap.txt
```

Set 1 is the 1920×1080 set. Sets 2 and 3 are two sets at the size cap: `7680x4320@2` is 33.2 million pixels, so the layout scales it down to the cap of 16.6 million pixels.
During set 2, the unit tests of this task also ran for some minutes. Set 3 ran with no other work of this task.

| | Set 1: 1920×1080 | Set 2: cap | Set 3: cap |
|---|---:|---:|---:|
| Time (UTC) | 02:36 to 02:40 | 02:40 to 02:51 | 02:52 to 03:02 |
| 1-minute load: 10 readings, one after each 100 runs (`# load` lines of the output file) | 1.03 to 2.00 | 1.89 to 3.02 | 1.62 to 2.84 |
| 1-minute load: 63 readings, one every 10 s (`load-cap-2.txt`) | not recorded | not recorded | 1.53 to 2.92, median 2.13 |
| Exit codes | 1,000 × 0 | 1,000 × 0 | 1,000 × 0 |
| Peak RSS max (KB) | 77,240 | 134,572 | 134,452 |
| Peak RSS mean (KB) | 74,114 | 131,020 | 131,021 |
| Peak RSS limit (KB) | 122,880 | 204,800 | 204,800 |
| Peak trend per 100 runs | -2.7 KB (-0.004 %) | -3.7 KB (-0.003 %) | +1.7 KB (+0.001 %) |
| CPU median (s) | 0.21 | 0.55 | 0.55 |
| CPU mean (s) | 0.226 | 0.610 | 0.607 |
| CPU p95 (s) | not recorded | not recorded | 0.96 |
| CPU max (s) | 0.39 | 1.08 | 1.03 |
| Runs of 1 s or more | 0 | 34 | 34 |
| Check 2: entries after run 10 and run 1,000 (all five folders) | equal | equal | equal |
| Check 2: bytes of the runtime folder, run 10 and run 1,000 | 386,859 and 386,364 | 1,309,165 and 1,309,162 | 1,309,123 and 1,309,235 |
| Check 3: updater processes after the runs | none | none | none |
| `summarize.js` | 4 of 4 PASS | 3 PASS, 1 FAIL (CPU) | 3 PASS, 1 FAIL (CPU) |

The bytes of the cache, state, data and config folders are the same after run 10 and run 1,000 in all sets.
The runtime folder has `state.json` and one picture. Its bytes change by less than 1 %: the picture shows the time of the run.
GLib also writes `runtime/dconf/user` (2 bytes) once. It does not grow.

**Checks 2 and 3 pass. The memory part of check 1 passes. The CPU part of check 1 fails at the size cap: 34 of 1,000 runs (3.4 %) use 1 s or more of CPU time, at most 1.08 s.**

### Why runs at the cap are slow

The CPU times at the cap have two groups:

- The main group: 0.5 to 0.7 s.
- About 10 % of the runs: 0.85 to 1.08 s. In set 3, these 113 runs used 0.883 s of user time on average; the other runs used 0.511 s. The system time and the peak memory are almost the same in both groups.

The slow runs come in pairs of consecutive runs, at a fixed rhythm: runs 21-22, 30-31, 55-56, 70-71, 79-80, 104-105, 119-120, 128-129, and so on.
The rhythm repeats every 49 runs. A run takes 0.62 s of wall time, so the period is about 30 s.
The host runs timers of other work at that rhythm (for example `xerox-office-monitor.timer`, every 20 to 30 s, and `printer-watchdog.timer`).
80 runs pinned to one CPU (`taskset -c 6`) also had 3 runs of 0.9 s or more (max 1.02 s).
The probable cause: a burst of other work on the host shares the core of the run (two threads on one core), or lowers its clock (the laptop CPU shares its turbo budget between all cores). The same work then takes more CPU time. This record does not prove which of the two.

This is the case of the GNOME record `2026-10-24-cpu-budget.md`: "A run that uses more CPU time because other programs load the machine does not decide goal 5, but the record shows it."
This host cannot be made quiet: it is the desktop of the owner.
In the main group, the CPU time at the cap is at most 0.7 s.

**Owner decision necessary:** accept the margin at the size cap on a loaded laptop, as the GNOME owner did on 2026-10-24, or ask for an optimization of the cap layout. The limit is not changed. The 1920×1080 runs pass with a max of 0.39 s.

The output files are in `tests/leak/out/` (git-ignored): `leak-1080.txt`, `leak-cap-1.txt` (set 2), `leak-cap.txt` (set 3), `load-cap-2.txt` (the load of set 3), `leak-cap-pinned.txt`.

## Checks 4 and 5: the soak

`tests/leak/soak.sh 86400` starts one test machine for each role, one after the other, and watches them.
Each machine runs the test session of `tests/wayland` (`run.sh <compositor> <backend> soak`) and then the sampler `tests/leak/soak-sampler.sh` as a system service.

| Role | Machine | Time | What runs |
|---|---|---|---|
| `sway-updater` | Podman container, headless Sway | 24 h | The real `install.sh`; the real timer runs the updater every 30 s against NEPTUN. Label mode `updated` (the awww default). |
| `sway-control` | Podman container, headless Sway | 24 h | No updater. `awww img` alone sets a picture as many times as `sway-updater` changed its picture. |
| `hyprland-updater` | QEMU/KVM VM, Hyprland on virtio-gpu | 24 h | As `sway-updater`. |
| `hyprland-control` | QEMU/KVM VM, Hyprland on virtio-gpu | 24 h | As `sway-control`, against `hyprland-updater`. |
| `hyprpaper-control` | QEMU/KVM VM, Hyprland with hyprpaper | 2 h | `hyprctl hyprpaper wallpaper` alone, every 30 s, a new file name each time. Information only (hyprpaper issue #383). |

Details:

- **NEPTUN.** The updater roles remove the fixture override `AIR_RAID_MAP_API_BASE` before the install. This is normal product use: one poll every 30 s from each updater role.
- **The control pictures.** Two 1920×1080 pictures of `tests/render-fixtures.js`, in turn. The arguments are those of the backend: `awww img -o OUT --resize crop --transition-type none FILE`, with one stable file name that a rename replaces, as the updater does.
- **The same number of picture changes.** After each run, the sampler records the inode of each picture file of the updater. A new inode is a new picture. `soak.sh` counts these changes every 30 s and writes the number to the file `target` of the control machine. The control sets a picture while it has fewer sets than that number. The files of a VM come to the host every 5 minutes, so the Hyprland control is up to 5 minutes behind. `summarize.js` compares the two counts (see the rules below).
  A 7-minute test run showed why a fixed period is wrong: the updater changed its picture 10 times in 13 runs (the NEPTUN data changed too), and a control with one set each minute made 7 sets.
- **Samples.** Every 60 s: PSS, anonymous PSS, shmem PSS and RSS of the wallpaper program (`/proc/<pid>/smaps_rollup`), and its CPU time (`/proc/<pid>/stat`). In an updater role, a sample waits up to 5 s while a run is active, because a run maps the same libraries.
- **Check 4 data.** Every run of the service and of the failure unit: result, status, run time, `MemoryPeak`, `MemorySwapPeak`, `CPUUsageNSec`; and the journal of the two units.
- **Load.** `soak.sh` records the load of the host every 60 s (`host-load.tsv`); each sample has the load of its machine.
- **VMs.** 3,072 MiB and 2 CPUs each.
- **The machines run at the same time.** The host has 16 threads and 62 GB, so the two containers and the three VMs run together. The roles start about 30 s apart.

The pass rules of check 5 (`summarize.js --soak`):

- The wallpaper program runs with one PID in both roles for the whole soak.
- **PSS, the plateau rule of the GNOME record `2026-10-25-shell-memory.md`:** after the warm-up (1 hour), the largest PSS that 2 consecutive samples reach in the second half minus the same value of the first half, minus the same rise of the control, is at most 1 unit (8,100 KB: one 1920×1080 RGBA picture buffer). The spec says "no growth beyond the control". A tolerance is necessary, because the PSS moves in steps of one picture buffer: the awww-daemon of the Sway control mapped 3 buffers in its first sample and 2 buffers 7 minutes later (24,814 KB, then 16,707 KB). GNOME used 2 units for `gnome-shell`; 1 unit is stricter.
- **The largest PSS of 2 consecutive samples (changed on 2026-12-12):** in each half, the value is the largest over i of min(s[i], s[i+1]). With 2 samples or fewer in a half, it is the largest single value. The rule is the same for the updater, the control, and the INFO and REVIEW lines of the other roles. An INFO line gives the largest single PSS of each half, so a spike stays visible in the report. The rule still uses largest values, not medians, because a median can hide a peak rise. Evidence: in the 24-hour soak, the awww-daemon of the Hyprland updater (PID 505) had a PSS of 689 KB to 703 KB with 0 KB of shmem in all of about 940 samples except one. That sample had 12,855 KB of PSS with 12,154 KB of shmem, and the next sample had 700 KB again. Its time (epoch 1797101953) is the start of an updater run in `runs.tsv`: the sampler read awww-daemon while it held the shm buffer of the new picture during `awww img`. With the largest single value, this one sample gave an added rise of 12,152 KB and a FAIL. The spec asks for no memory growth beyond the control; a transient of one sample during a picture transfer is not growth.
- A linear leak of more than about 700 KB/h (8,100 KB in the 11.5 hours between the two halves) fails the plateau rule. An added PSS trend in the second half above 1 unit per day (337.5 KB/h) is a REVIEW line.
- **CPU:** the wallpaper program of the updater role uses less than 1 % of one core on average. The added CPU against the control is printed.
- **Picture changes (added in fix round 1):** the updater changes its picture at least 10 times per hour of the soak (mode A gives about 60); at most 1 % of the control sets fail; the good control sets are 90 % to 110 % of the picture changes of the updater. While the soak runs, the last rule gives REVIEW lines, not verdicts, because the Hyprland control can be 5 minutes behind.
- **Check 4 (added in fix round 1):** a run with no `CPUUsageNSec` fails ("CPU data missing"), as a run with no `MemoryPeak` does; a missing or empty `journal.txt` fails ("journal missing").
- **The MemoryPeak trend of check 4 (changed on 2026-12-12):** the trend is the common slope of one least-squares fit with one intercept for each kind of run. A run is "drew" when its pictures (name:inode) differ from the run before, with the test of the picture-change rule; the first run is "drew". The other runs are "did not draw". Pass: the absolute value of the common slope is less than 1 % of the mean peak of all runs per 100 runs. While the soak runs, the rule waits for 100 runs. If a kind has fewer than 2 runs, the trend is the single line of all runs (the old rule). An INFO line gives the run count and the slope of each kind, and the common slope. Also, each kind with at least 100 runs gets its own verdict: the absolute value of its own slope is less than 1 % of its own mean peak per 100 runs. A kind with fewer runs is information only (the INFO line). The run-many rule of check 1 does not change: every fixture run draws.
- **The hyprpaper information role:** its data problems (gaps, too few samples) are WARNING lines, not failures.
- **The medians (added in fix round 2):** the plateau rule uses the largest PSS of each half (of 2 consecutive samples), so one peak can hide a rise. An INFO line gives the median PSS of each half after the warm-up for the updater and the control. The final judgment compares these median rows too: a median rise of the updater above the rise of the control needs a cause, also when the rule passes.
- **Exit status of `soak-report.sh`:** 0 the soak is over with no FAIL; 1 a FAIL line; 2 the soak runs (PENDING) with no FAIL; 3 `soak.sh` stopped with no `done` and no `aborted` file (the data is judged as final; 3 wins over 1), or the niri run did not run; 4 a usage or data error.
- **Mode A gate:** if awww fails check 5, the awww backend changes to `labelMode: 'unchanged'` (mode B), with a unit test, and this record gets the reason.

The commands:

```
# Start (detached; it survives the end of the terminal session; no host suspend):
systemd-run --user --unit=wayland-air-raid-map-soak --collect \
    systemd-inhibit --what=sleep:idle --who=wayland-air-raid-map-soak \
    --why='wayland-air-raid-map soak' "$PWD/tests/leak/soak.sh" 86400
# State:
systemctl --user status wayland-air-raid-map-soak
tail -n 5 tests/leak/out/soak-latest/soak.log
# Results, at any time (PENDING lines while the soak runs):
tests/leak/soak-report.sh
```

**Start:** 2026-12-12 03:22:33 UTC. All five roles started by 03:24:00 UTC.
**End:** the samplers of the 24-hour roles end at about 2026-12-13 03:23:34 UTC; `soak.sh` then stops the machines and writes the file `done` (expected before 03:30 UTC). The hyprpaper control ends at about 2026-12-12 05:24 UTC.
**Host at the start:** Dell Precision 7560, Intel i7-11850H (8 cores, 16 threads), 62 GB, Fedora 44; 28 GB available, swap full (7 of 7 GB). The host stays in normal desktop use.
The load values of the soak, with their source:

- `info.txt`, one reading when `soak.sh` started: 1-minute load 1.07, 5-minute load 1.99, 15-minute load 2.58.
- `host-load.tsv`, one reading every 60 s: in the first 18 minutes (the five machines start in the first 2 minutes), 1-minute load 1.07 to 4.28, median 2.62.
- `samples.tsv` of each role, one reading every 60 s: the load of the machine of the role, not of the host.

The harness was tested before the start: unit tests (`tests/unit/test-soak.js`, `tests/unit/test-summarize.js`), and two short live runs of all roles (7 and 5 minutes). The second live run used the control mode that follows the updater: 6 picture changes and 6 sets on Sway; 6 changes and 5 sets on Hyprland (the copy delay of the VM).

### Samples during a control set

In the first 20 minutes of the soak, 3 samples of `hyprland-control` had 12,154 KB of shmem PSS more than the other samples (at 0, 301 and 603 s). The Hyprland control gets its target every 5 minutes (the copy of the VM files), and then sets some pictures, one each 5 s. A sample in that time sees the buffer of the new picture. A falling control then gave a false FAIL of the PSS rule (added rise 12,153 KB with a flat updater).
Two fixes:

- `summarize.js`: the rise of the control counts as 0 if it is negative. The control can only excuse a rise of the updater. This applies to the running soak.
- `soak-sampler.sh`: a control sets no picture in the 10 s before a sample (`SOAK_SETTLE`). The running soak uses a copy of the old sampler, so this applies only to the next soak. In the running soak, the control samples can have these peaks; they are in both halves, so they do not hide a rise of the updater.

### The CPU margin of check 4

The margin of the check 4 CPU rule is small. In the first 13 runs of the 7-minute live test (Sway), the runs used 0.85 % of one core (the limit is 1 %): about 0.3 s of CPU time each 30 s. The first runs download the boundaries, so the 24-hour value can be lower. The host is loaded (see above), and the cap runs of check 1 show that load makes the same work use more CPU time. A FAIL of this rule must be compared with the host load at the same time.

### The MemoryPeak trend of check 4: two kinds of run

The first rule fitted one line through all runs. On the real data it gave a trend with no leak: +1.79 % of the mean per 100 runs on `sway-updater` (606 runs), +0.99 % on `hyprland-updater` (584 runs) and -4.50 % on `niri-updater` (118 runs). The investigation of 2026-12-12 (read-only, at about 5 h of the soak) found the cause. The peak has two levels. A run that draws a picture peaks at about 56 to 60 MB. A run whose render key did not change does not draw and peaks at about 28 to 31 MB. In the 23 low niri runs the picture inode is the same as in the run before; in the 95 high runs it is new. The share of runs that do not draw follows the data: on Sway it fell from about 0.29 to 0.35 at night (03 to 04 UTC) to about 0.14 to 0.20 in the morning, and the mean of all runs followed the share. In each kind the peak is flat: the mean of each kind stays within ±0.3 MB for 5 h, and the slope of each kind with 100 runs or more is 0.25 % per 100 runs or less. The program files in the runtime and cache folders do not grow. With one intercept for each kind, the trend is +0.01 % (Sway), +0.06 % (Hyprland) and -0.39 % (niri). A leak of L MB per 100 runs in every run still gives a common slope of L. A leak in one kind only counts with the weight of that kind (about 77 % for "drew" and 23 % for "did not draw" in the unit test mix), so each kind with at least 100 runs also gets its own verdict against its own mean peak. A leak of 0.4 MB per 100 runs in the not-drawing runs only (about 1.4 % of their mean) passes the common rule (common slope about 0.09 MB) but fails the verdict of that kind. At about 5.5 h of the soak, the kinds with 100 runs or more pass: Sway drew 511 runs 0.00 MB, did not draw 142 runs +0.04 MB per 100 runs; Hyprland drew 503 runs +0.04 MB, did not draw 130 runs -0.02 MB per 100 runs. The niri kinds (95 and 23 runs) are information only.

### After a SIGKILL of soak.sh

A SIGKILL (or a host reboot) stops `soak.sh` with no clean-up: the machines continue, and there is no `done` and no `aborted` file. `soak-report.sh` then exits 3 ("the soak stopped without an end record"). Clean up by hand:

1. Stop the containers: `podman ps --filter name=wayland-air-raid-map- --format '{{.Names}}' | xargs -r podman rm -f -t 5`.
2. Stop the VMs: for each `<role>.machine` line `vm <port> <pid file> <disk>`, `kill "$(cat <pid file>)"`, then delete `<disk>` (`tests/wayland/.cache/vm/run-*.qcow2`).
3. Delete `tests/leak/out/soak.lock`, and any `/tmp/wayland-air-raid-map-soak.*` copy of the script.

### The 1-hour niri run

Spec 7.4: "The other pairs get a 1-hour run." The niri/awww pair gets a 1-hour run with the real API and the real timer: the role `niri-updater` (an updater-only role, with no control), in its own output folder:

```
SOAK_OUT_DIR=tests/leak/out/niri tests/leak/soak.sh 3600 niri-updater
```

It starts after the hyprpaper information role ends, so the number of machines does not rise. A transient user timer starts it: `wayland-air-raid-map-soak-niri.timer`, at 2026-12-12 05:35 UTC; the run ends at about 06:37 UTC. A 3-minute live test of the role passed every rule except the MemoryPeak trend, which is not meaningful for 6 runs. It has the check 4 rules, and the PSS and CPU of awww-daemon with no control (INFO lines; REVIEW for 1 % of one core or more, or a PSS rise above 1 unit). `soak-report.sh` with no argument reports it after the 24-hour soak.

The timer was made again at 03:55 UTC with `--collect` (CollectMode=inactive-or-failed) and the same start time; the command is in the header of `tests/leak/soak.sh`. If the niri folder does not exist after the timer elapsed, `soak-report.sh` prints "the niri 1-hour run did not run" and exits 3.

### Results

The 24-hour soak ran from 2026-12-12 03:22 UTC to 2026-12-13 03:23 UTC (folder `soak-20261212-032233-3608436`). `tests/leak/soak-report.sh` exits 0: every verdict is PASS, with no FAIL and no REVIEW line. The 1-hour niri run (2026-12-12 05:35 to 06:35 UTC) also exits 0.

| Role | Runs (success) | Failure banners | Updater CPU (all runs) | MemoryPeak mean, max | MemoryPeak trend per 100 runs | awww-daemon PSS rise beyond the control | awww-daemon CPU |
| --- | --- | --- | --- | --- | --- | --- | --- |
| awww on Sway, 24 h | 2,835 (2,835) | 0 | 827.6 s, 0.958 % of one core | 53.7 MB, 62.4 MB | +0.01 MB | -2 KB | 0.010 % of one core |
| awww on Hyprland, 24 h | 2,789 (2,789) | 0 | 780.0 s, 0.903 % of one core | 52.8 MB, 57.1 MB | +0.00 MB | -1 KB | 0.012 % of one core |
| awww on niri, 1 h | 118 (118) | 0 | 30.5 s, 0.846 % of one core | 51.1 MB, 58.1 MB | -0.20 MB | 0 KB (no control) | 0.008 % of one core |

- **Picture changes:** the updater changed the picture 2,523 times on Sway and 2,502 times on Hyprland. The control sets matched them (2,523 and 2,498), and no control set failed.
- **awww-daemon:** one PID for each role for the whole soak. The median PSS did not rise (Sway 16,752 to 16,633 KB, Hyprland 700 to 700 KB). On Hyprland, one sample in each of the updater role and the control role showed a one-sample shm spike of about 12.9 MB during a picture transfer; see the two-sample rule above.
- **Check 4 CPU:** the updater uses 0.96 % of one core on Sway, under the 1 % limit with a small margin. This is the cost of mode A (a new picture each minute, for the `оновлено HH:MM` label). See "The CPU margin of check 4".
- **hyprpaper control (information only, 2 h):** PSS rise 0 KB, CPU 0.174 % of one core.

awww passes check 5, so the awww backend stays in mode A.

## The hyprpaper soak (2026-12-13)

The pair Hyprland and hyprpaper is on since 2026-12-13 (`2026-12-12-backend-update-method.md`, "hyprpaper with the in-place fix").
The spec `docs/superpowers/specs/2026-12-13-hyprpaper-support-design.md` asks for a 24-hour soak of hyprpaper from git on Hyprland, with checks 4 and 5.

### Setup

The soak ran from 2026-12-13 18:29 UTC to 2026-12-14 18:32 UTC (folder `tests/leak/out/hyprpaper/updated/soak-20261213-182948-2519300`; the soak tools of #12, merged as `2976570`).
Both roles ran 24 h in QEMU/KVM VMs with Hyprland and hyprpaper from git: `hyprpaper-git 0.8.5.r6.gc642b41-1` (`WAYLAND_TEST_HYPRPAPER=git`).

| Role | What runs |
|---|---|
| `hyprpaper-updater` | The real `install.sh`; the real timer runs the updater every 30 s against NEPTUN. Label mode `updated` (`SOAK_LABEL_MODE=updated`), so the updater draws a new map at almost every run. |
| `hyprpaper-control` | No updater. `hyprctl hyprpaper wallpaper` alone sets a picture as many times as `hyprpaper-updater` changed its picture. |

The command:

```
WAYLAND_TEST_HYPRPAPER=git SOAK_LABEL_MODE=updated \
    SOAK_OUT_DIR="$PWD/tests/leak/out/hyprpaper/updated" \
    tests/leak/soak.sh 86400 hyprpaper-updater hyprpaper-control
```

**Why label mode `updated`.** Check 5 needs at least 10 picture changes each hour.
The default label mode of hyprpaper is `unchanged`: the picture changes only when the data changes.
On a quiet day, this can give fewer than 10 changes in an hour.
More changes also put more load on hyprpaper, so a leak shows sooner.
The first start, in label mode `unchanged`, was stopped after 20 minutes for this reason (folder `tests/leak/out/hyprpaper/soak-20261213-180818-2380678`, 18:08 to 18:25 UTC; information only).

**The CPU rule is information only in this soak.** This ruling was made before the soak started.
The rule of check 4 is: the updater runs use less than 1 % of one core.
In this soak the updater draws at almost every run, but in the default hyprpaper mode it draws only when the data changes.
The host also carried the other work of the owner.

### Results

`tests/leak/soak-report.sh` exits 1. The only FAIL line is the CPU rule of check 4, which is information only (see above). Every other verdict is PASS. One REVIEW line is about 5 journal warnings (see below).

| Role | Runs (success) | Failure banners | Updater CPU (all runs) | MemoryPeak mean, max | MemoryPeak trend per 100 runs | hyprpaper PSS rise beyond the control | hyprpaper CPU |
| --- | --- | --- | --- | --- | --- | --- | --- |
| hyprpaper on Hyprland, 24 h, label mode `updated` | 2,793 (2,793) | 0 | 903.7 s in 86,403 s, 1.046 % of one core (FAIL, information only) | 38.4 MB, 42.0 MB | +0.01 MB | 0 KB (limit 8,100 KB) | 0.135 % of one core (control 0.120 %) |

- **MemoryPeak trend:** both kinds of run pass. Drew: 2,447 runs, +0.01 MB per 100 runs. Did not draw: 346 runs, +0.00 MB per 100 runs.
- **Picture changes:** the updater changed the picture 2,447 times. The control made 2,442 sets, and no set failed.
- **hyprpaper:** one PID in each role for the whole soak.
- **hyprpaper PSS:** after the warm-up, the largest PSS of 2 consecutive samples is 58,539 KB in both halves of the updater role, and 58,295 KB in both halves of the control. In the updater role, the PSS fell in one step from 58,535 KB to 44,182 KB at 14h34m and stayed there to the end. So the median PSS of the second half is lower: 58,535 KB, then 44,179 KB. The median of the control stayed at 58,292 KB. There is no growth.
- **Updater CPU and host load:** the 1 % limit is 0.30 s for each 30-s run. The mean is 0.324 s.

| Hours | Runs | Mean CPU for each run | Mean host load (1 minute) |
| --- | ---: | ---: | ---: |
| 0 to 3 | 350 | 0.382 s | 9.72 |
| 3 to 6 | 348 | 0.284 s | 5.86 |
| 6 to 9 | 349 | 0.292 s | 5.36 |
| 9 to 12 | 349 | 0.302 s | 8.56 |
| 12 to 15 | 350 | 0.322 s | 6.92 |
| 15 to 18 | 349 | 0.353 s | 10.37 |
| 18 to 21 | 349 | 0.320 s | 6.14 |
| 21 to 24 | 349 | 0.334 s | 8.04 |

  The host load (`host-load.tsv`, 1,443 readings): median 2.64, max 33.41 (2026-12-14 13:06 UTC). 399 readings are above 10.
  The CPU time for each run is lowest in the hours with the lowest host load.
  For comparison, awww on Hyprland in mode A (label mode `updated`) passed with 0.903 % in the soak of v0.1.0 (see "Results" above).
  This record does not separate the cost of the host load from the cost of the backend.
  The default label mode of hyprpaper (`unchanged`) draws only when the data changes, so it uses less CPU time.

### The REVIEW line: 5 journal warnings

0 runs failed. The journal of the updater has 5 warnings, in 4 runs:

| Time (UTC) | Warning |
| --- | --- |
| 2026-12-13 23:36:13 | `threats: Network timeout` (the run took 15 s) |
| 2026-12-14 02:44:21 | `alerts: Network error: Could not connect to neptun.in.ua: Network is unreachable` |
| 2026-12-14 08:25:33 | `alerts: ... Network is unreachable` and `threats: ... Network is unreachable` |
| 2026-12-14 13:59:27 | `alerts: ... Network is unreachable` |

Cause: short outages of the network of the host.
The VM uses QEMU user networking, so "Network is unreachable" is the error of the host connection.
At these times the journal of the VM shows no other event: no network change, no restart of a service.
The host changes its routes many times each minute (the log of its network service records 5 to 10 route changes in each 30 s at these times).
Each outage was short: the next run, 31 s later, got the data again.
All 4 runs succeeded: the updater kept the last data, and showed no failure banner.

The control was not affected. It does not connect to NEPTUN.
All its sets succeeded (0 of 2,442 failed), and its samples have no gap above 65 s.
