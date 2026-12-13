// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {test, run, assertDeepEqual, assertEqual} from '../lib/assert.js';
import {fakeRunner} from '../lib/fake-runner.js';
import {startLine} from '../../updater/startline.js';
import {runCli} from '../../updater/install-cli.js';
import {canonicalPath} from '../../updater/paths.js';
import {removeTree} from '../lib/files.js';

const HOME = '/home/u';
const CMD = `${HOME}/.local/share/wayland-air-raid-map/start`;
const base = {compositor: 'sway', hyprlandVersion: null, targetActive: false, managerEnv: {}, configText: '', home: HOME, cmd: CMD};
const go = o => startLine({...base, ...o});
const MARKER = {hash: '# added by wayland-air-raid-map', lua: '-- added by wayland-air-raid-map', kdl: '// added by wayland-air-raid-map'};

test('target active needs no line', () => assertDeepEqual(
    go({targetActive: true, managerEnv: {SWAYSOCK: '/run/s'}}),
    {needed: false, reason: 'graphical-session.target is active; the timer starts with it'}));
test('target active but variable missing needs a line', () => {
    const r = go({targetActive: true, managerEnv: {WAYLAND_DISPLAY: 'wayland-1'}});
    assertEqual(r.needed, true);
});
test('hyprland 0.57 uses lua', () => assertDeepEqual(go({compositor: 'hyprland', hyprlandVersion: '0.57.0'}),
    {needed: true, marker: MARKER.lua, file: `${HOME}/.config/hypr/hyprland.lua`, present: false,
        line: `hl.on("hyprland.start", function() hl.exec_cmd("${CMD}") end)`}));
test('hyprland 0.55 and null use lua', () => {
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.55.1'}).file, `${HOME}/.config/hypr/hyprland.lua`);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: null}).file, `${HOME}/.config/hypr/hyprland.lua`);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: 'junk'}).file, `${HOME}/.config/hypr/hyprland.lua`);
});
test('hyprland 0.54 uses exec-once', () => assertDeepEqual(go({compositor: 'hyprland', hyprlandVersion: '0.54.2'}),
    {needed: true, marker: MARKER.hash, file: `${HOME}/.config/hypr/hyprland.conf`, present: false, line: `exec-once = ${CMD}`}));
test('sway line', () => assertDeepEqual(go({}),
    {needed: true, marker: MARKER.hash, file: `${HOME}/.config/sway/config`, present: false, line: `exec ${CMD}`}));
test('niri line', () => assertDeepEqual(go({compositor: 'niri'}),
    {needed: true, marker: MARKER.kdl, file: `${HOME}/.config/niri/config.kdl`, present: false, line: `spawn-at-startup "${CMD}"`}));
test('configHome and NIRI_CONFIG move the file', () => {
    assertEqual(go({configHome: '/x/cfg'}).file, '/x/cfg/sway/config');
    assertEqual(go({compositor: 'niri', niriConfig: '/n/c.kdl'}).file, '/n/c.kdl');
});
test('line already present', () => {
    assertEqual(go({configText: `set $a 1\nexec ${CMD}\n`}).present, true);
});
test('commented line is not present', () => {
    assertEqual(go({configText: `# exec ${CMD}\n`}).present, false);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.54.0', configText: `  # exec-once = ${CMD}\n`}).present, false);
});

