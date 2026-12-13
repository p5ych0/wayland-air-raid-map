// SPDX-License-Identifier: MIT
// The soak tools of tests/leak: the watcher soak.sh and the sampler soak-sampler.sh.
// Adapted from gnome-air-raid-map 0.1.1 tests/unit/test-soak.js. No container and no VM
// starts: soak.sh runs with a fake run.sh (SOAK_RUN), a fake podman and a fake ssh, and
// the sampler runs with fake system commands and a fake proc folder.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {test, run, assertEqual, assertTrue} from '../lib/assert.js';
import {removeTree} from '../lib/files.js';

const path = name => GLib.filename_from_uri(GLib.Uri.resolve_relative(import.meta.url, name, GLib.UriFlags.NONE))[0];
const SOAK = path('../leak/soak.sh');
const SAMPLER = path('../leak/soak-sampler.sh');
const LIMIT_S = 40;
const TICKS = Number(new TextDecoder().decode(GLib.spawn_command_line_sync('getconf CLK_TCK')[1]).trim());

function write(file, text, mode = 0o644) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(file), 0o700);
    GLib.file_set_contents(file, text);
    Gio.File.new_for_path(file).set_attribute_uint32('unix::mode', mode, Gio.FileQueryInfoFlags.NONE, null);
}
const read = file => (GLib.file_test(file, GLib.FileTest.EXISTS)
    ? new TextDecoder().decode(GLib.file_get_contents(file)[1]) : null);
const lines = text => (text ?? '').split('\n').filter(line => line);

// The names in a folder, sorted; none if it does not exist.
function listDir(folder) {
    if (!GLib.file_test(folder, GLib.FileTest.IS_DIR)) return [];
    const names = [];
    const children = Gio.File.new_for_path(folder).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    for (let info = children.next_file(null); info !== null; info = children.next_file(null)) names.push(info.get_name());
    children.close(null);
    return names.sort();
}

// The fake run.sh of one role. The behavior comes from $FAKE/behavior-<role>:
//   ok       the sampler writes a sample every second for 3 s, then "sampler end"
//   stall    one sample that is 100 s old, and no end
//   die      samples, and the machine stops after 2 s without "sampler end"
//   fail     run.sh exits 1 after it made the machine
//   slow     like ok, but the run takes 30 s (for SIGTERM during the start)
// A container is a folder: its name is the folder; it runs until the file "halted" is
// there. A VM is a sleep process (the QEMU pid file) and a folder $FAKE/vm-<port> (its /out).
const RUN = `#!/bin/bash
# run.sh can outlive soak.sh (SIGTERM during a slow start): soakWith stops it.
echo $$ >> "$FAKE/writers"
role=$(basename "$WAYLAND_TEST_OUT")
behavior=$(cat "$FAKE/behavior-$role")
mkdir -p "$WAYLAND_TEST_OUT"
if [ "$1" = hyprland ]; then
    port=$((RANDOM + 10000))
    out=$FAKE/vm-$port
    mkdir -p "$out"
    sleep 60 & echo $! > "$out.pid"
    : > "$FAKE/disk-$port"
    echo "vm $port $out.pid $FAKE/disk-$port" > "$WAYLAND_TEST_MACHINE_FILE"
else
    out=$WAYLAND_TEST_OUT
    container=$FAKE/container-$role
    mkdir -p "$container"
    echo "container $container" > "$WAYLAND_TEST_MACHINE_FILE"
fi
echo "$WAYLAND_TEST_SOAK_ROLE $WAYLAND_TEST_SOAK_SECONDS $WAYLAND_TEST_SOAK_PERIOD" > "$out/args"
echo "\${WAYLAND_TEST_SOAK_LABEL_MODE-unset}" > "$out/label"
printf '# epoch\\telapsed_s\\n' > "$out/samples.tsv"
# An updater: three runs, with two picture changes.
if [ "$WAYLAND_TEST_SOAK_ROLE" = updater ]; then
    for p in a:1 a:1 a:2; do
        printf '1\\twayland-air-raid-map.service\\tid\\tsuccess\\t0\\t0.3\\t1\\t0\\t1\\t%s\\n' "$p" >> "$out/runs.tsv"
    done
fi
case $behavior in
    fail) exit 1 ;;
    slow) sleep 30 ;;
    stall) printf '%s\\t0\\n' $(($(date +%s) - 100)) >> "$out/samples.tsv"; exit 0 ;;
esac
(
    for i in 1 2 3; do printf '%s\\t%s\\n' "$(date +%s)" "$i" >> "$out/samples.tsv"; sleep 1; done
    if [ "$behavior" = die ]; then
        if [ -n "\${container:-}" ]; then touch "$container/halted"; else kill "$(cat "$out.pid")"; fi
    else
        echo "sampler end" >> "$out/sampler.log"
    fi
) > /dev/null 2>&1 &
# The sampler outlives run.sh, as in a real machine: soakWith stops it before it deletes
# the folder.
echo $! >> "$FAKE/writers"
`;

