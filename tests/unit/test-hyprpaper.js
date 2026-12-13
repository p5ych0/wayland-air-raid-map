// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import {removeTree} from '../lib/files.js';
import {test, run, assertEqual, assertDeepEqual, assertRejects} from '../lib/assert.js';
import {fakeRunner} from '../lib/fake-runner.js';
import {hyprpaper, makeHyprpaper} from '../../backends/hyprpaper.js';

const OK = {status: 0, stdout: '', stderr: ''};
const dir = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const fixture = name => new TextDecoder().decode(GLib.file_get_contents(GLib.build_filenamev([dir, 'fixtures', name]))[1]);
const list = stdout => ({status: 0, stdout, stderr: ''});
const fast = makeHyprpaper({intervalMs: 10, limitMs: 200});

test('properties', () => {
    assertEqual(hyprpaper.name, 'hyprpaper');
    assertEqual(hyprpaper.fileNames, 'unique');
    assertEqual(hyprpaper.labelMode, 'unchanged');
});
test('show sends one wallpaper call per output', async () => {
    const r = fakeRunner([[/^hyprctl hyprpaper wallpaper/, OK], [/listactive/, list('DP-1: /p/x.png\n')]]);
    await hyprpaper.show(r, new Map([['DP-1', '/p/x.png']]));
    assertDeepEqual(r.calls[0], ['hyprctl', 'hyprpaper', 'wallpaper', 'DP-1, /p/x.png, cover']);
});
test('show with an empty map makes no call', async () => {
    const r = fakeRunner([]);
    await hyprpaper.show(r, new Map());
    assertEqual(r.calls.length, 0);
});
test('show waits until listactive has the new path', async () => {
    const r = fakeRunner([[/wallpaper/, OK],
        [/listactive/, [list('DP-1: /p/old.png\n'), list('DP-1: /p/old.png\n'), list('DP-1: /p/new.png\n')]]]);
    await fast.show(r, new Map([['DP-1', '/p/new.png']]));
    assertEqual(r.calls.filter(c => c[2] === 'listactive').length, 3);
});
test('show waits for every output', async () => {
    const r = fakeRunner([[/wallpaper/, OK],
        [/listactive/, [list('A: /p/a.png\nB: /p/old.png\n'), list('A: /p/a.png\nB: /p/b.png\n')]]]);
    await fast.show(r, new Map([['A', '/p/a.png'], ['B', '/p/b.png']]));
    assertEqual(r.calls.filter(c => c[2] === 'listactive').length, 2);
});
test('show gives up after the limit', async () => assertRejects(
    fast.show(fakeRunner([[/wallpaper/, OK], [/listactive/, list('DP-1: /p/old.png\n')]]), new Map([['DP-1', '/p/new.png']])),
    /did not show/));
test('show: a smaller limitMs option shortens the wait', async () => assertRejects(
    fast.show(fakeRunner([[/wallpaper/, OK], [/listactive/, list('DP-1: /p/old.png\n')]]),
        new Map([['DP-1', '/p/new.png']]), {limitMs: 50}),
    /^hyprpaper did not show the new picture in 0\.05 s$/));
test('show: a larger limitMs option does not extend the wait', async () => assertRejects(
    fast.show(fakeRunner([[/wallpaper/, OK], [/listactive/, list('DP-1: /p/old.png\n')]]),
        new Map([['DP-1', '/p/new.png']]), {limitMs: 60000}),
    /^hyprpaper did not show the new picture in 0\.2 s$/));
test('default give-up message names 2 s', async () => {
    const quick = makeHyprpaper({intervalMs: 10, limitMs: 2000});
    assertEqual(quick.timeoutMessage(), 'hyprpaper did not show the new picture in 2 s');
});
test('show: non-zero exit throws with the output text', async () => assertRejects(
    hyprpaper.show(fakeRunner([[/wallpaper/, {status: 1, stdout: 'error: failed to set wallpaper: Invalid monitor\n', stderr: ''}]]),
        new Map([['A', '/a.png']])),
    /hyprctl hyprpaper wallpaper.*Invalid monitor/));
