// SPDX-License-Identifier: MIT
// tests/leak/summarize.js on small made-up inputs. Each test writes the input files to a
// new folder and runs summarize.js in a new process. Adapted from gnome-air-raid-map
// 0.1.1 tests/unit/test-summarize.js.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {test, run, assertEqual, assertTrue} from '../lib/assert.js';
import {removeTree} from '../lib/files.js';

const SUMMARIZE = GLib.filename_from_uri(
    GLib.Uri.resolve_relative(import.meta.url, '../leak/summarize.js', GLib.UriFlags.NONE))[0];

// files: {path in the folder: text}. In args, '@' is the folder. Returns the exit status
// and the output.
function summarize(files, args) {
    const dir = GLib.dir_make_tmp('air-raid-summarize-XXXXXX');
    try {
        for (const [name, text] of Object.entries(files)) {
            const path = GLib.build_filenamev([dir, name]);
            GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
            GLib.file_set_contents(path, text);
        }
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE,
        });
        const process = launcher.spawnv(['gjs', '-m', SUMMARIZE, ...args.map(arg => arg.replace('@', dir))]);
        const [, output] = process.communicate_utf8(null, null);
        return {status: process.get_exit_status(), output, lines: output.split('\n')};
    } finally {
        removeTree(dir);
    }
}

// "PASS" or "FAIL": the verdict of the one verdict line whose text starts with text.
function verdictOf({output, lines}, text) {
    const found = lines.filter(line => /^(PASS|FAIL): /.test(line) && line.slice(6).startsWith(text));
    assertEqual(found.length, 1, `verdict lines for "${text}" in:\n${output}`);
    return found[0].slice(0, 4);
}

const fails = result => result.lines.filter(line => line.startsWith('FAIL'));