const PODMAN = `#!/bin/bash
case $1 in
    inspect) if [ -e "\${!#}/halted" ]; then echo false; else echo true; fi ;;
    rm) for name in "$@"; do [ -d "$name" ] && { echo "$name" >> "$FAKE/removed"; touch "$name/halted"; }; done; true ;;
    *) echo "fake podman: $*" >&2; exit 1 ;;
esac
`;

// ssh -i KEY -p PORT <options> tester@127.0.0.1 <command>
const SSH = `#!/bin/bash
while [ $# -gt 1 ]; do
    case $1 in -p) port=$2; shift 2 ;; -i | -o) shift 2 ;; *) shift ;; esac
done
case $1 in
    *'tar -C /out -cf - .'*) tar -C "$FAKE/vm-$port" -cf - . 2> /dev/null; true ;;
    *'/out/target'*) sed -n 's/^echo \\([0-9]*\\) .*/\\1/p' <<< "$1" > "$FAKE/vm-$port/target" ;;
    *poweroff*) echo "$port" >> "$FAKE/poweroff"; kill "$(cat "$FAKE/vm-$port.pid")" ;;
    *) exit 1 ;;
esac
`;

// Runs soak.sh <seconds> <roles> with the behaviors. signalAfter: send SIGTERM to soak.sh
// after that many seconds. Returns the exit status, soak.log, the files of the soak folder
// and the fake records.
// noNames: soak.sh gets no role names (the default roles).
function soakWith(behaviors, {env = {}, signalAfter = null, noNames = false} = {}) {
    const dir = GLib.dir_make_tmp('air-raid-soak-XXXXXX');
    try {
        const fake = `${dir}/fake`;
        write(`${dir}/bin/run.sh`, RUN, 0o755);
        write(`${dir}/bin/podman`, PODMAN, 0o755);
        write(`${dir}/bin/ssh`, SSH, 0o755);
        for (const [role, behavior] of Object.entries(behaviors)) write(`${fake}/behavior-${role}`, behavior);
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE,
        });
        const settings = {
            PATH: `${dir}/bin:${GLib.getenv('PATH')}`, FAKE: fake, TMPDIR: dir,
            SOAK_RUN: `${dir}/bin/run.sh`, SOAK_OUT_DIR: `${dir}/out`, SOAK_POLL: '1', SOAK_COPY: '1',
            SOAK_CHECKPOINT: '2', SOAK_HOST_LOAD: '1', ...env,
        };
        for (const [name, value] of Object.entries(settings)) launcher.setenv(name, value, true);
        launcher.unsetenv('SOAK_SELF_COPY');
        const roles = Object.keys(behaviors);
        const names = noNames ? '' : roles.join(' ');
        const script = signalAfter === null
            ? `exec bash "${SOAK}" 5 ${names}`
            : `bash "${SOAK}" 5 ${names} & soak=$!; sleep ${signalAfter}; kill -TERM $soak; wait $soak`;
        const process = launcher.spawnv(['timeout', `${LIMIT_S}`, 'bash', '-c', script]);
        const [, output] = process.communicate_utf8(null, null);
        const soakDir = `${dir}/out/soak-latest`;
        const result = {
            status: process.get_exit_status(), output,
            log: lines(read(`${soakDir}/soak.log`)),
            removed: lines(read(`${fake}/removed`)).map(name => GLib.path_get_basename(name)),
            poweroff: lines(read(`${fake}/poweroff`)),
            done: read(`${soakDir}/done`), aborted: read(`${soakDir}/aborted`),
            watcherStatus: read(`${soakDir}/watcher-status`),
            copy: read(`${soakDir}/soak.sh`),
            info: read(`${soakDir}/info.txt`),
            hostLoad: lines(read(`${soakDir}/host-load.tsv`)),
            // Read now: the folder goes in the finally block.
            files: Object.fromEntries(['hyprland-updater/samples.tsv', 'hyprland-updater/sampler.log', 'sway-control/args',
                'niri-updater/args', 'hyprpaper-control/args', 'hyprpaper-updater/label', 'sway-updater/label',
                'sway-control/target', 'hyprland-control/target', 'hyprpaper-control/target']
                .map(name => [name, read(`${soakDir}/${name}`)])),
            disks: [], qemu: [],
        };
        for (const role of roles) {
            const machine = (read(`${soakDir}/${role}.machine`) ?? '').trim().split(' ');
            if (machine[0] === 'vm') {
                result.disks.push(GLib.file_test(machine[3], GLib.FileTest.EXISTS));
                result.qemu.push(machine[2]);
            }
        }
        result.lock = GLib.file_test(`${dir}/out/soak.lock`, GLib.FileTest.EXISTS);
        return result;
    } finally {
        stopFakes(dir);
        removeTree(dir);
    }
}

