// SPDX-License-Identifier: MIT
import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import System from 'system';
import {test, run, assertEqual, assertDeepEqual, assertTrue, assertRejects} from '../lib/assert.js';
import {removeTree} from '../lib/files.js';
import {unixSocket} from '../lib/sockets.js';
import {startServer} from '../lib/fixture-server.js';
import {syntheticCollection, syntheticGeometry, syntheticThreats} from '../lib/fixtures.js';
import {assertColorNear, pixelReaderFromPath} from '../lib/pixels.js';
import {project} from '../../core/mapdata.js';
import {mapTransform, toScreen} from '../../core/render.js';
import {createSession} from '../../updater/net.js';
import {readJson} from '../../updater/store.js';
import {runOnce, sessionEnded} from '../../updater/run.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const now = Date.UTC(2026, 11, 11, 14, 5, 30);
const MAIN = GLib.Uri.resolve_relative(import.meta.url, '../../updater/main.js', GLib.UriFlags.NONE);
const ALERTS = {oblasts: [{key: 'test'}], raions: []};
const THREATS = {threats: syntheticThreats()};
const GEOJSON = JSON.stringify(syntheticCollection());
const FHD = {name: 'A', width: 1920, height: 1080, scale: 1};

const routes = () => ({
    '/oblasts.geojson': {body: GEOJSON, etag: '"o1"'},
    '/raions.geojson': {body: GEOJSON, etag: '"r1"'},
    '/api/v1/alerts': {body: JSON.stringify(ALERTS)},
    '/api/v1/threats': {body: JSON.stringify(THREATS)},
});

// A compositor whose monitor list comes from ctx.monitors (JSON through the runner).
// ctx.monitorError makes the list command fail.
function fakeCompositor(socket) {
    return {
        name: 'sway',
        command: ['fake-outputs'],
        parse: text => JSON.parse(text),
        socketPath: () => socket,
    };
}

function fakeRunner(ctx) {
    return {
        calls: [],
        options: [],
        async run(argv, options) {
            this.calls.push(argv);
            this.options.push(options);
            if (argv[0] !== 'fake-outputs') throw new Error(`fake runner: no answer for ${argv.join(' ')}`);
            if (ctx.monitorError) return {status: 1, stdout: '', stderr: ctx.monitorError};
            return {status: 0, stdout: JSON.stringify(ctx.monitors), stderr: ''};
        },
    };
}

// A backend that records each show call. map is what the wallpaper program shows.
// shownError and showError make shown() and show() fail.
function fakeBackend(fileNames = 'stable', name = fileNames === 'stable' ? 'awww' : 'hyprpaper') {
    const backend = {
        name,
        fileNames,
        labelMode: 'updated',
        map: new Map(),
        shows: [],
        showOptions: [],
        shownError: null,
        showError: null,
        async shown() {
            if (backend.shownError) throw new Error(backend.shownError);
            return new Map(backend.map);
        },
        async show(_runner, map, options) {
            backend.shows.push(new Map(map));
            backend.showOptions.push(options);
            if (backend.showError) throw new Error(backend.showError);
            for (const [output, path] of map) backend.map.set(output, path);
        },
        async save() {
            return {};
        },
        async restore() {},
    };
    return backend;
}

// Runs fn with a fixture server, a new temporary folder, a fake compositor and a fake
// backend. once(options) is one run; options replace any of the runOnce values.
async function withRun(fn, {serverRoutes = routes(), fileNames = 'stable'} = {}) {
    const server = startServer(serverRoutes);
    const dir = GLib.dir_make_tmp('air-raid-run-XXXXXX');
    const runtimeDir = `${dir}/run/wayland-air-raid-map`;
    const paths = {runtimeDir, cacheDir: `${dir}/cache/wayland-air-raid-map`, statePath: `${runtimeDir}/state.json`};
    const socket = `${dir}/compositor.sock`;
    GLib.file_set_contents(socket, '');
    const ctx = {monitors: [FHD], monitorError: null};
    const runner = fakeRunner(ctx);
    const compositor = fakeCompositor(socket);
    const backend = fakeBackend(fileNames);
    const session = createSession({timeout: 5});
    const once = (options = {}) => runOnce({
        session, env: {}, runner, compositor, backend, paths, now, base: server.base,
        labelMode: 'updated', ...options,
    });
    try {
        await fn({server, dir, paths, ctx, runner, compositor, backend, socket, once});
    } finally {
        server.stop();
        removeTree(dir);
    }
}

function pictureSize(path) {
    const [format, width, height] = GdkPixbuf.Pixbuf.get_file_info(path);
    assertTrue(format !== null, `${path} is not a picture`);
    return [width, height];
}

const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);

// A point inside the synthetic square, away from the threat symbols, at 1920x1080.
const INSIDE = toScreen(mapTransform(syntheticGeometry().oblasts.bounds, 1920, 1080), project([24, 45]))
    .map(Math.round);

const near = (pixel, hex, tolerance) => {
    try {
        assertColorNear(pixel, hex, tolerance);
        return true;
    } catch (e) {
        return false;
    }
};

// The centered loading message ("Завантаження мапи…") is drawn in #f2c879.
function hasLoadingMessage(read) {
    for (let y = 520; y < 560; ++y)
        for (let x = 760; x < 1160; ++x)
            if (near(read(x, y), '#f2c879', 20)) return true;
    return false;
}

// The folder does not exist before the first file: a run that fails before it writes leaves none.
const runtimeFiles = paths => {
    const names = [];
    if (!GLib.file_test(paths.runtimeDir, GLib.FileTest.IS_DIR)) return names;
    const e = Gio.File.new_for_path(paths.runtimeDir).enumerate_children('standard::name', 0, null);
    for (let i = e.next_file(null); i; i = e.next_file(null)) names.push(i.get_name());
    return names.sort();
};
const pictureFiles = paths => runtimeFiles(paths).filter(n => n.startsWith('picture'));