test('a run that the time limit of run-many.sh stopped (exit 124) fails the exit check', () => {
    const result = summarize({'leak.txt': [
        '# 2026-12-12T00:00:00+00:00 gjs 1.90.2, display 1920x1080@1, 3 runs',
        '1 72000 0.17 0.02 0',
        '2 35000 0.02 0.00 124',
        '3 72100 0.17 0.02 0',
        '# runs that did not exit 0: 1',
    ].join('\n')}, ['@/leak.txt']);
    assertTrue(result.lines.includes('runs: 3; exit 0: 2; other exits: run 2 exit 124'), result.output);
    assertEqual(verdictOf(result, 'every run exits 0'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('a peak above --peak-limit fails, and a run of 1 s of CPU time fails', () => {
    const result = summarize({'leak.txt': ['1 72000 0.17 0.02 0', '2 130000 0.90 0.10 0'].join('\n')},
        ['--peak-limit', '122880', '@/leak.txt']);
    assertEqual(verdictOf(result, 'every peak is below 122880 KB'), 'FAIL');
    assertEqual(verdictOf(result, 'each run uses less than 1 s of CPU time'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

// The columns of tests/leak/soak-sampler.sh.
const SAMPLE_COLUMNS = ['epoch', 'elapsed_s', 'daemon_pid', 'pss_kb', 'pss_anon_kb', 'pss_shmem_kb', 'rss_kb',
    'cpu_s', 'load1', 'mem_available_kb', 'journal_lines'];
const RUN_COLUMNS = ['start_epoch', 'unit', 'invocation', 'result', 'status', 'seconds', 'peak_bytes',
    'swap_peak_bytes', 'cpu_ns', 'pictures'];
const SET_COLUMNS = ['epoch', 'set', 'status', 'ms', 'file'];
const tsv = (columns, rows) => `# ${columns.join('\t')}\n${rows.map(row => `${row.join('\t')}\n`).join('')}`;
const UNIT = 8100;
const START = 1797000000;

// A soak folder with the roles sway-updater and sway-control over `hours` (default 4): a
// sample every 60 s, an updater run every 30 s with a new picture at every second run, a
// control set every 60 s, all with flat memory. done: the file "done" (the soak is over).
// samplesHours: the time that the samples cover (default: hours). info: a role
// hyprpaper-control (information only) with these options. Options of each role:
// pss: KB added to the PSS, a function of the time in s; cpu: the CPU share of one core
// of the wallpaper program; pid: the PID, a function of the time in s.
// Options of the updater role: bad: the indexes of runs that fail; journal: the text of
// journal.txt; changeEvery: a new picture every n runs (default 2).
function soakFiles({updater = {}, control = {}, info = null, hours = 4, samplesHours = hours, done = true} = {}) {
    const seconds = hours * 3600, covered = samplesHours * 3600;
    const files = {};
    const roles = [['sway-updater', 'sway', 'awww', 'updater', 60, updater], ['sway-control', 'sway', 'awww', 'control', 60, control]];
    if (info) roles.push(['hyprpaper-control', 'hyprland', 'hyprpaper', 'control', 30, info]);
    files['info.txt'] = [`start ${START} 2026-12-12T00:00:00+00:00, ${seconds} s, repo /repo, commit 0000000`,
        ...roles.map(([name, comp, backend, role, period]) => `role ${name} ${comp} ${backend} ${role} ${seconds} ${period}`),
        'host: 16 CPUs'].join('\n');
    files['host-load.tsv'] = tsv(['epoch', 'load1', 'load5', 'load15', 'mem_available_kb'],
        Array.from({length: 10}, (_, i) => [START + i * 60, 1.5, 1.5, 1.5, 20000000]));
    for (const [name, , , role, period, options] of roles) {
        const {pss = () => 0, cpu = 0.002, pid = () => 4242, bad = [], journal = '', changeEvery = 2} = options;
        const samples = [], runs = [], sets = [];
        for (let t = 0; t <= covered; t += 60) {
            samples.push([START + t, t, pid(t), 60000 + pss(t), 40000 + pss(t), 15000, 90000 + pss(t),
                (cpu * t).toFixed(2), 1.2, 3000000, 0]);
        }
        if (role === 'updater') {
            for (let n = 0, t = 15; t <= covered - 15; t += 30, n++) {
                runs.push([START + t, 'wayland-air-raid-map.service', `run-${n}`, bad.includes(n) ? 'exit-code' : 'success',
                    bad.includes(n) ? 1 : 0, '0.300', 40 * 1048576, 0, 150000000,
                    `picture-1920x1080@1.png:${1000 + Math.floor(n / changeEvery)}`]);
            }
            files[`${name}/runs.tsv`] = tsv(RUN_COLUMNS, runs);
            files[`${name}/journal.txt`] = journal;
        } else {
            for (let n = 1, t = 0; t < covered; t += period, n++)
                sets.push([START + t, n, 0, 120, '/run/user/2000/soak-control/picture-1920x1080@1.png']);
            files[`${name}/sets.tsv`] = tsv(SET_COLUMNS, sets);
        }
        files[`${name}/samples.tsv`] = tsv(SAMPLE_COLUMNS, samples);
    }
    if (done) files.done = '2026-12-13T00:00:00+00:00\n';
    return files;
}

const soak = (options, args = []) => summarize(soakFiles(options), ['--soak', ...args, '@']);
const RISE = 'sway-updater: awww-daemon PSS: the rise';
const CPU = 'sway-updater: awww-daemon uses less than 1 % of one core';

test('a soak with flat memory and little CPU use passes every check', () => {
    const result = soak();
    assertEqual(fails(result).length, 0, `FAIL lines in:\n${result.output}`);
    assertEqual(verdictOf(result, RISE), 'PASS');
    assertEqual(verdictOf(result, CPU), 'PASS');
    assertEqual(verdictOf(result, 'data: sway-updater: the samples cover the planned 14400 s'), 'PASS');
    assertTrue(result.lines.some(line => line.startsWith('PASS: sway-updater: every run exits 0')), result.output);
    assertTrue(!result.lines.some(line => /^(PENDING|REVIEW)/.test(line)), `PENDING or REVIEW lines in:\n${result.output}`);
    assertEqual(result.status, 0, 'exit status');
});

test('a steady PSS climb of the wallpaper program fails check 5', () => {
    // 2 units in 4 hours: the rise from the first to the second half is about 1 unit and more.
    const result = soak({updater: {pss: t => Math.round(3 * UNIT * t / (4 * 3600))}});
    assertEqual(verdictOf(result, RISE), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('check 5 subtracts the rise of the control', () => {
    const climb = t => Math.round(3 * UNIT * t / (4 * 3600));
    const result = soak({updater: {pss: climb}, control: {pss: climb}});
    assertEqual(verdictOf(result, RISE), 'PASS');
    assertTrue(result.output.includes('added rise 0 KB'), `the added rise in:\n${result.output}`);
});

test('a plateau after the first half passes the rise rule', () => {
    // The PSS rises by 3 units in the first hour, then stays.
    const result = soak({updater: {pss: t => (t < 3600 ? Math.round(3 * UNIT * t / 3600) : 3 * UNIT)}});
    assertEqual(verdictOf(result, RISE), 'PASS');
});

test('1 % of one core or more fails check 5', () => {
    const result = soak({updater: {cpu: 0.012}});
    assertEqual(verdictOf(result, CPU), 'FAIL');
    assertTrue(result.output.includes('added 1.000 % of one core'), `the added CPU in:\n${result.output}`);
    assertEqual(result.status, 1, 'exit status');
});

test('a restart of the wallpaper program fails check 5', () => {
    const result = soak({control: {pid: t => (t < 7200 ? 4242 : 5151)}});
    assertEqual(verdictOf(result, 'sway-updater: awww-daemon runs with one PID'), 'FAIL');
});

test('while the soak runs, the verdicts use the data so far and the coverage is PENDING', () => {
    const result = soak({hours: 24, samplesHours: 3, done: false});
    assertEqual(fails(result).length, 0, `FAIL lines in:\n${result.output}`);
    assertTrue(result.lines.some(line => line.startsWith('PENDING: data: sway-updater: 3h00m of 24h00m so far')), result.output);
    assertTrue(result.lines.includes('PENDING: the soak is not over; run this again after the end for the final verdicts'), result.output);
    assertEqual(verdictOf(result, RISE), 'PASS');
    assertEqual(result.status, 0, 'exit status');
});

test('a soak that ended before the planned time fails the coverage check', () => {
    const result = soak({hours: 24, samplesHours: 3, done: true});
    assertEqual(verdictOf(result, 'data: sway-updater: the samples cover the planned 86400 s'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('the report works before the first samples', () => {
    const files = soakFiles({done: false});
    files['sway-updater/samples.tsv'] = tsv(SAMPLE_COLUMNS, []);
    delete files['sway-control/samples.tsv'];
    const result = summarize(files, ['--soak', '@']);
    assertTrue(result.lines.some(line => line.startsWith('PENDING: data: sway-updater: fewer than 2 samples')), result.output);
    assertTrue(result.lines.some(line => line.startsWith('PENDING: sway-updater: check 5 waits')), result.output);
    assertEqual(result.status, 0, `exit status; output:\n${result.output}`);
});

test('a failed run and an updater message are REVIEW lines, not failures', () => {
    const journal = '2026-12-12T01:00:00.000000+00:00 host gjs[123]: wayland-air-raid-map: warning: alerts: HTTP 502\n';
    const result = soak({updater: {bad: [10], journal}});
    assertTrue(result.lines.some(line => line.startsWith('REVIEW: sway-updater: 1 runs did not succeed and the journal has 1 updater messages')),
        result.output);
    assertTrue(result.lines.some(line => line.includes('1 × wayland-air-raid-map: warning: alerts: HTTP 502')), result.output);
    assertEqual(result.status, 0, 'exit status');
});

test('picture changes that differ from the control sets by more than 10 % are a REVIEW line', () => {
    const same = soak();
    assertTrue(!same.lines.some(line => line.startsWith('REVIEW: sway-updater: the picture changes')), same.output);
    const more = soak({updater: {changeEvery: 1}});
    assertTrue(more.lines.some(line => line.startsWith('REVIEW: sway-updater: the picture changes')), more.output);
});

test('an added PSS trend of more than 1 unit per day in the second half is a REVIEW line', () => {
    // Flat until 3 h, then 2,000 KB/h.
    const result = soak({updater: {pss: t => Math.max(0, Math.round(2000 * (t - 3 * 3600) / 3600))}});
    assertTrue(result.lines.some(line => line.startsWith('REVIEW: sway-updater: the added PSS trend in the second half')),
        result.output);
});

test('a control without an updater role is information only', () => {
    const result = soak({info: {pss: t => Math.round(10 * UNIT * t / (4 * 3600)), cpu: 0.05}});
    assertTrue(result.lines.some(line => line.startsWith('INFO: hyprpaper-control: hyprpaper PSS rise')), result.output);
    assertTrue(!result.lines.some(line => /^(PASS|FAIL): hyprpaper-control: hyprpaper/.test(line)), result.output);
    assertEqual(result.status, 0, 'exit status');
});

test('an aborted soak fails', () => {
    const files = soakFiles();
    files.aborted = 'soak.sh stopped at 2026-12-12T03:00:00+00:00, exit status 143\n';
    const result = summarize(files, ['--soak', '@']);
    assertEqual(verdictOf(result, 'data: soak.sh did not stop early'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

await run();
