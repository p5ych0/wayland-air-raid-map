// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';
import {test, run, assertEqual, assertDeepEqual, assertRejects} from '../lib/assert.js';
import {fakeRunner} from '../lib/fake-runner.js';
import {awww, makeAwww} from '../../backends/awww.js';

const OK = {status: 0, stdout: '', stderr: ''};
const dir = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const fixture = name => new TextDecoder().decode(GLib.file_get_contents(GLib.build_filenamev([dir, 'fixtures', name]))[1]);
const queryOk = stdout => ({status: 0, stdout, stderr: ''});
// The color format was checked with awww 0.12.1 only: save reads colors only for 0.12.x.
const V012 = [/^awww --version$/, queryOk('awww 0.12.1\n')];
const EXPECTED = [['DP-1', '/home/u/w.png'], ['eDP-1', '/home/u/My Pictures/air raid, map.png']];

test('properties', () => {
    assertEqual(awww.name, 'awww');
    assertEqual(awww.fileNames, 'stable');
    assertEqual(awww.labelMode, 'updated');
});
test('show groups outputs per path', async () => {
    const r = fakeRunner([[/^awww img/, OK]]);
    await awww.show(r, new Map([['DP-1', '/p/a.png'], ['DP-2', '/p/a.png'], ['eDP-1', '/p/b.png']]));
    assertDeepEqual(r.calls, [
        ['awww', 'img', '-o', 'DP-1,DP-2', '--resize', 'crop', '--transition-type', 'none', '/p/a.png'],
        ['awww', 'img', '-o', 'eDP-1', '--resize', 'crop', '--transition-type', 'none', '/p/b.png']]);
});
test('show with an empty map makes no call', async () => {
    const r = fakeRunner([]);
    await awww.show(r, new Map());
    assertEqual(r.calls.length, 0);
});
test('show: non-zero exit throws with stderr', async () => assertRejects(
    awww.show(fakeRunner([[/^awww img/, {status: 1, stdout: '', stderr: 'daemon not running\n'}]]), new Map([['A', '/a.png']])),
    /^awww img failed \(status 1\): daemon not running$/));
test('show refuses a comma in an output name before any call', async () => {
    const r = fakeRunner([[/^awww img/, OK]]);
    await assertRejects(awww.show(r, new Map([['DP-1', '/p/a.png'], ['A,B', '/p/b.png']])),
        /^awww cannot use an output name with a comma: A,B$/);
    assertEqual(r.calls.length, 0);
});
test('shown parses JSON', async () => {
    const r = fakeRunner([[/^awww query --json/, queryOk(fixture('awww-query.json'))]]);
    assertDeepEqual([...(await awww.shown(r)).entries()], EXPECTED);
    assertEqual(r.calls.length, 1);
});
test('shown falls back to text when JSON does not parse', async () => {
    const r = fakeRunner([[/^awww query --json/, queryOk('not json')], [/^awww query$/, queryOk(fixture('awww-query.txt'))]]);
    assertDeepEqual([...(await awww.shown(r)).entries()], EXPECTED);
});
test('shown falls back to text when --json is unknown', async () => {
    const r = fakeRunner([[/^awww query --json/, {status: 2, stdout: '', stderr: 'unexpected argument'}],
        [/^awww query$/, queryOk(fixture('awww-query.txt'))]]);
    assertDeepEqual([...(await awww.shown(r)).entries()], EXPECTED);
});
test('shown: text query failure throws', async () => assertRejects(
    awww.shown(fakeRunner([[/--json/, {status: 1, stderr: 'x'}], [/^awww query$/, {status: 1, stderr: 'no daemon\n'}]])),
    /^awww query failed \(status 1\): no daemon$/));
