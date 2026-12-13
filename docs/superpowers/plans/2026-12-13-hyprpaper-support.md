# hyprpaper Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn on the pair `hyprland/hyprpaper`. A hyprpaper with the in-place fix is supported. hyprpaper 0.8.5 works only with `--allow-hyprpaper-fade`.

**Architecture:**
- `detectBackend` keeps choosing the program. A new async step, `resolveHyprpaper`, decides whether the chosen hyprpaper can run, and in which label mode.
- The check result is cached for each hyprpaper process, so a run checks the version only once for each new hyprpaper process.
- The install records the opt-in as a marker file in APPDIR.

**Tech Stack:** GJS (ES modules, GLib), bash (install.sh, failed.sh), the existing test harness (`tests/run.sh`, `tests/lib/assert.js`, `tests/unit/test-install.sh`), and the Hyprland QEMU VM (`tests/wayland/run.sh`).

**Spec:** `docs/superpowers/specs/2026-12-13-hyprpaper-support-design.md`

## Global Constraints

- **The fix line:** a hyprpaper "has the fix" when `hyprpaper --version` gives a version above 0.8.5, or `pacman -Q hyprpaper-git` gives `X.Y.Z.rN.gHASH` where X.Y.Z is above 0.8.5, or X.Y.Z is 0.8.5 and N >= 6.
- **No answer means 0.8.5:** when neither command answers or parses, the hyprpaper has no fix.
- **The flag:** `--allow-hyprpaper-fade`. With the flag, 0.8.5 is accepted. Without it, 0.8.5 is refused.
- **Label mode:** fixed hyprpaper uses `updated`; 0.8.5 in fade mode uses `unchanged`. `AIR_RAID_MAP_LABEL_MODE` still overrides both (updater/main.js:100).
- **Superseded:** the code differs from this plan at these points. The task texts below stay as they were written.
  - **Label mode:** the spec section "Change after the gate" replaces the label-mode constraint above. Every hyprpaper uses `unchanged`, also a fixed hyprpaper.
  - **Flicker gate:** the same spec section replaces the flicker gate for the fixed hyprpaper.
  - **Cache folder:** `hyprpaper-check.json` goes in `runtimeDir` of `appPaths()`, next to `state.json`. It does not go in `stateDir`.
  - **Fade line:** the install line ends "A hyprpaper after 0.8.5 ends the fade with no new install, after hyprpaper starts again (for example at the next login)."
  - **Git build:** the VM test builds hyprpaper from git as the pacman package `hyprpaper-git`, as the AUR package does. It does not install it to `/usr/local/bin`.
  - **Per-process check:** the check runs once for each hyprpaper process. The run prints the fade line in the journal once for each process, not in each run. `processIdentity` gives `{identity, pid}`. When the `/proc/<pid>/exe` link of the running hyprpaper ends in " (deleted)", the binary was replaced after hyprpaper started. The verdict is then "no fix", with the detail `hyprpaper (updated, not restarted)`.
