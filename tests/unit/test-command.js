// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {test, run, assertEqual, assertDeepEqual, assertRejects, assertTrue} from '../lib/assert.js';
import {runCommand, realRunner} from '../../updater/command.js';
import {fakeRunner} from '../lib/fake-runner.js';

test('runCommand: echo', async () => assertDeepEqual(await runCommand(['echo', 'hi']), {status: 0, stdout: 'hi\n', stderr: ''}));
test('runCommand: exit status', async () => assertEqual((await runCommand(['sh', '-c', 'exit 3'])).status, 3));
test('runCommand: timeout', async () => assertRejects(runCommand(['sleep', '10'], {timeoutMs: 200}), /no answer/));
test('runCommand: timeout message uses seconds', async () =>
    assertRejects(runCommand(['sleep', '10'], {timeoutMs: 1000}), /^sleep: no answer in 1 s$/));
test('runCommand: missing program', async () => assertRejects(runCommand(['no-such-program-x']), /^no-such-program-x: not found$/));
test('runCommand: timeout with a grandchild that holds the pipes', async () => {
    const start = GLib.get_monotonic_time();
    await assertRejects(runCommand(['sh', '-c', 'sleep 10; true'], {timeoutMs: 200}), /no answer/);
    assertTrue(GLib.get_monotonic_time() - start < 1500000, 'took too long');
});
test('runCommand: realRunner.run is runCommand', () => assertTrue(realRunner.run === runCommand));
test('runCommand: stderr is captured', async () =>
    assertEqual((await runCommand(['sh', '-c', 'echo oops >&2'])).stderr, 'oops\n'));
test('runCommand: timeout leaves no zombie child', async () => {
    await runCommand(['sleep', '10'], {timeoutMs: 100}).catch(() => {});
    const me = Gio.File.new_for_path('/proc/self').query_info('standard::symlink-target', 0, null).get_symlink_target();
    const zombies = [];
    const children = Gio.File.new_for_path('/proc').enumerate_children('standard::name', 0, null);
    for (let info; (info = children.next_file(null));) {
        if (!/^\d+$/.test(info.get_name())) continue;
        try {
            const stat = new TextDecoder().decode(GLib.file_get_contents(`/proc/${info.get_name()}/stat`)[1]);
            const [, state, ppid] = /\) (\S) (\d+)/.exec(stat);
            if (state === 'Z' && ppid === me) zombies.push(info.get_name());
        } catch (e) {}
    }
    assertDeepEqual(zombies, []);
});
test('fakeRunner: matches in order, records calls, rejects without match', async () => {
    const r = fakeRunner([[/^a b/, {stdout: 'x'}], [/./, {status: 2}]]);
    assertEqual((await r.run(['a', 'b'])).stdout, 'x');
    assertEqual((await r.run(['c'])).status, 2);
    assertDeepEqual(r.calls, [['a', 'b'], ['c']]);
    await assertRejects(fakeRunner([]).run(['z']), /no answer/);
});

run();
