// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {test, run, assertDeepEqual, assertEqual} from '../lib/assert.js';
import {fakeRunner} from '../lib/fake-runner.js';
import {parseHyprpaperVersion, parsePacmanGit, hasInPlaceFix, checkHyprpaper} from '../../backends/hyprpaper-check.js';

test('parseHyprpaperVersion', () => {
    assertDeepEqual(parseHyprpaperVersion('hyprpaper v0.8.5\n'), [0, 8, 5]);
    assertEqual(parseHyprpaperVersion('garbage'), null);
});
test('parsePacmanGit', () => {
    assertDeepEqual(parsePacmanGit('hyprpaper-git 0.8.5.r6.gc642b41-1'), {version: [0, 8, 5], revision: 6});
    assertDeepEqual(parsePacmanGit('hyprpaper-git 0.9.0-1'), {version: [0, 9, 0], revision: 0});
    assertEqual(parsePacmanGit('error: package not found'), null);
});
test('hasInPlaceFix', () => {
    const v = n => `hyprpaper v${n}\n`;
    const p = n => `hyprpaper-git ${n}-1`;
    const cases = [
        [v('0.8.5'), null, false],
        [v('0.8.6'), null, true],
        [v('0.9.0'), null, true],
        [v('0.8.4'), null, false],
        [null, p('0.8.5.r5.gabcdef0'), false],
        [null, p('0.8.5.r6.gc642b41'), true],
        [null, p('0.8.4.r30.gabcdef0'), false],
        [null, p('0.8.6.r0.gabcdef0'), true],
        [null, null, false],
    ];
    for (const [versionText, pacmanText, expected] of cases)
        assertEqual(hasInPlaceFix({versionText, pacmanText}), expected, `${versionText} ${pacmanText}`);
});

function memory(initial = null) {
    const store = {text: initial, writes: 0};
    return {
        store,
        readFile: () => {
            if (store.text === null) throw new Error('no file');
            return store.text;
        },
        writeFile: (path, text) => {
            store.text = text;
            store.writes++;
        },
    };
}
const gitRunner = () => fakeRunner([
    [/^hyprpaper --version/, {stdout: 'hyprpaper v0.8.5\n'}],
    [/^pacman -Q hyprpaper-git/, {stdout: 'hyprpaper-git 0.8.5.r6.gc642b41-1\n'}],
]);

test('fixed git build', async () => {
    const m = memory();
    const result = await checkHyprpaper(gitRunner(), {identity: null, cacheFile: '/c', ...m});
    assertDeepEqual(result, {fixed: true, detail: 'hyprpaper-git 0.8.5.r6', cached: false});
});
test('missing pacman', async () => {
    const runner = fakeRunner([
        [/^hyprpaper --version/, {stdout: 'hyprpaper v0.8.5\n'}],
        [/^pacman/, () => {
            const e = new Error('pacman: not found');
            e.code = 'ENOENT';
            throw e;
        }],
    ]);
    const result = await checkHyprpaper(runner, {identity: null, cacheFile: '/c', ...memory()});
    assertEqual(result.fixed, false);
    assertEqual(result.detail, 'hyprpaper 0.8.5');
});
test('command timeout', async () => {
    const runner = fakeRunner([[/./, () => {
        throw new Error('hyprpaper: no answer in 2 s');
    }]]);
    const result = await checkHyprpaper(runner, {identity: null, cacheFile: '/c', ...memory()});
    assertEqual(result.fixed, false);
});
test('failed command gives no text', async () => {
    const runner = fakeRunner([[/./, {status: 1, stdout: 'hyprpaper v0.9.0\n'}]]);
    assertEqual((await checkHyprpaper(runner, {identity: null, cacheFile: '/c', ...memory()})).fixed, false);
});
test('the commands get a 2 s timeout', async () => {
    const seen = [];
    const runner = {run: async (argv, options) => {
        seen.push(options);
        return {status: 0, stdout: '', stderr: ''};
    }};
    await checkHyprpaper(runner, {identity: null, cacheFile: '/c', ...memory()});
    assertDeepEqual(seen, [{timeoutMs: 2000}, {timeoutMs: 2000}]);
});
test('the verdict is cached per process', async () => {
    const m = memory();
    const runner = gitRunner();
    const options = identity => ({identity, cacheFile: '/c', ...m});
    const first = await checkHyprpaper(runner, options('42:100'));
    assertEqual(runner.calls.length, 2);
    assertEqual(m.store.writes, 1);
    assertEqual(first.cached, false);
    // The cache file holds the verdict only, not the cached flag.
    assertDeepEqual(JSON.parse(m.store.text), {identity: '42:100', fixed: true, detail: 'hyprpaper-git 0.8.5.r6'});
    const second = await checkHyprpaper(runner, options('42:100'));
    assertEqual(runner.calls.length, 2);
    assertDeepEqual(second, {...first, cached: true});
    const third = await checkHyprpaper(runner, options('43:200'));
    assertEqual(runner.calls.length, 4);
    assertEqual(third.cached, false);
    assertEqual(JSON.parse(m.store.text).identity, '43:200');
});
test('corrupt cache', async () => {
    const m = memory('{');
    const runner = gitRunner();
    assertEqual((await checkHyprpaper(runner, {identity: '42:100', cacheFile: '/c', ...m})).cached, false);
    assertEqual(runner.calls.length, 2);
    assertEqual(m.store.writes, 1);
    assertEqual(JSON.parse(m.store.text).identity, '42:100');
});
// A timeout (or another error) is not an answer: the verdict holds for this run only, and
// the next run checks again. "not found" (no pacman on a system that is not Arch) is an answer.
test('a command that timed out is not cached', async () => {
    const m = memory();
    const runner = fakeRunner([
        [/^hyprpaper --version/, {stdout: 'hyprpaper v0.8.5\n'}],
        [/^pacman/, () => {
            throw new Error('pacman: no answer in 2 s');
        }],
    ]);
    const first = await checkHyprpaper(runner, {identity: '42:100', cacheFile: '/c', ...m});
    assertEqual(first.fixed, false);
    assertEqual(m.store.writes, 0);
    const second = await checkHyprpaper(runner, {identity: '42:100', cacheFile: '/c', ...m});
    assertEqual(second.cached, false);
    assertEqual(runner.calls.length, 4);
});
test('a command that threw for another reason is not cached', async () => {
    const m = memory();
    const runner = fakeRunner([[/./, () => {
        throw new Error('The run used its time budget of 22 s.');
    }]]);
    await checkHyprpaper(runner, {identity: '42:100', cacheFile: '/c', ...m});
    assertEqual(m.store.writes, 0);
});
test('a missing pacman is cached', async () => {
    const m = memory();
    const runner = fakeRunner([
        [/^hyprpaper --version/, {stdout: 'hyprpaper v0.8.5\n'}],
        [/^pacman/, () => {
            throw new Error('pacman: not found');
        }],
    ]);
    await checkHyprpaper(runner, {identity: '42:100', cacheFile: '/c', ...m});
    assertEqual(m.store.writes, 1);
    assertDeepEqual(JSON.parse(m.store.text), {identity: '42:100', fixed: false, detail: 'hyprpaper 0.8.5'});
});
test('null identity: no cache', async () => {
    const m = memory(JSON.stringify({identity: null, fixed: true, detail: 'x'}));
    const runner = gitRunner();
    assertEqual((await checkHyprpaper(runner, {identity: null, cacheFile: '/c', ...m})).cached, false);
    assertEqual((await checkHyprpaper(runner, {identity: null, cacheFile: '/c', ...m})).cached, false);
    assertEqual(runner.calls.length, 4);
    assertEqual(m.store.writes, 0);
});