// Quoting (review round 1)
const odd = {space: '/home/a b', dquote: '/home/a"b', squote: "/home/a'b", backslash: '/home/a\\b'};
const startOf = home => `${home}/.local/share/wayland-air-raid-map/start`;
const build = (compositor, home, hyprlandVersion = null) => startLine({...base, compositor, hyprlandVersion, home, cmd: startOf(home)});
test('sway and hyprland.conf quote with single quotes', () => {
    assertEqual(build('sway', '/home/a b').line, "exec '/home/a b/.local/share/wayland-air-raid-map/start'");
    assertEqual(build('sway', "/home/a'b").line, "exec '/home/a'\\''b/.local/share/wayland-air-raid-map/start'");
    assertEqual(build('sway', '/home/a"b').line, "exec '/home/a\"b/.local/share/wayland-air-raid-map/start'");
    assertEqual(build('sway', '/home/a\\b').line, "exec '/home/a\\b/.local/share/wayland-air-raid-map/start'");
    assertEqual(build('hyprland', '/home/a b', '0.54.0').line, "exec-once = '/home/a b/.local/share/wayland-air-raid-map/start'");
    assertEqual(build('hyprland', "/home/a'b", '0.54.0').line, "exec-once = '/home/a'\\''b/.local/share/wayland-air-raid-map/start'");
    assertEqual(build('hyprland', '/home/a"b', '0.54.0').line, "exec-once = '/home/a\"b/.local/share/wayland-air-raid-map/start'");
    assertEqual(build('hyprland', '/home/a\\b', '0.54.0').line, "exec-once = '/home/a\\b/.local/share/wayland-air-raid-map/start'");
});
test('lua shell-quotes then escapes; KDL only escapes', () => {
    const tail = '.local/share/wayland-air-raid-map/start';
    const lua = home => build('hyprland', home, '0.57.0').line;
    const wrap = inner => `hl.on("hyprland.start", function() hl.exec_cmd("${inner}") end)`;
    assertEqual(lua('/home/a b'), wrap(`'/home/a b/${tail}'`));
    assertEqual(lua('/home/a"b'), wrap(`'/home/a\\"b/${tail}'`));
    assertEqual(lua('/home/a\\b'), wrap(`'/home/a\\\\b/${tail}'`));
    assertEqual(lua("/home/a'b"), wrap(`'/home/a'\\\\''b/${tail}'`));
    assertEqual(lua('/home/ab'), wrap(`/home/ab/${tail}`));
    assertEqual(build('niri', '/home/a"b').line, 'spawn-at-startup "/home/a\\"b/.local/share/wayland-air-raid-map/start"');
    assertEqual(build('niri', '/home/a\\b').line, 'spawn-at-startup "/home/a\\\\b/.local/share/wayland-air-raid-map/start"');
    assertEqual(build('niri', '/home/a b').line, 'spawn-at-startup "/home/a b/.local/share/wayland-air-raid-map/start"');
    assertEqual(build('niri', '/home/a$b').needed, true);
});
test('parser characters are refused for sway and hyprland.conf', () => {
    for (const ch of ['$', '#', '`']) {
        for (const [c, v] of [['sway', null], ['hyprland', '0.54.0']]) {
            let message = '';
            try { build(c, `/home/a${ch}b`, v); } catch (e) { message = e.message; }
            assertEqual(message, `The install path contains a character that the compositor config cannot hold: ${ch}`, `${c} ${ch}`);
        }
    }
});
test('a user-written double-quoted path is present', () => {
    const h = '/home/a b';
    assertEqual(startLine({...base, home: h, cmd: startOf(h), configText: `exec "${startOf(h)}"\n`}).present, true);
    assertEqual(startLine({...base, compositor: 'hyprland', hyprlandVersion: '0.54.0', home: h, cmd: startOf(h), configText: `exec-once = "${startOf(h)}"\n`}).present, true);
});
test('a generated line is found as present, in every form', () => {
    for (const home of Object.values(odd)) {
        for (const [c, v] of [['sway', null], ['hyprland', '0.54.0']]) {
            const r = build(c, home, v);
            const again = startLine({...base, compositor: c, hyprlandVersion: v, home, cmd: startOf(home), configText: `${r.line}\n`});
            assertEqual(again.present, true, `${c} ${home}`);
        }
    }
});
test('a control character in the path throws', () => {
    let message = '';
    try { build('sway', '/home/a\nb'); } catch (e) { message = e.message; }
    assertEqual(message, `The install path contains a control character: ${startOf('/home/a\nb')}`);
    let threw = false;
    try { build('niri', '/home/a\tb'); } catch (e) { threw = true; }
    assertEqual(threw, true);
});
test('comment markers inside the path are not comments', () => {
    const s = '/home/a-b';
    assertEqual(startLine({...base, home: s, cmd: startOf(s), configText: `exec '${startOf(s)}'`}).present, true);
});
test('a command that only starts with the path does not match', () => {
    assertEqual(go({configText: `exec ${CMD}-old\n`}).present, false);
    assertEqual(go({configText: `exec ${CMD}x\n`}).present, false);
    assertEqual(go({configText: `exec ${CMD}\n`}).present, true);
    assertEqual(go({configText: `exec ${CMD}; foo\n`}).present, false);
});
test('CRLF config', () => {
    assertEqual(go({configText: `set $a 1\r\nexec ${CMD}\r\n`}).present, true);
    assertEqual(go({configText: `# exec ${CMD}\r\n`}).present, false);
});
test('version forms', () => {
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.55.0-beta'}).file, `${HOME}/.config/hypr/hyprland.lua`);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.9.4'}).file, `${HOME}/.config/hypr/hyprland.conf`);
});

// install-cli through runCli
const out = r => JSON.parse(r.stdout);
// live: the socket check of detect (socketLive); the test sockets do not exist.
const opts = (env, table, extra = {}) => ({env, runner: fakeRunner(table), procNames: new Set(), readFile: () => null,
    live: () => true, ...extra});

test('cli detect', async () => {
    const r = await runCli(['detect'], opts({SWAYSOCK: '/s'}, [], {procNames: new Set(['awww-daemon'])}));
    assertEqual(r.status, 0);
    assertDeepEqual(out(r), {compositor: 'sway', backend: 'awww', covers: [], fade: false});
    assertEqual(r.stderr, '');
});
test('cli detect: swaybg or hyprpaper next to awww is a warning, not a failure', async () => {
    const r = await runCli(['detect'], opts({SWAYSOCK: '/s'}, [], {procNames: new Set(['awww-daemon', 'swaybg'])}));
    assertEqual(r.status, 0);
    assertDeepEqual(out(r), {compositor: 'sway', backend: 'awww', covers: ['swaybg'], fade: false});
    assertEqual(/^wayland-air-raid-map: warning: swaybg runs too: /.test(r.stderr), true, r.stderr);
});
test('cli disabled-pairs gives BACKEND_DISABLED for failed.sh', async () => {
    const r = await runCli(['disabled-pairs'], opts({}, []));
    assertEqual(r.status, 0);
    assertEqual(r.stdout, '');
});
// hyprpaper 0.8.5 shows a fade at each change of the map. detect refuses it, unless
// the install gives --allow-hyprpaper-fade.
const HYPRLAND_ENV = {HYPRLAND_INSTANCE_SIGNATURE: 'sig', XDG_RUNTIME_DIR: '/run/user/1'};
const HYPRPAPER_085 = [[/^hyprpaper --version$/, {stdout: 'hyprpaper v0.8.5\n'}], [/^pacman -Q hyprpaper-git$/, {status: 1}]];
const HYPRPAPER_GIT = [[/^hyprpaper --version$/, {stdout: 'hyprpaper v0.8.5\n'}],
    [/^pacman -Q hyprpaper-git$/, {stdout: 'hyprpaper-git 0.8.5.r6.gc642b41-1\n'}]];
