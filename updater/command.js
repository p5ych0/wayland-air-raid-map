// SPDX-License-Identifier: MIT
// Runs an external command with a timeout. Every command in the program goes through here.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const COMMAND_TIMEOUT_MS = 5000;

function isNotFound(e) {
    return e instanceof GLib.Error && (e.matches(GLib.SpawnError, GLib.SpawnError.NOENT) ||
        e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND));
}

// Resolves {status, stdout, stderr}. Rejects with '<argv[0]>: no answer in N s' on a
// timeout and '<argv[0]>: not found' if the program does not exist.
export async function runCommand(argv, {timeoutMs = COMMAND_TIMEOUT_MS} = {}) {
    let proc;
    try {
        proc = new Gio.Subprocess({argv, flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
        proc.init(null);
    } catch (e) {
        if (isNotFound(e))
            throw new Error(`${argv[0]}: not found`);
        throw e;
    }
    let timedOut = false;
    const cancellable = new Gio.Cancellable();
    let timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
        timer = 0;
        timedOut = true;
        try {
            proc.force_exit();
        } catch (e) {
            // The process already ended.
        }
        cancellable.cancel();
        return GLib.SOURCE_REMOVE;
    });
    // The callback removes the timer: the timer cannot fire between the end of the
    // command and the return of the result, so a finished command never gives "no answer".
    const [stdout, stderr] = await new Promise((resolve, reject) => {
        proc.communicate_utf8_async(null, cancellable, (p, res) => {
            if (timer !== 0) {
                GLib.source_remove(timer);
                timer = 0;
            }
            try {
                resolve(p.communicate_utf8_finish(res).slice(1));
            } catch (e) {
                reject(timedOut ? new Error(`${argv[0]}: no answer in ${timeoutMs / 1000} s`) : e);
            }
        });
    });
    // communicate has waited for the process: no zombie is left.
    return {status: proc.get_if_exited() ? proc.get_exit_status() : 128 + proc.get_term_sig(), stdout: stdout ?? '', stderr: stderr ?? ''};
}

export const realRunner = {run: runCommand};

// One run must end before systemd stops it (TimeoutStartSec=25s). The 3 s that are
// left go to the start of GJS and to the end of the run.
export const RUN_BUDGET_MS = 22000;
const MIN_COMMAND_MS = 300;

export const monotonicMs = () => GLib.get_monotonic_time() / 1000;

// A runner that keeps every command inside the run deadline (monotonic ms). A command
// gets 5 s (or its own smaller timeout) or the time that is left, whichever is less.
// With less than 300 ms left, a command does not start and the call rejects.
// remaining() gives the time that is left.
export function budgetRunner(runner, deadline, now = monotonicMs) {
    const remaining = () => deadline - now();
    return {
        remaining,
        async run(argv, options = {}) {
            const left = remaining();
            if (left < MIN_COMMAND_MS)
                throw new Error(`The run used its time budget of ${RUN_BUDGET_MS / 1000} s.`);
            const timeoutMs = Math.min(options.timeoutMs ?? COMMAND_TIMEOUT_MS, Math.floor(left));
            return runner.run(argv, {...options, timeoutMs});
        },
    };
}
