# Wayland Air Raid Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a GJS updater that draws the NEPTUN air-raid map as one PNG for each monitor, at the physical size of the monitor, gives the pictures to awww (Hyprland, Sway, niri) or hyprpaper (Hyprland), and exits; a systemd user timer runs it every 30 seconds.

**Architecture:** `core/` and most of `updater/` are copied from `gnome-air-raid-map` 0.1.1. New modules replace the GNOME parts: `compositors/` reads the monitor list from `hyprctl`, `swaymsg`, or `niri msg`; `backends/` gives pictures to awww or hyprpaper; `updater/command.js` runs those commands through one injectable runner, so unit tests use a fake. `install.sh` checks dependencies, detects the compositor and backend, and decides whether a start line is necessary.

**Tech Stack:** GJS ES modules, libsoup 3, Cairo, Pango and PangoCairo, Gio (files, subprocesses), systemd user units, POSIX sh and Bash, Podman, QEMU (fallback).

**Spec:** `docs/superpowers/specs/2026-12-11-wayland-air-raid-map-design.md`. It builds on the GNOME spec: `~/Work/gnome-air-raid-map/docs/superpowers/specs/2026-10-23-gnome-air-raid-map-design.md`. Read both.

**Source project:** `~/Work/gnome-air-raid-map` at tag `v0.1.1` (`82b0d9a`). "Copy" in this plan means `git -C ~/Work/gnome-air-raid-map show v0.1.1:<path>`, not the working tree.

## Global Constraints

- App name and folder name everywhere: `wayland-air-raid-map`. Unit names: `wayland-air-raid-map.service`, `wayland-air-raid-map.timer`, `wayland-air-raid-map-failed.service`.
- GJS with ES modules (`gjs -m`). No npm packages, no Python, no compiled code.
- `core/` stays a byte-for-byte copy of `v0.1.1:core/`. `core/ORIGIN` names the commit. A change to `core/` needs the owner's approval.
- Supported compositors: Hyprland, Sway, niri. Supported backends: awww (also `swww`) on all three; hyprpaper on Hyprland only. swaybg, mpvpaper, wpaperd: not supported, with a message.
- The program never changes a compositor config or a wallpaper config, except the start line with `--add-start-line`.
- GET requests only, no more often than once every 5 s. Timer period 30 s. Request timeout 15 s. Base URL `https://neptun.in.ua`, override `AIR_RAID_MAP_API_BASE`.
- One run: less than 1 s CPU; peak memory less than 120 MB at 1920×1080 and less than 200 MB at the size cap. Size cap: 16,600,000 pixels per picture.
- Service limits: `MemoryMax=300M`, `MemorySwapMax=0`, `TimeoutStartSec=25s`, `SuccessExitStatus=SIGTERM`.
- No root access in the program and the install script. The install script prints `sudo` commands; it never runs them.
- Files only in `$XDG_RUNTIME_DIR`, `$XDG_CACHE_HOME`, `$XDG_STATE_HOME`, `$XDG_DATA_HOME` (each under `wayland-air-raid-map/`), and `~/.config/systemd/user/`.
- Every external command runs with a timeout of 5 s through `updater/command.js`.
- License MIT, `Copyright (c) 2026 p5ych0`. SPDX header `// SPDX-License-Identifier: MIT` in every source file.
- Commit messages: `feat:`, `fix:`, `docs:`, `test:`, `chore:`; end with the `Co-Authored-By:` trailer that the session supplies.
- README, PR descriptions, and user messages follow `writing-simplified-technical-english`. Ukrainian strings come from `core/` unchanged.

## Review Focus

1. **A monitor is unplugged or disabled between two runs.** Expected: the run draws for the remaining monitors, and the backend is not called for the removed output. No run error. Test: Task 7, `removed monitor gets no show call`.
2. **The compositor restarts in the same login** (new `HYPRLAND_INSTANCE_SIGNATURE`; the systemd environment still has the old value). Expected: the run sees the missing socket, reports `sessionEnded`, and `main.js` stops the timer; the start line imports the new value and starts the timer again. Tests: Task 7, `missing socket ends the session`; Task 9, `start script imports variables then starts timer`.
3. **The wallpaper program lost the picture** (awww-daemon restarted, or the user ran `awww img` by hand) while the data did not change. Expected: the next run shows the current picture again without a new draw. Test: Task 7, `foreign picture is shown again without a draw`.
4. **Fractional scale and rotation** (1.25, 1.5, transform 90 with odd sizes). Expected: the picture is exactly the physical size after rotation. Test: Task 2, `rotated fractional monitor keeps physical size`, for each compositor.
5. **The timer starts before the wallpaper daemon** (start line order, or `graphical-session.target` before `exec awww-daemon`). Expected: the run fails with one line that names the missing daemon; the failure script exits 0 without output when no daemon runs; the next run 30 s later succeeds. Tests: Task 6, `no daemon names supported programs`; Task 9, `failed.sh without daemon exits 0`.

## Delivery

- Work on branches in worktrees (`superpowers:using-git-worktrees`), one branch for each PR.
- Pull requests, each through `watch-pr-skill:watch-prs`, after `superpowers:requesting-code-review`:
  - PR 1 (`feat/updater`) after Task 7: copied code, monitors, backends, one run.
  - PR 2 (`feat/install`) after Task 10: units, failure banner, install and uninstall, start line.
  - PR 3 (`feat/integration`) after Task 13: compositor tests, update-method decision, leak checks.
  - PR 4 (`docs/release`) after Task 14: README, screenshots, release `v0.1.0`.
- Task 14 also opens one PR in `p5ych0/plasma-air-raid-map` and one in `p5ych0/gnome-air-raid-map` for the README links.
- Use `superpowers:verification-before-completion` before each claim that a task is done.
- The owner allows `sudo` for harmless commands (for example `modprobe vkms`). Ask before anything else that needs root.

## File Structure

