// SPDX-License-Identifier: MIT
// Evaluates the leak checks (spec 7.4, plan Task 13). Adapted from gnome-air-raid-map
// 0.1.1 tests/leak/summarize.js. It works for any number of runs and any soak duration,
// also while the soak runs.
//
// gjs -m tests/leak/summarize.js [--peak-limit <KB>] <run-many output>
//   Reads the output of tests/leak/run-many.sh: "<run> <peak KB> <user s> <sys s> <exit>"
//   lines ("#" lines are notes). Prints the maximum peak, the least-squares trend
//   in KB per 100 runs, and the maximum CPU time (user + sys) of one run.
//   Pass: every run exits 0; the trend is less than 1 % of the mean peak per 100
//   runs; each run uses less than 1 s of CPU time; with --peak-limit, every peak
//   is below the limit. The file checks of run-many.sh are its "# files:" line.
//
// gjs -m tests/leak/summarize.js --soak [--final] <soak-dir>
//   Reads the output folder of tests/leak/soak.sh: info.txt (one "role <name>
//   <compositor> <backend> <updater|control|updater-only> <seconds> <period>" line for
//   each role),
//   host-load.tsv, and a folder for each role with samples.tsv, runs.tsv (updater) or
//   sets.tsv (control), journal.txt and soak-info.txt.
//   A pair is <p>-updater and <p>-control (sway, hyprland, and hyprpaper: hyprpaper-updater
//   with hyprpaper-control gets the same checks as the awww pairs). A control without its
//   updater (for example hyprpaper-control alone) is information only: its numbers are
//   printed, not judged, and its data problems are WARNING lines. An updater-only role
//   (the 1-hour run of another pair) has no control: it gets the data checks, check 4, the picture-change rule of check 5
//   (at least 10 changes per hour), the CPU data rule and the rule that its wallpaper
//   program is in every sample with one PID; with fewer than 2 usable
//   samples of its wallpaper program, it fails (PENDING in the first 10 minutes while the
//   soak runs); the numbers of its wallpaper
//   program are printed, with a REVIEW line for 1 % of one core or more, or a PSS rise
//   above 1 unit.
//   The soak is over when the file "done" exists, or with --final. Before that, the
//   verdicts use the data so far, and the coverage of the planned time is not judged
//   ("PENDING" lines).
//   Data (each role): no "aborted" file; no gap between samples above 150 s; the first
//   sample at most 150 s after the start of the role (also while the soak runs); at the
//   end, the samples cover the planned seconds of the role (90 s slack).
//   Check 4 (each updater role): a run of runs.tsv has a start time (PENDING in the first
//   10 minutes while the soak runs); the first run of runs.tsv (rows with a start time) at
//   most 150 s after the start of the role; no gap between run starts above 90 s (with the gaps
//   from the first sample to the first run and from the last run to the last sample);
//   at least 90 % of the runs that 30 s steps allow (one run of slack); at least 90 % of
//   the runs succeed (result "success" and status 0); MemoryPeak for
//   every run; CPUUsageNSec for every run; the MemoryPeak trend is less than 1 % of the
//   mean peak per 100 runs (the trend is the common slope of a least-squares fit with one
//   intercept for each kind of run: "drew", when the pictures differ from the run before
//   as in the picture-change rule, and "did not draw"; with a kind of fewer than 2 runs,
//   the single line of all runs; an INFO line gives the slope of each kind); each kind
//   with at least 100 runs: its own MemoryPeak trend is less than 1 % of its own mean
//   peak per 100 runs (a kind with fewer runs is information only);
//   the CPU time of all runs is less than 1 % of the time;
//   journal.txt has lines. Each run that did not succeed is a REVIEW line: its cause
//   must be known. REVIEW does not change the exit status.
//   Check 5 (each pair; the samples of the wallpaper program, every 60 s, up to the
//   shorter of the two roles): the wallpaper program runs with one PID in both roles
//   for the whole soak; the PSS plateau rule: the largest PSS that 2 consecutive samples
//   reach in the second half after the warm-up (the largest min(s[i], s[i+1]); with 2
//   samples or fewer in a half, the largest single value) minus the same value of the first
//   half, minus the same rise of the
//   control (0 if the control falls), is at most 1 unit (8,100 KB, one 1920x1080 RGBA picture buffer); the
//   CPU time of the wallpaper program is known in both roles (samples with an empty cpu_s
//   do not count) and does not fall; the wallpaper program of the updater role uses less
//   than 1 % of one core on average.
//   An INFO line gives the largest single PSS of each half for both roles (a spike of one
//   sample, for example the picture buffer of `awww img`, stays visible). An INFO line
//   gives the median PSS of each half for both roles: the final judgment
//   compares these rows too, because one peak can hide a rise from the rule.
//   The trends of PSS, anonymous PSS, shmem PSS and RSS are printed; an added PSS trend
//   in the second half above 1 unit per day (337.5 KB/h) is a REVIEW line. The picture
//   changes of the updater (a new inode of a picture file after a run) and the sets of
//   the control are counted: the updater changes its picture at least 10 times per hour;
//   at most 1 % of the control sets fail; the good control sets are 90 % to 110 % of the
//   picture changes. While the soak runs, the last rule gives REVIEW lines, not
//   verdicts: the files of a VM come every 5 minutes, so a control can be behind.
//
// Exit status: 0 if every check passes, 1 if a check fails, 2 for a usage error or
// unreadable data.
import GLib from 'gi://GLib';
import System from 'system';

const usage = () => {
    printerr('usage: summarize.js [--peak-limit <KB>] <run-many output>\n' +
        '       summarize.js --soak [--final] <soak-dir>');
    System.exit(2);
};