// Stops the fake processes of one soakWith folder: the fake QEMU (fake/vm-*.pid), and the
// fake run.sh and its samplers (fake/writers), which can still write to the folder when
// soak.sh stopped early. A recorded PID can belong to a new process by now, so only a
// process with FAKE=<this fake folder> in its environment gets the signal. Waits until
// they are gone (deadline 5 s), so that removeTree does not race a write that creates a
// file again. Returns true if they are gone.
const STOP_FAKES = `fake=$1
mine() { [ -r "/proc/$1/environ" ] && tr '\\0' '\\n' < "/proc/$1/environ" 2> /dev/null | grep -qxF "FAKE=$fake"; }
pids=()
for pid in $(cat "$fake"/vm-*.pid "$fake/writers" 2> /dev/null); do
    [[ $pid =~ ^[0-9]+$ ]] && mine "$pid" && kill "$pid" 2> /dev/null && pids+=("$pid")
done
for ((i = 0; i < 100; i++)); do
    left=0
    for pid in "\${pids[@]}"; do mine "$pid" && left=1; done
    [ "$left" -eq 1 ] || exit 0
    sleep 0.05
done
exit 1`;
function stopFakes(dir) {
    const [, , , status] = GLib.spawn_sync(null, ['bash', '-c', STOP_FAKES, 'stop-fakes', `${dir}/fake`], null,
        GLib.SpawnFlags.SEARCH_PATH, null);
    return status === 0;
}

const failLines = log => log.filter(line => / FAIL: /.test(line));

// A process for the stopFakes test: sleep 30 (or argv), with FAKE=<fake> in its
// environment if marked. Returns its PID and the process.
function sleeper(fake, marked, argv = ['sleep', '30']) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    if (marked) launcher.setenv('FAKE', fake, true);
    else launcher.unsetenv('FAKE');
    const process = launcher.spawnv(argv);
    return {pid: Number(process.get_identifier()), process};
}
const alive = pid => GLib.file_test(`/proc/${pid}`, GLib.FileTest.EXISTS) &&
    !/^State:\s+Z/m.test(read(`/proc/${pid}/status`) ?? '');

test('stopFakes stops only the processes of this test: a reused PID is not signaled', () => {
    const dir = GLib.dir_make_tmp('air-raid-stop-XXXXXX');
    const fake = `${dir}/fake`;
    // A recorded PID that another process now has (no FAKE=<this folder> in its
    // environment), and two fakes of this test.
    const other = sleeper(fake, false), writer = sleeper(fake, true), qemu = sleeper(fake, true);
    // A fake that still writes for 0.3 s after SIGTERM: stopFakes must wait for it.
    const slow = sleeper(fake, true, ['bash', '-c', 'trap "sleep 0.3; exit 0" TERM; while :; do sleep 0.05; done']);
    try {
        // The slow fake sets its trap first.
        GLib.usleep(200000);
        write(`${fake}/writers`, `${other.pid}\n${writer.pid}\n${slow.pid}\n`);
        write(`${fake}/vm-1234.pid`, `${qemu.pid}\n`);
        assertEqual(stopFakes(dir), true, 'stopFakes returns true when the fakes are gone');
        assertTrue(!alive(slow.pid), 'the slow fake is gone when stopFakes returns');
        for (const p of [writer, qemu, slow]) p.process.wait(null);
        assertTrue(!alive(writer.pid) && !alive(qemu.pid), 'the fakes are stopped');
        assertTrue(alive(other.pid), 'the process with the reused PID still runs');
    } finally {
        for (const p of [other, writer, qemu, slow]) p.process.force_exit();
        removeTree(dir);
    }
});