test('show: exit 0 with an error text throws', async () => assertRejects(
    hyprpaper.show(fakeRunner([[/wallpaper/, {status: 0, stdout: 'error: bad path: x\n'}]]), new Map([['A', '/a.png']])),
    /bad path/));
test('shown parses the fixture', async () => {
    const r = fakeRunner([[/listactive/, list(fixture('hyprpaper-listactive.txt'))]]);
    assertDeepEqual([...(await hyprpaper.shown(r)).entries()], [
        ['DP-1', '/run/user/1000/wayland-air-raid-map/air-raid-map-1920x1080@1-3.png'],
        ['eDP-1', '/home/u/My Pictures/air raid.png']]);
});
test('shown skips lines with an empty or relative path', async () => {
    const r = fakeRunner([[/listactive/, list('A: \nB: rel.png\nC: /c.png\ngarbage\n')]]);
    assertDeepEqual([...(await hyprpaper.shown(r)).entries()], [['C', '/c.png']]);
});
test('shown: failure throws', async () => assertRejects(
    hyprpaper.shown(fakeRunner([[/listactive/, {status: 1, stdout: 'error: can\'t send: failed to connect to hyprpaper (is it running?)\n'}]])),
    /listactive.*is it running/));
test('shown: exit 0 with an error text throws', async () => assertRejects(
    hyprpaper.shown(fakeRunner([[/listactive/, list('error: can\'t send: no XDG_RUNTIME_DIR\n')]])),
    /no XDG_RUNTIME_DIR/));
test('save returns outputs object', async () => {
    const r = fakeRunner([[/listactive/, list('DP-1: /p/a.png\n')]]);
    assertDeepEqual(await hyprpaper.save(r), {outputs: {'DP-1': '/p/a.png'}});
});
test('restore skips missing files', async () => {
    const r = fakeRunner([[/wallpaper/, OK]]);
    const result = await hyprpaper.restore(r, {outputs: {A: '/nonexistent/x.png'}});
    assertEqual(r.calls.length, 0);
    assertDeepEqual(result, {restored: [], skipped: {A: '/nonexistent/x.png'}});
});
test('restore shows existing files only', async () => {
    const existing = GLib.build_filenamev([dir, 'fixtures', 'hyprpaper-listactive.txt']);
    const r = fakeRunner([[/wallpaper/, OK], [/listactive/, list(`A: ${existing}\n`)]]);
    const result = await hyprpaper.restore(r, {outputs: {A: existing, B: '/nonexistent/x.png'}});
    assertDeepEqual(result, {restored: ['A'], skipped: {B: '/nonexistent/x.png'}}, 'the skipped output is reported');
    assertDeepEqual(r.calls[0], ['hyprctl', 'hyprpaper', 'wallpaper', `A, ${existing}, cover`]);
    assertEqual(r.calls.filter(c => c[2] === 'wallpaper').length, 1);
});
test('show compares the canonical path that listactive reports', async () => {
    const tmp = GLib.dir_make_tmp('hyprpaper-test-XXXXXX');
    try {
        const real = GLib.canonicalize_filename(tmp, null);
        GLib.mkdir_with_parents(`${real}/real`, 0o755);
        Gio.File.new_for_path(`${real}/link`).make_symbolic_link('real', null);
        const r = fakeRunner([[/wallpaper/, OK], [/listactive/, list(`DP-1: ${real}/real/x.png\n`)]]);
        await fast.show(r, new Map([['DP-1', `${real}/link/x.png`]]));
        assertDeepEqual(r.calls[0], ['hyprctl', 'hyprpaper', 'wallpaper', `DP-1, ${real}/link/x.png, cover`]);
    } finally {
        removeTree(tmp);
    }
});
test('show refuses a comma in an output name', async () => {
    const r = fakeRunner([]);
    await assertRejects(fast.show(r, new Map([['A,B', '/p/x.png']])), /hyprpaper cannot use a name or path with a comma: A,B/);
    assertEqual(r.calls.length, 0);
});
test('show refuses a comma in a path', async () => {
    const r = fakeRunner([]);
    await assertRejects(fast.show(r, new Map([['A', '/p/x,y.png']])), /hyprpaper cannot use a name or path with a comma: \/p\/x,y.png/);
    assertEqual(r.calls.length, 0);
});
test('show refuses a comma before any call is made for other outputs', async () => {
    const r = fakeRunner([[/wallpaper/, OK]]);
    await assertRejects(fast.show(r, new Map([['A', '/p/a.png'], ['B', '/p/b,c.png']])), /comma/);
    assertEqual(r.calls.length, 0);
});