const entries = map => [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

test('first run draws and shows the picture', () => withRun(async ({paths, backend, once}) => {
    const result = await once();
    const picture = `${paths.runtimeDir}/picture-1920x1080@1.png`;
    assertEqual(result.sessionEnded, false);
    assertEqual(result.drew, true);
    assertDeepEqual(entries(result.shown), [['A', picture]]);
    assertEqual(backend.shows.length, 1);
    assertDeepEqual(entries(backend.shows[0]), [['A', picture]]);
    assertDeepEqual(pictureSize(picture), [1920, 1080]);
    assertColorNear(pixelReaderFromPath(picture)(...INSIDE), '#cf4655');
    assertDeepEqual(result.warnings, []);
    const state = readJson(paths.statePath, null);
    assertEqual(state.version, 1);
    assertDeepEqual(state.alerts.payload, ALERTS);
    assertEqual(state.alerts.lastSuccess, now);
    assertDeepEqual(state.threats.payload, THREATS);
    assertDeepEqual(state.monitors, [FHD]);
    assertDeepEqual(state.pictures, {'1920x1080@1': picture});
    assertDeepEqual(Object.keys(state).sort(), ['alerts', 'monitors', 'pictures', 'renderKey', 'threats', 'version']);
    assertTrue(typeof state.renderKey === 'string' && state.renderKey.length > 0, 'no render key');
}));

// The first run makes the runtime folder. Only the user can list it.
const modeOf = path => (Gio.File.new_for_path(path).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
    .get_attribute_uint32('unix::mode') & 0o777).toString(8);

test('the runtime folder has mode 0700', () => withRun(async ({paths, once}) => {
    await once();
    assertEqual(modeOf(paths.runtimeDir), '700');
}));

test('a runtime folder with mode 0755 has mode 0700 after a run', () => withRun(async ({paths, once}) => {
    GLib.mkdir_with_parents(paths.runtimeDir, 0o755);
    GLib.chmod(paths.runtimeDir, 0o755);
    await once();
    assertEqual(modeOf(paths.runtimeDir), '700');
}));

// The state write that clears the saved render key comes before the draw. It must not
// make the folder with mode 0755.
test('stable names: a first run creates the picture folder with mode 0700 even if drawing fails', () =>
    withRun(async ({paths, once}) => {
        const paint = Cairo.Context.prototype.paint;
        Cairo.Context.prototype.paint = () => {
            throw new Error('drawing failed');
        };
        try {
            await assertRejects(once(), /^drawing failed$/);
        } finally {
            Cairo.Context.prototype.paint = paint;
        }
        assertTrue(exists(paths.statePath), 'no state write before the draw');
        assertEqual(modeOf(paths.runtimeDir), '700');
    }));

test('same minute same data does not draw or show', () => withRun(async ({backend, once}) => {
    const first = await once();
    const second = await once({now: now + 20000});
    assertEqual(second.drew, false);
    assertDeepEqual(entries(second.shown), entries(first.shown));
    assertEqual(backend.shows.length, 1, 'a second show call');
}));

test('stable names: same file name each draw', () => withRun(async ({paths, backend, once}) => {
    const first = await once();
    const second = await once({now: now + 60000});
    assertEqual(second.drew, true);
    assertDeepEqual(entries(second.shown), entries(first.shown));
    // awww must read the file again, so a draw shows it again under the same name.
    assertEqual(backend.shows.length, 2);
    assertDeepEqual(entries(backend.shows[1]), entries(first.shown));
    assertDeepEqual(pictureFiles(paths), ['picture-1920x1080@1.png']);
}));

test('unique names: new file each draw, old deleted after show', () => withRun(async ({paths, backend, once}) => {
    const first = await once();
    const a = first.shown.get('A');
    assertEqual(a, `${paths.runtimeDir}/picture-1920x1080@1-${now}.png`);
    // The old file must stay until the wallpaper program shows the new one.
    let filesAtShow = null;
    const show = backend.show;
    backend.show = async (runner, map) => {
        filesAtShow = pictureFiles(paths);
        await show(runner, map);
    };
    const second = await once({now: now + 60000});
    const b = second.shown.get('A');
    assertEqual(second.drew, true);
    assertEqual(b, `${paths.runtimeDir}/picture-1920x1080@1-${now + 60000}.png`);
    assertDeepEqual(filesAtShow, [GLib.path_get_basename(a), GLib.path_get_basename(b)].sort());
    assertDeepEqual(pictureFiles(paths), [GLib.path_get_basename(b)]);
    assertDeepEqual(readJson(paths.statePath, null).pictures, {'1920x1080@1': b});
}, {fileNames: 'unique'}));

test('unique names: a name that exists gets a number', () => withRun(async ({paths, server, once}) => {
    await once();
    server.setRoute('/api/v1/alerts', {body: JSON.stringify({oblasts: [], raions: []})});
    const second = await once();
    assertEqual(second.drew, true);
    assertEqual(second.shown.get('A'), `${paths.runtimeDir}/picture-1920x1080@1-${now}-1.png`);
    assertDeepEqual(pictureFiles(paths), [`picture-1920x1080@1-${now}-1.png`]);
}, {fileNames: 'unique'}));

// After an update, the new drawing code draws once, also in label mode unchanged.
test('a new program version draws once with unchanged data', () => withRun(async ({once}) => {
    const runAt = (n, version) => once({labelMode: 'unchanged', now: now + n * 60000, version});
    assertEqual((await runAt(0, '0.0.1')).drew, true);
    assertEqual((await runAt(1, '0.0.1')).drew, false, 'the same version draws again');
    assertEqual((await runAt(2, '0.0.2')).drew, true, 'the new version does not draw');
    assertEqual((await runAt(3, '0.0.2')).drew, false, 'the new version draws again');
}));

test('another wallpaper program draws again', () => withRun(async ({paths, backend, once}) => {
    await once();
    const other = fakeBackend('unique');
    other.map = new Map(backend.map);
    const second = await once({backend: other, now: now + 20000});
    assertEqual(second.drew, true);
    assertEqual(second.shown.get('A'), `${paths.runtimeDir}/picture-1920x1080@1-${now + 20000}.png`);
    assertDeepEqual(pictureFiles(paths), [`picture-1920x1080@1-${now + 20000}.png`]);
}));

test('a missing picture is drawn again', () => withRun(async ({backend, once}) => {
    const first = await once();
    GLib.unlink(first.shown.get('A'));
    const second = await once({now: now + 20000});
    assertEqual(second.drew, true);
    assertDeepEqual(pictureSize(second.shown.get('A')), [1920, 1080]);
    assertEqual(backend.shows.length, 2);
}));

test('missing socket ends the session', () => withRun(async ({server, paths, backend, runner, once}) => {
    const compositor = fakeCompositor('/nonexistent/compositor.sock');
    const result = await once({compositor});
    assertDeepEqual(result, {sessionEnded: true, drew: false, shown: new Map(), warnings: []});
    assertEqual(server.hits.size, 0, 'a request after the session ended');
    assertEqual(runner.calls.length, 0, 'a command after the session ended');
    assertEqual(backend.shows.length, 0);
    assertDeepEqual(runtimeFiles(paths), []);
}));

test('a socket file that nothing listens on ends the session (the compositor crashed)', () =>
    withRun(async ({server, dir, paths, backend, runner, once}) => {
        const path = `${dir}/crashed.sock`;
        unixSocket(path, false);
        assertTrue(GLib.file_test(path, GLib.FileTest.EXISTS), 'the socket file stays');
        const compositor = fakeCompositor(path);
        assertEqual(sessionEnded(compositor, {}), true);
        const result = await once({compositor});
        assertDeepEqual(result, {sessionEnded: true, drew: false, shown: new Map(), warnings: []});
        assertEqual(server.hits.size, 0, 'a request after the session ended');
        assertEqual(runner.calls.length, 0, 'a command after the session ended');
        assertEqual(backend.shows.length, 0);
        assertDeepEqual(runtimeFiles(paths), []);
    }));

test('a socket that a compositor listens on is a running session', () => withRun(async ({dir, once}) => {
    const path = `${dir}/live.sock`;
    const listener = unixSocket(path, true);
    try {
        const compositor = fakeCompositor(path);
        assertEqual(sessionEnded(compositor, {}), false);
        assertEqual((await once({compositor})).sessionEnded, false);
    } finally {
        listener.close();
    }
}));

test('no socket path is a run error that names the variable', () => withRun(async ({server, backend, once}) => {
    await assertRejects(once({compositor: fakeCompositor(null)}), /^No compositor socket: SWAYSOCK is not set\.$/);
    const hyprland = {...fakeCompositor(null), name: 'hyprland'};
    await assertRejects(once({compositor: hyprland, env: {HYPRLAND_INSTANCE_SIGNATURE: 'abc'}}),
        /^No compositor socket: XDG_RUNTIME_DIR is not set\.$/);
    assertEqual(server.hits.size, 0);
    assertEqual(backend.shows.length, 0);
}));

test('a run error after the socket is gone ends the session', () => withRun(async ({server, socket, backend, once}) => {
    await once();
    server.setRoute('/api/v1/alerts', {body: JSON.stringify({oblasts: [], raions: []})});
    const show = backend.show;
    backend.show = async (runner, map) => {
        GLib.unlink(socket);
        backend.showError = 'awww img failed';
        await show(runner, map);
    };
    const result = await once({now: now + 20000});
    assertEqual(result.sessionEnded, true);
    assertEqual(result.drew, false);
    assertDeepEqual(result.warnings, ['awww img failed (the session ended)']);
}));

test('no monitor list after the socket is gone ends the session', () => withRun(async ({ctx, socket, server, runner, once}) => {
    ctx.monitorError = 'no answer';
    const run = runner.run;
    runner.run = async argv => {
        GLib.unlink(socket);
        return run.call(runner, argv);
    };
    const result = await once();
    assertEqual(result.sessionEnded, true);
    assertDeepEqual(result.warnings, ['No monitor list: fake-outputs failed with status 1: no answer (the session ended)']);
    assertEqual(server.hits.size, 0);
}));

test('two monitors of one size share one file and one show call per backend rule', () =>
    withRun(async ({ctx, paths, backend, once}) => {
        ctx.monitors = [FHD, {...FHD, name: 'B'}];
        const result = await once();
        const picture = `${paths.runtimeDir}/picture-1920x1080@1.png`;
        assertDeepEqual(entries(result.shown), [['A', picture], ['B', picture]]);
        assertEqual(backend.shows.length, 1);
        assertDeepEqual(entries(backend.shows[0]), [['A', picture], ['B', picture]]);
        assertDeepEqual(pictureFiles(paths), ['picture-1920x1080@1.png']);
    }));

test('monitors of two sizes get two pictures of their own size', () =>
    withRun(async ({ctx, paths, once}) => {
        ctx.monitors = [FHD, {name: 'B', width: 1080, height: 1920, scale: 1.5}];
        const result = await once();
        assertEqual(result.shown.get('B'), `${paths.runtimeDir}/picture-1080x1920@1.5.png`);
        assertDeepEqual(pictureSize(result.shown.get('A')), [1920, 1080]);
        assertDeepEqual(pictureSize(result.shown.get('B')), [1080, 1920]);
        assertDeepEqual(pictureFiles(paths), ['picture-1080x1920@1.5.png', 'picture-1920x1080@1.png']);
    }));

test('removed monitor gets no show call', () => withRun(async ({ctx, paths, backend, once}) => {
    ctx.monitors = [FHD, {name: 'B', width: 2560, height: 1440, scale: 1}];
    const first = await once();
    const b = first.shown.get('B');
    // B is unplugged: the compositor and the wallpaper program no longer report it.
    ctx.monitors = [FHD];
    backend.map.delete('B');
    // Same data: the render key covers all monitors, so a new monitor list draws.
    const second = await once({now: now + 20000});
    assertEqual(second.drew, true);
    assertEqual(backend.shows.length, 2);
    assertDeepEqual([...backend.shows[1].keys()], ['A']);
    assertDeepEqual(entries(second.shown), [['A', first.shown.get('A')]]);
    assertTrue(!exists(b), 'the file of the removed monitor is still there');
    assertDeepEqual(readJson(paths.statePath, null).pictures, {'1920x1080@1': first.shown.get('A')});
}));

// The compositor no longer lists B, but the wallpaper program still does: B can still
// show its picture, so the file stays.
test('an output the wallpaper program still lists keeps its picture', () =>
    withRun(async ({ctx, paths, backend, once}) => {
        ctx.monitors = [FHD, {name: 'B', width: 2560, height: 1440, scale: 1}];
        const first = await once();
        const b = first.shown.get('B');
        ctx.monitors = [FHD];
        const second = await once({now: now + 20000});
        assertEqual(second.drew, true);
        assertDeepEqual([...backend.shows[1].keys()], ['A']);
        assertTrue(exists(b), 'the picture of B was deleted');
        assertDeepEqual(pictureFiles(paths), ['picture-1920x1080@1.png', 'picture-2560x1440@1.png']);
    }));

// The wallpaper program can report a symbolic link in the folder. The sweep must keep the
// link, not only the file that it points to.
test('a reported picture symlink in the folder survives the sweep', () =>
    withRun(async ({paths, backend, once}) => {
        const picture = (await once()).shown.get('A');
        const link = `${paths.runtimeDir}/picture-x.png`;
        Gio.File.new_for_path(link).make_symbolic_link(GLib.path_get_basename(picture), null);
        // B is not in the monitor list: no show call of the run replaces its picture.
        backend.map.set('B', link);
        await once({now: now + 20000});
        assertTrue(GLib.file_test(link, GLib.FileTest.IS_SYMLINK), 'the reported link was deleted');
        assertTrue(exists(picture), 'the target of the link was deleted');
    }));

// The monitor list can omit an output that still shows our picture: a saved list after
// a failed monitor query, or an output that comes during the requests. No show call of
// this run replaces that picture, so it must stay.
test('shown path of an output outside the snapshot survives both sweeps', () =>
    withRun(async ({ctx, server, paths, backend, once}) => {
        ctx.monitors = [FHD, {name: 'C', width: 2560, height: 1440, scale: 1}];
        const first = await once();
        const c = first.shown.get('C');
        ctx.monitors = [FHD];
        server.setRoute('/api/v1/alerts', {body: JSON.stringify({oblasts: [], raions: []})});
        let filesAtShow = null;
        const show = backend.show;
        backend.show = async (runner, map) => {
            filesAtShow = pictureFiles(paths);
            await show(runner, map);
        };
        const second = await once({now: now + 20000});
        assertEqual(second.drew, true);
        assertDeepEqual([...backend.shows[1].keys()], ['A']);
        assertTrue(filesAtShow.includes(GLib.path_get_basename(c)), 'the start sweep deleted the picture of C');
        assertTrue(exists(c), 'the end sweep deleted the picture of C');
        assertDeepEqual(pictureFiles(paths), [GLib.path_get_basename(second.shown.get('A')), GLib.path_get_basename(c)].sort());
    }, {fileNames: 'unique'}));

test('removed monitor of a shared size keeps the file of the other monitor', () =>
    withRun(async ({ctx, backend, once}) => {
        ctx.monitors = [FHD, {...FHD, name: 'B'}];
        const first = await once();
        ctx.monitors = [FHD];
        // The picture of A does not change, so nothing is drawn or shown.
        const second = await once({now: now + 20000});
        assertEqual(second.drew, false);
        assertEqual(backend.shows.length, 1);
        assertTrue(exists(first.shown.get('A')), 'the shared file was deleted');
        assertDeepEqual(entries(second.shown), [['A', first.shown.get('A')]]);
    }));

test('foreign picture is shown again without a draw', () => withRun(async ({paths, backend, once}) => {
    const first = await once();
    backend.map.set('A', '/other.png');
    const second = await once({now: now + 20000});
    assertEqual(second.drew, false);
    assertEqual(backend.shows.length, 2);
    assertDeepEqual(entries(backend.shows[1]), entries(first.shown));
    assertTrue(exists(first.shown.get('A')), 'the picture was deleted');
    assertDeepEqual(readJson(paths.statePath, null).pictures, {'1920x1080@1': first.shown.get('A')});
}));

test('foreign picture with unique names: shown again under the same name', () =>
    withRun(async ({paths, backend, once}) => {
        const first = await once();
        backend.map.set('A', '/other.png');
        const second = await once({now: now + 20000});
        assertEqual(second.drew, false);
        assertDeepEqual(entries(backend.shows[1]), entries(first.shown));
        assertDeepEqual(pictureFiles(paths), [GLib.path_get_basename(first.shown.get('A'))]);
    }, {fileNames: 'unique'}));

test('only the outputs that differ get a show call', () => withRun(async ({ctx, backend, once}) => {
    ctx.monitors = [FHD, {...FHD, name: 'B'}];
    await once();
    backend.map.set('B', '/other.png');
    const second = await once({now: now + 20000});
    assertEqual(second.drew, false);
    assertDeepEqual([...backend.shows[1].keys()], ['B']);
}));

// hyprpaper reports the path with every symbolic link resolved.
test('a resolved path that names the same file is not shown again', () =>
    withRun(async ({dir, paths, backend, once}) => {
        GLib.mkdir_with_parents(`${dir}/run`, 0o700);
        Gio.File.new_for_path(`${dir}/link`).make_symbolic_link(`${dir}/run`, null);
        const linked = {...paths, runtimeDir: `${dir}/link/wayland-air-raid-map`,
            statePath: `${dir}/link/wayland-air-raid-map/state.json`};
        const first = await once({paths: linked});
        backend.map.set('A', `${paths.runtimeDir}/${GLib.path_get_basename(first.shown.get('A'))}`);
        const second = await once({paths: linked, now: now + 20000});
        assertEqual(second.drew, false);
        assertEqual(backend.shows.length, 1, 'the same file was shown again');
        assertTrue(exists(first.shown.get('A')), 'the picture on screen was deleted');
    }, {fileNames: 'unique'}));

test('a failed query of the wallpaper program shows on every output with a warning', () =>
    withRun(async ({ctx, backend, once}) => {
        ctx.monitors = [FHD, {...FHD, name: 'B'}];
        await once();
        backend.shownError = 'awww query failed';
        const second = await once({now: now + 20000});
        assertEqual(second.drew, false);
        assertDeepEqual([...backend.shows[1].keys()].sort(), ['A', 'B']);
        assertDeepEqual(second.warnings, ['wallpaper program: awww query failed; showing the picture on every monitor']);
    }));

// Only the first query fails. After the show call a second query gives the files on
// screen: C keeps its picture, and the old picture of A goes.
test('failed query then successful show keeps the picture of an output outside the snapshot', () =>
    withRun(async ({ctx, server, paths, backend, once}) => {
        ctx.monitors = [FHD, {name: 'C', width: 2560, height: 1440, scale: 1}];
        const first = await once();
        const c = first.shown.get('C');
        ctx.monitors = [FHD];
        server.setRoute('/api/v1/alerts', {body: JSON.stringify({oblasts: [], raions: []})});
        const shown = backend.shown;
        let queries = 0;
        backend.shown = async runner => {
            if (queries++ === 0) throw new Error('hyprctl hyprpaper listactive failed');
            return shown(runner);
        };
        const second = await once({now: now + 20000});
        assertEqual(second.drew, true);
        assertDeepEqual([...backend.shows[1].keys()], ['A']);
        assertTrue(exists(c), 'the end sweep deleted the picture of C');
        assertDeepEqual(pictureFiles(paths), [GLib.path_get_basename(second.shown.get('A')), GLib.path_get_basename(c)].sort());
    }, {fileNames: 'unique'}));

test('unique names: a failed query keeps the old picture until the show call', () =>
    withRun(async ({server, paths, backend, once}) => {
        const first = await once();
        server.setRoute('/api/v1/alerts', {body: JSON.stringify({oblasts: [], raions: []})});
        backend.shownError = 'hyprctl hyprpaper listactive failed';
        let filesAtShow = null;
        const show = backend.show;
        backend.show = async (runner, map) => {
            filesAtShow = pictureFiles(paths);
            await show(runner, map);
        };
        const second = await once({now: now + 20000});
        assertEqual(second.drew, true);
        assertTrue(filesAtShow.includes(GLib.path_get_basename(first.shown.get('A'))), 'the old picture was deleted before the show call');
        // The second query after the show call fails too: no answer, so no picture goes.
        assertDeepEqual(pictureFiles(paths),
            [GLib.path_get_basename(first.shown.get('A')), GLib.path_get_basename(second.shown.get('A'))].sort());
    }, {fileNames: 'unique'}));

// After a show call and a failed state write, A shows a file that the state file does not
// name. Without a query, no sweep of the run can know that file, so no picture goes.
test('failed query deletes no picture', () =>
    withRun(async ({server, paths, backend, once}) => {
        await once();
        const shownFile = `${paths.runtimeDir}/picture-1920x1080@1-${now + 1000}.png`;
        GLib.file_set_contents(shownFile, 'x');
        backend.map.set('A', shownFile);
        const leftovers = ['picture-1920x1080@1.png.tmp', '.goutputstream-ABC'];
        for (const name of leftovers) GLib.file_set_contents(`${paths.runtimeDir}/${name}`, 'x');
        const before = pictureFiles(paths).filter(name => name.endsWith('.png'));
        server.setRoute('/api/v1/alerts', {body: JSON.stringify({oblasts: [], raions: []})});
        backend.shownError = 'hyprctl hyprpaper listactive failed';
        backend.showError = 'hyprpaper did not show the new picture in 2 s';
        let filesAtShow = null;
        const show = backend.show;
        backend.show = async (runner, map) => {
            filesAtShow = runtimeFiles(paths);
            await show(runner, map);
        };
        await assertRejects(once({now: now + 20000}), /did not show/);
        for (const name of before) {
            assertTrue(filesAtShow.includes(name), `the start sweep deleted ${name}`);
            assertTrue(exists(`${paths.runtimeDir}/${name}`), `the failure cleanup deleted ${name}`);
        }
        // The leftovers of a killed run still go.
        for (const name of leftovers) assertTrue(!filesAtShow.includes(name), `${name} is still there`);
    }, {fileNames: 'unique'}));

test('backend show failure is a run error and keeps the state', () =>
    withRun(async ({server, paths, backend, once}) => {
        await once();
        const before = readJson(paths.statePath, null);
        server.setRoute('/api/v1/alerts', {body: JSON.stringify({oblasts: [], raions: []})});
        backend.showError = 'awww img failed';
        await assertRejects(once({now: now + 20000}), /^awww img failed$/);
        // Stable names: the draw cleared the saved render key. The saved data stays.
        assertDeepEqual(readJson(paths.statePath, null), {...before, renderKey: ''});
        // The next run tries again.
        backend.showError = null;
        const third = await once({now: now + 25000});
        assertEqual(third.drew, true);
        assertEqual(backend.shows.length, 3);
        assertTrue(readJson(paths.statePath, null).renderKey !== before.renderKey, 'the state did not move');
    }));

const textOf = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
const sha256Of = path => GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, GLib.file_get_contents(path)[1]);