test('soak.sh starts each role, copies the files of a VM, and stops every machine at the end', () => {
    const r = soakWith({'sway-updater': 'ok', 'sway-control': 'ok', 'hyprland-updater': 'ok'});
    assertEqual(failLines(r.log).length, 0, `FAIL lines:\n${r.output}`);
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    assertTrue(r.done !== null, 'the file done');
    assertEqual(r.aborted, null, 'the file aborted');
    assertEqual(r.watcherStatus, 'ok\n', 'the file watcher-status');
    assertEqual(r.removed.sort().join(' '), 'container-sway-control container-sway-updater', 'removed containers');
    assertEqual(r.poweroff.length, 1, 'VM poweroffs');
    assertEqual(r.disks.join(' '), 'false', 'the VM disk is deleted');
    // The files of the VM came over ssh.
    assertEqual(lines(r.files['hyprland-updater/samples.tsv']).length, 4, 'samples of the VM role');
    assertTrue((r.files['hyprland-updater/sampler.log'] ?? '').includes('sampler end'), 'sampler.log of the VM role');
    assertEqual((r.files['sway-control/args'] ?? '').trim(), 'control 5 60', 'the role variables of run.sh');
    assertTrue(r.log.some(line => / done; evaluate with: /.test(line)), r.output);
    assertTrue(r.copy !== null && r.copy === read(SOAK), 'soak.sh runs a copy of itself in the soak folder');
    assertTrue(/^role sway-updater sway awww updater 5 60$/m.test(r.info), `info.txt:\n${r.info}`);
    assertTrue(r.hostLoad.length >= 2 && /^\d+\t[\d.]+\t/.test(r.hostLoad[1]), `host-load.tsv: ${r.hostLoad}`);
    assertTrue(!r.lock, 'the lock file is gone');
});

test('soak.sh gives each control the picture changes of its updater', () => {
    const r = soakWith({'sway-updater': 'ok', 'sway-control': 'ok', 'hyprland-updater': 'ok', 'hyprland-control': 'ok'});
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    assertEqual((r.files['sway-control/target'] ?? '').trim(), '2', 'the target of the container control');
    assertEqual((r.files['hyprland-control/target'] ?? '').trim(), '2', 'the target of the VM control');
});

test('the hyprpaper control runs at most the soak time, every 30 s', () => {
    const r = soakWith({'hyprpaper-control': 'ok'}, {env: {SOAK_HYPRPAPER_SECONDS: '7200'}});
    assertTrue(/^role hyprpaper-control hyprland hyprpaper control 5 30$/m.test(r.info), `info.txt:\n${r.info}`);
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
});

test('hyprpaper-updater and hyprpaper-control are a pair of the soak time, with the target of the updater', () => {
    // The control alone would run 3 s; in the pair it runs the soak time.
    const r = soakWith({'hyprpaper-updater': 'ok', 'hyprpaper-control': 'ok'}, {env: {SOAK_HYPRPAPER_SECONDS: '3'}});
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    assertTrue(/^role hyprpaper-updater hyprland hyprpaper updater 5 60$/m.test(r.info), `info.txt:\n${r.info}`);
    assertTrue(/^role hyprpaper-control hyprland hyprpaper control 5 60$/m.test(r.info), `info.txt:\n${r.info}`);
    assertEqual((r.files['hyprpaper-control/args'] ?? '').trim(), 'control 5 60', 'the role variables of run.sh');
    assertEqual((r.files['hyprpaper-control/target'] ?? '').trim(), '2', 'the target of the hyprpaper control');
});

test('SOAK_LABEL_MODE goes to the machines as WAYLAND_TEST_SOAK_LABEL_MODE, and info.txt records it', () => {
    const r = soakWith({'hyprpaper-updater': 'ok', 'hyprpaper-control': 'ok'}, {env: {SOAK_LABEL_MODE: 'updated'}});
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    assertEqual((r.files['hyprpaper-updater/label'] ?? '').trim(), 'updated', 'the label mode of the updater machine');
    assertTrue(/^SOAK_LABEL_MODE=updated$/m.test(r.info), `info.txt:\n${r.info}`);
    const plain = soakWith({'sway-updater': 'ok'});
    assertEqual((plain.files['sway-updater/label'] ?? '').trim(), '', 'no label mode: the default of the backend');
    assertTrue(/^SOAK_LABEL_MODE=$/m.test(plain.info), `info.txt:\n${plain.info}`);
});

test('soak.sh refuses an unknown SOAK_LABEL_MODE', () => {
    const r = soakWith({'sway-updater': 'ok'}, {env: {SOAK_LABEL_MODE: 'sometimes'}});
    assertEqual(r.status, 2, `exit status; output:\n${r.output}`);
    assertTrue(r.output.includes('SOAK_LABEL_MODE must be empty, updated or unchanged'), r.output);
});