const OLD = /^hyprpaper 0\.8 or newer is required \(found an older version\)\.$/;
test('shown: the old "MON = PATH" form of listactive is an old hyprpaper', async () => assertRejects(
    hyprpaper.shown(fakeRunner([[/listactive/, list('DP-1 = /p/a.png\neDP-1 = /p/b.png\n')]])), OLD));
test('show: a reply that asks for preload is an old hyprpaper', async () => {
    const r = fakeRunner([[/wallpaper/, {status: 0, stdout: 'wallpaper failed (not preloaded)\n'}], [/listactive/, list('')]]);
    await assertRejects(fast.show(r, new Map([['DP-1', '/p/x.png']])), OLD);
    assertEqual(r.calls.length, 1);
});
test('show: an error status with a preload text is an old hyprpaper', async () => assertRejects(
    fast.show(fakeRunner([[/wallpaper/, {status: 1, stdout: '', stderr: 'error: not preloaded\n'}]]), new Map([['DP-1', '/p/x.png']])),
    OLD));
test('show: a preload word in the repeated path is not an old hyprpaper', async () => assertRejects(
    fast.show(fakeRunner([[/wallpaper/, {status: 1, stdout: 'error: bad path: /p/preload/x.png\n'}]]),
        new Map([['DP-1', '/p/preload/x.png']])),
    /failed \(status 1\): error: bad path/));

test('a symbolic link loop in the path makes no hyprctl call', async () => {
    const tmp = GLib.dir_make_tmp('hyprpaper-test-XXXXXX');
    try {
        Gio.File.new_for_path(`${tmp}/a`).make_symbolic_link('b', null);
        Gio.File.new_for_path(`${tmp}/b`).make_symbolic_link('a', null);
        const r = fakeRunner([[/wallpaper/, OK], [/listactive/, list('')]]);
        await assertRejects(fast.show(r, new Map([['DP-1', `${tmp}/a/x.png`]])), /Too many symbolic links/);
        assertEqual(r.calls.length, 0);
    } finally {
        removeTree(tmp);
    }
});

// A fake hyprpaper: the wallpaper calls change what listactive shows.
function fakeDaemon(initial) {
    const state = new Map(Object.entries(initial));
    const runner = fakeRunner([
        [/^hyprctl hyprpaper wallpaper /, argv => {
            const [output, path] = argv[3].split(', ');
            state.set(output, path);
            return OK;
        }],
        [/^hyprctl hyprpaper listactive$/, () => list([...state].map(([o, p]) => `${o}: ${p}\n`).join(''))],
    ]);
    return {runner, state};
}