// pid 42 runs a binary that was replaced after it started: the exe link ends in
// " (deleted)". The binary on disk and the package are new, but the process is old.
function replacedProc(target = '/usr/bin/hyprpaper (deleted)') {
    const dir = GLib.dir_make_tmp('proc-XXXXXX');
    GLib.mkdir_with_parents(`${dir}/42`, 0o755);
    Gio.File.new_for_path(`${dir}/42/exe`).make_symbolic_link(target, null);
    return dir;
}
const REPLACED = {fixed: false, detail: 'hyprpaper (updated, not restarted)'};
test('a replaced running binary is not fixed', async () => {
    const m = memory();
    const runner = gitRunner();
    const result = await checkHyprpaper(runner, {identity: '42:100', pid: 42, procDir: replacedProc(), cacheFile: '/c', ...m});
    assertDeepEqual(result, {...REPLACED, cached: false});
    assertEqual(runner.calls.length, 0);
    // The process stays old until it ends: the verdict for this process is final.
    assertDeepEqual(JSON.parse(m.store.text), {identity: '42:100', ...REPLACED});
});
test('a replaced running binary is not fixed with no cache (install)', async () => {
    const m = memory();
    const result = await checkHyprpaper(gitRunner(), {identity: null, pid: 42, procDir: replacedProc(), cacheFile: '/c', ...m});
    assertDeepEqual(result, {...REPLACED, cached: false});
    assertEqual(m.store.writes, 0);
});
test('a binary that was not replaced is checked with the commands', async () => {
    const runner = gitRunner();
    const result = await checkHyprpaper(runner, {identity: null, pid: 42, procDir: replacedProc('/usr/bin/hyprpaper'),
        cacheFile: '/c', ...memory()});
    assertEqual(result.fixed, true);
    assertEqual(runner.calls.length, 2);
});
// The cache was written before the update, from the binary that this process runs.
test('a cached verdict of the process wins over a later update', async () => {
    const m = memory(JSON.stringify({identity: '42:100', fixed: true, detail: 'hyprpaper-git 0.8.5.r6'}));
    const result = await checkHyprpaper(gitRunner(), {identity: '42:100', pid: 42, procDir: replacedProc(), cacheFile: '/c', ...m});
    assertDeepEqual(result, {fixed: true, detail: 'hyprpaper-git 0.8.5.r6', cached: true});
});

run();