- **Do not change:** the awww backends, the cover warnings (`coverWarnings`), and the user's Hyprland animation settings.
- **hyprpaper runs only on Hyprland.**
- **Version:** `updater/version.js` VERSION becomes `'0.2.0'`.
- **Writing:** messages, comments and docs follow the existing STE style. The commit trailer is `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **hyprpaper updated but not restarted.** The running process is the old binary. The cache key is the process (pid + start time), so the old verdict stays until hyprpaper restarts. Owner: Task 1 test `the verdict is cached per process`.
2. **`pacman` is missing** (a non-Arch system) or `hyprpaper --version` hangs. The check must return "no fix" within its timeout and never fail the run by itself. Owner: Task 1 tests `missing pacman`, `command timeout`.
3. **The user installed with the flag, then moved to a fixed hyprpaper.** The next run uses mode `updated` with no new install. Owner: Task 2 test `fade marker with a fixed hyprpaper`.
4. **Uninstall, save, restore and clear-own on a 0.8.5 install without the flag** (for example, the user downgraded). These must never refuse: they do not call `resolveHyprpaper`. Owner: Task 2 test `restore works on hyprpaper 0.8.5 without the marker`.
5. **A cache file that is corrupt or unreadable.** It is treated as no cache, and the check runs again. Owner: Task 1 test `corrupt cache`.

---

### Task 1: The hyprpaper fix check

**Files:**
- Create: `backends/hyprpaper-check.js`
- Modify: `updater/processes.js` (add `processIdentity`)
- Test: `tests/unit/test-hyprpaper-check.js`, `tests/unit/test-processes.js`

**Interfaces:**
- Produces:
  - `parseHyprpaperVersion(text: string) -> number[3] | null`: parses `hyprpaper v0.8.5`.
  - `parsePacmanGit(text: string) -> {version: number[3], revision: number} | null`: parses `hyprpaper-git 0.8.5.r6.gc642b41-1`. A version with no `.rN` part gives revision 0.
  - `hasInPlaceFix({versionText: string|null, pacmanText: string|null}) -> boolean`
  - `async checkHyprpaper(runner, {identity: string|null, cacheFile: string, readFile, writeFile}) -> {fixed: boolean, detail: string}`. It runs `['hyprpaper', '--version']` and `['pacman', '-Q', 'hyprpaper-git']` through `runner.run(argv, {timeoutMs: 2000})`. A command that fails, throws or times out gives null text. The cache file holds JSON `{identity, fixed, detail}`. When `identity` is not null and equals the cached identity, the commands do not run. `detail` is a short text for the messages, for example `hyprpaper 0.8.5` or `hyprpaper-git 0.8.5.r6`.
  - `processIdentity(name: string, procDir = '/proc', uid = ownUid()) -> string | null`: gives `<pid>:<starttime>` (field 22 of `/proc/<pid>/stat`) for the first process of `uid` with that comm, or null.

- [ ] **Step 1: Write the failing tests** in `tests/unit/test-hyprpaper-check.js`, in the style of `test-backends.js`, with a fake runner (`tests/lib/fake-runner.js`):
  - `parseHyprpaperVersion`: `'hyprpaper v0.8.5\n'` gives `[0,8,5]`; `'garbage'` gives null.
  - `parsePacmanGit`: `'hyprpaper-git 0.8.5.r6.gc642b41-1'` gives `{version:[0,8,5], revision:6}`; `'hyprpaper-git 0.9.0-1'` gives `{version:[0,9,0], revision:0}`; `'error: package not found'` gives null.
  - `hasInPlaceFix` table: version 0.8.5 with no pacman → false; 0.8.6 → true; 0.9.0 → true; 0.8.4 → false; pacman `0.8.5.r5` → false; `0.8.5.r6` → true; `0.8.4.r30` → false; `0.8.6.r0` → true; both null → false.
  - `missing pacman`: the runner throws ENOENT for pacman and gives `hyprpaper v0.8.5` → `{fixed:false}`, and the call does not throw.
  - `command timeout`: the runner throws a timeout error for both → `{fixed:false}`.
  - `the verdict is cached per process`: the first call with identity `'42:100'` runs both commands and writes the cache. A second call with `'42:100'` runs none. A call with `'43:200'` runs both again.
  - `corrupt cache`: a cache text `'{'` → both commands run, and the cache is rewritten.
  - `null identity`: the commands always run, and nothing is written.
- [ ] **Step 2: Add a test** to `tests/unit/test-processes.js` for `processIdentity`, using a fake procDir that holds `stat` with a comm in parentheses that contains a space and a `)`, for example `42 (hyprpaper) S 1 ...`. The test checks that field 22 is counted after the last `)`.
- [ ] **Step 3: Run `tests/run.sh`.** Expected: the new tests FAIL (the module is missing).
- [ ] **Step 4: Implement** both files. Field 22 is the 20th field after the text that follows the last `)` in `stat`.
- [ ] **Step 5: Run `tests/run.sh`.** Expected: all pass.
- [ ] **Step 6: Commit** `feat: check whether hyprpaper changes the picture in place`.

### Task 2: Turn the pair on, and resolve the hyprpaper mode

**Files:**
- Modify: `backends/index.js` (BACKEND_DISABLED becomes `new Set()`; the DISABLED_REASON entry for hyprpaper goes; add `resolveHyprpaper`)
- Modify: `updater/main.js` (call `resolveHyprpaper` after `detectBackend`)
- Modify: `updater/install-cli.js` (`detect` takes `--allow-hyprpaper-fade`)
- Modify: `updater/version.js` (`'0.2.0'`)
- Test: `tests/unit/test-backends.js`, `tests/unit/test-run.js` or the existing test of install-cli

**Interfaces:**
- Consumes: Task 1 `checkHyprpaper`, `processIdentity`.
- Produces:
  - `async resolveHyprpaper(backend, {runner, allowFade: boolean, check = checkHyprpaper, checkOptions}) -> backend`:
    - It returns a backend other than hyprpaper unchanged.
    - When the hyprpaper is fixed, it returns `backend` (labelMode `updated`).
    - When it is not fixed and `allowFade` is true, it returns `{...backend, labelMode: 'unchanged', fade: true}`.
    - Otherwise it throws an Error with the REFUSAL text below.
  - The marker file `APPDIR/allow-hyprpaper-fade`: `main.js` sets `allowFade` when it exists. APPDIR is the parent folder of `updater/` (main.js runs as `APPDIR/updater/main.js`).
  - The cache file `hyprpaper-check.json` goes in the updater's cache folder (the folder that `appPaths()` already gives for the state).
  - `install-cli.js detect [--allow-hyprpaper-fade]`: the JSON adds `"fade": true|false`. The refusal goes out as the usual failure (stderr, exit 1).
- REFUSAL (exact text, where `<detail>` comes from `checkHyprpaper`):
  `<detail> shows a short fade at each change of the map. Choose one: install hyprpaper-git from the AUR, or wait for a hyprpaper release after 0.8.5; run ./install.sh --allow-hyprpaper-fade to accept the fade; or use awww (start awww-daemon). See the README.`

- [ ] **Step 1: Update the failing tests** in `tests/unit/test-backends.js`:
  - `BACKEND_DISABLED` is empty.
  - `detectBackend('hyprland', names('hyprpaper'))` returns the hyprpaper backend.
  - hyprpaper on Sway gives `hyprpaper is supported only on Hyprland. Use awww on Sway.`
  - The "no daemon" message on Hyprland names `awww-daemon (Hyprland, Sway, niri) or hyprpaper (Hyprland)`.
  - Remove the HYPRPAPER_OFF cases; keep the case with an explicit disabled set, so the BACKEND_DISABLED mechanism stays tested.
  - `resolveHyprpaper` table with a fake `check`: fixed with allowFade false → labelMode `updated`; not fixed with allowFade true → labelMode `unchanged`, `fade: true`; not fixed with allowFade false → throws REFUSAL with the detail `hyprpaper 0.8.5`; an awww backend is returned as is, and `check` is not called.
  - `fade marker with a fixed hyprpaper`: allowFade true and fixed → labelMode `updated`, with no `fade`.
- [ ] **Step 2: Add install-cli tests:** `detect` on Hyprland with hyprpaper 0.8.5 (fake runner) and no flag → exit 1 with REFUSAL; with `--allow-hyprpaper-fade` → exit 0 and `"fade":true`; with hyprpaper-git `0.8.5.r6` → exit 0 and `"fade":false`. Add `restore works on hyprpaper 0.8.5 without the marker`: `restore` and `clear-own` succeed on hyprpaper 0.8.5 and run no version command.
- [ ] **Step 3: Run `tests/run.sh`.** Expected: the new and changed cases FAIL.
- [ ] **Step 4: Implement** the changes. In `main.js`, the `labelMode` default comes from the resolved backend. In fade mode, each run writes one info line to the journal: `hyprpaper <detail>: fade mode (--allow-hyprpaper-fade); the map changes only when the data changes`. Update the comments in `backends/index.js` and in `tests/wayland/run.sh` that say the pair is turned off.
- [ ] **Step 5: Run `tests/run.sh`.** Expected: all pass. Also run `tests/check-labels.sh`.
- [ ] **Step 6: Commit** `feat: turn on hyprpaper on Hyprland, with a fade mode for hyprpaper 0.8.5`.

### Task 3: The install flag

**Files:**
- Modify: `install.sh` (usage, argument loop near line 1103, the `detect` call near line 815, and the APPDIR build near line 672)
- Test: `tests/unit/test-install.sh`

**Interfaces:**
- Consumes: Task 2 `install-cli.js detect [--allow-hyprpaper-fade]` and its `fade` field.
- Produces: `APPDIR/allow-hyprpaper-fade`, an empty file. It exists when the flag was given, whatever `detect` found, so a later downgrade to 0.8.5 still runs.

- [ ] **Step 1: Write the failing tests** in `tests/unit/test-install.sh`, with its fake `gjs`/cli:
  - `--allow-hyprpaper-fade` passes the flag to `cli detect`.
  - With `"fade":true`, the install writes `$APPDIR/allow-hyprpaper-fade`, and prints one line: `<detail> shows a short fade at each change of the map. The map changes only when the data changes. A hyprpaper after 0.8.5 ends the fade with no new install.`
  - With the flag and `"fade":false`, the marker is written too, and the line is not printed.
  - Without the flag, a new install over an install that had the marker leaves no marker.
  - `--help` lists `--allow-hyprpaper-fade  accept hyprpaper 0.8.5, which shows a short fade at each change of the map`.
  - `--allow-hyprpaper-fade --uninstall` and `--add-start-line --allow-hyprpaper-fade` parse in any order.
- [ ] **Step 2: Run `bash tests/unit/test-install.sh`.** Expected: the new checks FAIL.
- [ ] **Step 3: Implement** the changes. The marker goes into `$NEW` beside `disabled-pairs`, so the swap and the recovery handle it with no new code.
- [ ] **Step 4: Run `tests/run.sh` and `shellcheck -x -S warning install.sh failed.sh`.** Expected: all pass, and shellcheck is clean.
- [ ] **Step 5: Commit** `feat: add --allow-hyprpaper-fade to the install`.

### Task 4: Integration in the Hyprland VM

**Files:**
- Modify: `tests/wayland/vm-provision.sh` or `tests/wayland/session-hyprland.sh` (install hyprpaper from git when `WAYLAND_TEST_HYPRPAPER=git`)
- Modify: `tests/wayland/run.sh` (pass `WAYLAND_TEST_HYPRPAPER` and `WAYLAND_TEST_INSTALL_ARGS` into the VM; the header comment)
- Modify: `tests/wayland/session-lib.sh` (`ensure_installed` passes `$WAYLAND_TEST_INSTALL_ARGS` to install.sh)
- Modify: `tests/wayland/scenarios/flicker.sh` (info mode for fade), `tests/wayland/scenarios/soak.sh:34-35` (allow hyprpaper in the updater role)
- Modify: `docs/decisions/2026-12-12-backend-update-method.md` (results), `docs/decisions/2026-12-12-test-environment.md` if the VM changes

**Interfaces:**
- `WAYLAND_TEST_HYPRPAPER=git`: build hyprpaper at commit `c642b4101c01fa735752c3e747b5b41139c1cb17` with cmake, install it to `/usr/local/bin/hyprpaper`, and use it in the session in place of the package. Write `hyprpaper-build.txt` in the output folder with the commit and `hyprpaper --version`. If the build needs a newer hyprtoolkit or hyprutils than the VM has, build those from git too, at the versions that the hyprpaper commit's CMakeLists.txt requires. Record that in the test-environment decision.
- `WAYLAND_TEST_FLICKER_INFO=1`: the flicker scenario reports its counts as `# ` lines. Its only check is "no (0,0,0) sample in any update". It runs with the fade-mode label setting of the install (mode `unchanged`); the scenario forces its updates as today.

