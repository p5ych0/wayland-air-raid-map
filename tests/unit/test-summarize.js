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

test('a peak that climbs fails the trend check of run-many', () => {
    const rows = Array.from({length: 200}, (_, i) => `${i + 1} ${72000 + 20 * i} 0.17 0.02 0`);
    const result = summarize({'leak.txt': rows.join('\n')}, ['@/leak.txt']);
    assertEqual(verdictOf(result, 'the peak trend is less than 1 % of the mean peak per 100 runs'), 'FAIL');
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
// hyprpaper-control (information only) with these options. alone: a role niri-updater
// (updater-only: no control) with these options. noControl: no role sway-control.
// hyprpaper: the pair is hyprpaper-updater and hyprpaper-control (Hyprland, hyprpaper), not
// the sway pair.
// Options of each role: pss: KB added to the PSS, a function of the time in s; cpu: the
// CPU share of one core of the wallpaper program; cpuAt: the cpu_s text of the sample at
// the time in s (default: from cpu); pssAt: the pss_kb text of the sample at the time in s
// (default: from pss); pid: the PID, a function of the time in s;
// skipSample: true for the times in s that have no sample.
// Options of the updater role: bad: the indexes of runs that fail; journal: the text of
// journal.txt (null: no file); changeEvery: a new picture every n runs (default 2);
// drew: true for the indexes of runs that make a new picture (default: from changeEvery;
// the first run always makes one);
// peak: the MemoryPeak in bytes of run n; cpuNs: the CPUUsageNSec of run n; skipRun: true
// for the indexes of runs that are not there; noStart: true for the indexes of runs with an
// empty start_epoch.
// Options of the control role: setEvery: the seconds between two sets (default 60);
// badSet: true for the set numbers that fail.
const JOURNAL = '2026-12-12T00:00:15.000000+00:00 host systemd[400]: Started wayland-air-raid-map.service.\n';
function soakFiles({updater = {}, control = {}, info = null, alone = null, noControl = false, hyprpaper = false,
    hours = 4, samplesHours = hours, done = true} = {}) {
    const seconds = hours * 3600, covered = samplesHours * 3600;
    const files = {};
    const [pair, compositor, backend] = hyprpaper ? ['hyprpaper', 'hyprland', 'hyprpaper'] : ['sway', 'sway', 'awww'];
    const roles = [[`${pair}-updater`, compositor, backend, 'updater', 60, updater]];
    if (!noControl) roles.push([`${pair}-control`, compositor, backend, 'control', 60, control]);
    if (info) roles.push(['hyprpaper-control', 'hyprland', 'hyprpaper', 'control', 30, info]);
    if (alone) roles.push(['niri-updater', 'niri', 'awww', 'updater-only', 60, alone]);
    files['info.txt'] = [`start ${START} 2026-12-12T00:00:00+00:00, ${seconds} s, repo /repo, commit 0000000`,
        ...roles.map(([name, comp, backend, role, period]) => `role ${name} ${comp} ${backend} ${role} ${seconds} ${period}`),
        'host: 16 CPUs'].join('\n');
    files['host-load.tsv'] = tsv(['epoch', 'load1', 'load5', 'load15', 'mem_available_kb'],
        Array.from({length: 10}, (_, i) => [START + i * 60, 1.5, 1.5, 1.5, 20000000]));
    for (const [name, , , role, period, options] of roles) {
        const {pss = () => 0, cpu = 0.002, pid = () => 4242, bad = [], journal = JOURNAL, changeEvery = 2,
            drew = n => n % changeEvery === 0,
            peak = () => 40 * 1048576, cpuNs = () => 150000000, skipRun = () => false, skipSample = () => false,
            noStart = () => false,
            setEvery = period, badSet = () => false, cpuAt = t => (cpu * t).toFixed(2), pssAt = t => 60000 + pss(t)} = options;
        const samples = [], runs = [], sets = [];
        for (let t = 0; t <= covered; t += 60) {
            if (skipSample(t)) continue;
            samples.push([START + t, t, pid(t), pssAt(t), 40000 + pss(t), 15000, 90000 + pss(t),
                cpuAt(t), 1.2, 3000000, 0]);
        }
        if (role.startsWith('updater')) {
            for (let n = 0, t = 15, inode = 999; t <= covered - 15; t += 30, n++) {
                if (n === 0 || drew(n)) inode++;
                if (skipRun(n)) continue;
                runs.push([noStart(n) ? '' : START + t, 'wayland-air-raid-map.service', `run-${n}`, bad.includes(n) ? 'exit-code' : 'success',
                    bad.includes(n) ? 1 : 0, '0.300', peak(n), 0, cpuNs(n),
                    `picture-1920x1080@1.png:${inode}`]);
            }
            files[`${name}/runs.tsv`] = tsv(RUN_COLUMNS, runs);
            if (journal !== null) files[`${name}/journal.txt`] = journal;
        } else {
            for (let n = 1, t = 0; t < covered; t += setEvery, n++)
                sets.push([START + t, n, badSet(n) ? 1 : 0, 120, '/run/user/2000/soak-control/picture-1920x1080@1.png']);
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

test('a control whose PSS falls does not add to the rise of the updater', () => {
    // The control has a picture buffer in one early sample (a sample during a set).
    const result = soak({control: {pss: t => (t === 1800 ? 12154 : 0)}});
    assertEqual(verdictOf(result, RISE), 'PASS');
    assertTrue(result.output.includes('added rise 0 KB'), `the added rise in:\n${result.output}`);
});

test('a plateau after the first half passes the rise rule', () => {
    // The PSS rises by 3 units in the first hour, then stays.
    const result = soak({updater: {pss: t => (t < 3600 ? Math.round(3 * UNIT * t / 3600) : 3 * UNIT)}});
    assertEqual(verdictOf(result, RISE), 'PASS');
});

// The shm buffer of awww-daemon in one sample during `awww img` (the Hyprland updater of
// the 24-hour soak: 12,154 KB of shmem in 1 of about 940 samples).
const SPIKE = 12154;
const RAW = 'INFO: sway-updater: the largest single PSS KB of the halves';

test('a picture buffer in one sample of the second half passes the rise rule, and an INFO line shows it', () => {
    const result = soak({updater: {pss: t => (t === 10800 ? SPIKE : 0)}});
    assertEqual(verdictOf(result, RISE), 'PASS');
    assertTrue(result.output.includes('added rise 0 KB'), `the added rise in:\n${result.output}`);
    const line = result.lines.find(l => l.startsWith(RAW));
    assertTrue(line !== undefined, result.output);
    assertTrue(line.includes('sway-updater 60000 -> 72154 (+12154)') && line.includes('sway-control 60000 -> 60000 (+0)'), line);
    assertEqual(result.status, 0, 'exit status');
});

test('a picture buffer in the last 2 consecutive samples fails the rise rule', () => {
    const result = soak({updater: {pss: t => (t >= 14340 ? SPIKE : 0)}});
    assertEqual(verdictOf(result, RISE), 'FAIL');
    assertTrue(result.output.includes(`added rise ${SPIKE} KB`), `the added rise in:\n${result.output}`);
    assertEqual(result.status, 1, 'exit status');
});

test('a step rise in the second half fails the rise rule', () => {
    const result = soak({updater: {pss: t => (t >= 10800 ? 2 * UNIT : 0)}});
    assertEqual(verdictOf(result, RISE), 'FAIL');
    assertTrue(result.output.includes(`added rise ${2 * UNIT} KB`), `the added rise in:\n${result.output}`);
    assertEqual(result.status, 1, 'exit status');
});

test('a picture buffer in one sample of the control does not excuse a step rise of the updater', () => {
    const result = soak({updater: {pss: t => (t >= 10800 ? Math.round(1.2 * UNIT) : 0)},
        control: {pss: t => (t === 10800 ? SPIKE : 0)}});
    assertEqual(verdictOf(result, RISE), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('with 2 samples or fewer in a half, the rise rule uses the largest single value', () => {
    // 4 minutes: 2 samples in each half after the warm-up (60 s and 120 s; 180 s and 240 s).
    const result = soak({hours: 4 / 60, updater: {pss: t => (t === 240 ? SPIKE : 0)}});
    assertEqual(verdictOf(result, RISE), 'FAIL');
    assertTrue(result.output.includes(`added rise ${SPIKE} KB`), `the added rise in:\n${result.output}`);
});

test('a picture buffer in one sample is no PSS REVIEW line of an updater-only role and no rise of an information role', () => {
    const spike = t => (t === 10800 ? SPIKE : 0);
    const result = soak({alone: {pss: spike}, info: {pss: spike}});
    assertTrue(!result.lines.some(line => line.startsWith('REVIEW: niri-updater: awww-daemon PSS rises')), result.output);
    assertTrue(result.lines.some(line => line.startsWith('INFO: niri-updater: awww-daemon PSS rise 0 KB')), result.output);
    assertTrue(result.lines.some(line => line.startsWith('INFO: hyprpaper-control: hyprpaper PSS rise 0 KB')), result.output);
    const step = soak({alone: {pss: t => (t >= 10800 ? 2 * UNIT : 0)}});
    assertTrue(step.lines.some(line => line.startsWith('REVIEW: niri-updater: awww-daemon PSS rises')), step.output);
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

const AT_LEAST_90 = 'sway-updater: the control has at least 90 % of the picture changes of the updater in good sets';
const AT_MOST_110 = 'sway-updater: the good control sets are at most 110 % of the picture changes of the updater';
const RATE = 'sway-updater: the updater changes its picture at least 10 times per hour';
const FAILED_SETS = 'sway-updater: at most 1 % of the control sets fail';

test('at the end, too few good control sets fail check 5; while the soak runs, they are a REVIEW line', () => {
    const same = soak();
    assertEqual(verdictOf(same, AT_LEAST_90), 'PASS');
    assertEqual(verdictOf(same, AT_MOST_110), 'PASS');
    // 1 set in 70 s: about 86 % of the picture changes.
    const few = soak({control: {setEvery: 70}});
    assertEqual(verdictOf(few, AT_LEAST_90), 'FAIL');
    assertEqual(few.status, 1, 'exit status');
    const running = soak({control: {setEvery: 70}, done: false});
    assertTrue(running.lines.some(line => line.startsWith(`REVIEW: ${AT_LEAST_90}`)), running.output);
    assertEqual(fails(running).length, 0, `FAIL lines in:\n${running.output}`);
});

test('at the end, too many control sets fail check 5', () => {
    // 1 set in 40 s: 150 % of the picture changes.
    const result = soak({control: {setEvery: 40}});
    assertEqual(verdictOf(result, AT_MOST_110), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('fewer than 10 picture changes per hour fail check 5, also with no control set', () => {
    // One picture for the whole soak, and a control with no set: 1 change and 0 sets.
    const result = soak({updater: {changeEvery: 100000}, control: {setEvery: 1e9}});
    assertEqual(verdictOf(result, RATE), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
    const normal = soak();
    assertEqual(verdictOf(normal, RATE), 'PASS');
});

test('more than 1 % of failed control sets fail check 5', () => {
    const result = soak({control: {badSet: n => n % 50 === 0}});
    assertEqual(verdictOf(result, FAILED_SETS), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
    assertEqual(verdictOf(soak({control: {badSet: n => n % 200 === 0}}), FAILED_SETS), 'PASS');
});

test('a run with no CPUUsageNSec fails check 4: the CPU data is missing', () => {
    for (const value of ['[not set]', '']) {
        const result = soak({updater: {cpuNs: n => (n === 7 ? value : 150000000)}});
        assertEqual(verdictOf(result, 'sway-updater: systemd records CPUUsageNSec for every run'), 'FAIL');
        assertTrue(result.output.includes('CPU data missing for 1 of'), result.output);
        assertEqual(result.status, 1, 'exit status');
    }
});

test('a run with no MemoryPeak fails check 4', () => {
    const result = soak({updater: {peak: n => (n === 3 ? '[not set]' : 40 * 1048576)}});
    assertEqual(verdictOf(result, 'sway-updater: systemd records MemoryPeak for every run'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('a MemoryPeak that climbs fails check 4', () => {
    // 2 % of the mean per 100 runs.
    const result = soak({updater: {peak: n => Math.round(40 * 1048576 * (1 + n / 5000))}});
    assertEqual(verdictOf(result, 'sway-updater: the MemoryPeak trend is less than 1 %'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

// The MemoryPeak of the real data has two levels (the investigation of 2026-12-12): a run
// that draws a picture peaks at about 57 MB, a run with the same render key at about 29 MB.
// MIX_DREW: 65 % of the first 240 runs draw, 85 % of the last 240 runs. The mean of all
// runs is 50 MB, so the limit is 0.5 MB per 100 runs.
const PEAK_TREND = 'sway-updater: the MemoryPeak trend is less than 1 %';
const MIX_DREW = n => n % 20 < (n < 240 ? 13 : 17);
const MB = 1048576;
// The peak of run n: each kind adds its leak in MB per 100 runs.
const twoLevels = ({drewLeak = 0, idleLeak = 0} = {}) => n => Math.round(MB * (MIX_DREW(n)
    ? 57 + drewLeak * (n + 1) / 100 : 29 + idleLeak * (n + 1) / 100));
const trendLine = result => result.lines.find(line => line.startsWith('  peak trend: '));
const kindLine = result => result.lines.find(line => line.startsWith('INFO: sway-updater: MemoryPeak trend of each kind'));
// The least-squares slope (per 100 runs) of run 1, 2, ... of the peaks, as text.
function plainTrend(peaks) {
    const xs = peaks.map((_, i) => i + 1), ys = peaks.map(p => p / MB);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let num = 0, den = 0;
    xs.forEach((x, i) => {
        num += (x - mx) * (ys[i] - my);
        den += (x - mx) ** 2;
    });
    return (num / den * 100).toFixed(2);
}
// The weight of the drawing kind in the common slope: its share of the sum of squares of
// the run numbers about the mean of each kind.
function drewWeight(count) {
    const sumSquares = keep => {
        const xs = Array.from({length: count}, (_, n) => n).filter(keep).map(n => n + 1);
        const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
        return xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    };
    const drawn = sumSquares(MIX_DREW), idle = sumSquares(n => !MIX_DREW(n));
    return drawn / (drawn + idle);
}

test('two flat MemoryPeak levels whose mix changes pass check 4: the trend is fitted within each kind', () => {
    // 360 picture changes in 4 hours: a control set every 40 s.
    const result = soak({updater: {drew: MIX_DREW, peak: twoLevels()}, control: {setEvery: 40}});
    assertEqual(verdictOf(result, PEAK_TREND), 'PASS');
    assertTrue(trendLine(result).startsWith('  peak trend: 0.00 MB per 100 runs'), result.output);
    const line = kindLine(result);
    assertTrue(line !== undefined, result.output);
    assertTrue(line.includes('drew 360 runs') && line.includes('did not draw 120 runs'), line);
    assertEqual(result.status, 0, `exit status; output:\n${result.output}`);
});

test('a MemoryPeak leak of 2 % of the mean per 100 runs in the runs that draw fails check 4', () => {
    // 1 MB per 100 runs in the drawing kind only: the common slope gives it the weight of the kind.
    const result = soak({updater: {drew: MIX_DREW, peak: twoLevels({drewLeak: 1})}});
    assertEqual(verdictOf(result, PEAK_TREND), 'FAIL');
    assertTrue(trendLine(result).startsWith(`  peak trend: ${drewWeight(480).toFixed(2)} MB per 100 runs`),
        `${trendLine(result)} (expected ${drewWeight(480).toFixed(2)})`);
    const line = kindLine(result);
    assertTrue(line.includes('drew 360 runs: +1.00 MB per 100 runs') &&
        line.includes('did not draw 120 runs: +0.00 MB per 100 runs'), line);
    assertEqual(verdictOf(result, DREW_TREND), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('a MemoryPeak leak in the runs that do not draw fails check 4', () => {
    // 3 MB per 100 runs (6 % of the mean) in the kind with about 23 % of the weight.
    const result = soak({updater: {drew: MIX_DREW, peak: twoLevels({idleLeak: 3})}});
    assertEqual(verdictOf(result, PEAK_TREND), 'FAIL');
    assertTrue(trendLine(result).startsWith(`  peak trend: ${(3 * (1 - drewWeight(480))).toFixed(2)} MB per 100 runs`),
        trendLine(result));
    assertEqual(result.status, 1, 'exit status');
});

const DREW_TREND = 'sway-updater: the MemoryPeak trend of the runs that drew is less than 1 % of their mean peak';
const IDLE_TREND = 'sway-updater: the MemoryPeak trend of the runs that did not draw is less than 1 % of their mean peak';

test('a kind with 100 runs or more gets its own MemoryPeak trend verdict: a leak only in the runs that do not draw fails', () => {
    // 0.4 MB per 100 runs in the 120 runs that do not draw: about 1.4 % of their mean
    // (29.5 MB), but less than 1 % of the mean of all runs. The common slope is about 0.09.
    const result = soak({updater: {drew: MIX_DREW, peak: twoLevels({idleLeak: 0.4})}, control: {setEvery: 40}});
    assertEqual(verdictOf(result, PEAK_TREND), 'PASS');
    assertEqual(verdictOf(result, DREW_TREND), 'PASS');
    assertEqual(verdictOf(result, IDLE_TREND), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
    // A fall is also a trend: abs() of the slope.
    const falling = soak({updater: {drew: MIX_DREW, peak: twoLevels({idleLeak: -0.4})}, control: {setEvery: 40}});
    assertEqual(verdictOf(falling, PEAK_TREND), 'PASS');
    assertEqual(verdictOf(falling, IDLE_TREND), 'FAIL');
    const flat = soak({updater: {drew: MIX_DREW, peak: twoLevels()}, control: {setEvery: 40}});
    assertEqual(verdictOf(flat, DREW_TREND), 'PASS');
    assertEqual(verdictOf(flat, IDLE_TREND), 'PASS');
    // A kind with fewer than 100 runs is an INFO line only: 1 run, or 48 runs with the same
    // leak, that do not draw.
    const one = soak({updater: {changeEvery: 1, drew: n => n !== 1, peak: n => (n === 1 ? 29 : 57) * MB}});
    assertEqual(verdictOf(one, DREW_TREND), 'PASS');
    assertTrue(!one.lines.some(line => line.includes('the runs that did not draw is less')), one.output);
    const few = n => n % 10 !== 5;
    const some = soak({updater: {changeEvery: 1, drew: few,
        peak: n => Math.round(MB * (few(n) ? 57 : 29 + 0.4 * (n + 1) / 100))}});
    assertTrue(kindLine(some).includes('did not draw 48 runs'), kindLine(some));
    assertEqual(verdictOf(some, DREW_TREND), 'PASS');
    assertTrue(!some.lines.some(line => line.includes('the runs that did not draw is less')), some.output);
});

test('with one kind of run, or a kind with 1 run, the MemoryPeak trend is the single line of all runs', () => {
    // Every run draws: the old rule, which passes at 0.9 % and fails at 1.1 % of the mean per 100 runs.
    for (const [share, expected] of [[0.009, 'PASS'], [0.011, 'FAIL']]) {
        const peak = n => Math.round(50 * MB * (1 + share * (n + 1) / 100));
        const result = soak({updater: {changeEvery: 1, peak}});
        assertEqual(verdictOf(result, PEAK_TREND), expected, result.output);
        const peaks = Array.from({length: 480}, (_, n) => peak(n));
        assertTrue(trendLine(result).startsWith(`  peak trend: ${plainTrend(peaks)} MB per 100 runs`), trendLine(result));
        assertTrue(kindLine(result).includes('drew 480 runs') && kindLine(result).includes('did not draw 0 runs'),
            kindLine(result));
    }
    // One run (run 2) does not draw: the line goes through all runs, that run too.
    const peak = n => (n === 1 ? 29 : 57) * MB;
    const one = soak({updater: {changeEvery: 1, drew: n => n !== 1, peak}});
    const peaks = Array.from({length: 480}, (_, n) => peak(n));
    assertTrue(plainTrend(peaks) !== '0.00', plainTrend(peaks));
    assertTrue(trendLine(one).startsWith(`  peak trend: ${plainTrend(peaks)} MB per 100 runs`), trendLine(one));
    assertTrue(kindLine(one).includes('did not draw 1 runs'), kindLine(one));
});

test('runs that use 1 % of the time or more fail check 4', () => {
    const result = soak({updater: {cpuNs: () => 310000000}});
    assertEqual(verdictOf(result, 'sway-updater: the CPU time of all runs is less than 1 % of the time'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('a gap in the runs fails the gap check and the share check of check 4', () => {
    const result = soak({updater: {skipRun: n => n >= 100 && n < 200}});
    assertEqual(verdictOf(result, 'sway-updater: no gap between run starts above 90 s'), 'FAIL');
    assertEqual(verdictOf(result, 'sway-updater: at least 90 % of the possible runs'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('an updater role with no run fails check 4', () => {
    const result = soak({updater: {skipRun: () => true}});
    assertEqual(verdictOf(result, 'sway-updater: the timer runs the updater'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('a missing or empty journal.txt fails check 4', () => {
    for (const journal of [null, '']) {
        const result = soak({updater: {journal}});
        assertEqual(verdictOf(result, 'sway-updater: journal.txt has the journal of the updater units'), 'FAIL');
        assertTrue(result.output.includes('journal missing'), result.output);
        assertEqual(result.status, 1, 'exit status');
    }
});

test('a sample with no wallpaper program fails check 5', () => {
    const result = soak({updater: {pid: t => (t === 7200 ? 0 : 4242)}});
    assertEqual(verdictOf(result, 'sway-updater: awww-daemon runs with one PID'), 'FAIL');
    assertTrue(result.output.includes('samples without awww-daemon: 1'), result.output);
});

test('a gap between samples above 150 s fails the data check', () => {
    const result = soak({updater: {skipSample: t => t > 3600 && t < 3900}});
    assertEqual(verdictOf(result, 'data: sway-updater: no gap between samples above 150 s'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('an updater role with no control role fails', () => {
    const result = soak({noControl: true});
    assertEqual(verdictOf(result, 'sway-updater: a control role sway-control'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('at the end, a role with fewer than 2 samples fails', () => {
    const files = soakFiles();
    files['sway-control/samples.tsv'] = tsv(SAMPLE_COLUMNS, []);
    const result = summarize(files, ['--soak', '@']);
    assertEqual(verdictOf(result, 'data: sway-control: at least 2 samples'), 'FAIL');
    assertEqual(verdictOf(result, 'sway-updater: check 5 has the samples of both roles'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('the data gaps of an information role are a WARNING line, not a failure', () => {
    const result = soak({info: {skipSample: t => t > 3600 && t < 3900}, hours: 4});
    assertTrue(result.lines.some(line => line.startsWith('WARNING: data: hyprpaper-control: no gap between samples above 150 s')),
        result.output);
    assertTrue(!result.lines.some(line => /^FAIL: data: hyprpaper-control/.test(line)), result.output);
    assertEqual(result.status, 0, `exit status; output:\n${result.output}`);
    const empty = soakFiles({info: {}});
    empty['hyprpaper-control/samples.tsv'] = tsv(SAMPLE_COLUMNS, []);
    const none = summarize(empty, ['--soak', '@']);
    assertTrue(none.lines.some(line => line.startsWith('WARNING: data: hyprpaper-control: at least 2 samples')), none.output);
    assertEqual(none.status, 0, `exit status; output:\n${none.output}`);
});

test('an updater-only role gets check 4 and the numbers of the wallpaper program, with no control', () => {
    const result = soak({alone: {}});
    assertEqual(fails(result).length, 0, `FAIL lines in:\n${result.output}`);
    assertEqual(verdictOf(result, 'niri-updater: no gap between run starts above 90 s'), 'PASS');
    assertTrue(result.lines.some(line => line.startsWith('INFO: niri-updater: awww-daemon PSS rise')), result.output);
    assertTrue(!result.lines.some(line => line.includes('niri-control')), result.output);
    assertEqual(result.status, 0, 'exit status');
    const busy = soak({alone: {cpu: 0.012}});
    assertTrue(busy.lines.some(line => line.startsWith('REVIEW: niri-updater: awww-daemon uses 1 % of one core or more')),
        busy.output);
    assertEqual(verdictOf(result, ALONE_SUCCESS), 'PASS');
    assertEqual(verdictOf(result, ALONE_RATE), 'PASS');
});

const ALONE_SUCCESS = 'niri-updater: at least 90 % of the runs succeed';
const ALONE_RATE = 'niri-updater: the updater changes its picture at least 10 times per hour';
const SUCCESS = 'sway-updater: at least 90 % of the runs succeed';
const ALL_RUNS = Array.from({length: 2000}, (_, i) => i);

test('an updater-only role whose runs all fail and draw no picture fails', () => {
    const result = soak({alone: {bad: ALL_RUNS, changeEvery: 1e9}});
    assertEqual(verdictOf(result, ALONE_SUCCESS), 'FAIL');
    assertEqual(verdictOf(result, ALONE_RATE), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('an updater-only role fails on each rule alone: failed runs, or too few picture changes', () => {
    const failing = soak({alone: {bad: ALL_RUNS}});
    assertEqual(verdictOf(failing, ALONE_SUCCESS), 'FAIL');
    assertEqual(verdictOf(failing, ALONE_RATE), 'PASS');
    assertEqual(failing.status, 1, 'exit status');
    const still = soak({alone: {changeEvery: 1e9}});
    assertEqual(verdictOf(still, ALONE_SUCCESS), 'PASS');
    assertEqual(verdictOf(still, ALONE_RATE), 'FAIL');
    assertEqual(still.status, 1, 'exit status');
});

test('fewer than 90 % runs that succeed fail check 4 of an updater role', () => {
    // 2 of each 5 runs fail: 60 % succeed.
    const result = soak({updater: {bad: ALL_RUNS.filter(i => i % 5 < 2)}});
    assertEqual(verdictOf(result, SUCCESS), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
    // 1 of each 10 runs fails: 90 % succeed.
    const edge = soak({updater: {bad: ALL_RUNS.filter(i => i % 10 === 0)}});
    assertEqual(verdictOf(edge, SUCCESS), 'PASS');
    assertEqual(verdictOf(soak(), SUCCESS), 'PASS');
});

const CPU_DATA = 'sway-updater: the CPU time of awww-daemon is known and does not fall';
const CPU_DATA_CONTROL = 'sway-control: the CPU time of awww-daemon is known and does not fall';
const CPU_DATA_ALONE = 'niri-updater: the CPU time of awww-daemon is known and does not fall';

test('a sample with an empty cpu_s does not count for the CPU share', () => {
    // The last sample (4 h) has no CPU time: the share uses the samples before it. The
    // CPU time starts at 5 s: an empty cpu_s read as 0 would be a fall.
    const result = soak({updater: {cpuAt: t => (t === 4 * 3600 ? '' : (5 + 0.002 * t).toFixed(2))}});
    assertEqual(verdictOf(result, CPU), 'PASS');
    assertEqual(verdictOf(result, CPU_DATA), 'PASS');
    assertEqual(verdictOf(result, CPU_DATA_CONTROL), 'PASS');
    assertEqual(result.status, 0, `exit status; output:\n${result.output}`);
});

test('the CPU share uses the time between the samples that have a CPU time', () => {
    // 1.2 % of one core, with a CPU time only in the first 2 of 4 hours: over 4 hours it
    // would look like 0.6 %.
    const result = soak({updater: {cpuAt: t => (t > 2 * 3600 ? '' : (0.012 * t).toFixed(2))}});
    assertEqual(verdictOf(result, CPU), 'FAIL');
    assertEqual(verdictOf(result, CPU_DATA), 'PASS');
});

test('no CPU time, or a CPU time that falls, fails check 5', () => {
    const empty = soak({updater: {cpuAt: () => ''}});
    assertEqual(verdictOf(empty, CPU_DATA), 'FAIL');
    assertEqual(empty.status, 1, 'exit status');
    const falling = soak({control: {cpuAt: t => (100 - 0.002 * t).toFixed(2)}});
    assertEqual(verdictOf(falling, CPU_DATA_CONTROL), 'FAIL');
    assertEqual(falling.status, 1, 'exit status');
    const fallingUpdater = soak({updater: {cpuAt: t => (100 - 0.002 * t).toFixed(2)}});
    assertEqual(verdictOf(fallingUpdater, CPU_DATA), 'FAIL');
    assertEqual(fallingUpdater.status, 1, 'exit status');
    const alone = soak({alone: {cpuAt: () => ''}});
    assertEqual(verdictOf(alone, CPU_DATA_ALONE), 'FAIL');
    assertEqual(alone.status, 1, 'exit status');
});

const FIRST_SAMPLE = 'data: sway-updater: the first sample is at most 150 s after the start';
const FIRST_SAMPLE_CONTROL = 'data: sway-control: the first sample is at most 150 s after the start';
const FIRST_RUN = 'sway-updater: the first run starts at most 150 s after the start';

test('samples.tsv without its beginning fails the data check, also while the soak runs', () => {
    // The 1-hour folder with only the samples at 3540 and 3600 s in both roles.
    const late = {hours: 1, updater: {skipSample: t => t < 3540}, control: {skipSample: t => t < 3540}};
    const result = soak(late);
    assertEqual(verdictOf(result, FIRST_SAMPLE), 'FAIL');
    assertEqual(verdictOf(result, FIRST_SAMPLE_CONTROL), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
    // runs.tsv is complete: the run rule reads the whole file, not only the sampled time.
    assertEqual(verdictOf(result, FIRST_RUN), 'PASS');
    const running = soak({...late, done: false});
    assertEqual(verdictOf(running, FIRST_SAMPLE), 'FAIL');
    assertEqual(running.status, 1, 'exit status while the soak runs');
    // The limit is the sample-gap limit (150 s): a first sample at 120 s passes, at 180 s fails.
    assertEqual(verdictOf(soak({updater: {skipSample: t => t < 120}}), FIRST_SAMPLE), 'PASS');
    assertEqual(verdictOf(soak({updater: {skipSample: t => t < 180}}), FIRST_SAMPLE), 'FAIL');
    assertEqual(verdictOf(soak(), FIRST_SAMPLE), 'PASS');
});

test('runs.tsv without its beginning fails check 4', () => {
    // The first run at 15 + 10 * 30 = 315 s.
    const result = soak({updater: {skipRun: n => n < 10}});
    assertEqual(verdictOf(result, FIRST_RUN), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
    // The first run at 135 s passes; at 165 s it fails.
    assertEqual(verdictOf(soak({updater: {skipRun: n => n < 4}}), FIRST_RUN), 'PASS');
    assertEqual(verdictOf(soak({updater: {skipRun: n => n < 5}}), FIRST_RUN), 'FAIL');
    assertEqual(verdictOf(soak(), FIRST_RUN), 'PASS');
});

test('a run with an empty start_epoch does not count as the first run', () => {
    // The first 10 runs (up to 285 s) have no start time: the first real start is at 315 s.
    const result = soak({updater: {noStart: n => n < 10}});
    assertEqual(verdictOf(result, FIRST_RUN), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
    // One run with no start time among good runs: the rule uses the others.
    assertEqual(verdictOf(soak({updater: {noStart: n => n === 3}}), FIRST_RUN), 'PASS');
});

const NO_START = 'sway-updater: a run of runs.tsv has a start time';

test('runs.tsv with no start time fails: at the end, and after 10 minutes while the soak runs', () => {
    const none = {noStart: () => true};
    const final = soak({updater: none});
    assertEqual(verdictOf(final, NO_START), 'FAIL');
    assertEqual(final.status, 1, 'exit status');
    assertEqual(verdictOf(soak({updater: none, done: false}), NO_START), 'FAIL');
    // 9 minutes of a running soak: PENDING.
    const early = soak({updater: none, hours: 0.15, done: false});
    assertTrue(early.lines.some(line => line.startsWith(`PENDING: ${NO_START}`)), early.output);
    assertTrue(!early.lines.some(line => line.startsWith(`FAIL: ${NO_START}`)), early.output);
    assertTrue(!soak().lines.some(line => line.includes(NO_START)), 'no line when the runs have start times');
});

const ALONE_DAEMON = 'niri-updater: awww-daemon runs with one PID in this role for the whole soak';

test('an updater-only role fails when its wallpaper program is missing from a sample or changes its PID', () => {
    assertEqual(verdictOf(soak({alone: {}}), ALONE_DAEMON), 'PASS');
    // Missing from the samples after 1 h (PID 0, no PSS).
    const missing = soak({alone: {pid: t => (t > 3600 ? 0 : 4242), pssAt: t => (t > 3600 ? '' : 60000)}});
    assertEqual(verdictOf(missing, ALONE_DAEMON), 'FAIL');
    assertEqual(missing.status, 1, 'exit status');
    // A new PID after 2 h.
    const restart = soak({alone: {pid: t => (t >= 7200 ? 5151 : 4242)}});
    assertEqual(verdictOf(restart, ALONE_DAEMON), 'FAIL');
    assertEqual(restart.status, 1, 'exit status');
});

const NO_DAEMON = 'niri-updater: no usable wallpaper-program samples';

test('an updater-only role with no usable wallpaper-program samples fails; in its first 10 minutes it is PENDING', () => {
    const final = soak({alone: {pssAt: () => ''}});
    assertEqual(verdictOf(final, NO_DAEMON), 'FAIL');
    assertEqual(final.status, 1, 'exit status');
    const running = soak({alone: {pssAt: () => ''}, done: false});
    assertEqual(verdictOf(running, NO_DAEMON), 'FAIL');
    assertEqual(running.status, 1, 'exit status while the soak runs');
    // 9 minutes of samples: PENDING, not FAIL.
    const early = soak({hours: 0.15, alone: {pssAt: () => ''}, done: false});
    assertTrue(!early.lines.some(line => line.startsWith(`FAIL: ${NO_DAEMON}`)), early.output);
    assertTrue(early.lines.some(line => line.startsWith(`PENDING: ${NO_DAEMON}`)), early.output);
    // 11 minutes: FAIL.
    const later = soak({hours: 11 / 60, alone: {pssAt: () => ''}, done: false});
    assertEqual(verdictOf(later, NO_DAEMON), 'FAIL');
    assertTrue(!soak({alone: {}}).lines.some(line => line.includes(NO_DAEMON)), 'no line with usable samples');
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

test('hyprpaper-updater with hyprpaper-control is a pair: it gets checks 4 and 5', () => {
    const result = soak({hyprpaper: true});
    assertEqual(fails(result).length, 0, `FAIL lines in:\n${result.output}`);
    for (const text of ['hyprpaper-updater: hyprpaper PSS: the rise', 'hyprpaper-updater: hyprpaper uses less than 1 % of one core',
        'hyprpaper-updater: hyprpaper runs with one PID in this role and in the control',
        'hyprpaper-updater: the CPU time of all runs is less than 1 % of the time',
        'hyprpaper-updater: the updater changes its picture at least 10 times per hour'])
        assertEqual(verdictOf(result, text), 'PASS', text);
    assertTrue(!result.lines.some(line => line.startsWith('INFO: hyprpaper-control: hyprpaper PSS rise')),
        `the control is not information only:\n${result.output}`);
    assertEqual(result.status, 0, 'exit status');
});

test('a hyprpaper PSS climb in hyprpaper-updater fails check 5', () => {
    const result = soak({hyprpaper: true, updater: {pss: t => Math.round(3 * UNIT * t / (4 * 3600))}});
    assertEqual(verdictOf(result, 'hyprpaper-updater: hyprpaper PSS: the rise'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('an aborted soak fails', () => {
    const files = soakFiles();
    files.aborted = 'soak.sh stopped at 2026-12-12T03:00:00+00:00, exit status 143\n';
    const result = summarize(files, ['--soak', '@']);
    assertEqual(verdictOf(result, 'data: soak.sh did not stop early'), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

// tests/leak/soak-report.sh with no argument, on a made-up output folder: out/soak-latest
// (soakFiles), and out/niri/soak-latest with the files of niri (default: a niri run that
// passed; null: no niri folder). lock: out/soak.lock has the PID of this test (the soak
// runs). niriLock: the same for out/niri. timer: the sub-state of the timer of the niri
// run (waiting: it did not start yet; elapsed; null: the timer is not loaded).
const REPORT = GLib.filename_from_uri(
    GLib.Uri.resolve_relative(import.meta.url, '../leak/soak-report.sh', GLib.UriFlags.NONE))[0];
const SELF = String(new Gio.Credentials().get_unix_pid());

function report(files, {lock = false, niri = niriFiles(), niriLock = false, timer = null} = {}) {
    const dir = GLib.dir_make_tmp('air-raid-report-XXXXXX');
    try {
        const put = (base, entries) => {
            for (const [name, text] of Object.entries(entries)) {
                const target = GLib.build_filenamev([base, name]);
                GLib.mkdir_with_parents(GLib.path_get_dirname(target), 0o700);
                GLib.file_set_contents(target, text);
            }
        };
        put(`${dir}/out/soak-1`, files);
        GLib.spawn_command_line_sync(`ln -s soak-1 ${dir}/out/soak-latest`);
        if (lock) GLib.file_set_contents(`${dir}/out/soak.lock`, `${SELF}\n`);
        if (niri) {
            put(`${dir}/out/niri/soak-2`, niri);
            GLib.spawn_command_line_sync(`ln -s soak-2 ${dir}/out/niri/soak-latest`);
            if (niriLock) GLib.file_set_contents(`${dir}/out/niri/soak.lock`, `${SELF}\n`);
        }
        GLib.mkdir_with_parents(`${dir}/bin`, 0o700);
        GLib.file_set_contents(`${dir}/bin/systemctl`, `#!/bin/bash
case "$*" in
    *SubState*) ${timer ? `echo ${timer}` : 'echo; exit 1'} ;;
    *is-active*) ${timer ? 'echo active' : 'echo inactive; exit 3'} ;;
    *list-timers*) echo "Sat 2026-12-12 05:30:00 UTC 2h left - - wayland-air-raid-map-soak-niri.timer wayland-air-raid-map-soak-niri.service" ;;
    *) exit 1 ;;
esac
`);
        GLib.spawn_command_line_sync(`chmod 755 ${dir}/bin/systemctl`);
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE,
        });
        launcher.setenv('SOAK_REPORT_OUT', `${dir}/out`, true);
        launcher.setenv('PATH', `${dir}/bin:${GLib.getenv('PATH')}`, true);
        const process = launcher.spawnv(['bash', REPORT]);
        const [, output] = process.communicate_utf8(null, null);
        return {status: process.get_exit_status(), output, lines: output.split('\n')};
    } finally {
        removeTree(dir);
    }
}

// A 1-hour niri-updater soak folder.
function niriFiles({done = true} = {}) {
    const files = soakFiles({alone: {}, noControl: true, hours: 1, done});
    // Only the niri role: drop sway-updater.
    files['info.txt'] = files['info.txt'].split('\n').filter(line => !line.startsWith('role sway-')).join('\n');
    for (const name of Object.keys(files)) if (name.startsWith('sway-')) delete files[name];
    return files;
}

test('soak-report.sh exits 0 after the end with no FAIL line', () => {
    const r = report(soakFiles());
    assertTrue(r.lines.some(line => line.startsWith('# state: ended')), r.output);
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
});

test('soak-report.sh exits 1 for a FAIL line, also while the soak runs', () => {
    const climb = {updater: {pss: t => Math.round(3 * UNIT * t / (4 * 3600))}};
    assertEqual(report(soakFiles(climb)).status, 1, 'after the end');
    assertEqual(report(soakFiles({...climb, done: false}), {lock: true}).status, 1, 'while the soak runs');
    const aborted = soakFiles({done: false});
    aborted.aborted = 'soak.sh stopped at 2026-12-12T03:00:00+00:00, exit status 143\n';
    assertEqual(report(aborted).status, 1, 'aborted');
});

const WATCHER_FAIL = 'soak: 2026-12-12T05:00:00+00:00 FAIL: sway-updater: the machine stopped before the end of its sampler\n';

test('soak-report.sh exits 1 when the watcher of soak.sh failed, from watcher-status or from soak.log', () => {
    // The watcher found a failure, and the measurements that came pass.
    const status = soakFiles();
    status['watcher-status'] = 'fail\n';
    const fromFile = report(status);
    assertTrue(fromFile.lines.some(line => line.startsWith('FAIL: soak.sh: the watcher found a failure (watcher-status: fail)')),
        fromFile.output);
    assertEqual(fromFile.status, 1, `exit status; output:\n${fromFile.output}`);
    // An older soak.sh writes no watcher-status: its FAIL lines in soak.log count.
    const log = soakFiles();
    log['soak.log'] = `soak: 2026-12-12T03:00:00+00:00 start\n${WATCHER_FAIL}soak: 2026-12-13T03:30:00+00:00 done\n`;
    const fromLog = report(log);
    assertTrue(fromLog.lines.some(line => line.startsWith(
        'FAIL: soak.log: soak: 2026-12-12T05:00:00+00:00 FAIL: sway-updater: the machine stopped before the end of its sampler')),
    fromLog.output);
    assertEqual(fromLog.status, 1, `exit status; output:\n${fromLog.output}`);
    // While the soak runs, too.
    const running = soakFiles({hours: 24, samplesHours: 3, done: false});
    running['soak.log'] = WATCHER_FAIL;
    assertEqual(report(running, {lock: true}).status, 1, 'while the soak runs');
    // watcher-status ok, and a soak.log with NOTE lines only: no failure.
    const good = soakFiles();
    good['watcher-status'] = 'ok\n';
    good['soak.log'] = 'soak: 2026-12-12T04:00:00+00:00 NOTE: sway-updater: updater run at 04:00:00 UTC: result exit-code, status 1\n';
    assertEqual(report(good).status, 0, 'watcher-status ok');
});

test('soak-report.sh exits 2 while the soak runs with no FAIL line', () => {
    const r = report(soakFiles({hours: 24, samplesHours: 3, done: false}), {lock: true});
    assertTrue(r.lines.some(line => line.startsWith('# state: running')), r.output);
    assertTrue(r.lines.some(line => line.startsWith('PENDING')), r.output);
    assertEqual(r.status, 2, `exit status; output:\n${r.output}`);
});

test('soak-report.sh exits 3 when the soak stopped with no end record, and judges the data as final', () => {
    const r = report(soakFiles({hours: 24, samplesHours: 3, done: false}));
    assertTrue(r.output.includes('the soak stopped without an end record'), r.output);
    assertTrue(r.lines.some(line => line.startsWith('FAIL: data: sway-updater: the samples cover the planned 86400 s')), r.output);
    assertTrue(!r.lines.some(line => line.startsWith('PENDING')), r.output);
    assertEqual(r.status, 3, `exit status; output:\n${r.output}`);
});

test('soak-report.sh also reports the 1-hour niri run', () => {
    const both = report(soakFiles(), {niri: niriFiles()});
    assertTrue(both.lines.some(line => line.startsWith('PASS: niri-updater: no gap between run starts')), both.output);
    assertEqual(both.status, 0, `exit status; output:\n${both.output}`);
    const running = report(soakFiles(), {niri: niriFiles({done: false}), niriLock: true});
    assertEqual(running.status, 2, `exit status; output:\n${running.output}`);
    const scheduled = report(soakFiles({hours: 24, samplesHours: 3, done: false}), {lock: true, niri: null, timer: 'waiting'});
    assertTrue(scheduled.output.includes('the niri run is scheduled'), scheduled.output);
    assertEqual(scheduled.status, 2, `exit status; output:\n${scheduled.output}`);
    const climb = {updater: {pss: t => Math.round(3 * UNIT * t / (4 * 3600))}};
    assertEqual(report(soakFiles({...climb, hours: 24, samplesHours: 3, done: false}), {lock: true, niri: null, timer: 'waiting'}).status,
        1, 'a FAIL wins over a scheduled niri run');
    assertEqual(report(soakFiles({hours: 24, samplesHours: 3, done: false}), {niri: niriFiles({done: false})}).status, 3,
        'a stopped soak wins over a running one');
});

test('soak-report.sh exits 3 when the niri run did not run', () => {
    // The 24-hour soak is over, and the timer is gone with no niri folder.
    const gone = report(soakFiles(), {niri: null});
    assertTrue(gone.output.includes('the niri 1-hour run did not run'), gone.output);
    assertEqual(gone.status, 3, `exit status; output:\n${gone.output}`);
    // The timer elapsed, but the run made no folder.
    assertEqual(report(soakFiles(), {niri: null, timer: 'elapsed'}).status, 3, 'an elapsed timer with no folder');
    // The soak stopped with no end record, and no niri folder.
    assertEqual(report(soakFiles({hours: 24, samplesHours: 3, done: false}), {niri: null}).status, 3, 'a stopped soak');
    // The soak runs, but the timer is gone with no niri folder: the run cannot start now.
    assertEqual(report(soakFiles({hours: 24, samplesHours: 3, done: false}), {lock: true, niri: null}).status, 3,
        'a running soak with no timer');
});

test('the PSS rule fails for a climbing updater also when the control falls', () => {
    const result = soak({updater: {pss: t => Math.round(3 * UNIT * t / (4 * 3600))}, control: {pss: t => (t === 1800 ? 12154 : 0)}});
    assertEqual(verdictOf(result, RISE), 'FAIL');
    assertEqual(result.status, 1, 'exit status');
});

test('check 5 prints the median PSS of each half for the updater and the control', () => {
    // The updater: 1,000 KB more in the second half.
    const result = soak({updater: {pss: t => (t >= 8400 ? 1000 : 0)}});
    const line = result.lines.find(l => l.startsWith('INFO: sway-updater: median PSS KB of the halves'));
    assertTrue(line !== undefined, result.output);
    assertTrue(line.includes('sway-updater 60000 -> 61000 (+1000)') && line.includes('sway-control 60000 -> 60000 (+0)'), line);
});

await run();