const readText = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
const readLines = path => readText(path).split('\n').filter(line => line.trim() && !line.startsWith('#'));
const fixed = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : 'n/a';
const mean = values => values.reduce((a, b) => a + b, 0) / values.length;

// Least-squares slope of y over x.
function slope(xs, ys) {
    const mx = mean(xs), my = mean(ys);
    let num = 0, den = 0;
    for (let i = 0; i < xs.length; i++) {
        num += (xs[i] - mx) * (ys[i] - my);
        den += (xs[i] - mx) ** 2;
    }
    return den > 0 ? num / den : 0;
}

// The least-squares slope of y over x with one intercept for each kind (kinds[i] is the
// kind of point i) and one common slope. With a kind of fewer than 2 points, the slope
// is the single line of all points. Returns {common, kinds: Map kind -> {count, mean, slope}}.
function kindSlope(xs, ys, kinds) {
    const groups = new Map();
    xs.forEach((x, i) => {
        if (!groups.has(kinds[i])) groups.set(kinds[i], {xs: [], ys: []});
        groups.get(kinds[i]).xs.push(x);
        groups.get(kinds[i]).ys.push(ys[i]);
    });
    const each = new Map([...groups].map(([kind, g]) =>
        [kind, {count: g.xs.length, mean: mean(g.ys), slope: g.xs.length >= 2 ? slope(g.xs, g.ys) : NaN}]));
    if (groups.size < 2 || [...groups.values()].some(g => g.xs.length < 2))
        return {common: slope(xs, ys), kinds: each, single: true};
    let num = 0, den = 0;
    for (const g of groups.values()) {
        const mx = mean(g.xs), my = mean(g.ys);
        for (let i = 0; i < g.xs.length; i++) {
            num += (g.xs[i] - mx) * (g.ys[i] - my);
            den += (g.xs[i] - mx) ** 2;
        }
    }
    return {common: den > 0 ? num / den : 0, kinds: each, single: false};
}

function maxBy(items, key) {
    return items.reduce((best, item) => (key(item) > key(best) ? item : best));
}

// The largest PSS that PEAK_SAMPLES consecutive samples all reach: the largest over i of
// min(s[i], s[i+1]) (the sample with the smaller value). One sample while awww-daemon holds
// the shm buffer of a new picture (during `awww img`) is not growth. With PEAK_SAMPLES
// samples or fewer, the largest single value.
const PEAK_SAMPLES = 2;
function sustainedPeak(list) {
    if (list.length <= PEAK_SAMPLES) return maxBy(list, s => s.pss_kb);
    const lows = list.slice(0, list.length - PEAK_SAMPLES + 1).map((_, i) =>
        list.slice(i, i + PEAK_SAMPLES).reduce((low, s) => (s.pss_kb < low.pss_kb ? s : low)));
    return maxBy(lows, s => s.pss_kb);
}

let failed = false;
function verdict(ok, text) {
    if (!ok) failed = true;
    print(`${ok ? 'PASS' : 'FAIL'}: ${text}`);
}

// A verdict for a role that is information only: a problem is a WARNING line.
function warnOrVerdict(info, ok, text) {
    if (info && !ok) print(`WARNING: ${text}`);
    else verdict(ok, text);
}

function runMany(path, peakLimit) {
    const runs = readLines(path).map(line => {
        const [run, peak, user, sys, exit] = line.trim().split(/\s+/).map(Number);
        if (![run, peak, user, sys, exit].every(Number.isFinite))
            throw new Error(`${path}: bad line: ${line}`);
        return {run, peak, cpu: user + sys, exit};
    });
    if (runs.length < 2) throw new Error(`${path}: fewer than 2 runs`);
    const peaks = runs.map(r => r.peak);
    const top = maxBy(runs, r => r.peak);
    const busiest = maxBy(runs, r => r.cpu);
    const meanPeak = mean(peaks);
    const trend = slope(runs.map(r => r.run), peaks) * 100;
    const bad = runs.filter(r => r.exit !== 0);
    print(`runs: ${runs.length}; exit 0: ${runs.length - bad.length}; other exits: ` +
        (bad.length ? bad.slice(0, 10).map(r => `run ${r.run} exit ${r.exit}`).join(', ') : 'none'));
    print(`peak KB: max ${top.peak} (run ${top.run}), mean ${fixed(meanPeak)}, min ${Math.min(...peaks)}`);
    for (let start = 0; start < runs.length; start += 100) {
        const block = runs.slice(start, start + 100);
        print(`  runs ${block[0].run}-${block[block.length - 1].run}: mean peak ${fixed(mean(block.map(r => r.peak)))} KB, ` +
            `max ${Math.max(...block.map(r => r.peak))} KB, mean CPU ${fixed(mean(block.map(r => r.cpu)), 3)} s`);
    }
    print(`trend: ${trend >= 0 ? '+' : ''}${fixed(trend)} KB per 100 runs (${fixed(trend / meanPeak * 100, 3)} % of the mean peak)`);
    print(`CPU (user + sys) s: max ${fixed(busiest.cpu, 2)} (run ${busiest.run}), ` +
        `mean ${fixed(mean(runs.map(r => r.cpu)), 3)}, total ${fixed(runs.reduce((a, r) => a + r.cpu, 0))}`);
    verdict(bad.length === 0, 'every run exits 0');
    verdict(Math.abs(trend) < meanPeak / 100, 'the peak trend is less than 1 % of the mean peak per 100 runs');
    verdict(busiest.cpu < 1, 'each run uses less than 1 s of CPU time (user + sys)');
    if (peakLimit !== null)
        verdict(top.peak < peakLimit, `every peak is below ${peakLimit} KB`);
}


