// SPDX-License-Identifier: MIT
import {test, run, assertDeepEqual, assertEqual} from '../lib/assert.js';
import {fakeRunner} from '../lib/fake-runner.js';
import {startLine} from '../../updater/startline.js';
import {runCli} from '../../updater/install-cli.js';

const HOME = '/home/u';
const CMD = `${HOME}/.local/share/wayland-air-raid-map/start`;
const base = {compositor: 'sway', hyprlandVersion: null, targetActive: false, managerEnv: {}, configText: '', home: HOME, cmd: CMD};
const go = o => startLine({...base, ...o});

test('target active needs no line', () => assertDeepEqual(
    go({targetActive: true, managerEnv: {SWAYSOCK: '/run/s'}}),
    {needed: false, reason: 'graphical-session.target is active; the timer starts with it'}));
test('target active but variable missing needs a line', () => {
    const r = go({targetActive: true, managerEnv: {WAYLAND_DISPLAY: 'wayland-1'}});
    assertEqual(r.needed, true);
});
test('hyprland 0.57 uses lua', () => assertDeepEqual(go({compositor: 'hyprland', hyprlandVersion: '0.57.0'}),
    {needed: true, file: `${HOME}/.config/hypr/hyprland.lua`, present: false,
        line: `hl.on("hyprland.start", function() hl.exec_cmd("${CMD}") end)`}));
test('hyprland 0.55 and null use lua', () => {
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.55.1'}).file, `${HOME}/.config/hypr/hyprland.lua`);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: null}).file, `${HOME}/.config/hypr/hyprland.lua`);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: 'junk'}).file, `${HOME}/.config/hypr/hyprland.lua`);
});
test('hyprland 0.54 uses exec-once', () => assertDeepEqual(go({compositor: 'hyprland', hyprlandVersion: '0.54.2'}),
    {needed: true, file: `${HOME}/.config/hypr/hyprland.conf`, present: false, line: `exec-once = ${CMD}`}));
test('sway line', () => assertDeepEqual(go({}),
    {needed: true, file: `${HOME}/.config/sway/config`, present: false, line: `exec ${CMD}`}));
test('niri line', () => assertDeepEqual(go({compositor: 'niri'}),
    {needed: true, file: `${HOME}/.config/niri/config.kdl`, present: false, line: `spawn-at-startup "${CMD}"`}));
test('configHome and NIRI_CONFIG move the file', () => {
    assertEqual(go({configHome: '/x/cfg'}).file, '/x/cfg/sway/config');
    assertEqual(go({compositor: 'niri', niriConfig: '/n/c.kdl'}).file, '/n/c.kdl');
});
test('line already present', () => {
    assertEqual(go({configText: `set $a 1\nexec ${CMD}\n`}).present, true);
    assertEqual(go({compositor: 'niri', configText: `spawn-at-startup "${CMD}" // go\n`}).present, true);
});
test('commented line is not present', () => {
    assertEqual(go({configText: `# exec ${CMD}\n`}).present, false);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.57.0', configText: `-- hl.exec_cmd("${CMD}")\n`}).present, false);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.54.0', configText: `  # exec-once = ${CMD}\n`}).present, false);
    assertEqual(go({compositor: 'niri', configText: `// spawn-at-startup "${CMD}"\n`}).present, false);
    assertEqual(go({compositor: 'niri', configText: `/- spawn-at-startup "${CMD}"\n`}).present, false);
});

// install-cli through runCli
const out = r => JSON.parse(r.stdout);
const opts = (env, table, extra = {}) => ({env, runner: fakeRunner(table), procNames: new Set(), readFile: () => null, ...extra});

