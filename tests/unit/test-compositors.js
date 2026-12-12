// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';
import {test, run, assertEqual, assertDeepEqual, assertTrue, assertThrows, assertRejects} from '../lib/assert.js';
import {fakeRunner as tableRunner} from '../lib/fake-runner.js';
import * as hyprland from '../../compositors/hyprland.js';
import * as sway from '../../compositors/sway.js';
import * as niri from '../../compositors/niri.js';
import {detectCompositor, readMonitors, socketLive} from '../../compositors/index.js';
import {sessionEnded} from '../../updater/run.js';
import {removeTree} from '../lib/files.js';
import {fullSocket, unixSocket} from '../lib/sockets.js';

const fakeRunner = result => tableRunner([[/./, result]]);

function fixture(file) {
    const path = GLib.build_filenamev([GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'fixtures', 'outputs', file]);
    return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
}

for (const [name, mod] of [['hyprland', hyprland], ['sway', sway], ['niri', niri]]) {
    test(`${name}: rotated fractional monitor keeps physical size`, () =>
        assertDeepEqual(mod.parse(fixture(`${name}-two.json`)), [
            {name: 'DP-1', width: 1440, height: 2560, scale: 1.25},
            {name: 'eDP-1', width: 1920, height: 1200, scale: 1.5}]));
    test(`${name}: disabled output is skipped`, () =>
        assertTrue(!mod.parse(fixture(`${name}-two.json`)).some(m => m.name === 'HDMI-A-1')));
    test(`${name}: bad JSON throws`, () => assertThrows(() => mod.parse('{')));
}

test('commands', () => {
    assertDeepEqual(hyprland.command, ['hyprctl', '-j', 'monitors']);
    assertDeepEqual(sway.command, ['swaymsg', '-r', '-t', 'get_outputs']);
    assertDeepEqual(niri.command, ['niri', 'msg', '--json', 'outputs']);
});
test('detect order: hyprland first', () =>
    assertEqual(detectCompositor({HYPRLAND_INSTANCE_SIGNATURE: 'x', SWAYSOCK: '/s'}).name, 'hyprland'));