// A TSV file with a "# name name ..." header line; returns objects with number values.
// A missing file gives no rows if optional.
function readTable(path, {optional = false} = {}) {
    if (optional && !GLib.file_test(path, GLib.FileTest.EXISTS)) return [];
    const text = readText(path);
    const header = text.split('\n').find(line => line.startsWith('# '));
    if (!header) throw new Error(`${path}: no header line`);
    const names = header.slice(2).trim().split(/\s+/);
    return readLines(path).map(line => {
        const values = line.split('\t');
        return Object.fromEntries(names.map((name, i) => {
            const number = Number(values[i]);
            return [name, values[i] !== undefined && values[i] !== '' && Number.isFinite(number) ? number : values[i]];
        }));
    });
}

const hours = seconds => seconds / 3600;
const hms = seconds => {
    const s = Math.round(seconds);
    return `${Math.floor(s / 3600)}h${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`;
};
const file = (dir, name) => GLib.build_filenamev([dir, name]);
const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);
const maxGap = times => Math.max(0, ...times.slice(1).map((t, i) => t - times[i]));
const median = values => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : NaN;
};

const MAX_SAMPLE_GAP_S = 150;   // samples every 60 s
const MAX_RUN_GAP_S = 90;       // a run every 30 s
const MIN_RUN_SHARE = 0.9;      // of the runs that 30 s steps allow
const MIN_SUCCESS_SHARE = 0.9;  // of the runs of an updater role
const EXPECT_SLACK_S = 90;      // the last sample can be up to one step early
const UNIT_KB = 8100;           // one 1920x1080 RGBA picture buffer
const RISE_LIMIT_UNITS = 1;     // the added rise of the PSS plateau
const SLOPE_REVIEW_KB_H = UNIT_KB / 24;  // 1 unit per day
const SETS_SHARE = 0.1;         // the good control sets against the updater picture changes
const MIN_CHANGES_PER_H = 10;   // picture changes of the updater per hour
const MAX_FAILED_SETS = 0.01;   // the share of control sets that fail
const ALONE_PENDING_S = 600;    // an updater-only role with no daemon sample is PENDING before this
const NO_RUN_PENDING_S = 600;   // runs.tsv with no start time is PENDING before this
const MIN_TREND_RUNS = 100;    // while the soak runs, the MemoryPeak trend waits for these runs
const SERVICE = 'wayland-air-raid-map.service';
const FAILED = 'wayland-air-raid-map-failed.service';

let pending = false;
function pendingLine(text) {
    pending = true;
    print(`PENDING: ${text}`);
}

// info.txt: "role <name> <compositor> <backend> <role> <seconds> <period>".
function readInfo(dir) {
    const roles = [];
    for (const line of readText(file(dir, 'info.txt')).split('\n')) {
        const m = /^role (\S+) (\S+) (\S+) (updater|control|updater-only) (\d+) (\d+)$/.exec(line.trim());
        if (m) roles.push({name: m[1], compositor: m[2], backend: m[3], role: m[4], planned: Number(m[5]), period: Number(m[6])});
    }
    if (roles.length === 0) throw new Error(`${dir}/info.txt: no role lines`);
    return roles;
}

function loadRole(dir, info) {
    const roleDir = file(dir, info.name);
    const samples = readTable(file(roleDir, 'samples.tsv'), {optional: true});
    const runs = readTable(file(roleDir, 'runs.tsv'), {optional: true});
    const sets = readTable(file(roleDir, 'sets.tsv'), {optional: true});
    const daemon = info.backend === 'hyprpaper' ? 'hyprpaper' : 'awww-daemon';
    return {...info, dir: roleDir, samples, runs, sets, daemon};
}

// The data checks of one role: the sample gaps, and at the end the planned time.
function dataChecks(role, final, info) {
    const times = role.samples.map(s => s.epoch);
    const gap = maxGap(times);
    const last = role.samples.length ? role.samples[role.samples.length - 1].elapsed_s : 0;
    print(`  ${role.name}: ${role.samples.length} samples, largest gap ${gap} s, last sample at ${last} s ` +
        `(${hms(last)} of ${hms(role.planned)} planned)`);
    if (role.samples.length < 2) {
        if (final) warnOrVerdict(info, false, `data: ${role.name}: at least 2 samples`);
        else pendingLine(`data: ${role.name}: fewer than 2 samples so far`);
        return false;
    }
    warnOrVerdict(info, gap <= MAX_SAMPLE_GAP_S, `data: ${role.name}: no gap between samples above ${MAX_SAMPLE_GAP_S} s (largest ${gap} s)`);
    // The last sample alone does not show that the samples cover the time: the beginning
    // of samples.tsv can be missing. Also while the soak runs.
    const first = role.samples[0].elapsed_s;
    warnOrVerdict(info, first <= MAX_SAMPLE_GAP_S,
        `data: ${role.name}: the first sample is at most ${MAX_SAMPLE_GAP_S} s after the start (${first} s)`);
    if (final)
        warnOrVerdict(info, last >= role.planned - EXPECT_SLACK_S, `data: ${role.name}: the samples cover the planned ${role.planned} s (${last} s)`);
    else if (last < role.planned - EXPECT_SLACK_S)
        pendingLine(`data: ${role.name}: ${hms(last)} of ${hms(role.planned)} so far`);
    return true;
}