```
LICENSE, README.md, .gitignore, install.sh
core/                    Copy of v0.1.1:core/ + ORIGIN
updater/version.js       VERSION = '0.1.0'
updater/net.js           Copy (Soup session, JSON requests)
updater/store.js         Copy, APP changed
updater/writer.js        Copy (PNG writing, rename method)
updater/banner.js        Copy (failure banner PNG)
updater/deps.js          Copy, gsettings check removed, Arch family added
updater/check-deps.js    Copy
updater/command.js       New: run a command with a timeout; fake runner for tests
updater/processes.js     New: names of running processes from /proc
updater/pictures.js      New: monitors -> picture groups
updater/run.js           Rewritten from the copy: one run
updater/main.js          Rewritten from the copy: entry point
updater/startline.js     New: start-line decision (pure)
updater/install-cli.js   New: commands for install.sh (detect, startline, save, restore)
compositors/index.js     detectCompositor(env, runner)
compositors/hyprland.js  parseHyprland(json), socketPath(env)
compositors/sway.js      parseSway(json), socketPath(env)
compositors/niri.js      parseNiri(json), socketPath(env)
backends/index.js        detectBackend(compositorName, processNames)
backends/awww.js         awww backend
backends/hyprpaper.js    hyprpaper backend
systemd/*.in             Unit templates
start.sh.in              Start command template (installed as `start`)
failed.sh                Failure banner script (POSIX sh, no GJS)
tests/run.sh             Copy: unit test runner
tests/lib/               Copy: assert.js, files.js, fixtures.js, fixture-server.js, pixels.js
tests/unit/              Copied tests + new test-*.js
tests/unit/fixtures/outputs/  Saved monitor JSON from real compositors
tests/render-fixtures.js Copy
tests/wayland/           Containerfile, session scripts, scenarios
tests/leak/              Copy, adapted
docs/decisions/          Decision records
```

## Shared Types

These names are fixed. Every task uses them.

```js
// A monitor from a compositor. width and height: physical pixels after rotation.
// {name: string, width: number, height: number, scale: number}
type Monitor;

// A compositor module (compositors/*.js)
// {name: 'hyprland'|'sway'|'niri', command: string[], parse(text: string): Monitor[],
//  socketPath(env: object): string|null}
type Compositor;

// A command runner (updater/command.js)
// run(argv: string[], {timeoutMs = 5000} = {}): Promise<{status: number, stdout: string, stderr: string}>
type Runner;

// A picture group (updater/pictures.js): monitors with the same width, height, and scale.
// {key: string /* `${width}x${height}@${scale}` */, outputs: string[], layout: object /* core/layout.js pictureLayout() result */}
type PictureGroup;

// A backend module (backends/*.js)
// {name: 'awww'|'hyprpaper', fileNames: 'stable'|'unique', labelMode: 'updated'|'unchanged',
//  shown(runner): Promise<Map<string /*output*/, string /*path*/>>,
//  show(runner, Map<string /*output*/, string /*path*/>): Promise<void>,
//  save(runner): Promise<object> /* JSON for uninstall */,
//  restore(runner, saved: object): Promise<{restored: string[], skipped: {[output]: path}}>}
type Backend;
```

---

### Task 1: Copied code and the test runner

**Files:**
- Create: `core/*` (copy), `core/ORIGIN`, `updater/{net,store,writer,banner,deps,check-deps,version}.js` (copy), `tests/run.sh`, `tests/lib/*`, `tests/render-fixtures.js` (copy), `tests/unit/test-{assert,banner,canvas,check-deps,layout,mapdata,net,render,store,symbols,view,writer}.js` (copy), `LICENSE`, `.gitignore`
- Modify after copy: `updater/store.js` (APP), `updater/version.js`, `updater/deps.js`, `tests/unit/test-check-deps.js`, `tests/unit/test-store.js`

**Interfaces:**
- Produces: everything the copied modules export at v0.1.1, unchanged, except `deps.js`: `CHECKS[i].packages` is `[arch, fedora, debian]`, and `family()` returns 0 for Arch, 1 for Fedora, 2 for Debian and Ubuntu, -1 otherwise.

- [ ] **Step 1: Copy the files from tag `v0.1.1`** with `git -C ~/Work/gnome-air-raid-map archive v0.1.1 core updater/net.js updater/store.js updater/writer.js updater/banner.js updater/deps.js updater/check-deps.js updater/version.js tests/run.sh tests/lib tests/render-fixtures.js tests/unit LICENSE .gitignore | tar -x -C ~/Work/wayland-air-raid-map`. Then delete `tests/unit/test-display.js`, `test-run.js`, `test-soak.js`, `test-summarize.js`, and `tests/unit/fixtures/displayconfig-*`. Write `core/ORIGIN` with one line: `gnome-air-raid-map v0.1.1 82b0d9a`.
- [ ] **Step 2: Change `APP` in `updater/store.js`** to `'wayland-air-raid-map'`, and `VERSION` in `updater/version.js` to `'0.1.0'`. Update the expected paths in `tests/unit/test-store.js`.
- [ ] **Step 3: Write the failing test** in `tests/unit/test-check-deps.js`:

```js
test('arch is family 0', () => assertEqual(family(osRelease('ID=arch')), 0));
test('endeavouros via ID_LIKE is arch', () => assertEqual(family(osRelease('ID=endeavouros\nID_LIKE=arch')), 0));
test('fedora is family 1', () => assertEqual(family(osRelease('ID=fedora')), 1));
test('ubuntu is family 2', () => assertEqual(family(osRelease('ID=ubuntu\nID_LIKE=debian')), 2));
test('no gsettings schema check', () => assert(!CHECKS.some(c => c.name.includes('schema'))));
test('every check has three package names', () => assert(CHECKS.every(c => c.packages.length === 3)));
```