// A state file that is a folder cannot be written, also by root.
function blockStateFile(paths) {
    GLib.unlink(paths.statePath);
    GLib.mkdir_with_parents(paths.statePath, 0o700);
}

// With stable names, the draw replaces the picture of the saved render key. If the state
// write after the show fails, the state file must not name the new picture as the
// picture of the old view.
test('stable names: a failed state write after the show draws again when the view returns', () =>
    withRun(async ({server, paths, backend, once}) => {
        const picture = (await once()).shown.get('A');
        // The state write after the show fails. A failed atomic write keeps the file as it
        // was before the write: the text at the show.
        let textAtShow = null;
        const show = backend.show;
        backend.show = async (runner, map, options) => {
            await show(runner, map, options);
            textAtShow = textOf(paths.statePath);
            blockStateFile(paths);
        };
        server.setRoute('/api/v1/alerts', {body: JSON.stringify({oblasts: [], raions: []})});
        const second = await once({now: now + 20000});
        assertTrue(second.drew && second.warnings.some(w => w.startsWith('state file: ')), second.warnings.join(' | '));
        backend.show = show;
        GLib.rmdir(paths.statePath);
        GLib.file_set_contents(paths.statePath, textAtShow);
        // The alerts return to the view of the first run.
        server.setRoute('/api/v1/alerts', {body: JSON.stringify(ALERTS)});
        const third = await once({now: now + 25000});
        assertEqual(third.drew, true, 'the run did not draw again');
        assertEqual(backend.shows.length, 3, 'the run did not show again');
        assertColorNear(pixelReaderFromPath(picture)(...INSIDE), '#cf4655');
    }));