// Check 4: the runs of one updater role.
function runChecks(role, final) {
    // The runs that start between the first and the last sample: the time of the check.
    const from = role.samples[0].epoch, to = role.samples[role.samples.length - 1].epoch;
    const inTime = r => r.start_epoch >= from && r.start_epoch <= to;
    const runs = role.runs.filter(r => r.unit === SERVICE && inTime(r));
    const banners = role.runs.filter(r => r.unit === FAILED && inTime(r));
    const runTime = to - from;
    print(`updater runs of ${role.name} (check 4; ${SERVICE}):`);
    // The beginning of runs.tsv: the first run of the file, against the start of the role.
    // A row with an empty start_epoch does not count (Math.min would read it as 0).
    const runStarts = role.runs.filter(r => r.unit === SERVICE && Number.isFinite(r.start_epoch)).map(r => r.start_epoch);
    if (runStarts.length === 0) {
        const text = `${role.name}: a run of runs.tsv has a start time`;
        const elapsed = role.samples[role.samples.length - 1].elapsed_s;
        if (!final && elapsed < NO_RUN_PENDING_S) pendingLine(text);
        else verdict(false, text);
    }
    if (runs.length === 0) {
        print('  no runs');
        verdict(false, `${role.name}: the timer runs the updater`);
        return;
    }
    const roleStart = role.samples[0].epoch - role.samples[0].elapsed_s;
    const firstRun = Math.min(...runStarts) - roleStart;
    verdict(firstRun <= MAX_SAMPLE_GAP_S,
        `${role.name}: the first run starts at most ${MAX_SAMPLE_GAP_S} s after the start (${firstRun} s)`);
    const bad = runs.filter(r => r.result !== 'success' || r.status !== 0);
    const starts = runs.map(r => r.start_epoch);
    const gap = maxGap([from, ...starts, to]);
    const expectedRuns = runTime / 30;
    const measured = runs.filter(r => typeof r.peak_bytes === 'number');
    const peaksMb = measured.map(r => r.peak_bytes / 1048576);
    const meanPeak = measured.length ? mean(peaksMb) : NaN;
    // The peak has two levels: a run that draws a picture uses more memory than a run
    // whose render key did not change. The mix of the two kinds follows the data, so the
    // trend has one intercept for each kind and one common slope. The kind is the test
    // of the picture-change rule (check 5): the pictures differ from the run before.
    const drew = drewRuns(role.runs);
    const kinds = measured.map(r => (drew.has(r) ? 'drew' : 'did not draw'));
    const fit = measured.length >= 2 ? kindSlope(measured.map((r, i) => i + 1), peaksMb, kinds) : null;
    const trend = fit ? fit.common * 100 : NaN;
    const perHour = fit ? kindSlope(measured.map(r => hours(r.start_epoch - starts[0])), peaksMb, kinds).common : NaN;
    // A missing CPUUsageNSec ("[not set]" or empty) is not 0: the CPU data is missing.
    const timed = runs.filter(r => typeof r.cpu_ns === 'number');
    const cpuTotal = timed.reduce((a, r) => a + r.cpu_ns / 1e9, 0);
    const busiest = maxBy(runs, r => (typeof r.cpu_ns === 'number' ? r.cpu_ns : 0));
    const longest = maxBy(runs, r => Number(r.seconds) || 0);
    print(`  runs: ${runs.length} (${fixed(runs.length / expectedRuns * 100)} % of ${fixed(expectedRuns, 0)} possible in ` +
        `${runTime} s); success: ${runs.length - bad.length}; failure banner runs: ${banners.length}; ` +
        `largest gap between run starts (with the edges): ${gap} s`);
    for (const r of bad.slice(0, 20))
        print(`  not success: ${GLib.DateTime.new_from_unix_utc(r.start_epoch).format('%F %T')} UTC: result ${r.result}, status ${r.status}`);
    if (bad.length > 20) print(`  ... and ${bad.length - 20} more`);
    if (measured.length < runs.length)
        print(`  MemoryPeak is not set for ${runs.length - measured.length} of ${runs.length} runs`);
    if (timed.length < runs.length)
        print(`  CPUUsageNSec is not set for ${runs.length - timed.length} of ${runs.length} runs`);
    if (measured.length) {
        print(`  MemoryPeak MB (the cgroup: with the page cache of the run): max ${fixed(Math.max(...peaksMb))}, ` +
            `mean ${fixed(meanPeak)}, min ${fixed(Math.min(...peaksMb))}; ` +
            `swap peak max ${fixed(Math.max(...measured.map(r => Number(r.swap_peak_bytes) || 0)) / 1048576)} MB`);
    }
    const blocks = new Map();
    for (const r of runs) {
        const h = Math.floor(hours(r.start_epoch - starts[0]) / 3) * 3;
        if (!blocks.has(h)) blocks.set(h, []);
        blocks.get(h).push(r);
    }
    for (const [h, block] of blocks)
        print(`    hours ${h}-${h + 3}: ${block.length} runs, mean peak ${fixed(mean(block.map(r => Number(r.peak_bytes) / 1048576)))} MB, ` +
            `mean CPU ${fixed(mean(block.filter(r => typeof r.cpu_ns === 'number').map(r => r.cpu_ns / 1e9)), 3)} s`);
    print(`  peak trend: ${fixed(trend, 2)} MB per 100 runs (${fixed(trend / meanPeak * 100, 3)} % of the mean), ` +
        `${fixed(perHour, 3)} MB per hour`);
    if (fit) {
        const signed = value => (Number.isFinite(value) && value >= 0 ? '+' : '') + fixed(value, 2);
        const kindText = kind => {
            const k = fit.kinds.get(kind) ?? {count: 0, slope: NaN};
            return `${kind} ${k.count} runs: ${signed(k.slope * 100)} MB per 100 runs`;
        };
        print(`INFO: ${role.name}: MemoryPeak trend of each kind: ${kindText('drew')}; ${kindText('did not draw')}; ` +
            (fit.single
                ? `a kind has fewer than 2 runs, so the trend is the single line of all runs: ${signed(trend)} MB per 100 runs`
                : `common slope (one intercept for each kind) ${signed(trend)} MB per 100 runs`));
    }
    print(`  CPU: total ${fixed(cpuTotal)} s in ${runTime} s (${fixed(cpuTotal / runTime * 100, 3)} % of one core); ` +
        `max one run ${fixed((Number(busiest.cpu_ns) || 0) / 1e9, 2)} s; longest run ${fixed(Number(longest.seconds), 2)} s`);
    const messages = new Map();
    let journalLines = 0, journalError = 'journal missing';
    try {
        for (const line of readText(file(role.dir, 'journal.txt')).split('\n')) {
            if (!line.trim()) continue;
            journalLines++;
            // The lines of the updater process: "... gjs[<pid>]: <message>".
            const match = /\s(?:gjs|wayland-air-raid-map)\[\d+\]: (.*)$/.exec(line);
            if (match) {
                const key = match[1].replace(/\d{2}:\d{2}(:\d{2})?/g, 'HH:MM');
                messages.set(key, (messages.get(key) || 0) + 1);
            }
        }
    } catch (e) {
        journalError = `journal missing: ${e.message}`;
        print(`  journal.txt: ${e.message}`);
    }
    print(`  journal: ${journalLines} lines; updater messages: ${[...messages.values()].reduce((a, b) => a + b, 0)}`);
    for (const [message, count] of [...messages].sort((a, b) => b[1] - a[1]).slice(0, 15))
        print(`    ${count} × ${message}`);

    verdict(gap <= MAX_RUN_GAP_S, `${role.name}: no gap between run starts above ${MAX_RUN_GAP_S} s (largest ${gap} s)`);
    verdict(runs.length + 1 >= MIN_RUN_SHARE * expectedRuns,
        `${role.name}: at least ${MIN_RUN_SHARE * 100} % of the possible runs, with one run of slack ` +
        `(${runs.length} of ${fixed(expectedRuns, 1)})`);
    // The same success test as the REVIEW line below: result "success" and status 0.
    verdict(runs.length - bad.length >= MIN_SUCCESS_SHARE * runs.length,
        `${role.name}: at least ${MIN_SUCCESS_SHARE * 100} % of the runs succeed (${runs.length - bad.length} of ${runs.length})`);
    verdict(measured.length === runs.length, `${role.name}: systemd records MemoryPeak for every run`);
    verdict(timed.length === runs.length, `${role.name}: systemd records CPUUsageNSec for every run` +
        (timed.length === runs.length ? '' : ` (CPU data missing for ${runs.length - timed.length} of ${runs.length} runs)`));
    verdict(journalLines > 0, `${role.name}: journal.txt has the journal of the updater units` +
        (journalLines > 0 ? '' : ` (${journalError})`));
    // A trend of a few runs says nothing: while the soak runs, it waits for 100 runs.
    if (!final && measured.length < MIN_TREND_RUNS)
        pendingLine(`${role.name}: the MemoryPeak trend waits for ${MIN_TREND_RUNS} runs (${measured.length} so far)`);
    else
        verdict(Math.abs(trend) < meanPeak / 100,
            `${role.name}: the MemoryPeak trend is less than 1 % of the mean peak per 100 runs`);
    // The common slope gives a leak in one kind only the weight of that kind. So a kind
    // with 100 runs or more also gets its own verdict, against its own mean peak.
    for (const [kind, k] of fit ? fit.kinds : []) {
        if (k.count >= MIN_TREND_RUNS)
            verdict(Math.abs(k.slope * 100) < k.mean / 100,
                `${role.name}: the MemoryPeak trend of the runs that ${kind === 'drew' ? 'drew' : 'did not draw'} ` +
                `is less than 1 % of their mean peak per 100 runs (${k.count} runs, ` +
                `${fixed(k.slope * 100, 2)} MB per 100 runs, mean ${fixed(k.mean)} MB)`);
    }
    // The first runs download the boundaries: while the soak runs, the share waits for 100 runs.
    if (!final && runs.length < MIN_TREND_RUNS)
        pendingLine(`${role.name}: the CPU share of the runs waits for ${MIN_TREND_RUNS} runs (${runs.length} so far)`);
    else
        verdict(cpuTotal < runTime / 100, `${role.name}: the CPU time of all runs is less than 1 % of the time (${fixed(runTime / 100)} s)`);
    if (bad.length === 0 && messages.size === 0)
        print(`PASS: ${role.name}: every run exits 0, and the journal has no updater message`);
    else
        print(`REVIEW: ${role.name}: ${bad.length} runs did not succeed and the journal has ` +
            `${[...messages.values()].reduce((a, b) => a + b, 0)} updater messages (listed above); ` +
            'each needs a known cause (see journal.txt at the same time)');
}