(`osRelease(text)` writes a temporary file and returns its path; use `tests/lib/files.js`.)
- [ ] **Step 4: Run** `tests/run.sh`. Expected: the new tests fail; copied tests pass.
- [ ] **Step 5: Change `updater/deps.js`:** remove the schema check; packages per check `[arch, fedora, debian]`: Soup 3.0 `['libsoup3','libsoup3','gir1.2-soup-3.0']`, Pango and PangoCairo `['pango','pango','gir1.2-pango-1.0']`, cairo `['cairo','gobject-introspection','gir1.2-freedesktop']`. Check each Arch name with `pacman -F` in an Arch container (the package must hold the typelib or library that the check loads), and keep the existing test for this rule.
- [ ] **Step 6: Run** `tests/run.sh`. Expected: all pass. Then `t=$(mktemp -d) && git -C ~/Work/gnome-air-raid-map archive v0.1.1 core | tar -x -C "$t" && diff -r "$t/core" core`. Expected: only `Only in core: ORIGIN`.
- [ ] **Step 7: Commit** `chore: copy the core and updater modules from gnome-air-raid-map 0.1.1`.

---

### Task 2: Monitor lists from the compositors

**Files:**
- Create: `compositors/{hyprland,sway,niri,index}.js`, `tests/unit/test-compositors.js`, `tests/unit/fixtures/outputs/{hyprland,sway,niri}-*.json`

**Interfaces:**
- Consumes: `Runner` (Task 3 defines it; here tests pass a fake object with `run`).
- Produces: `Compositor` modules; `detectCompositor(env: object): Compositor|null` in `compositors/index.js`. Order: `HYPRLAND_INSTANCE_SIGNATURE`, `SWAYSOCK`, `NIRI_SOCKET`. `readMonitors(compositor, runner, env): Promise<Monitor[]>` in `compositors/index.js` (throws on non-zero exit, bad JSON, or zero enabled monitors). When `env.AIR_RAID_MAP_DISPLAY` is set (spec 5.5, tests only), it returns `parseDisplayOverride(text).monitors` from `core/layout.js` as `{name: 'OUT-<n>', width, height, scale}` (n from 1) and runs no command.

Rules (spec 4.2):
- Hyprland `hyprctl -j monitors`: skip `disabled: true`; `width`/`height` are physical before rotation; swap when `transform` is odd (1, 3, 5, 7). `socketPath`: `$XDG_RUNTIME_DIR/hypr/$HYPRLAND_INSTANCE_SIGNATURE/.socket.sock`.
- Sway `swaymsg -r -t get_outputs`: skip `active: false`; size from `current_mode`; swap for `90`, `270`, `flipped-90`, `flipped-270`. `socketPath`: `$SWAYSOCK`.
- niri `niri msg --json outputs`: an object keyed by name; skip `logical: null`; size from `modes[current_mode]`; swap for `90`, `270`, `Flipped90`, `Flipped270`; scale from `logical.scale`. `socketPath`: `$NIRI_SOCKET`.

- [ ] **Step 1: Save fixtures.** One file per compositor with two monitors: `DP-1` 2560×1440 scale 1.25 transform 90 (or `"90"`), and `eDP-1` 1920×1200 scale 1.5, plus one disabled output. Build them from the field lists above; Task 11 replaces them with JSON captured from the real compositors.
- [ ] **Step 2: Write the failing tests:**

```js
for (const [name, mod] of [['hyprland', hyprland], ['sway', sway], ['niri', niri]]) {
  test(`${name}: rotated fractional monitor keeps physical size`, () =>
    assertDeepEqual(mod.parse(fixture(`${name}-two.json`)), [
      {name: 'DP-1', width: 1440, height: 2560, scale: 1.25},
      {name: 'eDP-1', width: 1920, height: 1200, scale: 1.5}]));
  test(`${name}: disabled output is skipped`, () =>
    assert(!mod.parse(fixture(`${name}-two.json`)).some(m => m.name === 'HDMI-A-1')));
  test(`${name}: bad JSON throws`, () => assertThrows(() => mod.parse('{')));
}
test('detect order: hyprland first', () =>
  assertEqual(detectCompositor({HYPRLAND_INSTANCE_SIGNATURE: 'x', SWAYSOCK: '/s'}).name, 'hyprland'));
test('detect: none', () => assertEqual(detectCompositor({}), null));
test('hyprland socket path', () => assertEqual(hyprland.socketPath(
  {XDG_RUNTIME_DIR: '/run/user/1000', HYPRLAND_INSTANCE_SIGNATURE: 'abc'}), '/run/user/1000/hypr/abc/.socket.sock'));
test('readMonitors: zero enabled monitors throws', async () => { /* fake runner returns all disabled */ });
test('readMonitors: non-zero exit throws with stderr', async () => { /* status 1, stderr 'boom' -> message includes 'boom' */ });
test('readMonitors: override runs no command', async () => { /* env {AIR_RAID_MAP_DISPLAY: '1920x1080@1,3840x2160@2'} -> OUT-1, OUT-2; runner.calls empty */ });
```

