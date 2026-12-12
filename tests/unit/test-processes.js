// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';
import {test, run, assertDeepEqual, assertTrue} from '../lib/assert.js';
import {processNames} from '../../updater/processes.js';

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

run();