// The runs of the service (rows of runs.tsv) after which the pictures (name:inode) differ
// from the last run: the runs that drew a picture. The first run counts as a change.
function drewRuns(rows) {
    let last = null;
    const drew = new Set();
    for (const r of rows.filter(r => r.unit === SERVICE)) {
        const now = String(r.pictures ?? '');
        if (now !== '' && now !== last) drew.add(r);
        if (now !== '') last = now;
    }
    return drew;
}

// The picture changes of an updater role, up to toEpoch.
function pictureChanges(role, toEpoch) {
    return [...drewRuns(role.runs)].filter(r => r.start_epoch <= toEpoch).length;
}

// The samples of the wallpaper program of one role, up to cut seconds after its start.
function daemonSummary(role, cut, warmup) {
    const samples = role.samples.filter(s => s.elapsed_s <= cut);
    const alive = samples.filter(s => typeof s.daemon_pid === 'number' && s.daemon_pid > 0 && typeof s.pss_kb === 'number');
    if (alive.length < 2) return null;
    const pids = new Set(alive.map(s => s.daemon_pid));
    const late = alive.filter(s => s.elapsed_s >= warmup);
    const use = late.length >= 2 ? late : alive;
    const mid = (use[0].elapsed_s + use[use.length - 1].elapsed_s) / 2;
    const firstUse = use.filter(s => s.elapsed_s < mid), secondUse = use.filter(s => s.elapsed_s >= mid);
    const largest = list => (list.length ? maxBy(list, s => s.pss_kb) : null);
    const sustained = list => (list.length ? sustainedPeak(list) : null);
    const firstHalf = sustained(firstUse), secondHalf = sustained(secondUse);
    const rawFirst = largest(firstUse), rawSecond = largest(secondUse);
    const trend = (rows, key) => (rows.length >= 2 ? slope(rows.map(s => hours(s.elapsed_s)), rows.map(s => s[key])) : NaN);
    const first = alive[0], last = alive[alive.length - 1];
    const seconds = last.elapsed_s - first.elapsed_s;
    // A sample with no CPU time (an empty cpu_s) does not count for the CPU share.
    const timed = alive.filter(s => Number.isFinite(s.cpu_s));
    const cpuSeconds = timed.length >= 2 ? timed[timed.length - 1].elapsed_s - timed[0].elapsed_s : NaN;
    const cpu = timed.length >= 2 ? timed[timed.length - 1].cpu_s - timed[0].cpu_s : NaN;
    const result = {
        name: role.name, samples: samples.length, alive: alive.length, restarts: pids.size - 1, seconds,
        rise: firstHalf && secondHalf ? secondHalf.pss_kb - firstHalf.pss_kb : NaN, firstHalf, secondHalf,
        rawRise: rawFirst && rawSecond ? rawSecond.pss_kb - rawFirst.pss_kb : NaN, rawFirst, rawSecond,
        pss: trend(use, 'pss_kb'), anon: trend(use, 'pss_anon_kb'), shmem: trend(use, 'pss_shmem_kb'), rss: trend(use, 'rss_kb'),
        lateSlope: trend(use.filter(s => s.elapsed_s >= mid), 'pss_kb'),
        firstMedian: median(firstUse.map(s => s.pss_kb)),
        secondMedian: median(secondUse.map(s => s.pss_kb)),
        cpu, cpuSeconds, cpuShare: cpu / cpuSeconds * 100,
        load: median(samples.map(s => s.load1).filter(Number.isFinite)),
    };
    print(`${role.name} (${role.daemon}): ${samples.length} samples over ${hms(seconds)} up to ${hms(cut)}; ` +
        `PID changes: ${result.restarts}; samples without ${role.daemon}: ${samples.length - alive.length}; ` +
        `median machine load ${fixed(result.load, 2)}`);
    print(`  PSS KB: first ${first.pss_kb}, last ${last.pss_kb}, min ${Math.min(...alive.map(s => s.pss_kb))}, ` +
        `max ${Math.max(...alive.map(s => s.pss_kb))}; anonymous: first ${first.pss_anon_kb}, last ${last.pss_anon_kb}; ` +
        `shmem: first ${first.pss_shmem_kb}, last ${last.pss_shmem_kb}; RSS: first ${first.rss_kb}, last ${last.rss_kb}`);
    const at = s => (s ? `${s.pss_kb} KB (at ${hms(s.elapsed_s)})` : 'no sample');
    print(`  after the ${hms(warmup)} warm-up (${use.length} samples): largest PSS of ${PEAK_SAMPLES} consecutive ` +
        `samples in the first half ${at(firstHalf)}, in the second half ${at(secondHalf)}; rise ${fixed(result.rise, 0)} KB; ` +
        `largest single PSS: ${at(rawFirst)}, ${at(rawSecond)}; rise ${fixed(result.rawRise, 0)} KB`);
    print(`  trends KB/h: PSS ${fixed(result.pss)}, anonymous ${fixed(result.anon)}, shmem ${fixed(result.shmem)}, ` +
        `RSS ${fixed(result.rss)}; PSS in the second half ${fixed(result.lateSlope)}`);
    print(`  CPU: ${fixed(cpu, 2)} s in ${fixed(cpuSeconds, 0)} s (${fixed(result.cpuShare, 3)} % of one core); ` +
        `samples without CPU time: ${alive.length - timed.length}`);
    return result;
}

