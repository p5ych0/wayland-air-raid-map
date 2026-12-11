// SPDX-License-Identifier: MIT
// Runs an external command with a timeout. Every command in the program goes through here.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

function isNotFound(e) {
    return e instanceof GLib.Error && (e.matches(GLib.SpawnError, GLib.SpawnError.NOENT) ||
        e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND));
}

// Resolves {status, stdout, stderr}. Rejects with '<argv[0]>: no answer in N s' on a
// timeout and '<argv[0]>: not found' if the program does not exist.
export async function runCommand(argv, {timeoutMs = 5000} = {}) {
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
    const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
        timedOut = true;
        try {
            proc.force_exit();
        } catch (e) {
            // The process already ended.
        }
        cancellable.cancel();
        return GLib.SOURCE_REMOVE;
    });
    try {
        const [stdout, stderr] = await new Promise((resolve, reject) => {
            proc.communicate_utf8_async(null, cancellable, (p, res) => {
                try {
                    resolve(p.communicate_utf8_finish(res).slice(1));
                } catch (e) {
                    reject(timedOut ? new Error(`${argv[0]}: no answer in ${timeoutMs / 1000} s`) : e);
                }
            });
        });
        if (timedOut)
            throw new Error(`${argv[0]}: no answer in ${timeoutMs / 1000} s`);
        // communicate has waited for the process: no zombie is left.
        return {status: proc.get_if_exited() ? proc.get_exit_status() : 128 + proc.get_term_sig(), stdout: stdout ?? '', stderr: stderr ?? ''};
    } finally {
        if (!timedOut)
            GLib.source_remove(timer);
    }
}

export const realRunner = {run: runCommand};