test('cli detect', async () => {
    const r = await runCli(['detect'], opts({SWAYSOCK: '/s'}, [], {procNames: new Set(['awww-daemon'])}));
    assertEqual(r.status, 0);
    assertDeepEqual(out(r), {compositor: 'sway', backend: 'awww'});
});
test('cli detect without compositor fails on stderr', async () => {
    const r = await runCli(['detect'], opts({}, []));
    assertEqual(r.status, 1);
    assertEqual(r.stderr.startsWith('wayland-air-raid-map: '), true);
    assertEqual(r.stderr.includes('\n'), false);
});
test('cli unknown command fails', async () => assertEqual((await runCli(['nope'], opts({}, []))).status, 1));
test('cli startline for sway, config missing', async () => {
    const r = await runCli(['startline'], opts({SWAYSOCK: '/s', HOME}, [
        [/^systemctl --user is-active/, {status: 3, stdout: 'inactive\n'}],
        [/^systemctl --user show-environment/, {stdout: 'FOO=bar\n'}],
    ]));
    assertEqual(r.status, 0);
    assertDeepEqual(out(r), {needed: true, file: `${HOME}/.config/sway/config`, line: `exec ${CMD}`, present: false});
});
test('cli startline needed false when target is active', async () => {
    const r = await runCli(['startline'], opts({NIRI_SOCKET: '/n', HOME}, [
        [/is-active/, {stdout: 'active\n'}],
        [/show-environment/, {stdout: 'NIRI_SOCKET=/n\nWAYLAND_DISPLAY=wayland-1\n'}],
    ]));
    assertEqual(out(r).needed, false);
});
test('cli startline hyprland reads version, XDG_CONFIG_HOME, and config text', async () => {
    const read = [];
    const r = await runCli(['startline'], opts({HYPRLAND_INSTANCE_SIGNATURE: 'x', HOME, XDG_CONFIG_HOME: '/cfg'}, [
        [/is-active/, {status: 3, stdout: 'inactive\n'}],
        [/show-environment/, {stdout: ''}],
        [/hyprctl version -j/, {stdout: '{"tag":"v0.54.1"}'}],
    ], {readFile: p => { read.push(p); return `exec-once = ${CMD}\n`; }}));
    assertDeepEqual(out(r), {needed: true, file: '/cfg/hypr/hyprland.conf', line: `exec-once = ${CMD}`, present: true});
    assertDeepEqual(read, ['/cfg/hypr/hyprland.conf']);
});
test('cli startline hyprland: failed hyprctl means lua', async () => {
    const r = await runCli(['startline'], opts({HYPRLAND_INSTANCE_SIGNATURE: 'x', HOME}, [
        [/is-active/, {status: 3}], [/show-environment/, {}], [/hyprctl version/, {status: 1}],
    ]));
    assertEqual(out(r).file, `${HOME}/.config/hypr/hyprland.lua`);
});
test('cli save includes the backend name', async () => {
    const r = await runCli(['save'], opts({SWAYSOCK: '/s'}, [
        [/^awww query/, {stdout: ': eDP-1: 1920x1080, scale: 1, currently displaying: image: /p/a.png\n'}],
    ], {procNames: new Set(['awww-daemon'])}));
    assertEqual(r.status, 0);
    assertEqual(out(r).backend, 'awww');
    assertEqual(typeof out(r).outputs, 'object');
});
test('cli restore refuses another backend', async () => {
    const r = await runCli(['restore', '/f.json'], opts({SWAYSOCK: '/s'}, [], {
        procNames: new Set(['awww-daemon']), readFile: () => '{"backend":"hyprpaper","outputs":{}}'}));
    assertEqual(r.status, 1);
    assertEqual(/hyprpaper/.test(r.stderr) && /awww/.test(r.stderr), true);
});
test('cli restore calls the backend', async () => {
    const runner = fakeRunner([[/^awww img/, {}]]);
    const r = await runCli(['restore', '/f.json'], {env: {SWAYSOCK: '/s'}, runner, procNames: new Set(['awww-daemon']),
        readFile: () => '{"backend":"awww","outputs":{"eDP-1":"/etc/hostname"}}'});
    assertEqual(r.status, 0);
    assertEqual(runner.calls.some(c => c[0] === 'awww' && c.includes("/etc/hostname")), true);
});
test('cli restore without a file or with bad JSON fails', async () => {
    assertEqual((await runCli(['restore'], opts({SWAYSOCK: '/s'}, [], {procNames: new Set(['awww-daemon'])}))).status, 1);
    assertEqual((await runCli(['restore', '/f'], opts({SWAYSOCK: '/s'}, [], {procNames: new Set(['awww-daemon']), readFile: () => '{x'}))).status, 1);
});

run();