- [ ] **Step 3: Run** `tests/run.sh`. Expected: FAIL (modules missing).
- [ ] **Step 4: Implement** the four modules.
- [ ] **Step 5: Run** `tests/run.sh`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: read the monitor list from Hyprland, Sway and niri`.

---

### Task 3: Command runner, process names, picture groups

**Files:**
- Create: `updater/command.js`, `updater/processes.js`, `updater/pictures.js`, `tests/unit/test-command.js`, `tests/unit/test-processes.js`, `tests/unit/test-pictures.js`

**Interfaces:**
- Produces:
  - `runCommand(argv: string[], {timeoutMs = 5000} = {}): Promise<{status, stdout, stderr}>` (the real `Runner.run`; `Gio.Subprocess` with `STDOUT_PIPE | STDERR_PIPE`, `communicate_utf8_async`, a `GLib.timeout_add` that calls `force_exit()`; a timeout rejects with `Error('<argv[0]>: no answer in 5 s')`; a missing program rejects with `Error('<argv[0]>: not found')`).
  - `const realRunner = {run: runCommand}`.
  - `fakeRunner(table: Array<[RegExp, {status, stdout, stderr}]>)`: returns `{run, calls: string[][]}`; `run` matches `argv.join(' ')` against each pattern in order; no match rejects. Export from `tests/lib/fake-runner.js`, not from `updater/`.
  - `processNames(procDir = '/proc'): Set<string>`: the `comm` of every numeric entry; entries that disappear during the scan are skipped.
  - `pictureGroups(monitors: Monitor[], cap = PIXEL_CAP): PictureGroup[]`: one group per distinct `width`, `height`, `scale`, in first-seen order; `layout` is `pictureLayout({mode: 'physical', monitors: [{x: 0, y: 0, width, height, scale, primary: true}]}, cap)`.

- [ ] **Step 1: Write the failing tests:**

```js
test('runCommand: echo', async () => assertDeepEqual(await runCommand(['echo', 'hi']), {status: 0, stdout: 'hi\n', stderr: ''}));
test('runCommand: exit status', async () => assertEqual((await runCommand(['sh', '-c', 'exit 3'])).status, 3));
test('runCommand: timeout', async () => assertRejects(runCommand(['sleep', '10'], {timeoutMs: 200}), /no answer/));
test('runCommand: missing program', async () => assertRejects(runCommand(['no-such-program-x']), /not found/));
test('processNames reads comm', () => assertDeepEqual([...processNames(fakeProc({'12': 'awww-daemon', '13': 'bash', 'self': 'x'}))].sort(), ['awww-daemon', 'bash']));
test('pictureGroups: same size shares a group', () =>
  assertDeepEqual(pictureGroups([{name: 'A', width: 1920, height: 1080, scale: 1}, {name: 'B', width: 1920, height: 1080, scale: 1}]).map(g => g.outputs), [['A', 'B']]));
test('pictureGroups: other scale is another group', () => assertEqual(pictureGroups([
  {name: 'A', width: 1920, height: 1080, scale: 1}, {name: 'B', width: 1920, height: 1080, scale: 2}]).length, 2));
test('pictureGroups: 8K is capped, aspect kept', () => {
  const [g] = pictureGroups([{name: 'A', width: 7680, height: 4320, scale: 2}]);
  assert(g.layout.width * g.layout.height <= 16600000);
  assertNear(g.layout.width / g.layout.height, 16 / 9, 0.01);
});
test('pictureGroups: 1080p is exact', () => assertDeepEqual(
  pictureGroups([{name: 'A', width: 1920, height: 1080, scale: 1}])[0].layout.monitors[0],
  {x: 0, y: 0, width: 1920, height: 1080, scale: 1}));
```

(Add `assertRejects` and `assertNear` to `tests/lib/assert.js` if missing.)
- [ ] **Step 2: Run** `tests/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules and `tests/lib/fake-runner.js`.
- [ ] **Step 4: Run** `tests/run.sh`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add the command runner, process names and picture groups`.

---

### Task 4: awww backend

**Files:**
- Create: `backends/awww.js`, `tests/unit/test-awww.js`

**Interfaces:**
- Consumes: `Runner`, `fakeRunner`.
- Produces: `awww: Backend` with `name: 'awww'`, `fileNames: 'stable'`, `labelMode: 'updated'`. `makeAwww(binary = 'awww'): Backend`; `backends/index.js` (Task 6) uses `makeAwww('swww')` when only `swww-daemon` runs.

Commands:
- `show`: one call per distinct path: `awww img -o OUT1,OUT2 --resize crop --transition-type none PATH`.
- `shown`: `awww query --json` when it parses; else parse the text form of `awww query` (one line per output, `OUT: …, currently displaying: image: PATH`). The builder checks both forms against awww 0.12 and records the JSON shape in a test fixture.
- `save`: the result of `shown`, as `{outputs: {[name]: path}}`; color-only outputs are skipped.
- `restore`: `show` with the saved map; files that no longer exist are skipped and returned in `skipped`.

- [ ] **Step 1: Write the failing tests:**

```js
test('show groups outputs per path', async () => {
  const r = fakeRunner([[/^awww img/, OK]]);
  await awww.show(r, new Map([['DP-1', '/p/a.png'], ['DP-2', '/p/a.png'], ['eDP-1', '/p/b.png']]));
  assertDeepEqual(r.calls, [
    ['awww', 'img', '-o', 'DP-1,DP-2', '--resize', 'crop', '--transition-type', 'none', '/p/a.png'],
    ['awww', 'img', '-o', 'eDP-1', '--resize', 'crop', '--transition-type', 'none', '/p/b.png']]);
});
test('show: non-zero exit throws with stderr', async () => assertRejects(
  awww.show(fakeRunner([[/^awww img/, {status: 1, stdout: '', stderr: 'daemon not running'}]]), new Map([['A', '/a.png']])),
  /daemon not running/));
test('shown parses query', async () => assertDeepEqual(
  [...(await awww.shown(fakeRunner([[/^awww query/, {status: 0, stdout: fixture('awww-query.txt'), stderr: ''}]]))).entries()],
  [['DP-1', '/home/u/w.png']]));