// The CPU time of the wallpaper program is known (2 samples or more with cpu_s) and does
// not fall (a fall is a new process, or bad data). With fewer than 2 such samples, cpu is
// NaN, and NaN >= 0 is false.
function cpuDataVerdict(role, r) {
    verdict(r.cpu >= 0,
        `${role.name}: the CPU time of ${role.daemon} is known and does not fall (${fixed(r.cpu, 2)} s)`);
}

// Check 5 for one pair.
function pairChecks(updater, control, final) {
    const lastElapsed = r => r.samples[r.samples.length - 1].elapsed_s;
    const cut = Math.min(lastElapsed(updater), lastElapsed(control));
    const warmup = Math.min(3600, cut / 10);
    print(`${updater.name} against ${control.name} (check 5):`);
    const u = daemonSummary(updater, cut, warmup);
    const c = daemonSummary(control, cut, warmup);
    if (!u || !c) {
        const text = `${updater.name}: fewer than 2 samples with the wallpaper program in a role up to ${hms(cut)}`;
        if (final) verdict(false, text);
        else pendingLine(text);
        return;
    }
    const startOf = r => r.samples[0].epoch - r.samples[0].elapsed_s;
    const toEpoch = startOf(updater) + cut;
    const changes = pictureChanges(updater, toEpoch);
    const sets = control.sets.filter(s => s.epoch <= startOf(control) + cut);
    const goodSets = sets.filter(s => s.status === 0).length;
    print(`  picture changes up to ${hms(cut)}: ${updater.name} ${changes} (new picture files after a run), ` +
        `${control.name} ${sets.length} sets (${sets.length - goodSets} failed)`);
    const minChanges = Math.floor(MIN_CHANGES_PER_H * hours(cut));
    verdict(changes >= minChanges, `${updater.name}: the updater changes its picture at least ${MIN_CHANGES_PER_H} times ` +
        `per hour (${changes} changes, at least ${minChanges} in ${hms(cut)})`);
    const failedSets = sets.length - goodSets;
    verdict(failedSets <= MAX_FAILED_SETS * sets.length, `${updater.name}: at most ${MAX_FAILED_SETS * 100} % of the ` +
        `control sets fail (${failedSets} of ${sets.length})`);
    // The files of a VM come every 5 minutes: while the soak runs, the counts can differ.
    const countLine = (ok, text) => (final ? verdict(ok, text) : !ok && print(`REVIEW: ${text}`));
    countLine(goodSets >= (1 - SETS_SHARE) * changes, `${updater.name}: the control has at least ` +
        `${Math.round((1 - SETS_SHARE) * 100)} % of the picture changes of the updater in good sets (${goodSets} of ${changes})`);
    countLine(goodSets <= (1 + SETS_SHARE) * changes, `${updater.name}: the good control sets are at most ` +
        `${Math.round((1 + SETS_SHARE) * 100)} % of the picture changes of the updater (${goodSets} of ${changes})`);
    verdict(u.restarts === 0 && c.restarts === 0 && u.alive === u.samples && c.alive === c.samples,
        `${updater.name}: ${updater.daemon} runs with one PID in this role and in the control for the whole soak`);
    // A control whose PSS falls (for example one early sample during a set) must not
    // add to the rise of the updater: the control can only excuse a rise.
    const added = u.rise - Math.max(0, c.rise);
    print(`  added rise ${fixed(added, 0)} KB (${fixed(added / UNIT_KB, 2)} units); the limit is ` +
        `${RISE_LIMIT_UNITS} unit (${RISE_LIMIT_UNITS * UNIT_KB} KB)`);
    verdict(Number.isFinite(added) && added <= RISE_LIMIT_UNITS * UNIT_KB,
        `${updater.name}: ${updater.daemon} PSS: the rise of the largest value of ${PEAK_SAMPLES} consecutive samples ` +
        `from the first to the second half, minus the rise of the control, is at most ${RISE_LIMIT_UNITS} unit ` +
        `(added rise ${fixed(added, 0)} KB)`);
    // The rule uses the largest values, not the medians, because a median can hide a peak
    // rise; but each largest value must last 2 consecutive samples (sustainedPeak), because
    // one sample during a picture transfer is not growth. An INFO line keeps the single
    // largest values visible. The medians show a rise that a peak can hide.
    const halves = (r, a, b) => `${r.name} ${fixed(a, 0)} -> ${fixed(b, 0)} (${b - a >= 0 ? '+' : ''}${fixed(b - a, 0)})`;
    const raw = r => halves(r, r.rawFirst?.pss_kb ?? NaN, r.rawSecond?.pss_kb ?? NaN);
    print(`INFO: ${updater.name}: the largest single PSS KB of the halves after the warm-up: ${raw(u)}; ${raw(c)}`);
    const medians = r => halves(r, r.firstMedian, r.secondMedian);
    print(`INFO: ${updater.name}: median PSS KB of the halves after the warm-up: ${medians(u)}; ${medians(c)}`);
    const addedSlope = u.lateSlope - c.lateSlope;
    print(`  added PSS trend in the second half: ${fixed(addedSlope)} KB/h (review above ${fixed(SLOPE_REVIEW_KB_H)} KB/h)`);
    if (addedSlope > SLOPE_REVIEW_KB_H)
        print(`REVIEW: ${updater.name}: the added PSS trend in the second half is ${fixed(addedSlope)} KB/h, ` +
            `more than 1 unit per day`);
    print(`  CPU: ${updater.name} ${fixed(u.cpuShare, 3)} %, ${control.name} ${fixed(c.cpuShare, 3)} %, ` +
        `added ${fixed(u.cpuShare - c.cpuShare, 3)} % of one core`);
    cpuDataVerdict(updater, u);
    cpuDataVerdict(control, c);
    verdict(u.cpuShare < 1, `${updater.name}: ${updater.daemon} uses less than 1 % of one core on average ` +
        `(${fixed(u.cpuShare, 3)} %)`);
    if (!final) pendingLine(`${updater.name}: check 5 uses ${hms(cut)} so far`);
}