test('the hyprpaper control alone is information only: SOAK_HYPRPAPER_SECONDS, every 30 s, with no target', () => {
    const r = soakWith({'hyprpaper-control': 'ok'}, {env: {SOAK_HYPRPAPER_SECONDS: '3'}});
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    assertTrue(/^role hyprpaper-control hyprland hyprpaper control 3 30$/m.test(r.info), `info.txt:\n${r.info}`);
    assertEqual(r.files['hyprpaper-control/target'], null, 'no target');
});

test('the default roles are the soak of v0.1.0: not hyprpaper-updater and not niri-updater', () => {
    const r = soakWith({'sway-updater': 'ok', 'sway-control': 'ok', 'hyprland-updater': 'ok', 'hyprland-control': 'ok',
        'hyprpaper-control': 'ok'}, {noNames: true});
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    const names = lines(r.info).filter(line => line.startsWith('role ')).map(line => line.split(' ')[1]);
    assertEqual(names.join(' '), 'sway-updater sway-control hyprland-updater hyprland-control hyprpaper-control', 'the roles');
    assertTrue(/^role hyprpaper-control hyprland hyprpaper control 5 30$/m.test(r.info), `info.txt:\n${r.info}`);
});

test('the niri role is an updater-only role of 1 hour at most, with the updater sampler', () => {
    const r = soakWith({'niri-updater': 'ok'}, {env: {SOAK_SHORT_SECONDS: '3600'}});
    assertTrue(/^role niri-updater niri awww updater-only 5 60$/m.test(r.info), `info.txt:\n${r.info}`);
    assertEqual((r.files['niri-updater/args'] ?? '').trim(), 'updater 5 60', 'the role of the machine');
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
});

test('soak.sh deletes its copy when another soak runs', () => {
    const dir = GLib.dir_make_tmp('air-raid-soak-lock-XXXXXX');
    try {
        write(`${dir}/out/soak.lock`, `${new Gio.Credentials().get_unix_pid()}\n`);
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE,
        });
        launcher.setenv('TMPDIR', dir, true);
        launcher.setenv('SOAK_OUT_DIR', `${dir}/out`, true);
        launcher.unsetenv('SOAK_SELF_COPY');
        const process = launcher.spawnv(['timeout', '20', 'bash', SOAK, '5', 'sway-updater']);
        const [, output] = process.communicate_utf8(null, null);
        assertEqual(process.get_exit_status(), 1, `exit status; output:\n${output}`);
        assertTrue(output.includes('another soak runs'), output);
        const left = listDir(dir).filter(name => name.startsWith('wayland-air-raid-map-soak.'));
        assertEqual(left.length, 0, `copies left in TMPDIR: ${left}`);
    } finally {
        removeTree(dir);
    }
});

test('the watcher reports a sampler that stopped', () => {
    const r = soakWith({'sway-updater': 'stall', 'sway-control': 'ok'}, {env: {SOAK_MAX_SAMPLE_AGE: '3'}, signalAfter: 8});
    const stopped = r.log.filter(line => / FAIL: sway-updater: the sampler stopped \(the last sample is \d+ s old, more than 3 s\)/.test(line));
    assertEqual(stopped.length, 1, `FAIL lines for the sampler:\n${r.output}`);
    assertTrue(!r.log.some(line => / FAIL: sway-control: the sampler/.test(line)), r.output);
});

test('the watcher reports a machine that stops before the end of its sampler', () => {
    const r = soakWith({'sway-updater': 'die', 'hyprland-control': 'die', 'sway-control': 'ok'});
    for (const role of ['sway-updater', 'hyprland-control'])
        assertTrue(r.log.some(line => line.includes(`FAIL: ${role}: the machine stopped before the end of its sampler`)), r.output);
    assertTrue(r.done !== null, 'the soak ends');
    // The collector reads the result of the watcher from this file (soak-report.sh).
    assertEqual(r.watcherStatus, 'fail\n', 'the file watcher-status');
    assertEqual(r.status, 1, 'exit status');
});

test('a role that does not start stops the machines that run, and the soak', () => {
    const r = soakWith({'sway-updater': 'ok', 'hyprland-updater': 'ok', 'sway-control': 'fail'});
    assertTrue(r.log.some(line => line.includes('FAIL: sway-control: the machine did not start the soak')), r.output);
    assertTrue(r.aborted !== null, 'the file aborted');
    assertEqual(r.removed.sort().join(' '), 'container-sway-control container-sway-updater', 'removed containers');
    assertEqual(r.poweroff.length, 1, 'VM poweroffs');
    assertEqual(r.status, 1, 'exit status');
});