const REFUSAL = 'hyprpaper 0.8.5 shows a short fade at each change of the map. Choose one: install hyprpaper-git ' +
    'from the AUR, or wait for a hyprpaper release after 0.8.5; run ./install.sh --allow-hyprpaper-fade to accept ' +
    'the fade; or use awww (start awww-daemon). See the README.';
test('cli detect refuses hyprpaper 0.8.5 without --allow-hyprpaper-fade', async () => {
    const r = await runCli(['detect'], opts(HYPRLAND_ENV, HYPRPAPER_085, {procNames: new Set(['hyprpaper'])}));
    assertDeepEqual(r, {status: 1, stdout: '', stderr: `wayland-air-raid-map: ${REFUSAL}`});
});
test('cli detect accepts hyprpaper 0.8.5 with --allow-hyprpaper-fade', async () => {
    const r = await runCli(['detect', '--allow-hyprpaper-fade'],
        opts(HYPRLAND_ENV, HYPRPAPER_085, {procNames: new Set(['hyprpaper'])}));
    assertEqual(r.status, 0, r.stderr);
    assertDeepEqual(out(r), {compositor: 'hyprland', backend: 'hyprpaper', covers: [], fade: true, detail: 'hyprpaper 0.8.5'});
});
test('cli detect accepts hyprpaper-git 0.8.5.r6 with no fade', async () => {
    for (const args of [['detect'], ['detect', '--allow-hyprpaper-fade']]) {
        const r = await runCli(args, opts(HYPRLAND_ENV, HYPRPAPER_GIT, {procNames: new Set(['hyprpaper'])}));
        assertEqual(r.status, 0, r.stderr);
        assertDeepEqual(out(r), {compositor: 'hyprland', backend: 'hyprpaper', covers: [], fade: false});
    }
});
// hyprpaper-git is installed, but the running hyprpaper is the old binary (the exe link
// ends in " (deleted)"). detect gives the pid to the check.
test('cli detect refuses a running hyprpaper whose binary was replaced', async () => {
    const procDir = GLib.dir_make_tmp('proc-XXXXXX');
    GLib.mkdir_with_parents(`${procDir}/42`, 0o755);
    Gio.File.new_for_path(`${procDir}/42/exe`).make_symbolic_link('/usr/bin/hyprpaper (deleted)', null);
    const r = await runCli(['detect'], opts(HYPRLAND_ENV, HYPRPAPER_GIT,
        {procNames: new Set(['hyprpaper']), hyprpaperPid: 42, procDir}));
    assertEqual(r.status, 1);
    assertEqual(r.stderr.startsWith('wayland-air-raid-map: hyprpaper (updated, not restarted) shows a short fade'), true, r.stderr);
});
test('cli detect refuses an unknown argument', async () => {
    const r = await runCli(['detect', '--nope'], opts(HYPRLAND_ENV, HYPRPAPER_GIT, {procNames: new Set(['hyprpaper'])}));
    assertEqual(r.status, 1);
    assertEqual(r.stderr, 'wayland-air-raid-map: detect: unknown argument --nope. Use --allow-hyprpaper-fade.');
});
// The uninstall must put the wallpaper back also when the hyprpaper has no fix.
test('restore works on hyprpaper 0.8.5 without the marker', async () => {
    const shown = canonicalPath('/etc/hostname');
    const runner = fakeRunner([...HYPRPAPER_085, [/^hyprctl hyprpaper wallpaper/, {}],
        [/^hyprctl hyprpaper listactive$/, {stdout: `eDP-1: ${shown}\n`}]]);
    const options = {env: HYPRLAND_ENV, runner, procNames: new Set(['hyprpaper']),
        readFile: () => '{"backend":"hyprpaper","outputs":{"eDP-1":"/etc/hostname"}}'};
    const restored = await runCli(['restore', '/f.json', '/run/user/1/wayland-air-raid-map'], options);
    assertEqual(restored.status, 0, restored.stderr);
    assertDeepEqual(out(restored), {restored: ['eDP-1'], cleared: []});
    const cleared = await runCli(['clear-own', '/run/user/1/wayland-air-raid-map'], options);
    assertEqual(cleared.status, 0, cleared.stderr);
    assertDeepEqual(out(cleared), {cleared: []});
    assertEqual(runner.calls.some(c => c[0] === 'hyprpaper' || c[0] === 'pacman'), false, 'no version command');
});
// A shell of an earlier session (tmux, ssh) keeps the variable of a compositor that is
// gone. The install would import the dead socket into the manager; detect fails instead.
test('cli detect fails when the compositor socket is not live', async () => {
    const r = await runCli(['detect'], opts({SWAYSOCK: '/s'}, [], {procNames: new Set(['awww-daemon']), live: () => false}));
    assertDeepEqual(r, {status: 1, stdout: '',
        stderr: 'wayland-air-raid-map: the Sway socket is not live; run ./install.sh from a terminal in the running session'});
});
// No socket path (Hyprland without XDG_RUNTIME_DIR): the message names the variable.
test('cli detect names the missing variable when there is no socket path', async () => {
    const r = await runCli(['detect'], opts({HYPRLAND_INSTANCE_SIGNATURE: 'sig'}, [], {procNames: new Set(['awww-daemon'])}));
    assertDeepEqual(r, {status: 1, stdout: '',
        stderr: 'wayland-air-raid-map: cannot find the Hyprland socket: XDG_RUNTIME_DIR is not set'});
});
test('cli detect checks the socket path of the compositor', async () => {
    const seen = [];
    const r = await runCli(['detect'], opts({HYPRLAND_INSTANCE_SIGNATURE: 'sig', XDG_RUNTIME_DIR: '/run/user/1'}, [],
        {procNames: new Set(['awww-daemon']), live: path => { seen.push(path); return true; }}));
    assertEqual(r.status, 0, r.stderr);
    assertEqual(seen.at(-1), '/run/user/1/hypr/sig/.socket.sock');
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
    assertDeepEqual(out(r), {needed: true, marker: MARKER.hash, file: `${HOME}/.config/sway/config`, line: `exec ${CMD}`, present: false});
});
test('cli startline needed false when target is active', async () => {
    const r = await runCli(['startline'], opts({NIRI_SOCKET: '/n', HOME}, [
        [/is-active/, {stdout: 'active\n'}],
        [/show-environment/, {stdout: 'NIRI_SOCKET=/n\nWAYLAND_DISPLAY=wayland-1\n'}],
    ]));
    assertEqual(out(r).needed, false);
});
test('cli startline: the names after startline count as absent from the manager', async () => {
    const table = [[/is-active/, {stdout: 'active\n'}], [/show-environment/, {stdout: 'SWAYSOCK=/s\n'}]];
    const r = await runCli(['startline', 'WAYLAND_DISPLAY', 'SWAYSOCK'], opts({SWAYSOCK: '/s', HOME}, table));
    assertEqual(out(r).needed, true, 'SWAYSOCK imported by an earlier install');
    const other = await runCli(['startline', 'WAYLAND_DISPLAY'], opts({SWAYSOCK: '/s', HOME}, table));
    assertEqual(out(other).needed, false, 'another name only');
});
test('cli startline hyprland reads version, XDG_CONFIG_HOME, and config text', async () => {
    const read = [];
    const r = await runCli(['startline'], opts({HYPRLAND_INSTANCE_SIGNATURE: 'x', HOME, XDG_CONFIG_HOME: '/cfg'}, [
        [/is-active/, {status: 3, stdout: 'inactive\n'}],
        [/show-environment/, {stdout: ''}],
        [/hyprctl version -j/, {stdout: '{"tag":"v0.54.1"}'}],
    ], {readFile: p => { read.push(p); return `exec-once = ${CMD}\n`; }}));
    assertDeepEqual(out(r), {needed: true, marker: MARKER.hash, file: '/cfg/hypr/hyprland.conf', line: `exec-once = ${CMD}`, present: true});
    assertDeepEqual(read, ['/cfg/hypr/hyprland.conf']);
});
const capturedVersion = new TextDecoder().decode(GLib.file_get_contents(GLib.build_filenamev([
    GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'fixtures', 'hyprctl-version.json']))[1]);