- [ ] **Step 1:** Run `tests/wayland/run.sh hyprland hyprpaper` with `WAYLAND_TEST_HYPRPAPER=git`. Expected: all checks pass, and the flicker scenario passes 100 of 100. **This is the gate. If flicker fails, stop and report BLOCKED with the samples. Do not change the pass rule.**
- [ ] **Step 2:** Run `tests/wayland/run.sh hyprland hyprpaper` with `WAYLAND_TEST_INSTALL_ARGS=--allow-hyprpaper-fade WAYLAND_TEST_FLICKER_INFO=1` (the hyprpaper 0.8.5 package). Expected: all checks pass, with no black sample.
- [ ] **Step 3:** Run `tests/wayland/run.sh hyprland hyprpaper install` with the hyprpaper 0.8.5 package and no flag. Expected: the install scenario shows that install.sh exits 1 with REFUSAL. Add this as a check in `scenarios/install.sh`, enabled when `WAYLAND_TEST_EXPECT_REFUSAL=1`.
- [ ] **Step 4:** Run `tests/wayland/run.sh hyprland awww flicker` and `tests/wayland/run.sh sway awww`. Expected: all pass (no regression).
- [ ] **Step 5:** Update the decision record: a new section "hyprpaper with the in-place fix (2026-12-13)" with the results table rows for git and 0.8.5-fade, and the Decision paragraph that turns the pair on. Keep the 0.8.5 history.
- [ ] **Step 6: Commit** `test: run hyprpaper from git and hyprpaper 0.8.5 in fade mode in the Hyprland VM`.