test('SIGTERM stops every machine and writes the file aborted', () => {
    const r = soakWith({'sway-updater': 'ok', 'hyprland-control': 'slow'}, {signalAfter: 3});
    assertTrue(r.log.some(line => line.includes('FAIL: soak.sh got SIGTERM')), r.output);
    assertTrue(r.aborted !== null, 'the file aborted');
    assertEqual(r.removed.join(' '), 'container-sway-updater', 'removed containers');
    assertEqual(r.status, 143, 'exit status');
});

// The sampler, with fake system commands. The fake systemctl gives a new run of the updater
// every 2 s (the InvocationID is the time / 2) that has ended; the picture file is in the
// fake runtime folder. pgrep gives the fake daemon PID; its smaps_rollup and stat are in the
// fake proc folder.
// The clock is fake too: date reads the milliseconds in $FAKE_CLOCK, and sleep adds its
// time to them and returns at once. With the real clock, a pass of the loop that took
// longer than SOAK_TICK put the sample schedule behind the clock for good, and the control
// then skipped its sets (a set waits while a sample is due): the number of sets depended on
// the load of the host.
const SAMPLER_FAKES = {
    date: 'ms=$(cat "$FAKE_CLOCK"); PATH=${PATH#*:} exec date -d "@$((ms / 1000)).$(printf %03d $((ms % 1000)))" "$@"',
    sleep: `ms=$(awk -v s="$1" 'BEGIN { printf "%d", s * 1000 }')
        echo $(($(cat "$FAKE_CLOCK") + ms)) > "$FAKE_CLOCK.tmp" && mv -f "$FAKE_CLOCK.tmp" "$FAKE_CLOCK"`,
    id: 'echo 2000',
    getent: 'echo "tester:x:2000:2000::$HOME_DIR:/bin/bash"',
    runuser: 'shift 5; while [[ $1 == *=* ]]; do shift; done; exec "$@"',
    pgrep: 'echo 777',
    journalctl: 'echo "2026-12-12T00:00:00.000000+00:00 host gjs[1]: a line"',
    systemctl: `shift 2
        props=() value=0
        while [ $# -gt 0 ]; do
            case $1 in --timestamp=*) ;; --value) value=1 ;; -p) props+=("$2"); shift ;; -p*) props+=("\${1#-p}") ;; *) unit=$1 ;; esac
            shift
        done
        id=run-$(($(date +%s) / 2))
        [ "$unit" = wayland-air-raid-map.service ] || id=
        for prop in "\${props[@]}"; do
            case $prop in
                InvocationID) v=$id ;; ActiveState) v=inactive ;; Result) v=success ;; ExecMainStatus) v=0 ;;
                ExecMainStartTimestamp) v=@$(date +%s) ;; ExecMainStartTimestampMonotonic) v=1000000 ;;
                ExecMainExitTimestampMonotonic) v=1400000 ;; MemoryPeak) v=41943040 ;; MemorySwapPeak) v=0 ;;
                CPUUsageNSec) v=150000000 ;; *) v= ;;
            esac
            if [ $value = 1 ]; then echo "$v"; else echo "$prop=$v"; fi
        done`,
    awww: 'printf "%s\\n" "$*" >> "$FAKE_LOG"; cksum < "\${!#}" | cut -d" " -f1 >> "$FAKE_LOG"',
    hyprctl: 'printf "%s\\n" "$*" >> "$FAKE_LOG"; ls "$CONTROL_DIR" >> "$FAKE_LOG"',
};