test('swww binary name', async () => {
  const r = fakeRunner([[/^swww img/, OK]]);
  await makeAwww('swww').show(r, new Map([['A', '/a.png']]));
  assertEqual(r.calls[0][0], 'swww');
});
test('restore skips missing files', async () => { /* saved {outputs: {A: '/nonexistent.png'}} -> no img call */ });
```

- [ ] **Step 2: Run** `tests/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement** `backends/awww.js`.
- [ ] **Step 4: Run** `tests/run.sh`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add the awww backend`.

---

### Task 5: hyprpaper backend

**Files:**
- Create: `backends/hyprpaper.js`, `tests/unit/test-hyprpaper.js`

**Interfaces:**
- Produces: `hyprpaper: Backend` with `name: 'hyprpaper'`, `fileNames: 'unique'`, `labelMode: 'updated'`.

Commands (spec 4.2, 5.6):
- `show`: per output `hyprctl hyprpaper wallpaper 'OUT, PATH, cover'` (one argv element after `wallpaper`). Then poll `shown` every 100 ms, at most 2 s, until every output shows its path. Timeout throws `Error('hyprpaper did not show the new picture in 2 s')`.
- `shown`: `hyprctl hyprpaper listactive`; lines `OUT = PATH`. The builder checks the exact format against hyprpaper 0.8.5 and saves a fixture.
- `save`/`restore`: as in awww, with `fit_mode` `cover`.

- [ ] **Step 1: Write the failing tests:**

```js
test('show sends one wallpaper call per output', async () => {
  const r = fakeRunner([[/^hyprctl hyprpaper wallpaper/, OK], [/listactive/, {status: 0, stdout: 'DP-1 = /p/x.png\n', stderr: ''}]]);
  await hyprpaper.show(r, new Map([['DP-1', '/p/x.png']]));
  assertDeepEqual(r.calls[0], ['hyprctl', 'hyprpaper', 'wallpaper', 'DP-1, /p/x.png, cover']);
});
test('show waits until listactive has the new path', async () => { /* listactive returns old path twice, then new */ });
test('show gives up after 2 s', async () => { /* listactive always old -> rejects /did not show/ */ });
test('fileNames is unique', () => assertEqual(hyprpaper.fileNames, 'unique'));
```

- [ ] **Step 2: Run** `tests/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement** `backends/hyprpaper.js`. The poll uses `GLib.timeout_add` in a Promise, not a busy loop.
- [ ] **Step 4: Run** `tests/run.sh`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add the hyprpaper backend`.

---

### Task 6: Backend detection

**Files:**
- Create: `backends/index.js`, `tests/unit/test-backends.js`

**Interfaces:**
- Produces: `detectBackend(compositorName: string, names: Set<string>): Backend` (throws `Error` with the exact messages below); `BACKEND_DISABLED: Set<string>` of `'<compositor>/<backend>'` pairs that the update-method tests (Task 12) turned off, empty at first.

Order: `awww-daemon` → `makeAwww('awww')`; `swww-daemon` → `makeAwww('swww')`; `hyprpaper` and compositor `hyprland` → `hyprpaper`. Messages (exact):
- none: `No supported wallpaper program runs. Start awww-daemon (Hyprland, Sway, niri) or hyprpaper (Hyprland).`
- swaybg runs and nothing supported: `swaybg is not supported: it cannot change the picture without a restart. Use awww instead. Run ./install.sh for the steps.`
- mpvpaper or wpaperd runs and nothing supported: `<name> is not supported. Use awww or hyprpaper.`
- hyprpaper on another compositor: `hyprpaper is supported only on Hyprland. Use awww on <Compositor>.`
- a disabled pair: `<backend> on <Compositor> is not supported in this version. See the README.`

- [ ] **Step 1: Write the failing tests** for each line above (`no daemon names supported programs`, `swaybg message`, `mpvpaper message`, `hyprpaper on sway refused`, `awww wins over hyprpaper`, `swww fallback`, `disabled pair refused`).
- [ ] **Step 2: Run** `tests/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement** `backends/index.js`.
- [ ] **Step 4: Run** `tests/run.sh`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: detect the wallpaper program`.

---

### Task 7: One run and the entry point

**Files:**
- Create: `updater/run.js` (rewrite), `updater/main.js` (rewrite), `tests/unit/test-run.js`
- Reference: `v0.1.1:updater/run.js` and `v0.1.1:tests/unit/test-run.js` (copy the network, stale-data, state, and sweep cases; drop the gsettings cases)

**Interfaces:**
- Consumes: `Compositor`, `readMonitors`, `Runner`, `Backend`, `pictureGroups`, `processNames`, copied `net.js`, `store.js`, `writer.js`, `core/*`.
- Produces: `runOnce({session, env, runner, compositor, backend, paths, now, base, labelMode, version = VERSION}): Promise<{sessionEnded: boolean, drew: boolean, shown: Map<string,string>, warnings: string[]}>`.

Behavior (spec 5.4, 5.5, 5.6):
1. `compositor.socketPath(env)` does not exist → return `{sessionEnded: true, drew: false, shown: new Map(), warnings: []}` before any request.
2. Monitors from `readMonitors`; on error, the monitors in the state file with a warning; none → throw `No monitor list: <reason>`.
3. Requests, validation, stale rules, view: as in v0.1.1.
4. Render key: `renderKey(view, groups.map(g => g.layout), geometryVersion, version)` plus the backend name.
5. File names in `paths.runtimeDir`: `stable` → `picture-<key>.png`, rewritten by rename; `unique` → `picture-<key>-<now>.png`. `key` is the group key.
6. Draw when the render key changed or a picture file is missing. Else no draw.
7. Compare `await backend.shown(runner)` with the wanted map for the current outputs only. Call `backend.show` with the outputs that differ, or with all outputs after a draw.
8. Delete picture files that no current output shows (after `show` succeeds, for `unique`). The folder never holds more than two files per group.
9. Save the state: feeds, monitors, render key, the wanted map.

`main.js`: `detectCompositor(env)` (null → exit 1 with `No supported compositor: HYPRLAND_INSTANCE_SIGNATURE, SWAYSOCK and NIRI_SOCKET are not set.`), `detectBackend(compositor.name, processNames())`, `labelMode` from `AIR_RAID_MAP_LABEL_MODE` else `backend.labelMode`, then `runOnce`. On `sessionEnded`: print `wayland-air-raid-map: the session ended; stopping the timer`, run `systemctl --user stop --no-block wayland-air-raid-map.timer`, exit 0. Warnings and errors: one line each, as in v0.1.1.

- [ ] **Step 1: Copy the v0.1.1 run tests** that do not use gsettings, and change them to a fake compositor (`socketPath` → a temp file) and a fake backend (records `show` calls, `shown` returns a settable map).
- [ ] **Step 2: Write the new failing tests:**

```js
test('missing socket ends the session', async () => { /* socketPath -> '/nonexistent' => sessionEnded true, session.requests === 0 */ });
test('two monitors of one size share one file and one show call per backend rule', async () => { /* shown map has both outputs -> same path */ });
test('removed monitor gets no show call', async () => { /* run 1: A,B; run 2: A only -> show called only with A; B's file deleted if no other output uses it */ });
test('foreign picture is shown again without a draw', async () => { /* run 2 same data, backend.shown returns A -> /other.png => drew false, show called with A */ });
test('unique names: new file each draw, old deleted after show', async () => { /* fileNames 'unique', two draws -> one file left */ });
test('stable names: same file name each draw', async () => { /* fileNames 'stable' -> same path in both runs */ });
test('no monitor list and none saved throws', async () => assertRejects(/* readMonitors throws, empty state */, /No monitor list/));
test('backend show failure is a run error and keeps the state', async () => { /* show rejects -> runOnce rejects; state renderKey unchanged */ });
```

- [ ] **Step 3: Run** `tests/run.sh`. Expected: new tests FAIL.
- [ ] **Step 4: Implement** `updater/run.js` and `updater/main.js`.
- [ ] **Step 5: Run** `tests/run.sh`. Expected: all PASS.
- [ ] **Step 6: Manual check on the host:** run `gjs -m tests/render-fixtures.js` and look at one fixture picture. Expected: the same as the GNOME fixtures.
- [ ] **Step 7: Commit** `feat: draw one picture per monitor and give it to the wallpaper program`.
- [ ] **Step 8: PR 1.** `superpowers:requesting-code-review`, then open PR `feat/updater` → `main` and run `watch-pr-skill:watch-prs`. Before the first review request, confirm that Copilot code review is on for the repository; if it is not, tell the owner.

---

### Task 8: Start-line decision and install commands

**Files:**
- Create: `updater/startline.js`, `updater/install-cli.js`, `tests/unit/test-startline.js`

**Interfaces:**
- Produces:
  - `startLine({compositor, hyprlandVersion, targetActive, managerEnv, configText, home, cmd}): {needed: false, reason: string} | {needed: true, file: string, line: string, present: boolean}`.
  - `install-cli.js` commands, each prints JSON on stdout and exits 0, or prints one line on stderr and exits 1: `detect` → `{compositor, backend}`; `startline` → the `startLine` result for this session; `save` → the backend `save` result; `restore <file>`.

Rules (spec 4.2, 5.8):
- `needed: false` when `targetActive` and `managerEnv` has the compositor variable. `reason`: `graphical-session.target is active; the timer starts with it`.
- Hyprland `hyprlandVersion >= 0.55`: file `~/.config/hypr/hyprland.lua`, line `hl.on("hyprland.start", function() hl.exec_cmd("<cmd>") end)`. Before 0.55: `~/.config/hypr/hyprland.conf`, `exec-once = <cmd>`.
- Sway: `~/.config/sway/config`, `exec <cmd>`. niri: `~/.config/niri/config.kdl`, `spawn-at-startup "<cmd>"`.
- `present`: `configText` contains `<cmd>` on a line that is not a comment.

- [ ] **Step 1: Write the failing tests:** `target active needs no line`, `target active but variable missing needs a line`, `hyprland 0.57 uses lua`, `hyprland 0.54 uses exec-once`, `sway line`, `niri line`, `line already present`, `commented line is not present`.
- [ ] **Step 2: Run** `tests/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement** both modules. `install-cli.js` reads `hyprctl version -j` (`.tag`, for example `v0.57.0`), `systemctl --user is-active graphical-session.target`, and `systemctl --user show-environment` through `realRunner`.
- [ ] **Step 4: Run** `tests/run.sh`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: decide whether a start line is necessary`.

---

### Task 9: Units, start command, failure banner

**Files:**
- Create: `systemd/wayland-air-raid-map.service.in`, `systemd/wayland-air-raid-map.timer`, `systemd/wayland-air-raid-map-failed.service.in`, `start.sh.in`, `failed.sh`, `tests/unit/test-shell.sh` (run by `tests/run.sh`)
- Reference: `v0.1.1:systemd/*`

**Interfaces:**
- Produces: installed files `~/.local/share/wayland-air-raid-map/{start,failed.sh,banner.png}`; the units.

Rules:
- Service: as v0.1.1 (`Type=oneshot`, limits from Global Constraints, `OnFailure=wayland-air-raid-map-failed.service`, `ExecStart=@GJS@ -m @APPDIR@/updater/main.js`).
- Timer: `OnActiveSec=1s`, `OnUnitActiveSec=30s`, `AccuracySec=1s`, `PartOf=graphical-session.target`, `After=graphical-session.target`, `WantedBy=graphical-session.target`.
- `start`: `systemctl --user import-environment WAYLAND_DISPLAY XDG_CURRENT_DESKTOP HYPRLAND_INSTANCE_SIGNATURE SWAYSOCK NIRI_SOCKET` (only the variables that are set), then `systemctl --user start wayland-air-raid-map.timer`. Exit 0 always; errors go to the journal through `logger -t wayland-air-raid-map` if present.
- `failed.sh`: POSIX sh. If `awww-daemon` (or `swww-daemon`) runs: `awww img --resize no --fill-color 0e1722 --transition-type none <banner>`. Else if `hyprpaper` runs and the compositor is Hyprland: one `hyprctl hyprpaper wallpaper '<OUT>, <banner>, contain'` per output from `hyprctl -j monitors` (parse names with `sed`, no `jq`). Else exit 0 without output. If the compositor socket is gone, exit 0.

- [ ] **Step 1: Write the failing shell tests** with fake `awww`, `hyprctl`, `systemctl`, `pgrep` scripts on `PATH` that log their arguments: `failed.sh with awww`, `failed.sh with hyprpaper sets each output`, `failed.sh without daemon exits 0`, `failed.sh after session end exits 0`, `start script imports variables then starts timer` (only set variables are named), `units have the limits` (grep the rendered units).
- [ ] **Step 2: Run** `tests/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement** the files. Daemon detection in `failed.sh` uses `pgrep -x` when present, else a loop over `/proc/*/comm`.
- [ ] **Step 4: Run** `tests/run.sh`. Expected: PASS. Also `shellcheck failed.sh start.sh.in` when shellcheck is installed: no warnings.
- [ ] **Step 5: Commit** `feat: add the units, the start command and the failure banner`.

---

### Task 10: install.sh

**Files:**
- Create: `install.sh`, `tests/unit/test-install.sh`
- Reference: `v0.1.1:install.sh` (structure, swap-in with renames, `--uninstall`, `check_unit_value`)

**Interfaces:**
- Consumes: `install-cli.js` (Task 8), `check-deps.js` (Task 1), `banner.js`, units and scripts (Task 9).
- Produces: `./install.sh [--add-start-line]`, `./install.sh --uninstall`.

Install steps (spec 5.9, in this order; each failure prints one message and exits 1 with nothing changed):
1. `gjs` on `PATH`. If missing: read `/etc/os-release` in sh, and print the command for the family (exact for Arch):

```
gjs is not installed. Install it with:
    sudo pacman -S --needed gjs libsoup3 pango cairo