// The uninstall must not leave the frozen map: in the label mode unchanged it looks current.
test('clearOwn shows a black picture on each output that shows a picture of the program', async () => {
    const tmp = GLib.dir_make_tmp('hyprpaper-test-XXXXXX');
    try {
        const real = GLib.canonicalize_filename(tmp, null);
        const own = '/run/user/1/wayland-air-raid-map/picture-a.png';
        const {runner, state} = fakeDaemon({A: own, B: '/home/u/w.png', C: own});
        const cleared = await fast.clearOwn(runner, path => path.startsWith('/run/user/1/wayland-air-raid-map/'),
            {runtimeDir: real});
        const black = `${real}/wayland-air-raid-map-cleared.png`;
        assertDeepEqual(cleared, ['A', 'C']);
        assertDeepEqual(runner.calls.filter(c => c[2] === 'wallpaper'), [
            ['hyprctl', 'hyprpaper', 'wallpaper', `A, ${black}, cover`],
            ['hyprctl', 'hyprpaper', 'wallpaper', `C, ${black}, cover`]]);
        assertEqual(state.get('B'), '/home/u/w.png', 'the wallpaper of the user stays');
        const pixbuf = GdkPixbuf.Pixbuf.new_from_file(black);
        const pixels = pixbuf.get_pixels();
        assertEqual(pixels.length > 0, true);
        assertEqual([...pixels].every((byte, i) => pixbuf.get_has_alpha() && i % 4 === 3 ? byte === 255 : byte === 0), true,
            'the picture is opaque black');
    } finally {
        removeTree(tmp);
    }
});
// The black picture of clearOwn is not a wallpaper of the user (#14). save leaves out each
// output that shows it, alone; the map pictures stay in for the install check (install.sh).
test('save leaves out only the outputs that show the black picture', async () => {
    const tmp = GLib.dir_make_tmp('hyprpaper-test-XXXXXX');
    try {
        const real = GLib.canonicalize_filename(tmp, null);
        const black = `${real}/wayland-air-raid-map-cleared.png`;
        const map = '/run/user/1/wayland-air-raid-map/picture-a.png';
        const {runner} = fakeDaemon({A: black, B: '/x/user.png', C: map});
        assertDeepEqual(await fast.save(runner, {runtimeDir: real}), {outputs: {B: '/x/user.png', C: map}});
    } finally {
        removeTree(tmp);
    }
});
// Every output shows the black picture: save keeps them all, and the install check
// (the black picture is in the own folders of install.sh) saves nothing, with a warning.
test('save keeps the black picture when every output shows it', async () => {
    const tmp = GLib.dir_make_tmp('hyprpaper-test-XXXXXX');
    try {
        const real = GLib.canonicalize_filename(tmp, null);
        const black = `${real}/wayland-air-raid-map-cleared.png`;
        const {runner} = fakeDaemon({A: black, B: black});
        assertDeepEqual(await fast.save(runner, {runtimeDir: real}), {outputs: {A: black, B: black}});
    } finally {
        removeTree(tmp);
    }
});
// The uninstall counts the black picture as a picture of the program (#14). An output
// that already shows it is not cleared again.
test('clearOwn leaves an output that already shows the black picture', async () => {
    const tmp = GLib.dir_make_tmp('hyprpaper-test-XXXXXX');
    try {
        const real = GLib.canonicalize_filename(tmp, null);
        const black = `${real}/wayland-air-raid-map-cleared.png`;
        const {runner} = fakeDaemon({A: black});
        assertDeepEqual(await fast.clearOwn(runner, path => path === black, {runtimeDir: real}), []);
        assertDeepEqual(runner.calls, [['hyprctl', 'hyprpaper', 'listactive']]);
    } finally {
        removeTree(tmp);
    }
});
test('clearOwn writes no picture and makes no call when no output shows the map', async () => {
    const tmp = GLib.dir_make_tmp('hyprpaper-test-XXXXXX');
    try {
        const {runner} = fakeDaemon({A: '/home/u/w.png'});
        assertDeepEqual(await fast.clearOwn(runner, () => false, {runtimeDir: tmp}), []);
        assertDeepEqual(runner.calls, [['hyprctl', 'hyprpaper', 'listactive']]);
        assertEqual(GLib.file_test(`${tmp}/wayland-air-raid-map-cleared.png`, GLib.FileTest.EXISTS), false);
    } finally {
        removeTree(tmp);
    }
});

run();
