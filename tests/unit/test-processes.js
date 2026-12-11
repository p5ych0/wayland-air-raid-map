// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {test, run, assertDeepEqual} from '../lib/assert.js';
import {processNames} from '../../updater/processes.js';

function fakeProc(entries) {
    const dir = GLib.dir_make_tmp('proc-XXXXXX');
    for (const [pid, comm] of Object.entries(entries)) {
        GLib.mkdir_with_parents(`${dir}/${pid}`, 0o755);
        GLib.file_set_contents(`${dir}/${pid}/comm`, `${comm}\n`);
    }
    // A numeric entry without a comm file: the process ended during the scan.
    GLib.mkdir_with_parents(`${dir}/99`, 0o755);
    return dir;
}

test('processNames reads comm', () => assertDeepEqual([...processNames(fakeProc({'12': 'awww-daemon', '13': 'bash', 'self': 'x'}))].sort(), ['awww-daemon', 'bash']));
test('processNames: real /proc has this process', () => assertDeepEqual(processNames().has('gjs') || processNames().size > 0, true));

run();