test('save returns the pictures and the colors', async () => {
    const r = fakeRunner([V012, [/^awww query --json/, queryOk(fixture('awww-query.json'))]]);
    assertDeepEqual(await awww.save(r), {outputs: {'DP-1': '/home/u/w.png', 'eDP-1': '/home/u/My Pictures/air raid, map.png'},
        colors: {'HDMI-A-1': '000000'}});
});
test('save from the text form keeps the colors', async () => {
    const r = fakeRunner([V012, [/^awww query --json/, {status: 2, stderr: 'unexpected argument'}], [/^awww query$/, queryOk(fixture('awww-query.txt'))]]);
    assertDeepEqual((await awww.save(r)).colors, {'HDMI-A-1': '000000'});
});
// awww 0.12.1 writes the color in JSON as "#" and the hex of a little-endian u32 of
// [r, g, b, a], without leading zeros: 3a6b35 is "#ff356b3a", and a new daemon is "#0".
// Captured in the Sway test container (awww 0.12.1).
test('save reads the JSON color of awww 0.12.1', async () => {
    const json = c => JSON.stringify({'': [{name: 'A', width: 1, height: 1, scale: 1, displaying: {color: c}}]});
    for (const [text, color] of [['#ff356b3a', '3a6b35'], ['#ffaa00ff', 'ff00aa'], ['#0', '000000']]) {
        const r = fakeRunner([V012, [/^awww query --json/, queryOk(json(text))]]);
        assertDeepEqual(await awww.save(r), {outputs: {}, colors: {A: color}}, text);
    }
});
test('a fresh daemon: the text form color of awww 0.12.1', async () => {
    const r = fakeRunner([V012, [/--json/, {status: 2}], [/^awww query$/, queryOk(': HEADLESS-1: 1920x1080, scale: 1, currently displaying: color: 3A6B35\n')]]);
    assertDeepEqual(await awww.save(r), {outputs: {}, colors: {'HEADLESS-1': '3a6b35'}});
});
// Another awww version can write the color in another form. Never guess a byte order:
// save no color. The uninstall then fills an output that shows the map with black.
test('save keeps no color for an awww version other than 0.12.x', async () => {
    for (const version of [{stdout: 'awww 0.13.0\n'}, {stdout: 'awww 0.11.2\n'}, {stdout: 'swww 0.12.1\n'},
        {stdout: 'something\n'}, {status: 1, stdout: ''}]) {
        const r = fakeRunner([[/--version$/, version], [/^awww query --json/, queryOk(fixture('awww-query.json'))]]);
        assertDeepEqual(await awww.save(r), {outputs: {'DP-1': '/home/u/w.png', 'eDP-1': '/home/u/My Pictures/air raid, map.png'},
            colors: {}}, JSON.stringify(version));
    }
});
test('save keeps no color from the text form for another version', async () => {
    const r = fakeRunner([[/--version$/, queryOk('awww 0.13.0\n')], [/^awww query --json/, {status: 2}],
        [/^awww query$/, queryOk(fixture('awww-query.txt'))]]);
    assertDeepEqual((await awww.save(r)).colors, {});
});
test('save keeps no color when awww --version cannot run', async () => {
    const r = fakeRunner([[/^awww query --json/, queryOk(fixture('awww-query.json'))]]);
    assertDeepEqual((await awww.save(r)).colors, {});
});
test('swww 0.12.x: the colors of the swww binary', async () => {
    const r = fakeRunner([[/^swww --version$/, queryOk('swww 0.12.0\n')], [/^swww query --json/, queryOk(fixture('awww-query.json'))]]);
    assertDeepEqual((await makeAwww('swww').save(r)).colors, {'HDMI-A-1': '000000'});
});
test('save keeps no color for a value that does not parse', async () => {
    const json = JSON.stringify({'': [{name: 'A', displaying: {color: 'red'}}, {name: 'B', displaying: {color: '#123456789'}}]});
    const r = fakeRunner([V012, [/^awww query --json/, queryOk(json)]]);
    assertDeepEqual(await awww.save(r), {outputs: {}, colors: {}});
});
test('restore shows the saved colors with awww clear', async () => {
    const r = fakeRunner([[/^awww clear/, OK]]);
    const result = await awww.restore(r, {outputs: {}, colors: {A: '3a6b35', B: '3a6b35', C: '000000', D: 'bad'}});
    assertDeepEqual(r.calls, [['awww', 'clear', '-o', 'A,B', '3a6b35'], ['awww', 'clear', '-o', 'C', '000000']]);
    assertDeepEqual(result, {restored: ['A', 'B', 'C'], skipped: {}});
});
test('restore: awww clear failure throws', async () => assertRejects(
    awww.restore(fakeRunner([[/^awww clear/, {status: 1, stderr: 'no daemon\n'}]]), {colors: {A: '000000'}}),
    /^awww clear failed \(status 1\): no daemon$/));
test('clearOwn clears each output that shows a picture of the program', async () => {
    const r = fakeRunner([[/^awww query --json/, queryOk(fixture('awww-query.json'))], [/^awww clear/, OK]]);
    const cleared = await awww.clearOwn(r, path => path.startsWith('/home/u/My Pictures/'));
    assertDeepEqual(cleared, ['eDP-1']);
    assertDeepEqual(r.calls.at(-1), ['awww', 'clear', '-o', 'eDP-1', '000000']);
});
test('clearOwn makes no clear call when no output shows the map', async () => {
    const r = fakeRunner([[/^awww query --json/, queryOk(fixture('awww-query.json'))]]);
    assertDeepEqual(await awww.clearOwn(r, () => false), []);
    assertEqual(r.calls.length, 1);
});
test('swww binary name', async () => {
    const r = fakeRunner([[/^swww img/, OK]]);
    await makeAwww('swww').show(r, new Map([['A', '/a.png']]));
    assertEqual(r.calls[0][0], 'swww');
});
test('restore skips missing files', async () => {
    const r = fakeRunner([[/^awww img/, OK]]);
    const result = await awww.restore(r, {outputs: {A: '/nonexistent/x.png'}});
    assertEqual(r.calls.length, 0);
    assertDeepEqual(result, {restored: [], skipped: {A: '/nonexistent/x.png'}});
});
test('restore shows existing files only', async () => {
    const existing = GLib.build_filenamev([dir, 'fixtures', 'awww-query.txt']);
    const r = fakeRunner([[/^awww img/, OK]]);
    const result = await awww.restore(r, {outputs: {A: existing, B: '/nonexistent/x.png'}});
    assertDeepEqual(result, {restored: ['A'], skipped: {B: '/nonexistent/x.png'}}, 'the skipped output is reported');
    assertDeepEqual(r.calls, [['awww', 'img', '-o', 'A', '--resize', 'crop', '--transition-type', 'none', existing]]);
});

run();