### Task 5: README and the 24-hour soak

**Files:**
- Modify: `README.md` (Requirements, Install, Limits), `docs/decisions/2026-12-12-resources.md`

- [ ] **Step 1:** README:
  - Requirements: hyprpaper (Hyprland) after 0.8.5, or `hyprpaper-git` on Arch. hyprpaper 0.8.5 works with `--allow-hyprpaper-fade`.
  - Install: one paragraph for the flag.
  - Limits: replace the text that says hyprpaper is not supported with the fade on 0.8.5 and the label mode `unchanged` there. Keep the note that hyprpaper next to awww can cover it.
  - Keep the shared blocks of the three READMEs unchanged (the README rule of the project).
- [ ] **Step 2:** Start the 24-hour soak with `tests/leak/soak.sh`: Hyprland, the role `updater` with hyprpaper from git, and a hyprpaper-only `control`. Use the same checks and thresholds as the v0.1.0 soak. It runs in the background. The PR can merge before it ends.
- [ ] **Step 3:** When the soak ends, run `tests/leak/summarize.js` (soak-report). Expected: exit 0, all checks PASS. Add a "hyprpaper from git" row to the Results section of `docs/decisions/2026-12-12-resources.md`, in its own PR.
- [ ] **Step 4: Commit** `docs: describe hyprpaper support in the README`. The results commit comes with the soak.

## Release

After both PRs merge and the soak passes: tag `v0.2.0` on main and make a GitHub release that names hyprpaper support, the flag, and the fade on 0.8.5.