test('detect: sway, then niri', () => {
    assertEqual(detectCompositor({SWAYSOCK: '/s', NIRI_SOCKET: '/n'}).name, 'sway');
    assertEqual(detectCompositor({NIRI_SOCKET: '/n'}).name, 'niri');
});
test('detect: none', () => assertEqual(detectCompositor({}), null));
test('detect: a stale Hyprland variable loses to a compositor whose socket exists', () => {
    const env = {XDG_RUNTIME_DIR: '/run/user/1000', HYPRLAND_INSTANCE_SIGNATURE: 'old', SWAYSOCK: '/s', NIRI_SOCKET: '/n'};
    assertEqual(detectCompositor(env, path => path === '/n').name, 'niri');
    assertEqual(detectCompositor(env, path => path === '/s' || path === '/n').name, 'sway');
});
test('detect: no socket exists gives the first compositor that is set', () => {
    const env = {XDG_RUNTIME_DIR: '/run/user/1000', HYPRLAND_INSTANCE_SIGNATURE: 'old', SWAYSOCK: '/s'};
    assertEqual(detectCompositor(env, () => false).name, 'hyprland');
});
test('detect: the default check uses the file system', () => {
    const dir = GLib.dir_make_tmp('sock-XXXXXX');
    GLib.file_set_contents(`${dir}/niri.sock`, '');
    const env = {XDG_RUNTIME_DIR: dir, HYPRLAND_INSTANCE_SIGNATURE: 'gone', NIRI_SOCKET: `${dir}/niri.sock`};
    assertEqual(detectCompositor(env).name, 'niri');
});
test('socketLive: no file, a regular file, a closed socket, a listening socket', () => {
    const dir = GLib.dir_make_tmp('sock-XXXXXX');
    try {
        assertEqual(socketLive(`${dir}/none.sock`), false);
        GLib.file_set_contents(`${dir}/file.sock`, '');
        assertEqual(socketLive(`${dir}/file.sock`), true, 'a regular file counts as live');
        unixSocket(`${dir}/closed.sock`, false);
        assertTrue(GLib.file_test(`${dir}/closed.sock`, GLib.FileTest.EXISTS), 'the socket file stays');
        assertEqual(socketLive(`${dir}/closed.sock`), false);
        const listener = unixSocket(`${dir}/live.sock`, true);
        try {
            assertEqual(socketLive(`${dir}/live.sock`), true);
        } finally {
            listener.close();
        }
    } finally {
        removeTree(dir);
    }
});
test('socketLive: an error other than NOT_FOUND when it reads the file counts as live', () => {
    const dir = GLib.dir_make_tmp('sock-XXXXXX');
    try {
        // A name of 300 bytes: lstat fails with ENAMETOOLONG (FILENAME_TOO_LONG), not ENOENT.
        assertEqual(socketLive(`${dir}/${'n'.repeat(300)}`), true, 'a file name that is too long');
        // A path through a regular file: lstat fails with ENOTDIR (NOT_DIRECTORY).
        GLib.file_set_contents(`${dir}/file`, '');
        assertEqual(socketLive(`${dir}/file/x.sock`), true, 'a path through a regular file');
    } finally {
        removeTree(dir);
    }
});
test('socketLive: a full accept queue (WOULD_BLOCK) counts as live', () => {
    const dir = GLib.dir_make_tmp('sock-XXXXXX');
    const full = fullSocket(`${dir}/full.sock`);
    try {
        assertEqual(socketLive(`${dir}/full.sock`), true);
    } finally {
        full.close();
        removeTree(dir);
    }
});
test('detect: a crashed Hyprland (closed socket) loses to a live Sway; the session runs', () => {
    const dir = GLib.dir_make_tmp('sock-XXXXXX');
    GLib.mkdir_with_parents(`${dir}/hypr/old`, 0o700);
    unixSocket(`${dir}/hypr/old/.socket.sock`, false);
    const listener = unixSocket(`${dir}/sway.sock`, true);
    try {
        const env = {XDG_RUNTIME_DIR: dir, HYPRLAND_INSTANCE_SIGNATURE: 'old', SWAYSOCK: `${dir}/sway.sock`};
        const compositor = detectCompositor(env);
        assertEqual(compositor.name, 'sway');
        assertEqual(sessionEnded(compositor, env), false);
    } finally {
        listener.close();
        removeTree(dir);
    }
});
test('detect: a crashed Sway (closed socket) loses to a live niri; the session runs', () => {
    const dir = GLib.dir_make_tmp('sock-XXXXXX');
    unixSocket(`${dir}/sway.sock`, false);
    const listener = unixSocket(`${dir}/niri.sock`, true);
    try {
        const env = {SWAYSOCK: `${dir}/sway.sock`, NIRI_SOCKET: `${dir}/niri.sock`};
        const compositor = detectCompositor(env);
        assertEqual(compositor.name, 'niri');
        assertEqual(sessionEnded(compositor, env), false);
    } finally {
        listener.close();
        removeTree(dir);
    }
});
test('hyprland socket path', () => assertEqual(hyprland.socketPath(
    {XDG_RUNTIME_DIR: '/run/user/1000', HYPRLAND_INSTANCE_SIGNATURE: 'abc'}), '/run/user/1000/hypr/abc/.socket.sock'));
test('sway and niri socket paths', () => {
    assertEqual(sway.socketPath({SWAYSOCK: '/s'}), '/s');
    assertEqual(niri.socketPath({NIRI_SOCKET: '/n'}), '/n');
    assertEqual(sway.socketPath({}), null);
});
test('readMonitors: returns parsed monitors and runs the command', async () => {
    const runner = fakeRunner({status: 0, stdout: fixture('sway-two.json'), stderr: ''});
    const monitors = await readMonitors(sway, runner, {});
    assertEqual(monitors.length, 2);
    assertDeepEqual(runner.calls, [sway.command]);
});
test('readMonitors: zero enabled monitors throws', async () => {
    const runner = fakeRunner({status: 0, stdout: JSON.stringify([{name: 'X', disabled: true}]), stderr: ''});
    await assertRejects(readMonitors(hyprland, runner, {}), /no enabled monitors/);
});
// A compositor whose parse gives list as it is.
const rawCompositor = list => ({name: 'raw', command: ['raw'], parse: () => list});
const GOOD = {name: 'DP-1', width: 1920, height: 1080, scale: 1.25};
test('readMonitors: invalid monitors are dropped', async () => {
    const bad = [
        {...GOOD, name: ''}, {...GOOD, name: 7}, {...GOOD, width: 0}, {...GOOD, height: 1080.5},
        {...GOOD, width: '1920'}, {...GOOD, scale: 0}, {...GOOD, scale: NaN}, {...GOOD, scale: Infinity},
        {...GOOD, scale: undefined}, null, 'DP-2'];
    assertDeepEqual(await readMonitors(rawCompositor([...bad, GOOD]), fakeRunner({status: 0}), {}), [GOOD]);
});
test('readMonitors: only invalid monitors is no enabled monitor', async () =>
    assertRejects(readMonitors(rawCompositor([{...GOOD, scale: -1}]), fakeRunner({status: 0}), {}), /^raw: no enabled monitors$/));
