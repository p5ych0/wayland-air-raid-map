// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';
import {test, run, assertDeepEqual, assertEqual, assertTrue} from '../lib/assert.js';
import {processNames, processIdentity} from '../../updater/processes.js';

// entries: {pid: [comm, real uid]}.
function fakeProc(entries) {
    const dir = GLib.dir_make_tmp('proc-XXXXXX');
    for (const [pid, [comm, uid]] of Object.entries(entries)) {
        GLib.mkdir_with_parents(`${dir}/${pid}`, 0o755);
        GLib.file_set_contents(`${dir}/${pid}/comm`, `${comm}\n`);
        GLib.file_set_contents(`${dir}/${pid}/status`, `Name:\t${comm}\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`);
    }
    // A numeric entry without files: the process ended during the scan.
    GLib.mkdir_with_parents(`${dir}/99`, 0o755);
    return dir;
}

test('processNames reads comm', () => assertDeepEqual(
    [...processNames(fakeProc({'12': ['awww-daemon', 1000], '13': ['bash', 1000], 'self': ['x', 1000]}), 1000)].sort(),
    ['awww-daemon', 'bash']));
test('processNames: only the processes of the user', () => assertDeepEqual(
    [...processNames(fakeProc({'12': ['awww-daemon', 1001], '13': ['hyprpaper', 1000], '14': ['bash', 0]}), 1000)],
    ['hyprpaper']));
test('processNames: a process without a status file is skipped', () => {
    const dir = fakeProc({'12': ['hyprpaper', 1000]});
    GLib.mkdir_with_parents(`${dir}/20`, 0o755);
    GLib.file_set_contents(`${dir}/20/comm`, 'awww-daemon\n');
    assertDeepEqual([...processNames(dir, 1000)], ['hyprpaper']);
});
test('processNames: real /proc has this process', () => assertTrue(processNames().has('gjs')));
test('processIdentity: pid and start time, comm with a space and a parenthesis', () => {
    const dir = fakeProc({'42': ['hyprpaper', 1000], '43': ['bash', 1000]});
    const rest = Array.from({length: 19}, (_, i) => (i === 18 ? '777' : String(i + 1))).join(' ');
    // Field 22 is the 20th field after the last ")".
    GLib.file_set_contents(`${dir}/42/stat`, `42 (hyp (a) b) S ${rest} 9 9\n`);
    assertEqual(processIdentity('hyprpaper', dir, 1000), '42:777');
    assertEqual(processIdentity('nothing', dir, 1000), null);
    assertEqual(processIdentity('hyprpaper', dir, 1001), null);
});

run();