test('stable names: a failed invalidation write leaves the stable files untouched', () =>
    withRun(async ({server, paths, backend, once}) => {
        const picture = (await once()).shown.get('A');
        const before = sha256Of(picture);
        blockStateFile(paths);
        server.setRoute('/api/v1/alerts', {body: JSON.stringify({oblasts: [], raions: []})});
        let error = null;
        try {
            await once({now: now + 20000});
        } catch (e) {
            error = e;
        }
        assertEqual(sha256Of(picture), before, 'the stable picture was replaced');
        assertDeepEqual(pictureFiles(paths), ['picture-1920x1080@1.png']);
        assertEqual(backend.shows.length, 1, 'a show call');
        assertTrue(error !== null && /^state file: cannot clear the saved picture key: /.test(error.message),
            `error: ${error}`);
    }));

test('unique names: a failed show keeps the picture on screen', () =>
    withRun(async ({server, paths, backend, once}) => {
        const first = await once();
        server.setRoute('/api/v1/alerts', {body: JSON.stringify({oblasts: [], raions: []})});
        backend.showError = 'hyprpaper did not show the new picture in 2 s';
        await assertRejects(once({now: now + 20000}), /did not show/);
        assertTrue(exists(first.shown.get('A')), 'the picture on screen was deleted');
        assertTrue(pictureFiles(paths).length <= 2, pictureFiles(paths).join(' '));
        // Many failed runs do not fill the folder.
        for (let n = 2; n < 6; n++)
            await assertRejects(once({now: now + n * 20000}), /did not show/);
        assertTrue(pictureFiles(paths).length <= 2, pictureFiles(paths).join(' '));
        assertTrue(exists(first.shown.get('A')), 'the picture on screen was deleted');
    }, {fileNames: 'unique'}));

