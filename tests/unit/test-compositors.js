// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';
import {test, run, assertEqual, assertDeepEqual, assertTrue, assertThrows, assertRejects} from '../lib/assert.js';
import * as hyprland from '../../compositors/hyprland.js';
import * as sway from '../../compositors/sway.js';
import * as niri from '../../compositors/niri.js';
import {detectCompositor, readMonitors} from '../../compositors/index.js';

function fixture(file) {
    const path = GLib.build_filenamev([GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'fixtures', 'outputs', file]);
    return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
}

function fakeRunner(result) {
    const runner = {calls: [], run: async argv => { runner.calls.push(argv); return result; }};
    return runner;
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

run();