test('cli startline hyprland: hyprctl version -j of Hyprland 0.57.2 means lua', async () => {
    const r = await runCli(['startline'], opts({HYPRLAND_INSTANCE_SIGNATURE: 'x', HOME}, [
        [/is-active/, {status: 3}], [/show-environment/, {}], [/hyprctl version -j/, {stdout: capturedVersion}],
    ]));
    assertEqual(out(r).file, `${HOME}/.config/hypr/hyprland.lua`);
    assertEqual(out(r).line, `hl.on("hyprland.start", function() hl.exec_cmd("${CMD}") end)`);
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
test('cli restore fails with one line when a saved picture is missing', async () => {
    const runner = fakeRunner([[/^awww img/, {}]]);
    const r = await runCli(['restore', '/f.json'], {env: {SWAYSOCK: '/s'}, runner, procNames: new Set(['awww-daemon']),
        readFile: () => '{"backend":"awww","outputs":{"eDP-1":"/etc/hostname","HDMI-A-1":"/media/usb/x.png"}}'});
    assertEqual(r.status, 1, 'a skipped output is a failure');
    assertEqual(r.stdout, '');
    assertEqual(r.stderr, 'wayland-air-raid-map: restored eDP-1; saved wallpaper missing for HDMI-A-1: /media/usb/x.png');
    assertEqual(runner.calls.some(c => c[0] === 'awww' && c.includes('/etc/hostname')), true, 'the other outputs are restored');
});
test('cli restore with no picture left says so', async () => {
    const r = await runCli(['restore', '/f.json'], opts({SWAYSOCK: '/s'}, [[/^awww img/, {}]], {procNames: new Set(['awww-daemon']),
        readFile: () => '{"backend":"awww","outputs":{"HDMI-A-1":"/media/usb/x.png"}}'}));
    assertEqual(r.stderr, 'wayland-air-raid-map: saved wallpaper missing for HDMI-A-1: /media/usb/x.png');
});
// The folders after "restore <file>" are the folders of the program. After the restore,
// each output that still shows a file in one of them is filled with black: the frozen
// map must not stay after the uninstall.
const QUERY = (images, colors = {}) => ({stdout: JSON.stringify({'': [
    ...Object.entries(images).map(([name, image]) => ({name, displaying: {image}})),
    ...Object.entries(colors).map(([name, color]) => ({name, displaying: {color}}))]})});
test('cli restore puts back the colors and clears the outputs that show the map', async () => {
    const runner = fakeRunner([[/^awww img/, {}], [/^awww clear/, {}],
        [/^awww query --json/, QUERY({'eDP-1': '/etc/hostname', 'DP-2': '/run/user/1/wayland-air-raid-map/picture-a.png'}, {'HDMI-A-1': '#ff356b3a'})]]);
    const r = await runCli(['restore', '/f.json', '/run/user/1/wayland-air-raid-map', '/app'], {env: {SWAYSOCK: '/s'}, runner,
        procNames: new Set(['awww-daemon']),
        readFile: () => '{"backend":"awww","outputs":{"eDP-1":"/etc/hostname"},"colors":{"HDMI-A-1":"3a6b35"}}'});
    assertEqual(r.status, 0, r.stderr);
    assertDeepEqual(out(r), {restored: ['eDP-1', 'HDMI-A-1'], cleared: ['DP-2']});
    assertDeepEqual(runner.calls.filter(c => c[1] === 'clear'), [['awww', 'clear', '-o', 'HDMI-A-1', '3a6b35'],
        ['awww', 'clear', '-o', 'DP-2', '000000']]);
});
test('cli restore of a file with no outputs clears the map', async () => {
    const runner = fakeRunner([[/^awww clear/, {}],
        [/^awww query --json/, QUERY({'HEADLESS-1': '/run/user/1/wayland-air-raid-map/picture-a.png'})]]);
    const r = await runCli(['restore', '/f.json', '/run/user/1/wayland-air-raid-map'], {env: {SWAYSOCK: '/s'}, runner,
        procNames: new Set(['awww-daemon']), readFile: () => '{"backend":"awww","outputs":{}}'});
    assertDeepEqual(out(r), {restored: [], cleared: ['HEADLESS-1']});
});
test('cli clear-own clears the outputs that show the map', async () => {
    const runner = fakeRunner([[/^awww clear/, {}],
        [/^awww query --json/, QUERY({A: '/run/user/1/wayland-air-raid-map/picture-a.png', B: '/home/u/w.png'})]]);
    const r = await runCli(['clear-own', '/run/user/1/wayland-air-raid-map'], {env: {SWAYSOCK: '/s'}, runner,
        procNames: new Set(['awww-daemon']), readFile: () => null});
    assertEqual(r.status, 0, r.stderr);
    assertDeepEqual(out(r), {cleared: ['A']});
    assertDeepEqual(runner.calls.at(-1), ['awww', 'clear', '-o', 'A', '000000']);
});
// hyprpaper has no color: the outputs that still show the map get a black picture in
// XDG_RUNTIME_DIR, outside the folders that the uninstall deletes.
function hyprpaperDaemon(initial) {
    const state = new Map(Object.entries(initial));
    return fakeRunner([
        [/^hyprctl hyprpaper wallpaper /, argv => {
            const [output, path] = argv[3].split(', ');
            state.set(output, canonicalPath(path));
            return {};
        }],
        [/^hyprctl hyprpaper listactive$/, () => ({stdout: [...state].map(([o, p]) => `${o}: ${p}\n`).join('')})],
    ]);
}
async function withRuntimeDir(body) {
    const tmp = GLib.dir_make_tmp('startline-test-XXXXXX');
    try {
        await body(canonicalPath(tmp));
    } finally {
        removeTree(tmp);
    }
}
test('cli restore with hyprpaper clears the outputs that show the map and have no saved wallpaper', () =>
    withRuntimeDir(async run => {
        const map = `${run}/wayland-air-raid-map/picture-a.png`;
        const runner = hyprpaperDaemon({'eDP-1': map, 'DP-2': map});
        const r = await runCli(['restore', '/f.json', `${run}/wayland-air-raid-map`, '/app'],
            {env: {...HYPRLAND_ENV, XDG_RUNTIME_DIR: run}, runner, procNames: new Set(['hyprpaper']),
                readFile: () => '{"backend":"hyprpaper","outputs":{"eDP-1":"/etc/hostname"}}'});
        assertEqual(r.status, 0, r.stderr);
        assertDeepEqual(out(r), {restored: ['eDP-1'], cleared: ['DP-2']});
        assertDeepEqual(runner.calls.filter(c => c[2] === 'wallpaper').map(c => c[3]),
            ['eDP-1, /etc/hostname, cover', `DP-2, ${run}/wayland-air-raid-map-cleared.png, cover`]);
        assertEqual(GLib.file_test(`${run}/wayland-air-raid-map-cleared.png`, GLib.FileTest.EXISTS), true);
    }));
// The uninstall showed the black picture on A and the saved wallpaper on B (#14). A new
// install saves B only: the next uninstall puts B back and clears A again.
test('cli save with hyprpaper leaves out only the outputs that show the black picture', () =>
    withRuntimeDir(async run => {
        const runner = hyprpaperDaemon({A: `${run}/wayland-air-raid-map-cleared.png`, B: '/x/user.png'});
        const r = await runCli(['save'], {env: {...HYPRLAND_ENV, XDG_RUNTIME_DIR: run}, runner,
            procNames: new Set(['hyprpaper']), readFile: () => null});
        assertEqual(r.status, 0, r.stderr);
        assertEqual(r.stderr, '');
        assertDeepEqual(out(r), {backend: 'hyprpaper', outputs: {B: '/x/user.png'}});
    }));
// An older install saved the black picture of an earlier uninstall (#14). After a logout
// the picture is gone. It is a picture of the program, not a missing wallpaper.
test('cli restore with hyprpaper does not report a saved black picture that is gone', () =>
    withRuntimeDir(async run => {
        const black = `${run}/wayland-air-raid-map-cleared.png`;
        const runner = hyprpaperDaemon({'eDP-1': `${run}/wayland-air-raid-map/picture-a.png`});
        const r = await runCli(['restore', '/f.json', `${run}/wayland-air-raid-map`, black, '/app'],
            {env: {...HYPRLAND_ENV, XDG_RUNTIME_DIR: run}, runner, procNames: new Set(['hyprpaper']),
                readFile: () => `{"backend":"hyprpaper","outputs":{"eDP-1":"${black}"}}`});
        assertEqual(r.status, 0, r.stderr);
        assertDeepEqual(out(r), {restored: [], cleared: ['eDP-1']});
    }));
test('cli clear-own with hyprpaper shows black on the outputs that show the map', () =>
    withRuntimeDir(async run => {
        const runner = hyprpaperDaemon({A: `${run}/wayland-air-raid-map/picture-a.png`, B: '/etc/hostname'});
        const r = await runCli(['clear-own', `${run}/wayland-air-raid-map`],
            {env: {...HYPRLAND_ENV, XDG_RUNTIME_DIR: run}, runner, procNames: new Set(['hyprpaper']), readFile: () => null});
        assertEqual(r.status, 0, r.stderr);
        assertDeepEqual(out(r), {cleared: ['A']});
        assertDeepEqual(runner.calls.filter(c => c[2] === 'wallpaper').map(c => c[3]),
            [`A, ${run}/wayland-air-raid-map-cleared.png, cover`]);
    }));
test('cli clear-own fails with one line when no wallpaper program runs', async () => {
    const r = await runCli(['clear-own', '/x'], opts({SWAYSOCK: '/s'}, []));
    assertEqual(r.status, 1);
    assertEqual(/^wayland-air-raid-map: No supported wallpaper program runs/.test(r.stderr), true, r.stderr);
});
test('cli restore without a file or with bad JSON fails', async () => {
    assertEqual((await runCli(['restore'], opts({SWAYSOCK: '/s'}, [], {procNames: new Set(['awww-daemon'])}))).status, 1);
    assertEqual((await runCli(['restore', '/f'], opts({SWAYSOCK: '/s'}, [], {procNames: new Set(['awww-daemon']), readFile: () => '{x'}))).status, 1);
});

// The sizes of the full-size failure banners (updater/banner.js, failed.sh): the unique
// physical sizes of the monitors, without the ones above the picture size cap.
test('cli banner-sizes gives the physical monitor sizes once each', async () => {
    const rotated = JSON.stringify([
        {name: 'DP-1', width: 1920, height: 1200, scale: 1.25, transform: 1},
        {name: 'DP-2', width: 3840, height: 2160, scale: 2, transform: 0}]);
    const r = await runCli(['banner-sizes'], opts({HYPRLAND_INSTANCE_SIGNATURE: 'x'}, [
        [/^hyprctl -j monitors$/, {stdout: rotated}]]));
    assertEqual(r.status, 0);
    assertDeepEqual(out(r), {sizes: '1200x1920 3840x2160'});
    const same = JSON.stringify([
        {name: 'A', width: 1920, height: 1080, scale: 1, transform: 0},
        {name: 'B', width: 1920, height: 1080, scale: 2, transform: 0},
        {name: 'C', width: 7680, height: 4320, scale: 1, transform: 0}]);
    const r2 = await runCli(['banner-sizes'], opts({HYPRLAND_INSTANCE_SIGNATURE: 'x'}, [[/^hyprctl/, {stdout: same}]]));
    assertDeepEqual(out(r2), {sizes: '1920x1080'});
});
test('cli banner-sizes fails when the monitor list fails', async () => {
    const r = await runCli(['banner-sizes'], opts({HYPRLAND_INSTANCE_SIGNATURE: 'x'}, [[/^hyprctl/, {status: 1, stderr: 'boom'}]]));
    assertEqual(r.status, 1);
    assertEqual(r.stdout, '');
});

test('cli startline-for gives the compositor and the line for another command, target or not', async () => {
    const r = await runCli(['startline-for', 'awww-daemon'], opts({SWAYSOCK: '/s', HOME}, [
        [/is-active/, {stdout: 'active\n'}],
        [/show-environment/, {stdout: 'SWAYSOCK=/s\n'}],
    ]));
    assertEqual(r.status, 0);
    assertDeepEqual(out(r), {compositor: 'sway', needed: true, marker: MARKER.hash, file: `${HOME}/.config/sway/config`, line: 'exec awww-daemon', present: false});
});
test('cli startline-for hyprland lua and niri', async () => {
    const hypr = await runCli(['startline-for', 'awww-daemon'], opts({HYPRLAND_INSTANCE_SIGNATURE: 'x', HOME}, [
        [/hyprctl version -j/, {stdout: '{"tag":"v0.57.0"}'}],
    ]));
    assertDeepEqual(out(hypr), {compositor: 'hyprland', needed: true, marker: MARKER.lua, file: `${HOME}/.config/hypr/hyprland.lua`, present: false,
        line: 'hl.on("hyprland.start", function() hl.exec_cmd("awww-daemon") end)'});
    const niri = await runCli(['startline-for', 'awww-daemon'], opts({NIRI_SOCKET: '/n', HOME, NIRI_CONFIG: '/n/c.kdl'}, []));
    assertDeepEqual(out(niri), {compositor: 'niri', needed: true, marker: MARKER.kdl, file: '/n/c.kdl', line: 'spawn-at-startup "awww-daemon"', present: false});
});
test('cli startline and startline-for do not read a Lua or KDL config', async () => {
    const read = [];
    const readFile = p => { read.push(p); throw new Error(`${p}: Permission denied`); };
    const table = [[/hyprctl version -j/, {stdout: '{"tag":"v0.57.0"}'}], [/is-active/, {status: 3, stdout: 'inactive\n'}], [/show-environment/, {stdout: ''}]];
    for (const [args, env] of [
        [['startline'], {HYPRLAND_INSTANCE_SIGNATURE: 'x', HOME}],
        [['startline-for', 'awww-daemon'], {HYPRLAND_INSTANCE_SIGNATURE: 'x', HOME}],
        [['startline'], {NIRI_SOCKET: '/n', HOME}],
        [['startline-for', 'awww-daemon'], {NIRI_SOCKET: '/n', HOME}],
    ]) {
        const r = await runCli(args, opts(env, table, {readFile}));
        assertEqual(r.status, 0, `${args[0]} ${Object.keys(env)[0]}: ${r.stderr}`);
        assertEqual(out(r).needed, true);
        assertEqual(out(r).present, false);
    }
    assertDeepEqual(read, []);
});
test('cli startline-for quotes the command', async () => {
    const r = await runCli(['startline-for', '/a b/awww-daemon'], opts({SWAYSOCK: '/s', HOME}, []));
    assertEqual(out(r).line, "exec '/a b/awww-daemon'");
});
test('cli startline-for without a command fails', async () => {
    const r = await runCli(['startline-for'], opts({SWAYSOCK: '/s', HOME}, []));
    assertEqual(r.status, 1);
    assertEqual(r.stderr.includes('startline-for'), true);
});

test('cli startline uses XDG_DATA_HOME for the start command, in the line and the present check', async () => {
    const table = [[/is-active/, {status: 3, stdout: 'inactive\n'}], [/show-environment/, {stdout: ''}]];
    const custom = '/data/wayland-air-raid-map/start';
    const missing = await runCli(['startline'], opts({SWAYSOCK: '/s', HOME, XDG_DATA_HOME: '/data'}, table));
    assertDeepEqual(out(missing), {needed: true, marker: MARKER.hash, file: `${HOME}/.config/sway/config`, line: `exec ${custom}`, present: false});
    const present = await runCli(['startline'], opts({SWAYSOCK: '/s', HOME, XDG_DATA_HOME: '/data'}, table,
        {readFile: () => `exec ${custom}\n`}));
    assertEqual(out(present).present, true);
    const defaultPath = await runCli(['startline'], opts({SWAYSOCK: '/s', HOME, XDG_DATA_HOME: '/data'}, table,
        {readFile: () => `exec ${CMD}\n`}));
    assertEqual(out(defaultPath).present, false, 'the line for ~/.local/share is not the installed program');
    const empty = await runCli(['startline'], opts({SWAYSOCK: '/s', HOME, XDG_DATA_HOME: ''}, table));
    assertEqual(out(empty).line, `exec ${CMD}`);
});

test('only a start line counts as present, not a key binding or another mention', () => {
    const conf = {compositor: 'hyprland', hyprlandVersion: '0.54.0'};
    const cases = [
        [{}, `bindsym $mod+m exec ${CMD}`, false],
        [{}, `for_window [app_id="x"] exec ${CMD}`, false],
        [{}, `set $start ${CMD}`, false],
        [{}, `  exec ${CMD}`, true],
        [{}, `exec_always ${CMD}`, true],
        [conf, `bind = SUPER, M, exec, ${CMD}`, false],
        [conf, `$start = ${CMD}`, false],
        [conf, `exec-once = ${CMD}`, true],
        [conf, `exec-once=${CMD}`, true],
        [conf, `exec = ${CMD}`, true],
    ];
    for (const [extra, text, expected] of cases)
        assertEqual(go({...extra, configText: `${text}\n`}).present, expected, text);
});
test('the path counts only in the executable position', () => {
    const conf = {compositor: 'hyprland', hyprlandVersion: '0.54.0'};
    const cases = [
        [{}, `exec echo ${CMD}`, false],
        [{}, `exec sh -c '${CMD}'`, false],
        [{}, `exec_always notify-send ${CMD}`, false],
        [{}, `exec --no-startup-id ${CMD}`, true],
        [{}, `exec ${CMD} # start the map`, true],
        [{}, `exec "${CMD}"   `, true],
        [conf, `exec-once = echo ${CMD}`, false],
        [conf, `exec-once = ${CMD} # start the map`, true],
    ];
    for (const [extra, text, expected] of cases)
        assertEqual(go({...extra, configText: `${text}\n`}).present, expected, text);
});
test('the marker is a comment of the config format', () => {
    assertEqual(go({}).marker, MARKER.hash);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.54.0'}).marker, MARKER.hash);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.57.0'}).marker, MARKER.lua);
    assertEqual(go({compositor: 'niri'}).marker, MARKER.kdl);
});
test('a path that needs shell quoting counts only when it is quoted', () => {
    const h = '/home/a b';
    const p = startOf(h);
    const at = (extra, text) => startLine({...base, ...extra, home: h, cmd: p, configText: `${text}\n`}).present;
    const conf = {compositor: 'hyprland', hyprlandVersion: '0.54.0'};
    assertEqual(at({}, `exec ${p}`), false, 'sway, no quotes');
    assertEqual(at(conf, `exec-once = ${p}`), false, 'conf, no quotes');
    assertEqual(at({}, `exec '${p}'`), true, 'sway, single quotes');
    assertEqual(at({}, `exec "${p}"`), true, 'sway, double quotes');
    assertEqual(go({configText: `exec ${CMD}\n`}).present, true, 'a plain path needs no quotes');
});
test('sway: # is a comment only after whitespace', () => {
    assertEqual(go({configText: `exec ${CMD}#x\n`}).present, false);
    assertEqual(go({configText: `exec ${CMD} #x\n`}).present, true);
});

