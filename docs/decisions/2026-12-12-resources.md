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

hyprpaper is turned off (`2026-12-12-backend-update-method.md`).
So the soak runs awww on Sway and awww on Hyprland. A short hyprpaper control is information only.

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
| 1-minute load (every 100 runs) | 1.03 to 2.00 | 1.89 to 3.02 | 1.62 to 2.84 (median 2.13 every 10 s) |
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

PENDING. The 24-hour soak starts after the commit of the tools.