function samplerWith(role, backend, {target = null, fakes = {}, env = {}, seconds = 4} = {}) {
    const dir = GLib.dir_make_tmp('air-raid-sampler-XXXXXX');
    try {
        for (const [name, body] of Object.entries({...SAMPLER_FAKES, ...fakes})) write(`${dir}/bin/${name}`, `#!/bin/bash\n${body}\n`, 0o755);
        write(`${dir}/proc/777/smaps_rollup`, 'Rss: 90000 kB\nPss: 60000 kB\nPss_Anon: 40000 kB\nPss_File: 5000 kB\nPss_Shmem: 15000 kB\n');
        write(`${dir}/proc/777/stat`, '777 (awww-daemon) S 1 1 1 0 -1 0 0 0 0 0 250 50 0 0 20 0 3 0 100 0 0\n');
        write(`${dir}/proc/loadavg`, '0.50 0.40 0.30 1/200 999\n');
        write(`${dir}/proc/meminfo`, 'MemTotal: 4000000 kB\nMemAvailable: 3000000 kB\n');
        write(`${dir}/runtime/wayland-air-raid-map/picture-1920x1080@1.png`, 'png');
        write(`${dir}/a.png`, 'picture a');
        write(`${dir}/b.png`, 'picture b');
        GLib.mkdir_with_parents(`${dir}/out`, 0o700);
        GLib.file_set_contents(`${dir}/clock`, `${Math.floor(GLib.get_real_time() / 1000)}\n`);
        if (target !== null) GLib.file_set_contents(`${dir}/out/target`, `${target}\n`);
        GLib.file_set_contents(`${dir}/out/session.env`, `WAYLAND_DISPLAY=wayland-1\0XDG_RUNTIME_DIR=${dir}/runtime\0`);
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE,
        });
        const settings = {
            PATH: `${dir}/bin:${GLib.getenv('PATH')}`, HOME_DIR: dir, FAKE_LOG: `${dir}/calls`, FAKE_CLOCK: `${dir}/clock`,
            CONTROL_DIR: `${dir}/runtime/soak-control`,
            SOAK_OUT: `${dir}/out`, SOAK_PROC: `${dir}/proc`, SOAK_RUNTIME: `${dir}/runtime`,
            SOAK_CURSOR_DIR: dir, SOAK_POWEROFF: '0', SOAK_TICK: '1', SOAK_SAMPLE: '1', SOAK_SETTLE: '0', ...env,
        };
        for (const [name, value] of Object.entries(settings)) launcher.setenv(name, value, true);
        const process = launcher.spawnv(['timeout', '30', 'bash', SAMPLER, `${seconds}`, role, backend, 'HEADLESS-1', '1',
            `${dir}/a.png`, `${dir}/b.png`]);
        const [, output] = process.communicate_utf8(null, null);
        const table = name => lines(read(`${dir}/out/${name}`)).filter(line => !line.startsWith('#')).map(line => line.split('\t'));
        return {
            status: process.get_exit_status(), output, samples: table('samples.tsv'), runs: table('runs.tsv'),
            sets: table('sets.tsv'), calls: lines(read(`${dir}/calls`)), log: lines(read(`${dir}/out/sampler.log`)),
            journal: lines(read(`${dir}/out/journal.txt`)), dir,
            inode: Gio.File.new_for_path(`${dir}/runtime/wayland-air-raid-map/picture-1920x1080@1.png`)
                .query_info('unix::inode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint64('unix::inode'),
            controlFiles: listDir(`${dir}/runtime/soak-control`),
        };
    } finally {
        removeTree(dir);
    }
}

test('the updater sampler records the wallpaper program and the runs with their pictures', () => {
    const r = samplerWith('updater', 'awww');
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    assertTrue(r.samples.length >= 4, `samples: ${r.samples.length}`);
    const s = r.samples[0];
    // PID, PSS, anonymous, shmem, RSS, CPU (300 ticks), load, MemAvailable.
    assertEqual(s.slice(2, 10).join(' '), `777 60000 40000 15000 90000 ${(300 / TICKS).toFixed(2)} 0.50 3000000`,
        'the first sample');
    assertTrue(r.runs.length >= 1, `runs: ${r.runs.length}; output:\n${r.output}`);
    const run1 = r.runs[0];
    assertEqual(run1.slice(1, 9).join(' '), 'wayland-air-raid-map.service ' + run1[2] + ' success 0 0.400 41943040 0 150000000', 'the run line');
    assertEqual(run1[9], `picture-1920x1080@1.png:${r.inode}`, 'the pictures of the run');
    assertTrue(r.journal.some(line => line.includes('gjs[1]: a line')), `journal: ${r.journal}`);
    assertTrue(r.log.some(line => / sampler end$/.test(line)), `sampler.log: ${r.log}`);
    assertEqual(r.sets.length, 0, 'sets');
});

test('the sampler records the errors of journalctl in sampler.log', () => {
    const r = samplerWith('updater', 'awww', {fakes: {journalctl: 'echo "Failed to open the journal: no access" >&2; exit 1'}});
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    assertTrue(r.log.some(line => /journalctl .*Failed to open the journal: no access/.test(line)), `sampler.log: ${r.log}`);
});

