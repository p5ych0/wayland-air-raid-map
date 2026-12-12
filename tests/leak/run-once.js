// SPDX-License-Identifier: MIT
// The test entry of the leak checks (spec 7.4, checks 1 to 3; plan Task 13). One run of
// the updater, as updater/main.js does it, but with a fake wallpaper program: the
// production code has no fake backend. tests/leak/run-many.sh starts it once for each run.
// Usage: gjs -m tests/leak/run-once.js
// Variables:
//   SWAYSOCK               a file that exists. The run uses the Sway module of
//                          compositors/, and a regular file counts as a live socket
//                          (compositors/index.js, socketLive). No command reads it.
//   AIR_RAID_MAP_DISPLAY   the monitors (required): no compositor command runs.
//   AIR_RAID_MAP_API_BASE  the fixture server (updater/net.js).
//   LEAK_SCREEN            optional: a JSON file outside the XDG folders. The fake
//                          wallpaper program keeps its outputs and their pictures there,
//                          as awww-daemon does between two runs. Without it, the fake
//                          program reports no picture at each run.
//   AIR_RAID_MAP_LABEL_MODE  as in updater/main.js.
// The fake program has the properties of awww (backends/awww.js): stable file names,
// label mode updated. Its show call only records the paths. Exit 0, or 1 with one line
// on stderr, as updater/main.js.
import GLib from 'gi://GLib';
import System from 'system';
import {awww} from '../../backends/awww.js';
import {detectCompositor} from '../../compositors/index.js';
import {monotonicMs, realRunner, RUN_BUDGET_MS} from '../../updater/command.js';
import {apiBase, createSession} from '../../updater/net.js';
import {runOnce} from '../../updater/run.js';
import {appPaths} from '../../updater/store.js';

const messageOf = e => (e && e.message !== undefined ? e.message : String(e));

function environment() {
    const env = {};
    for (const entry of GLib.get_environ()) {
        const at = entry.indexOf('=');
        if (at > 0) env[entry.slice(0, at)] = entry.slice(at + 1);
    }
    return env;
}

// The fake wallpaper program. The screen file has {"<output>": "<path>"}.
function fakeBackend(screenPath) {
    let screen = new Map();
    if (screenPath && GLib.file_test(screenPath, GLib.FileTest.EXISTS))
        screen = new Map(Object.entries(JSON.parse(new TextDecoder().decode(GLib.file_get_contents(screenPath)[1]))));
    return {
        name: awww.name,
        fileNames: awww.fileNames,
        labelMode: awww.labelMode,
        async shown() {
            return new Map(screen);
        },
        async show(_runner, map) {
            for (const [output, path] of map) {
                if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR)) throw new Error(`fake show: no file ${path}`);
                screen.set(output, path);
            }
            if (screenPath) GLib.file_set_contents(screenPath, JSON.stringify(Object.fromEntries(screen)));
        },
    };
}

async function main() {
    const deadline = monotonicMs() + RUN_BUDGET_MS;
    const env = environment();
    if (!env.SWAYSOCK || !GLib.file_test(env.SWAYSOCK, GLib.FileTest.EXISTS))
        throw new Error('SWAYSOCK must name a file that exists');
    if (!env.AIR_RAID_MAP_DISPLAY) throw new Error('AIR_RAID_MAP_DISPLAY is not set');
    const compositor = detectCompositor(env);
    const backend = fakeBackend(env.LEAK_SCREEN);
    const base = apiBase();
    const labelMode = ['updated', 'unchanged'].includes(env.AIR_RAID_MAP_LABEL_MODE)
        ? env.AIR_RAID_MAP_LABEL_MODE : backend.labelMode;
    const result = await runOnce({
        session: createSession({base}), env, runner: realRunner, compositor, backend,
        paths: appPaths(), now: Date.now(), deadline, base, labelMode,
    });
    if (result.sessionEnded) throw new Error('the run saw the end of the session');
    for (const warning of result.warnings) printerr(`run-once: warning: ${warning}`);
}

const loop = GLib.MainLoop.new(null, false);
let status = 0;
main().catch(e => {
    status = 1;
    printerr(`run-once: ${messageOf(e)}`);
}).finally(() => loop.quit());
loop.run();
System.exit(status);
