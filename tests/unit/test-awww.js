// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';
import {test, run, assertEqual, assertDeepEqual, assertRejects} from '../lib/assert.js';
import {fakeRunner} from '../lib/fake-runner.js';
import {awww, makeAwww} from '../../backends/awww.js';

const OK = {status: 0, stdout: '', stderr: ''};
const dir = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const fixture = name => new TextDecoder().decode(GLib.file_get_contents(GLib.build_filenamev([dir, 'fixtures', name]))[1]);
const queryOk = stdout => ({status: 0, stdout, stderr: ''});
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
test('save returns outputs object', async () => {
    const r = fakeRunner([[/^awww query --json/, queryOk(fixture('awww-query.json'))]]);
    assertDeepEqual(await awww.save(r), {outputs: {'DP-1': '/home/u/w.png', 'eDP-1': '/home/u/My Pictures/air raid, map.png'}});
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