test('the sampler writes journal-user-end.txt before the line "sampler end"', () => {
    // The end call has no --unit: it writes a mark to sampler.log.
    const journalctl = `case "$*" in *--unit=*) echo "2026-12-12T00:00:00.000000+00:00 host gjs[1]: a line" ;;
        *) echo "$(date -Is) journal end" >> "$SOAK_OUT/sampler.log"; echo "the user journal" ;; esac`;
    const r = samplerWith('updater', 'awww', {fakes: {journalctl}});
    const end = r.log.findIndex(line => / sampler end$/.test(line));
    const journal = r.log.findIndex(line => / journal end$/.test(line));
    assertTrue(end > 0 && journal >= 0 && journal < end, `sampler.log: ${r.log}`);
});

test('the awww control sets the two pictures in turn through one stable file', () => {
    const r = samplerWith('control', 'awww');
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    // The fake clock: one pass of the loop at 0, 1, 2 and 3 s, each with a set.
    assertEqual(r.sets.length, 4, `sets: ${r.sets.length}; output:\n${r.output}`);
    assertTrue(r.sets.every(s => s[2] === '0' && s[4].endsWith('/soak-control/picture-1920x1080@1.png')), `sets: ${r.sets}`);
    const commands = r.calls.filter((_, i) => i % 2 === 0);
    const sums = r.calls.filter((_, i) => i % 2 === 1);
    assertTrue(commands.every(c => /^img -o HEADLESS-1 --resize crop --transition-type none \S+\/soak-control\/picture-1920x1080@1\.png$/.test(c)),
        `awww calls: ${commands}`);
    assertTrue(sums[0] !== sums[1] && sums[0] === sums[2], `the pictures alternate: ${sums}`);
    assertEqual(r.controlFiles.join(' '), 'picture-1920x1080@1.png', 'the files of the control folder');
    assertEqual(r.runs.length, 0, 'runs');
});

test('a control with a target sets a picture as many times as the target says', () => {
    // The period of 1 s would give 4 sets in 4 s.
    const r = samplerWith('control', 'awww', {target: 2});
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    assertEqual(r.sets.length, 2, `sets: ${r.sets}`);
});

test('a control takes no sample less than SOAK_SETTLE s after a set', () => {
    // The fake awww maps a picture buffer (a PSS of 99999 KB) for 0.5 s of the fake clock:
    // the fake sleep unmaps it when the clock passes that time.
    const awww = SAMPLER_FAKES.awww + `
        rollup="$SOAK_PROC/777/smaps_rollup"
        [ -e "$rollup.normal" ] || cp "$rollup" "$rollup.normal"
        printf 'Rss: 99999 kB\\nPss: 99999 kB\\nPss_Anon: 0 kB\\nPss_File: 0 kB\\nPss_Shmem: 99999 kB\\n' > "$rollup"
        echo $(($(cat "$FAKE_CLOCK") + 500)) > "$FAKE_CLOCK.unmap"`;
    const sleep = SAMPLER_FAKES.sleep + `
        if [ -e "$FAKE_CLOCK.unmap" ] && [ "$(cat "$FAKE_CLOCK")" -ge "$(cat "$FAKE_CLOCK.unmap")" ]; then
            cp "$SOAK_PROC/777/smaps_rollup.normal" "$SOAK_PROC/777/smaps_rollup"
            rm -f "$FAKE_CLOCK.unmap"
        fi`;
    const r = samplerWith('control', 'awww', {fakes: {awww, sleep}, env: {SOAK_SAMPLE: '3', SOAK_SETTLE: '1'}, seconds: 7});
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    assertTrue(r.sets.length >= 2, `sets: ${r.sets.length}`);
    assertTrue(r.samples.length >= 2 && r.samples.every(s => s[3] === '60000'), `PSS of the samples: ${r.samples.map(s => s[3])}`);
});

test('the hyprpaper control uses a new file for each change and deletes the old one', () => {
    const r = samplerWith('control', 'hyprpaper');
    assertEqual(r.status, 0, `exit status; output:\n${r.output}`);
    assertEqual(r.sets.length, 4, `sets: ${r.sets.length}`);
    const files = r.sets.map(s => s[4]);
    assertEqual(new Set(files).size, files.length, `a new name for each set: ${files}`);
    const commands = r.calls.filter(c => c.startsWith('hyprpaper '));
    assertTrue(commands.every(c => /^hyprpaper wallpaper HEADLESS-1, \S+\/picture-1920x1080@1-\d+\.png, cover$/.test(c)),
        `hyprctl calls: ${commands}`);
    assertEqual(r.controlFiles.length, 1, `files left: ${r.controlFiles}`);
});

await run();