// An updater-only role: the picture changes (the rule of check 5), and the numbers of its
// wallpaper program, with no control. Check 4 judges the runs.
function aloneRole(role, final) {
    const lastElapsed = role.samples[role.samples.length - 1].elapsed_s;
    print(`${role.name}: the wallpaper program, with no control (updater-only role)`);
    const toEpoch = role.samples[0].epoch - role.samples[0].elapsed_s + lastElapsed;
    const changes = pictureChanges(role, toEpoch);
    const minChanges = Math.floor(MIN_CHANGES_PER_H * hours(lastElapsed));
    verdict(changes >= minChanges, `${role.name}: the updater changes its picture at least ${MIN_CHANGES_PER_H} times ` +
        `per hour (${changes} changes, at least ${minChanges} in ${hms(lastElapsed)})`);
    const r = daemonSummary(role, lastElapsed, Math.min(3600, lastElapsed / 10));
    if (!r) {
        // The wallpaper program can start late: PENDING in the first 10 minutes of the soak.
        const text = `${role.name}: no usable wallpaper-program samples (fewer than 2 samples with ${role.daemon} and its PSS)`;
        if (!final && lastElapsed < ALONE_PENDING_S) pendingLine(text);
        else verdict(false, text);
        return;
    }
    cpuDataVerdict(role, r);
    // As in check 5 of a pair: the wallpaper program is in every sample, with one PID.
    verdict(r.restarts === 0 && r.alive === r.samples,
        `${role.name}: ${role.daemon} runs with one PID in this role for the whole soak ` +
        `(PID changes ${r.restarts}; samples without it ${r.samples - r.alive})`);
    print(`INFO: ${role.name}: ${role.daemon} PSS rise ${fixed(r.rise, 0)} KB (${fixed(r.rise / UNIT_KB, 2)} units; ` +
        `of the single largest values ${fixed(r.rawRise, 0)} KB), ` +
        `trend ${fixed(r.pss)} KB/h, CPU ${fixed(r.cpuShare, 3)} % of one core, PID changes ${r.restarts}`);
    if (!(r.cpuShare < 1))
        print(`REVIEW: ${role.name}: ${role.daemon} uses 1 % of one core or more (${fixed(r.cpuShare, 3)} %)`);
    if (r.rise > RISE_LIMIT_UNITS * UNIT_KB)
        print(`REVIEW: ${role.name}: ${role.daemon} PSS rises by more than ${RISE_LIMIT_UNITS} unit with no control`);
}