Then run ./install.sh again.
```

   Fedora: `sudo dnf install gjs libsoup3 pango`. Debian and Ubuntu: `sudo apt install gjs gir1.2-soup-3.0 gir1.2-pango-1.0`. Other: list the names `gjs, libsoup 3, Pango, cairo` without a command.
2. `gjs -m updater/check-deps.js` (prints its own command for missing libraries).
3. `systemctl --user show-environment` answers.
4. `install-cli.js detect`. On the swaybg message, print the awww steps of spec 5.6 for this compositor, with the config file and line from `startLine` rules (Sway: `exec awww-daemon`; Hyprland lua: `hl.on("hyprland.start", function() hl.exec_cmd("awww-daemon") end)`; niri: `spawn-at-startup "awww-daemon"`), and the `pacman`/`dnf`/`apt` line for `awww` (Fedora and Debian: `awww is not packaged; see https://codeberg.org/LGFae/awww`).
5. `install-cli.js save` → `$XDG_STATE_HOME/wayland-air-raid-map/saved-wallpaper.json`. Do not overwrite an existing file (a second install keeps the first saved wallpaper).
6. Copy the program to `~/.local/share/wayland-air-raid-map/` (swap in with renames, as v0.1.1); draw the banner.
7. Render and copy the units; `systemctl --user daemon-reload`; `enable` the timer.
8. `install-cli.js startline`: print the result. With `--add-start-line` and `needed && !present`: copy the config to `<file>.wayland-air-raid-map.bak`, append the line with a comment `# added by wayland-air-raid-map`, record the file in `$XDG_STATE_HOME/wayland-air-raid-map/start-line`, print both paths.
9. `systemctl --user start wayland-air-raid-map.timer`.