test('threat outage draws stale threats and exits normally', () => withRun(async ({server, paths, once}) => {
    await once();
    server.setRoute('/api/v1/threats', {status: 503, body: 'down'});
    const second = await once({now: now + 20000});
    assertEqual(second.drew, true);
    assertDeepEqual(second.warnings, ['threats: HTTP 503']);
    const state = readJson(paths.statePath, null);
    assertEqual(state.threats.error, 'HTTP 503');
    assertDeepEqual(state.threats.payload, THREATS, 'the last valid threats are kept');
    assertEqual(state.threats.lastSuccess, now);
    assertEqual(state.alerts.error, '');
    assertEqual(state.alerts.lastSuccess, now + 20000);
}));

test('invalid alerts keep the last valid alerts', () => withRun(async ({server, paths, once}) => {
    await once();
    server.setRoute('/api/v1/alerts', {body: JSON.stringify({oblasts: [{key: 'elsewhere'}], raions: []})});
    const second = await once({now: now + 20000});
    assertEqual(second.drew, true);
    const state = readJson(paths.statePath, null);
    assertEqual(state.alerts.error, 'Alert region missing from map boundaries: oblasts "elsewhere"');
    assertDeepEqual(state.alerts.payload, ALERTS);
}));

const monotonicMs = () => GLib.get_monotonic_time() / 1000;
test('a run with no time left rejects and shows nothing', () => withRun(async ({backend, once}) => {
    await assertRejects(once({deadline: monotonicMs() - 1}), /The run used its time budget of 22 s\./);
    assertEqual(backend.shows.length, 0);
}));
test('a command gets no more than the time left in the run', () => withRun(async ({runner, once}) => {
    await once({deadline: monotonicMs() + 3000});
    const timeout = runner.options[0].timeoutMs;
    assertTrue(timeout > 2000 && timeout <= 3000, `timeout ${timeout}`);
}));
test('the show call gets the time left as its wait limit', () => withRun(async ({backend, once}) => {
    // The requests leave 5 s in the budget. A slow query of the wallpaper program uses
    // them until 1.9 s are left.
    const shown = backend.shown;
    backend.shown = async runner => {
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(0, Math.floor(runner.remaining()) - 1900),
            () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
        return shown(runner);
    };
    // 8 s: the requests get about 3 s, far above the 1 s minimum.
    await once({deadline: monotonicMs() + 8000});
    const limit = backend.showOptions[0].limitMs;
    assertTrue(limit > 0 && limit <= 1900, `limit ${limit}`);
    assertTrue(Number.isInteger(limit), `limit ${limit} is not a whole number of ms`);
}));
test('the wait limit of the show call is 2 s at most', () => withRun(async ({backend, once}) => {
    await once({deadline: monotonicMs() + 20000});
    assertEqual(backend.showOptions[0].limitMs, 2000);
}));

// A session that never answers. getJson cancels each request at its deadline; times maps
// each URL path to the time from the send to the cancel, which is the deadline of the request.
function stalledSession() {
    const times = new Map();
    return {
        times,
        send_async(msg, _priority, cancellable) {
            const start = monotonicMs();
            const path = msg.get_uri().get_path();
            return new Promise((_resolve, reject) => {
                cancellable.connect(() => {
                    times.set(path, monotonicMs() - start);
                    reject(new Error('cancelled'));
                });
            });
        },
    };
}

test('requests get the remaining budget minus the reserve', () => withRun(async ({once}) => {
    const session = stalledSession();
    // 8 s left and a reserve of 5 s: each request gets about 3 s.
    await once({session, deadline: monotonicMs() + 8000});
    assertDeepEqual([...session.times.keys()].sort(),
        ['/api/v1/alerts', '/api/v1/threats', '/oblasts.geojson', '/raions.geojson']);
    for (const [path, ms] of session.times)
        assertTrue(ms > 1500 && ms < 4500, `${path}: ${Math.round(ms)} ms`);
}));