// A control without an updater: information only.
function infoRole(role) {
    const lastElapsed = role.samples[role.samples.length - 1].elapsed_s;
    print(`${role.name}: information only (no updater role uses ${role.backend})`);
    const r = daemonSummary(role, lastElapsed, Math.min(3600, lastElapsed / 10));
    if (!r) {
        print(`  fewer than 2 samples with ${role.daemon}`);
        return;
    }
    const failedSets = role.sets.filter(s => s.status !== 0).length;
    print(`  sets: ${role.sets.length} every ${role.period} s (${failedSets} failed); PSS per set: ` +
        `${fixed(r.pss * hours(role.period))} KB from the trend`);
    print(`INFO: ${role.name}: ${role.daemon} PSS rise ${fixed(r.rise, 0)} KB (${fixed(r.rise / UNIT_KB, 2)} units; ` +
        `of the single largest values ${fixed(r.rawRise, 0)} KB), ` +
        `trend ${fixed(r.pss)} KB/h, CPU ${fixed(r.cpuShare, 3)} % of one core`);
}

function hostLoad(dir) {
    const rows = readTable(file(dir, 'host-load.tsv'), {optional: true});
    if (!rows.length) return;
    const loads = rows.map(r => r.load1).filter(Number.isFinite);
    const mem = rows.map(r => r.mem_available_kb).filter(Number.isFinite);
    print(`host load (1 minute, every 60 s, ${rows.length} values): median ${fixed(median(loads), 2)}, ` +
        `max ${fixed(Math.max(...loads), 2)}; MemAvailable min ${fixed(Math.min(...mem) / 1048576, 1)} GB`);
}

function soak(dir, forceFinal) {
    const final = forceFinal || exists(file(dir, 'done'));
    const roles = readInfo(dir).map(info => loadRole(dir, info));
    print(`soak: ${dir}; ${final ? 'final' : 'running (the verdicts use the data so far)'}; ` +
        `roles: ${roles.map(r => r.name).join(', ')}`);
    hostLoad(dir);
    print('');
    print('data:');
    const aborted = file(dir, 'aborted');
    if (exists(aborted)) print(`  aborted: ${readText(aborted).trim()}`);
    verdict(!exists(aborted), 'data: soak.sh did not stop early (no aborted file)');
    const isInfo = r => r.role === 'control' && !roles.some(u => u.name === r.name.replace(/-control$/, '-updater'));
    const ready = new Map(roles.map(r => [r.name, dataChecks(r, final, isInfo(r))]));
    print('');
    for (const role of roles.filter(r => r.role !== 'control' && ready.get(r.name))) {
        runChecks(role, final);
        print('');
    }
    for (const role of roles.filter(r => r.role === 'updater-only' && ready.get(r.name))) {
        aloneRole(role, final);
        print('');
    }
    for (const updater of roles.filter(r => r.role === 'updater')) {
        const prefix = updater.name.replace(/-updater$/, '');
        const control = roles.find(r => r.name === `${prefix}-control`);
        if (!control) {
            verdict(false, `${updater.name}: a control role ${prefix}-control`);
            continue;
        }
        if (ready.get(updater.name) && ready.get(control.name)) pairChecks(updater, control, final);
        else if (final) verdict(false, `${updater.name}: check 5 has the samples of both roles`);
        else pendingLine(`${updater.name}: check 5 waits for the samples of both roles`);
        print('');
    }
    for (const role of roles.filter(isInfo)) {
        if (ready.get(role.name)) infoRole(role);
        print('');
    }
    if (!final) print('PENDING: the soak is not over; run this again after the end for the final verdicts');
}

const args = ARGV.slice();
try {
    if (args[0] === '--soak') {
        args.shift();
        let final = false;
        if (args[0] === '--final') {
            final = true;
            args.shift();
        }
        if (args.length !== 1) usage();
        soak(args[0], final);
    } else {
        let peakLimit = null;
        if (args[0] === '--peak-limit') {
            peakLimit = Number(args[1]);
            if (!(peakLimit > 0)) usage();
            args.splice(0, 2);
        }
        if (args.length !== 1) usage();
        runMany(args[0], peakLimit);
    }
} catch (e) {
    printerr(`summarize.js: ${e.message}`);
    System.exit(2);
}
System.exit(failed ? 1 : 0);