test('readMonitors: non-zero exit throws with stderr', async () => {
    const runner = fakeRunner({status: 1, stdout: '', stderr: ' boom\n'});
    await assertRejects(readMonitors(niri, runner, {}), /niri msg --json outputs.*boom/);
});
test('readMonitors: bad JSON throws', async () => {
    const runner = fakeRunner({status: 0, stdout: '{', stderr: ''});
    await assertRejects(readMonitors(hyprland, runner, {}), /hyprctl/);
});
test('readMonitors: override runs no command', async () => {
    const runner = fakeRunner({status: 0, stdout: '', stderr: ''});
    const monitors = await readMonitors(hyprland, runner, {AIR_RAID_MAP_DISPLAY: '1920x1080@1,3840x2160@2'});
    assertDeepEqual(monitors, [
        {name: 'OUT-1', width: 1920, height: 1080, scale: 1},
        {name: 'OUT-2', width: 3840, height: 2160, scale: 2}]);
    assertEqual(runner.calls.length, 0);
});
test('readMonitors: override keeps exact physical size', async () => {
    const runner = fakeRunner({});
    assertDeepEqual(await readMonitors(hyprland, runner, {AIR_RAID_MAP_DISPLAY: '1921x1081@1.5'}),
        [{name: 'OUT-1', width: 1921, height: 1081, scale: 1.5}]);
});
test('readMonitors: bad override throws', async () => {
    await assertRejects(readMonitors(hyprland, fakeRunner({}), {AIR_RAID_MAP_DISPLAY: 'nonsense'}), /Bad display override/);
});

const one = (w, h) => [w, h];
test('hyprland: transform 2 does not swap; 5 and 7 swap', () => {
    const at = t => hyprland.parse(JSON.stringify([{name: 'A', width: 1920, height: 1080, scale: 1, transform: t}]))[0];
    assertDeepEqual([at(2).width, at(2).height], one(1920, 1080));
    for (const t of [5, 7])
        assertDeepEqual([at(t).width, at(t).height], one(1080, 1920));
});
test('sway: captured from headless Sway 1.12 (rotated, fractional, disabled)', () =>
    assertDeepEqual(sway.parse(fixture('sway-captured.json')), [
        {name: 'HEADLESS-1', width: 1440, height: 2560, scale: 1.25},
        {name: 'HEADLESS-2', width: 1920, height: 1200, scale: 1.5}]));
test('hyprland: captured from Hyprland 0.57.2 in a QEMU VM (rotated, fractional, disabled)', () =>
    assertDeepEqual(hyprland.parse(fixture('hyprland-captured.json')), [
        {name: 'Virtual-1', width: 1200, height: 1920, scale: 1.25},
        {name: 'HEADLESS-2', width: 3840, height: 2160, scale: 2}]));
test('niri: captured from niri 26.04 nested in headless Sway (winit, scale 2, Flipped180)', () =>
    assertDeepEqual(niri.parse(fixture('niri-captured.json')), [
        {name: 'winit', width: 3840, height: 2160, scale: 2}]));
test('sway: transform 180 does not swap; flipped-90 and flipped-270 swap', () => {
    const at = t => sway.parse(JSON.stringify([{name: 'A', active: true, scale: 1, transform: t,
        current_mode: {width: 1920, height: 1080}}]))[0];
    assertDeepEqual([at('180').width, at('180').height], one(1920, 1080));
    for (const t of ['flipped-90', 'flipped-270'])
        assertDeepEqual([at(t).width, at(t).height], one(1080, 1920));
});
test('niri: transform 180 does not swap; Flipped90 and Flipped270 swap', () => {
    const at = t => niri.parse(JSON.stringify({A: {name: 'A', current_mode: 0, modes: [{width: 1920, height: 1080}],
        logical: {scale: 1, transform: t}}}))[0];
    assertDeepEqual([at('180').width, at('180').height], one(1920, 1080));
    for (const t of ['Flipped90', 'Flipped270'])
        assertDeepEqual([at(t).width, at(t).height], one(1080, 1920));
});

run();