// Each file in the runtime folder: its name, inode and modification time. An atomic write
// gives a new inode; a write in place gives a new modification time.
const folderSnapshot = paths => runtimeFiles(paths).map(name => {
    const info = Gio.File.new_for_path(`${paths.runtimeDir}/${name}`)
        .query_info('unix::inode,time::modified,time::modified-usec', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    return [name, info.get_attribute_uint64('unix::inode'), info.get_attribute_uint64('time::modified'),
        info.get_attribute_uint32('time::modified-usec')];
});

test('no request starts when the budget is spent', () => withRun(async ({server, paths, backend, once}) => {
    await once();
    // A leftover of a killed run: a sweep would delete it.
    GLib.file_set_contents(`${paths.runtimeDir}/picture-1920x1080@1.png.tmp`, 'x');
    const hits = () => [...server.hits.values()].reduce((sum, n) => sum + n, 0);
    const before = {hits: hits(), shows: backend.shows.length, state: textOf(paths.statePath), files: folderSnapshot(paths)};
    // The monitor list cannot start either: the run uses the saved list.
    const second = await once({now: now + 20000, deadline: monotonicMs() - 1});
    assertEqual(hits(), before.hits, 'a request started');
    assertEqual(backend.shows.length, before.shows, 'a show call');
    assertDeepEqual(folderSnapshot(paths), before.files, 'a file in the runtime folder changed');
    assertEqual(textOf(paths.statePath), before.state, 'the state file changed');
    assertEqual(second.drew, false);
    assertEqual(second.shown.size, 0);
    assertTrue(second.warnings.includes('no time left for the requests; the picture stays'), second.warnings.join(' | '));
}));
test('a failed monitor list uses the last monitor list', () => withRun(async ({ctx, once}) => {
    await once();
    ctx.monitorError = 'no answer';
    const second = await once({now: now + 60000});
    assertEqual(second.drew, true);
    assertDeepEqual(pictureSize(second.shown.get('A')), [1920, 1080]);
    assertDeepEqual(second.warnings, ['monitors: fake-outputs failed with status 1: no answer; using the last monitor list']);
}));

test('no monitor list and none saved throws', () => withRun(async ({ctx, server, paths, backend, once}) => {
    ctx.monitorError = 'no answer';
    await assertRejects(once(), /^No monitor list: fake-outputs failed with status 1: no answer$/);
    assertEqual(server.hits.size, 0, 'no request without a monitor list');
    assertEqual(backend.shows.length, 0);
    assertTrue(!exists(paths.statePath), 'no state file');
}));

test('a monitor change draws a new picture', () => withRun(async ({ctx, paths, once}) => {
    await once();
    ctx.monitors = [{...FHD, width: 1080, height: 1920}];
    const second = await once({now: now + 20000});
    assertEqual(second.drew, true);
    assertDeepEqual(pictureSize(second.shown.get('A')), [1080, 1920]);
    assertDeepEqual(readJson(paths.statePath, null).monitors, ctx.monitors);
    assertDeepEqual(pictureFiles(paths), ['picture-1080x1920@1.png']);
}));

test('the env display override sets the monitor list', () => withRun(async ({paths, runner, once}) => {
    const result = await once({env: {AIR_RAID_MAP_DISPLAY: '1280x720@1'}});
    assertDeepEqual(entries(result.shown), [['OUT-1', `${paths.runtimeDir}/picture-1280x720@1.png`]]);
    assertEqual(runner.calls.length, 0);
}));

// A failed boundary load is never a run error. Without boundaries the picture shows
// the loading message; the alerts are checked only for their shape.
for (const [name, route] of [
    ['a boundary outage', {status: 503, body: 'down'}],
    ['invalid boundaries', {body: JSON.stringify({type: 'FeatureCollection', features: []})}],
]) {
    test(`loading picture after ${name} without a cache`, () => withRun(async ({paths, once}) => {
        const result = await once();
        assertEqual(result.drew, true);
        const read = pixelReaderFromPath(result.shown.get('A'));
        assertColorNear(read(...INSIDE), '#0e1722');
        assertTrue(hasLoadingMessage(read), 'no loading message');
        assertTrue(result.warnings.length === 2 && result.warnings[0].startsWith('boundaries: ') &&
            result.warnings[1] === 'alerts: Boundaries unavailable',
        `warnings: ${JSON.stringify(result.warnings)}`);
        const state = readJson(paths.statePath, null);
        assertEqual(state.alerts.error, 'Boundaries unavailable');
        assertEqual(state.alerts.payload, null);
    }, {serverRoutes: {...routes(), '/oblasts.geojson': route}}));
}

// A cache folder that is a file makes every write fail, also for root.
test('a cache that cannot be written still draws the map', () => withRun(async ({dir, paths, once}) => {
    GLib.mkdir_with_parents(`${dir}/cache`, 0o700);
    GLib.file_set_contents(paths.cacheDir, 'not a folder');
    const result = await once();
    assertEqual(result.drew, true);
    const read = pixelReaderFromPath(result.shown.get('A'));
    assertColorNear(read(...INSIDE), '#cf4655');
    assertTrue(!hasLoadingMessage(read), 'the loading message is drawn');
    assertTrue(result.warnings.length === 2 && result.warnings.every(w => w.startsWith('boundary cache: ')),
        `warnings: ${JSON.stringify(result.warnings)}`);
}));

test('boundaries come back after an outage', () => withRun(async ({server, once}) => {
    const loading = await once();
    assertTrue(hasLoadingMessage(pixelReaderFromPath(loading.shown.get('A'))), 'no loading message');
    server.setRoute('/oblasts.geojson', {body: GEOJSON, etag: '"o1"'});
    const second = await once({now: now + 20000});
    assertEqual(second.drew, true);
    assertColorNear(pixelReaderFromPath(second.shown.get('A'))(...INSIDE), '#cf4655');
}, {serverRoutes: {...routes(), '/oblasts.geojson': {status: 503, body: 'down'}}}));

test('boundaries and both feeds are requested at the same time', () => withRun(async ({server, once}) => {
    for (const [path, route] of Object.entries(routes()))
        server.setRoute(path, {...route, delayMs: 300});
    const result = await once();
    assertEqual(server.maxWaiting, 4);
    assertEqual(result.drew, true);
}));

test('leftovers of a killed run are removed', () => withRun(async ({paths, once}) => {
    GLib.mkdir_with_parents(paths.runtimeDir, 0o700);
    for (const name of ['picture-111.png', 'picture-1920x1080@1.png.tmp', 'picture-333.png', '.goutputstream-ABC'])
        GLib.file_set_contents(`${paths.runtimeDir}/${name}`, 'x');
    GLib.file_set_contents(`${paths.runtimeDir}/notes.txt`, 'not ours');
    await once();
    assertDeepEqual(runtimeFiles(paths), ['notes.txt', 'picture-1920x1080@1.png', 'state.json']);
}));

test('a run that does not draw removes leftovers of a killed run', () => withRun(async ({paths, once}) => {
    const first = await once();
    for (const name of ['picture-111.png', 'picture-222.png.tmp', '.goutputstream-ABC123'])
        GLib.file_set_contents(`${paths.runtimeDir}/${name}`, 'x');
    const second = await once({now: now + 20000});
    assertEqual(second.drew, false);
    assertDeepEqual(runtimeFiles(paths), [GLib.path_get_basename(first.shown.get('A')), 'state.json']);
}));

test('a file that the sweep cannot delete is one warning, not an error', () => withRun(async ({paths, once}) => {
    // unlink(2) fails on a folder.
    GLib.mkdir_with_parents(`${paths.runtimeDir}/picture-444.png`, 0o700);
    const result = await once();
    assertTrue(result.drew, 'the run did not draw');
    const warnings = result.warnings.filter(w => w.startsWith('old file:'));
    assertEqual(warnings.length, 1, result.warnings.join(' | '));
    assertTrue(warnings[0].includes('picture-444.png'), warnings[0]);
}));

test('a picture path outside the runtime folder in the state file is not used', () =>
    withRun(async ({dir, paths, backend, once}) => {
        await once();
        const outside = `${dir}/picture-1920x1080@1.png`;
        GLib.file_set_contents(outside, 'not ours');
        const state = readJson(paths.statePath, null);
        GLib.file_set_contents(paths.statePath, JSON.stringify({...state,
            pictures: {'1920x1080@1': outside}, wanted: {A: outside}}));
        backend.map.set('A', outside);
        const second = await once({now: now + 20000});
        assertEqual(second.drew, true);
        assertEqual(second.shown.get('A'), `${paths.runtimeDir}/picture-1920x1080@1.png`);
        assertTrue(exists(outside), 'a file outside the folder was deleted');
    }));

test('a stray picture on screen is kept until the show call replaces it', () =>
    withRun(async ({ctx, paths, backend, once}) => {
        ctx.monitors = [FHD, {...FHD, name: 'B'}];
        await once();
        const stray = `${paths.runtimeDir}/picture-999.png`;
        GLib.file_set_contents(stray, 'x');
        backend.map.set('B', stray);
        // B shows the stray file: the show call changes it, and then it goes.
        const second = await once({now: now + 20000});
        assertDeepEqual([...backend.shows[1].keys()], ['B']);
        assertTrue(!exists(stray), 'the file that no output shows is still there');
        assertEqual(second.drew, false);
    }));

// A damaged state file, or a state file of another version, gives the start state:
// the run is a first run. damage(state) gives the text of the state file.
const DAMAGES = [
    ['a state file that is not JSON', () => '{"version": 1, "alerts": {"payload"'],
    ['a state file with values of the wrong type', () => JSON.stringify({version: 1,
        alerts: 'x', threats: [1], monitors: 'x', renderKey: 7, pictures: [], wanted: 3})],
    ['a state file with bad monitors', state => JSON.stringify({...state,
        monitors: [{name: 'A', width: -1, height: 1080, scale: 1}], pictures: {'1920x1080@1': 7}})],
    ['a state file of another version', state => JSON.stringify({...state, version: 2})],
];

for (const [name, damage] of DAMAGES) {
    test(`${name} gives a first run`, () => withRun(async ({paths, once}) => {
        await once();
        GLib.file_set_contents(paths.statePath, damage(readJson(paths.statePath, null)));
        // With the saved state, the same data in the same minute is not drawn again.
        const second = await once({now: now + 20000});
        assertEqual(second.drew, true);
        assertDeepEqual(second.warnings, []);
        assertColorNear(pixelReaderFromPath(second.shown.get('A'))(...INSIDE), '#cf4655');
        const state = readJson(paths.statePath, null);
        assertEqual(state.version, 1);
        assertEqual(state.alerts.lastSuccess, now + 20000);
        assertDeepEqual(state.pictures, {'1920x1080@1': second.shown.get('A')});
    }));
}

test('damaged saved monitors are no monitor list', () => withRun(async ({ctx, paths, once}) => {
    await once();
    const state = readJson(paths.statePath, null);
    GLib.file_set_contents(paths.statePath, JSON.stringify({...state, monitors: [{name: 'A', width: 0, height: 1, scale: 1}]}));
    ctx.monitorError = 'no answer';
    await assertRejects(once({now: now + 20000}), /^No monitor list: /);
}));

// Runs argv in a new process; env sets its variables (null removes one).
async function spawn(argv, env) {
    // GJS 1.80 can refuse the callbacks of the fixture server and of the process while
    // a garbage collection is in progress. A full collection here makes that less likely.
    System.gc();
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });
    for (const [name, value] of Object.entries(env)) {
        if (value === null) launcher.unsetenv(name);
        else launcher.setenv(name, value, true);
    }
    const process = launcher.spawnv(argv);
    const [stdout, stderr] = await process.communicate_utf8_async(null, null);
    return {status: process.get_exit_status(), stdout, stderr};
}