Uninstall: stop and disable the timer; `install-cli.js restore saved-wallpaper.json`; on failure print `Could not restore the wallpaper. Your next login restores it from your own config.`; if `start-line` exists, remove exactly the two added lines from that file; delete program, units, cache, state, runtime folder; `daemon-reload`.

- [ ] **Step 1: Write the failing tests** in `tests/unit/test-install.sh` with `HOME` and `XDG_*` in a temp folder and fake `gjs`-less `PATH`: `no gjs prints the arch command`, `no gjs prints the fedora command`, `no gjs on unknown family lists names`, `swaybg prints awww steps for sway`, `add-start-line writes backup and line once`, `uninstall removes only the added line`, `second install keeps the first saved wallpaper`. The full install runs in Task 11's container.
- [ ] **Step 2: Run** `tests/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement** `install.sh` (Bash, `set -euo pipefail`).
- [ ] **Step 4: Run** `tests/run.sh`. Expected: PASS. `shellcheck install.sh`: no warnings.
- [ ] **Step 5: Commit** `feat: add install and uninstall`.
- [ ] **Step 6: PR 2.** Review, open PR `feat/install`, `watch-prs`.

---

### Task 11: Sway integration in Podman

**Files:**
- Create: `tests/wayland/Containerfile.arch`, `tests/wayland/session-sway.sh`, `tests/wayland/run.sh`, `tests/wayland/scenarios/{install,layouts,flicker,session-end,uninstall}.sh`, `tests/wayland/compare.js` (adapt `v0.1.1:tests/gnome/compare.js`)
- Modify: `tests/unit/fixtures/outputs/sway-*.json` (replace with captured JSON)

**Interfaces:**
- Produces: `tests/wayland/run.sh <compositor> <backend> [scenario...]`; prints TAP lines; exit 0 when all pass. `tests/lib/fixture-server.js` serves the API (copied).

Container: `archlinux:latest` with `sway awww grim gjs libsoup3 pango cairo mesa`, a non-root user, `systemd --user` (adapt `v0.1.1:tests/gnome/Containerfile.*-systemd`). Session: `WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1 sway`, then `exec awww-daemon` in its config.

Scenarios (spec 7.3):
- `install`: the start-line message for Sway (no target), the timer runs, 3 runs pass (`journalctl --user -u wayland-air-raid-map`), `grim -o HEADLESS-1` matches the expected map frame (`compare.js`, same rules as GNOME).
- `layouts`: the five layouts of the GNOME spec 5.6 with `swaymsg create_output` and `swaymsg output HEADLESS-n mode … scale … transform …`; each output screenshot is one whole map, centered, not cut. With a default Waybar at the top, no map text is under the bar (spec 6).
- `flicker`: 100 forced updates (`AIR_RAID_MAP_LABEL_MODE=updated` and the fixture server changes data each run); `grim` every 50 ms during each update; pass criteria of spec 5.6.
- `session-end`: kill sway; within 35 s the timer is inactive and the journal has `the session ended` and no failure.
- `uninstall`: the wallpaper from before the install is back (`awww query`).

- [ ] **Step 1: Build the container** and start headless Sway. Expected: `swaymsg -t get_outputs` answers. Save its output as `tests/unit/fixtures/outputs/sway-captured.json` and add a parser test for it.
- [ ] **Step 2: Write each scenario** so it fails before install (run it once to see the failure).
- [ ] **Step 3: Run** `tests/wayland/run.sh sway awww`. Fix code bugs in their own commits with a unit test first.
- [ ] **Step 4: Run again.** Expected: all scenarios pass, `install` shows 3 good runs.
- [ ] **Step 5: Commit** `test: run the updater in headless Sway`.

---

### Task 12: Hyprland and niri integration, update-method decision

**Files:**
- Create: `tests/wayland/session-hyprland.sh`, `tests/wayland/session-niri.sh`, `docs/decisions/2026-12-<dd>-test-environment.md`, `docs/decisions/2026-12-<dd>-backend-update-method.md`
- Modify: `backends/index.js` (`BACKEND_DISABLED`, only if a pair fails), `tests/unit/fixtures/outputs/{hyprland,niri}-captured.json`

Environment, first that works (spec 7.3):
1. Nested in the headless Sway of Task 11 with Mesa llvmpipe (Hyprland and niri as Wayland clients).
2. With `vkms` loaded on the host (`sudo modprobe vkms`; allowed by the owner) and `/dev/dri/card*` of vkms passed to the container.
3. A QEMU VM with Arch and virtio-gpu.
If all fail, stop and ask the owner (play a sound first).

- [ ] **Step 1: Bring up Hyprland**, record the method in the test-environment decision. Capture `hyprctl -j monitors` and `hyprctl version -j` as fixtures. Add parser tests for them.
- [ ] **Step 2: Run** `tests/wayland/run.sh hyprland awww` and `tests/wayland/run.sh hyprland hyprpaper`, all scenarios. The `install` scenario checks that Hyprland with `hyprland-session.target` needs no start line.
- [ ] **Step 3: Bring up niri** (`niri --session` under systemd for the target case), capture `niri msg --json outputs`. Run `tests/wayland/run.sh niri awww`.
- [ ] **Step 4: Check the hyprpaper banner** (`failed.sh`, `contain`): if hyprpaper fills the area around the banner with black, not `#0e1722`, change `install.sh` to draw one banner per monitor size at install and `failed.sh` to use `cover` (spec 5.7). Record it in the update-method decision.
- [ ] **Step 5: Write the update-method decision:** per pair, the flicker result (100/100 or the failure), the method used, the label mode. A failed pair goes in `BACKEND_DISABLED` with a unit test, and the README lists it (Task 14). A whole backend or compositor that fails: stop and report to the owner.
- [ ] **Step 6: Commit** `test: run the updater in Hyprland and niri`.

