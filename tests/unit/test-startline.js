// SPDX-License-Identifier: MIT
import {test, run, assertDeepEqual, assertEqual} from '../lib/assert.js';
import {fakeRunner} from '../lib/fake-runner.js';
import {startLine} from '../../updater/startline.js';
import {runCli} from '../../updater/install-cli.js';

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
    assertEqual(go({compositor: 'niri', configText: `spawn-at-startup "${CMD}" // go\n`}).present, true);
});
test('commented line is not present', () => {
    assertEqual(go({configText: `# exec ${CMD}\n`}).present, false);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.57.0', configText: `-- hl.exec_cmd("${CMD}")\n`}).present, false);
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.54.0', configText: `  # exec-once = ${CMD}\n`}).present, false);
    assertEqual(go({compositor: 'niri', configText: `// spawn-at-startup "${CMD}"\n`}).present, false);
    assertEqual(go({compositor: 'niri', configText: `/- spawn-at-startup "${CMD}"\n`}).present, false);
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
    // In Lua the string goes to sh: a path with a space must be shell-quoted inside it.
    assertEqual(startLine({...base, compositor: 'hyprland', hyprlandVersion: '0.57.0', home: h, cmd: startOf(h), configText: `hl.on("hyprland.start", function() hl.exec_cmd("'${startOf(h)}'") end)\n`}).present, true);
});
test('a generated line is found as present, in every form', () => {
    for (const home of Object.values(odd)) {
        for (const [c, v] of [['sway', null], ['hyprland', '0.54.0'], ['hyprland', '0.57.0'], ['niri', null]]) {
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
    assertEqual(build('hyprland', '/home/a--b', '0.57.0').present, false);
    const h = '/home/a--b';
    assertEqual(startLine({...base, compositor: 'hyprland', hyprlandVersion: '0.57.0', home: h, cmd: startOf(h), configText: `hl.on("hyprland.start", function() hl.exec_cmd("${startOf(h)}") end)`}).present, true);
    const n = '/home/a//b';
    assertEqual(startLine({...base, compositor: 'niri', home: n, cmd: startOf(n), configText: `spawn-at-startup "${startOf(n)}"`}).present, true);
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
    assertDeepEqual(out(r), {needed: true, marker: MARKER.hash, file: `${HOME}/.config/sway/config`, line: `exec ${CMD}`, present: false});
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
    assertDeepEqual(out(r), {needed: true, marker: MARKER.hash, file: '/cfg/hypr/hyprland.conf', line: `exec-once = ${CMD}`, present: true});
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
test('cli restore without a file or with bad JSON fails', async () => {
    assertEqual((await runCli(['restore'], opts({SWAYSOCK: '/s'}, [], {procNames: new Set(['awww-daemon'])}))).status, 1);
    assertEqual((await runCli(['restore', '/f'], opts({SWAYSOCK: '/s'}, [], {procNames: new Set(['awww-daemon']), readFile: () => '{x'}))).status, 1);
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
    const read = [];
    const niri = await runCli(['startline-for', 'awww-daemon'], opts({NIRI_SOCKET: '/n', HOME, NIRI_CONFIG: '/n/c.kdl'}, [],
        {readFile: p => { read.push(p); return 'spawn-at-startup "awww-daemon"\n'; }}));
    assertDeepEqual(out(niri), {compositor: 'niri', needed: true, marker: MARKER.kdl, file: '/n/c.kdl', line: 'spawn-at-startup "awww-daemon"', present: true});
    assertDeepEqual(read, ['/n/c.kdl']);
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
    const lua = {compositor: 'hyprland', hyprlandVersion: '0.57.0'};
    const conf = {compositor: 'hyprland', hyprlandVersion: '0.54.0'};
    const niri = {compositor: 'niri'};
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
        [niri, `Mod+M { spawn "${CMD}"; }`, false],
        [niri, `    spawn-at-startup "${CMD}"`, true],
        [lua, `hl.bind("SUPER + M", function() hl.exec_cmd("${CMD}") end)`, false],
        [lua, `local start = "${CMD}"`, false],
        [lua, `    hl.exec_cmd("${CMD}")`, false],
        [lua, `hl.on("hyprland.start", function() hl.exec_cmd("${CMD}") end)`, true],
        [lua, `hl.on("hyprland.start",function()hl.exec_cmd("${CMD}")end) -- start`, true],
        [lua, `hl.on("workspace.changed", function() hl.exec_cmd("${CMD}") end)`, false],
    ];
    for (const [extra, text, expected] of cases)
        assertEqual(go({...extra, configText: `${text}\n`}).present, expected, text);
});
test('lua: hl.exec_cmd in a function body is not present without hl.on("hyprland.start" on the line', () => {
    const text = `local function start()\n    hl.exec_cmd("${CMD}")\nend\nhl.on("hyprland.start", start)\n`;
    assertEqual(go({compositor: 'hyprland', hyprlandVersion: '0.57.0', configText: text}).present, false);
});
test('the path counts only in the executable position', () => {
    const lua = {compositor: 'hyprland', hyprlandVersion: '0.57.0'};
    const conf = {compositor: 'hyprland', hyprlandVersion: '0.54.0'};
    const niri = {compositor: 'niri'};
    const cases = [
        [{}, `exec echo ${CMD}`, false],
        [{}, `exec sh -c '${CMD}'`, false],
        [{}, `exec_always notify-send ${CMD}`, false],
        [{}, `exec --no-startup-id ${CMD}`, true],
        [{}, `exec ${CMD} # start the map`, true],
        [{}, `exec "${CMD}"   `, true],
        [conf, `exec-once = echo ${CMD}`, false],
        [conf, `exec-once = ${CMD} # start the map`, true],
        [niri, `spawn-at-startup "echo" "${CMD}"`, false],
        [niri, `spawn-at-startup "${CMD}" // start the map`, true],
        [niri, `spawn-sh-at-startup "${CMD}"`, true],
        [niri, `spawn-sh-at-startup "echo ${CMD}"`, false],
        [niri, `spawn-sh-at-startup "${CMD} && true"`, false],
        [lua, `hl.on("hyprland.start", function() hl.exec_cmd("echo ${CMD}") end)`, false],
        [lua, `hl.on("hyprland.start", function() hl.exec_cmd("${CMD} --x") end)`, true],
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
    const lua = {compositor: 'hyprland', hyprlandVersion: '0.57.0'};
    const conf = {compositor: 'hyprland', hyprlandVersion: '0.54.0'};
    const niri = {compositor: 'niri'};
    assertEqual(at({}, `exec ${p}`), false, 'sway, no quotes');
    assertEqual(at(conf, `exec-once = ${p}`), false, 'conf, no quotes');
    assertEqual(at(lua, `hl.on("hyprland.start", function() hl.exec_cmd("${p}") end)`), false, 'lua, no shell quotes');
    assertEqual(at(niri, `spawn-sh-at-startup "${p}"`), false, 'kdl spawn-sh, no shell quotes');
    assertEqual(at({}, `exec '${p}'`), true, 'sway, single quotes');
    assertEqual(at({}, `exec "${p}"`), true, 'sway, double quotes');
    assertEqual(at(niri, `spawn-sh-at-startup "'${p}'"`), true, 'kdl spawn-sh, shell quotes');
    assertEqual(at(niri, `spawn-at-startup "${p}"`), true, 'kdl spawn: no shell');
    assertEqual(go({configText: `exec ${CMD}\n`}).present, true, 'a plain path needs no quotes');
});
test('sway: # is a comment only after whitespace', () => {
    assertEqual(go({configText: `exec ${CMD}#x\n`}).present, false);
    assertEqual(go({configText: `exec ${CMD} #x\n`}).present, true);
});
test('a start line inside a block comment is not present', () => {
    const lua = {compositor: 'hyprland', hyprlandVersion: '0.57.0'};
    const luaLine = `hl.on("hyprland.start", function() hl.exec_cmd("${CMD}") end)`;
    const niriLine = `spawn-at-startup "${CMD}"`;
    assertEqual(go({...lua, configText: `--[[\n${luaLine}\n]]\n`}).present, false, 'lua --[[ ]]');
    assertEqual(go({...lua, configText: `--[==[\n${luaLine}\n]]\n]==]\n`}).present, false, 'lua --[==[ ]==]');
    assertEqual(go({...lua, configText: `--[[ old ]]\n${luaLine}\n`}).present, true, 'lua line after a closed block');
    assertEqual(go({compositor: 'niri', configText: `/*\n${niriLine}\n*/\n`}).present, false, 'kdl /* */');
    assertEqual(go({compositor: 'niri', configText: `/* old */\n${niriLine}\n`}).present, true, 'kdl line after a closed block');
});

test('kdl block comments nest', () => {
    const niriLine = `spawn-at-startup "${CMD}"`;
    assertEqual(go({compositor: 'niri', configText: `/* a /* b */ ${niriLine} */\n`}).present, false, 'one line');
    assertEqual(go({compositor: 'niri', configText: `/* a\n/* b */\n${niriLine}\n*/\n`}).present, false, 'more lines');
    assertEqual(go({compositor: 'niri', configText: `/* a /* b */ c */\n${niriLine}\n`}).present, true, 'after a nested block');
    assertEqual(go({compositor: 'niri', configText: `/* not closed\n${niriLine}\n`}).present, false, 'not closed');
});

test('kdl: a /* in a line comment or a string does not open a block', () => {
    const niriLine = `spawn-at-startup "${CMD}"`;
    assertEqual(go({compositor: 'niri', configText: `// see /* x\n${niriLine}\n`}).present, true, 'line comment');
    assertEqual(go({compositor: 'niri', configText: `title "a /* b"\n${niriLine}\n`}).present, true, 'string');
    assertEqual(go({compositor: 'niri', configText: `title "a \\" /* b"\n${niriLine}\n`}).present, true, 'string with an escaped quote');
    assertEqual(go({compositor: 'niri', configText: `${niriLine} // note /* x\n`}).present, true, 'line comment after the line');
    assertEqual(go({compositor: 'niri', configText: `/* "a */\n${niriLine}\n`}).present, true, 'a quote in a block comment');
});

run();