// Lua and KDL configs are never edited (spec 5.8): the install prints the line, so it
// does not look for it.
test('lua and kdl: present is never reported', () => {
    const lua = {compositor: 'hyprland', hyprlandVersion: '0.57.0'};
    const niri = {compositor: 'niri'};
    for (const extra of [lua, niri]) {
        const line = go(extra).line;
        assertEqual(go({...extra, configText: `${line}\n`}).present, false, line);
    }
    assertEqual(go({...lua, configText: `hl.on("hyprland.start", function() end); hl.on("workspace.changed", function() hl.exec_cmd("${CMD}") end)\n`}).present, false, 'lua, another callback');
    assertEqual(go({...lua, configText: `local example = [[\n${go(lua).line}\n]]\n`}).present, false, 'lua, long string');
    assertEqual(go({...niri, configText: `/-output "x" {\n}\n/-spawn-at-startup "${CMD}"\n`}).present, false, 'kdl, slash-dash');
});
// Sway joins a line that ends with \ to the next line. hyprland.conf has no continuation.
// sway/config.c, getline_with_cont: a line that ends with "\\\n" goes on in the next
// line, unless the logical line starts with "#" in column 1. "\\\r\n" does not go on.
test('sway: a continued line is one command', () => {
    assertEqual(go({configText: `set $unused \\\nexec ${CMD}\n`}).present, false, 'set, then the exec text');
    assertEqual(go({configText: `# old \\\nexec ${CMD}\n`}).present, true, 'a comment in column 1 does not go on');
    assertEqual(go({configText: `  # old \\\nexec ${CMD}\n`}).present, false, 'an indented comment goes on');
    assertEqual(go({configText: `set $a \\\n# b \\\nexec ${CMD}\n`}).present, false, 'a "#" line inside a continued line goes on');
    assertEqual(go({configText: `set $unused \\\r\nexec ${CMD}\r\n`}).present, true, 'CRLF does not go on');
    assertEqual(go({configText: `exec \\\n${CMD}\n`}).present, true, 'exec, then the path');
    assertEqual(go({configText: `set $a 1 \\\n    2\nexec ${CMD}\n`}).present, true, 'a line after a complete continued command');
});
// hyprlang src/config.cpp, getNextLine: a line that ends with "\\" goes on in the next
// line, also a comment. The "\\" and the spaces and tabs before it are removed.
test('hyprland.conf: a continued line is one command', () => {
    const conf = {compositor: 'hyprland', hyprlandVersion: '0.54.0'};
    assertEqual(go({...conf, configText: `$unused = x \\\nexec-once = ${CMD}\n`}).present, false, 'a variable, then the exec text');
    assertEqual(go({...conf, configText: `# old \\\nexec-once = ${CMD}\n`}).present, false, 'a comment goes on');
    assertEqual(go({...conf, configText: `exec-once = \\\n${CMD}\n`}).present, true, 'exec-once, then the path');
    assertEqual(go({...conf, configText: `$a = x \\\r\nexec-once = ${CMD}\r\n`}).present, true, 'CRLF does not go on');
    assertEqual(go({...conf, configText: `$a = x \\\n  y\nexec-once = ${CMD}\n`}).present, true, 'a line after a complete continued command');
});

run();