const GJS = GLib.find_program_in_path('gjs');
const runMain = env => spawn([GJS, '-m', GLib.filename_from_uri(MAIN)[0]], env);

function writeScript(path, text) {
    GLib.file_set_contents(path, text);
    GLib.chmod(path, 0o755);
}

// The variables of main.js for a run in dir. A folder bin with fake systemctl and
// awww comes first in PATH; each call appends its arguments to dir/calls.
function mainEnv(dir, server) {
    GLib.mkdir_with_parents(`${dir}/bin`, 0o755);
    writeScript(`${dir}/bin/systemctl`, `#!/bin/sh\necho "systemctl $*" >> '${dir}/calls'\nexit \${FAKE_SYSTEMCTL_STATUS:-0}\n`);
    writeScript(`${dir}/bin/awww`, `#!/bin/sh
echo "awww $*" >> '${dir}/calls'
case "$1" in
img) if [ -n "$FAKE_AWWW_LOGOUT" ]; then rm -f '${dir}/sway.sock'; echo 'awww: daemon is gone' >&2; exit 1; fi ;;
query) if [ -f '${dir}/shown.json' ]; then cat '${dir}/shown.json'; else echo '{}'; fi ;;
esac
exit 0
`);
    GLib.file_set_contents(`${dir}/sway.sock`, '');
    return {
        PATH: `${dir}/bin:${GLib.getenv('PATH')}`,
        XDG_RUNTIME_DIR: `${dir}/run`, XDG_CACHE_HOME: `${dir}/cache`, XDG_STATE_HOME: `${dir}/state`,
        XDG_DATA_HOME: `${dir}/data`, AIR_RAID_MAP_DISPLAY: '1280x720@1',
        AIR_RAID_MAP_API_BASE: server ? server.base : 'http://127.0.0.1:9', AIR_RAID_MAP_LABEL_MODE: null,
        HYPRLAND_INSTANCE_SIGNATURE: null, SWAYSOCK: `${dir}/sway.sock`, NIRI_SOCKET: null,
    };
}

const calls = dir => {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(`${dir}/calls`)[1]).trim().split('\n');
    } catch (e) {
        return [];
    }
};

// A process named awww-daemon, so that main.js finds awww. A shell script gets the
// name of its file as its process name.
async function withDaemon(dir, fn) {
    writeScript(`${dir}/bin/awww-daemon`, '#!/bin/sh\nwhile :; do sleep 1; done\n');
    const daemon = Gio.Subprocess.new([`${dir}/bin/awww-daemon`], Gio.SubprocessFlags.NONE);
    try {
        await fn();
    } finally {
        daemon.send_signal(15);
        daemon.wait(null);
    }
}

test('main runs once with awww and exits 0', () => withRun(async ({server, dir}) => {
    const env = mainEnv(dir, server);
    await withDaemon(dir, async () => {
        const result = await runMain(env);
        assertDeepEqual(result, {status: 0, stdout: '', stderr: ''});
    });
    const state = readJson(`${dir}/run/wayland-air-raid-map/state.json`, null);
    const picture = `${dir}/run/wayland-air-raid-map/picture-1280x720@1.png`;
    assertDeepEqual(state.pictures, {'1280x720@1': picture});
    assertDeepEqual(pictureSize(picture), [1280, 720]);
    assertDeepEqual(calls(dir).filter(line => line.startsWith('awww img')),
        [`awww img -o OUT-1 --resize crop --transition-type none ${picture}`]);
    assertEqual(server.hits.get('/api/v1/alerts'), 1);
}));

// swaybg next to awww: the map goes to awww, and each run warns in the journal that
// swaybg can cover it. The run does not fail.
test('main warns when swaybg runs next to awww-daemon', () => withRun(async ({server, dir}) => {
    const env = mainEnv(dir, server);
    writeScript(`${dir}/bin/swaybg`, '#!/bin/sh\nwhile :; do sleep 1; done\n');
    const swaybg = Gio.Subprocess.new([`${dir}/bin/swaybg`], Gio.SubprocessFlags.NONE);
    try {
        await withDaemon(dir, async () => {
            const result = await runMain(env);
            assertEqual(result.status, 0, result.stderr);
            assertTrue(/^wayland-air-raid-map: warning: swaybg runs too: it covers the map of awww [^\n]*swaymsg reload\. [^\n]*\n$/.test(result.stderr),
                result.stderr);
        });
    } finally {
        swaybg.send_signal(15);
        swaybg.wait(null);
    }
    assertEqual(calls(dir).filter(line => line.startsWith('awww img')).length, 1);
}));

test('main warns about a bad label mode and still runs', () => withRun(async ({server, dir}) => {
    const env = {...mainEnv(dir, server), AIR_RAID_MAP_LABEL_MODE: 'sometimes'};
    await withDaemon(dir, async () => {
        const result = await runMain(env);
        assertDeepEqual(result, {status: 0, stdout: '', stderr:
            'wayland-air-raid-map: warning: AIR_RAID_MAP_LABEL_MODE=sometimes is not updated or unchanged; using updated\n'});
    });
}));

test('main stops the timer when the session ended', () => withRun(async ({dir}) => {
    const env = {...mainEnv(dir, null), SWAYSOCK: `${dir}/gone.sock`};
    const result = await runMain(env);
    assertDeepEqual(result, {status: 0, stdout: 'wayland-air-raid-map: the session ended; stopping the timer\n', stderr: ''});
    assertDeepEqual(calls(dir), ['systemctl --user stop --no-block wayland-air-raid-map.timer']);
}));

test('main exits 0 and stops the timer when the session ends during the run', () => withRun(async ({server, dir}) => {
    const env = {...mainEnv(dir, server), FAKE_AWWW_LOGOUT: '1'};
    let result;
    await withDaemon(dir, async () => {
        result = await runMain(env);
    });
    assertEqual(result.status, 0, result.stderr);
    assertEqual(result.stdout, 'wayland-air-raid-map: the session ended; stopping the timer\n');
    assertTrue(/^wayland-air-raid-map: warning: awww img failed \(status 1\): awww: daemon is gone \(the session ended\)\n$/.test(result.stderr),
        result.stderr);
    assertEqual(calls(dir).at(-1), 'systemctl --user stop --no-block wayland-air-raid-map.timer');
}));

// The logout comes during the process scan of the wallpaper program check: a module that
// runs before main.js makes the scan of /proc delete the compositor socket and read an
// empty folder (no wallpaper program). Static imports, because main.js runs its main
// loop while it loads: in a dynamic import() its promises do not complete.
test('session end during backend detection exits 0 and stops the timer', () => withRun(async ({dir}) => {
    const env = mainEnv(dir, null);
    GLib.mkdir_with_parents(`${dir}/proc`, 0o700);
    GLib.file_set_contents(`${dir}/logout.js`, `import GLib from 'gi://GLib';
const open = GLib.Dir.open;
GLib.Dir.open = (path, flags) => {
    if (path !== '/proc') return open(path, flags);
    GLib.unlink(${JSON.stringify(env.SWAYSOCK)});
    return open(${JSON.stringify(`${dir}/proc`)}, flags);
};
`);
    GLib.file_set_contents(`${dir}/main-logout.js`, `import './logout.js';\nimport ${JSON.stringify(MAIN)};\n`);
    const result = await spawn([GJS, '-m', `${dir}/main-logout.js`], env);
    assertEqual(result.status, 0, result.stderr);
    assertEqual(result.stdout, 'wayland-air-raid-map: the session ended; stopping the timer\n');
    assertTrue(/^wayland-air-raid-map: warning: No supported wallpaper program runs\.[^\n]* \(the session ended\)\n$/.test(result.stderr),
        result.stderr);
    assertDeepEqual(calls(dir), ['systemctl --user stop --no-block wayland-air-raid-map.timer']);
}));