---

### Task 13: Resource and leak checks

**Files:**
- Create: `tests/leak/*` (copy of `v0.1.1:tests/leak/`, adapted), `tests/unit/test-summarize.js`, `tests/unit/test-soak.js` (copied, adapted), `docs/decisions/2026-12-<dd>-resources.md`

Checks (GNOME spec 7.4 checks 1 to 4; this spec 7.4 check 5):
1. 1,000 runs against the fixture server, at 1920×1080 and at the cap (`AIR_RAID_MAP_DISPLAY=7680x4320@2`). The runs use the test entry `tests/leak/run-once.js`, which calls `runOnce` with a fake backend and a socket file that exists. Production code has no fake backend. Pass: every run below the limits; flat trend.
2. File counts after run 10 and run 1,000 are equal.
3. No updater process after the runs.
4. 24 h of the real timer against NEPTUN: Sway + awww (container), Hyprland + hyprpaper (Task 12 environment). `MemoryPeak` per run flat; every journal error has a known cause.
5. Daemon check: PSS and CPU of `awww-daemon` or `hyprpaper` every minute for 24 h, against a 24 h control run that sets a picture the same number of times with `awww img` or `hyprctl hyprpaper wallpaper` alone. Pass: no growth beyond the control; less than 1 % of one core on average. Growth in the control (hyprpaper #383): record it, link it in the README. A backend that fails the mode A gate uses mode B: set its `labelMode` to `'unchanged'` with a unit test.

- [ ] **Step 1: Copy and adapt** `tests/leak/`; port `test-summarize.js` and `test-soak.js`; run `tests/run.sh`. Expected: PASS.
- [ ] **Step 2: Run checks 1 to 3.** Record numbers and machine load in the resources decision.
- [ ] **Step 3: Start the 24 h runs** (checks 4 and 5, with controls) in the background. Do Task 14 steps 1 to 3 while they run.
- [ ] **Step 4: Record the results.** Expected: all pass, or each failure has a decision in the record.
- [ ] **Step 5: Commit** `test: add the resource and leak checks with results`.
- [ ] **Step 6: PR 3.** Review, open PR `feat/integration`, `watch-prs`.

---

### Task 14: README, screenshots, release, sibling READMEs

**Files:**
- Create: `README.md`, `docs/images/wayland-air-raid-map.png`
- Modify: `~/Work/map/README.md`, `~/Work/gnome-air-raid-map/README.md` (separate branches and PRs in those repositories)

README content (STE): what it does; supported compositors and backends with tested versions (from Tasks 11 to 13); disabled pairs; swaybg: not supported and how to change to awww; install, the start-line message, `--add-start-line`, uninstall; Fedora and Debian: not tested, awww not packaged; resource numbers; credits (FullyRealist/LivelyAirRaidAlert, NEPTUN attribution and API terms); links to the Plasma and GNOME projects.

- [ ] **Step 1: Take the screenshot** with `grim` in the Sway container at 1920×1080.
- [ ] **Step 2: Write the README.**
- [ ] **Step 3: Sibling READMEs:** Plasma README names the GNOME project and this project; GNOME README links to this project. One PR in each repository, each through `watch-prs`.
- [ ] **Step 4: PR 4.** Review, open PR `docs/release`, `watch-prs`. After merge: tag `v0.1.0` on the merge commit and push the tag.
- [ ] **Step 5: Update the memory file** of the project with the release and open items.