// No wallpaper program runs: a run at login can come before the compositor starts it
// (the timer starts at once). While the compositor socket is younger than 20 s (mtime),
// the run waits for the next one: exit 0, no failure banner. After that, exit 1.
// A module before main.js makes the scan of /proc read an empty folder.
async function runMainWithoutPrograms(dir, env) {
    GLib.mkdir_with_parents(`${dir}/proc`, 0o700);
    GLib.file_set_contents(`${dir}/noproc.js`, `import GLib from 'gi://GLib';
const open = GLib.Dir.open;
GLib.Dir.open = (path, flags) => open(path === '/proc' ? ${JSON.stringify(`${dir}/proc`)} : path, flags);
`);
    GLib.file_set_contents(`${dir}/main-noproc.js`, `import './noproc.js';\nimport ${JSON.stringify(MAIN)};\n`);
    return spawn([GJS, '-m', `${dir}/main-noproc.js`], env);
}

function setMtime(path, seconds) {
    const info = new Gio.FileInfo();
    info.set_attribute_uint64('time::modified', seconds);
    Gio.File.new_for_path(path).set_attributes_from_info(info, Gio.FileQueryInfoFlags.NONE, null);
}

test('main waits for the wallpaper program while the session is new', () => withRun(async ({dir}) => {
    const env = mainEnv(dir, null);
    const result = await runMainWithoutPrograms(dir, env);
    assertDeepEqual(result, {status: 0, stdout: 'wayland-air-raid-map: waiting for the wallpaper program: the session started less than 20 s ago\n', stderr: ''});
    assertDeepEqual(calls(dir), []);
}));

test('main exits 1 when no wallpaper program runs 20 s after the session start', () => withRun(async ({dir}) => {
    const env = mainEnv(dir, null);
    setMtime(env.SWAYSOCK, Math.floor(Date.now() / 1000) - 21);
    const result = await runMainWithoutPrograms(dir, env);
    assertEqual(result.status, 1);
    assertTrue(/^wayland-air-raid-map: No supported wallpaper program runs\./.test(result.stderr), result.stderr);
}));

// A clock jump back makes the socket age negative: that is not a new session.
test('main does not wait when the socket mtime is in the future', () => withRun(async ({dir}) => {
    const env = mainEnv(dir, null);
    setMtime(env.SWAYSOCK, Math.floor(Date.now() / 1000) + 3600);
    const result = await runMainWithoutPrograms(dir, env);
    assertEqual(result.status, 1);
    assertTrue(/^wayland-air-raid-map: No supported wallpaper program runs\./.test(result.stderr), result.stderr);
}));

// The first write in the runtime folder can be the cache of the hyprpaper check, before
// the run makes the picture folder. Only the user can list the runtime folder (mode 0700).
// A hyprpaper 0.8.5 with no marker: the check writes the cache, then refuses the run. A
// module before main.js shows a fake /proc with one process named hyprpaper.
test('main makes the runtime folder with mode 0700 before the hyprpaper check cache', () => withRun(async ({dir}) => {
    const env = {...mainEnv(dir, null), SWAYSOCK: null, HYPRLAND_INSTANCE_SIGNATURE: 'sig'};
    GLib.mkdir_with_parents(`${dir}/run/hypr/sig`, 0o700);
    GLib.file_set_contents(`${dir}/run/hypr/sig/.socket.sock`, '');
    writeScript(`${dir}/bin/hyprpaper`, '#!/bin/sh\necho "hyprpaper v0.8.5"\n');
    writeScript(`${dir}/bin/pacman`, '#!/bin/sh\nexit 1\n');
    const uid = new TextDecoder().decode(GLib.file_get_contents('/proc/self/status')[1]).match(/^Uid:\s+(\d+)/m)[1];
    GLib.mkdir_with_parents(`${dir}/proc/4242`, 0o700);
    GLib.file_set_contents(`${dir}/proc/4242/status`, `Name:\thyprpaper\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`);
    GLib.file_set_contents(`${dir}/proc/4242/comm`, 'hyprpaper\n');
    GLib.file_set_contents(`${dir}/proc/4242/stat`, `4242 (hyprpaper) S${' 1'.repeat(18)} 777 0 0\n`);
    GLib.file_set_contents(`${dir}/fakeproc.js`, `import GLib from 'gi://GLib';
const fake = ${JSON.stringify(`${dir}/proc`)};
const open = GLib.Dir.open;
GLib.Dir.open = (path, flags) => open(path === '/proc' ? fake : path, flags);
const read = GLib.file_get_contents;
GLib.file_get_contents = path => (/^\\/proc\\/4242\\//.test(path) ? read(fake + path.slice(5)) : read(path));
`);
    GLib.file_set_contents(`${dir}/main-fakeproc.js`, `import './fakeproc.js';\nimport ${JSON.stringify(MAIN)};\n`);
    const result = await spawn([GJS, '-m', `${dir}/main-fakeproc.js`], env);
    assertEqual(result.status, 1, result.stderr);
    assertTrue(/^wayland-air-raid-map: hyprpaper 0\.8\.5 shows a short fade/.test(result.stderr), result.stderr);
    assertEqual(readJson(`${dir}/run/wayland-air-raid-map/hyprpaper-check.json`, null)?.identity, '4242:777');
    assertEqual(modeOf(`${dir}/run/wayland-air-raid-map`), '700');
}));

test('main exits 1 when the compositor socket variable is missing', () => withRun(async ({dir}) => {
    const env = {...mainEnv(dir, null), SWAYSOCK: null, HYPRLAND_INSTANCE_SIGNATURE: 'abc', XDG_RUNTIME_DIR: null};
    const result = await runMain(env);
    assertDeepEqual(result, {status: 1, stdout: '', stderr: 'wayland-air-raid-map: No compositor socket: XDG_RUNTIME_DIR is not set.\n'});
    assertDeepEqual(calls(dir), []);
}));

test('main exits 0 with a warning when the timer does not stop', () => withRun(async ({dir}) => {
    const env = {...mainEnv(dir, null), SWAYSOCK: `${dir}/gone.sock`, FAKE_SYSTEMCTL_STATUS: '1'};
    const result = await runMain(env);
    assertEqual(result.status, 0);
    assertEqual(result.stdout, 'wayland-air-raid-map: the session ended; stopping the timer\n');
    assertTrue(/^wayland-air-raid-map: warning: cannot stop the timer: [^\n]*\n$/.test(result.stderr), result.stderr);
}));

test('main exits 1 with one line without a compositor', () => withRun(async ({dir}) => {
    const env = {...mainEnv(dir, null), SWAYSOCK: null};
    const result = await runMain(env);
    assertDeepEqual(result, {status: 1, stdout: '', stderr:
        'wayland-air-raid-map: No supported compositor: HYPRLAND_INSTANCE_SIGNATURE, SWAYSOCK and NIRI_SOCKET are not set.\n'});
}));

test('main exits 1 with one line when XDG_RUNTIME_DIR is missing', () => withRun(async ({dir}) => {
    const env = {...mainEnv(dir, null), XDG_RUNTIME_DIR: null};
    await withDaemon(dir, async () => {
        const result = await runMain(env);
        assertDeepEqual(result, {status: 1, stdout: '', stderr: 'wayland-air-raid-map: XDG_RUNTIME_DIR is not set\n'});
    });
}));

run();
