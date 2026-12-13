// SPDX-License-Identifier: MIT
// One updater run: gjs -m updater/main.js (spec 5.4). The systemd timer starts it.
// Exit 0: the wallpaper shows the current data, or the last data marked as stale; or
// the session ended and the timer stops; or no wallpaper program runs yet in a session
// that started less than 20 s ago (the compositor socket mtime).
// Exit 1: a run error, with one line on stderr; systemd then shows the failure banner.
// Variables: AIR_RAID_MAP_LABEL_MODE (updated | unchanged; the default comes from the
// wallpaper program: unchanged for hyprpaper, updated for awww), the compositor
// variables (HYPRLAND_INSTANCE_SIGNATURE, SWAYSOCK, NIRI_SOCKET) and
// AIR_RAID_MAP_API_BASE (net.js).
// Test hook: AIR_RAID_MAP_DISPLAY='WxH@S[,...]' replaces the monitor list
// (compositors/index.js). Its outputs are named OUT-1, OUT-2, ..., which no real
// compositor has, so do not set it in a real session.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';
import {coverWarnings, detectBackend, resolveHyprpaper} from '../backends/index.js';
import {detectCompositor, socketAgeMs} from '../compositors/index.js';
import {monotonicMs, realRunner, RUN_BUDGET_MS} from './command.js';
import {apiBase, createSession} from './net.js';
import {processIdentity, processNames} from './processes.js';
import {runOnce, sessionEnded} from './run.js';
import {appPaths, writeTextAtomic} from './store.js';
import {pictureFolder} from './writer.js';

const NAME = 'wayland-air-raid-map';
const TIMER = 'wayland-air-raid-map.timer';
const NO_COMPOSITOR = 'No supported compositor: HYPRLAND_INSTANCE_SIGNATURE, SWAYSOCK and NIRI_SOCKET are not set.';
const LABEL_MODES = ['updated', 'unchanged'];
// At login the timer can start the first run before the compositor starts the wallpaper
// program. While the compositor socket is younger than this, no wallpaper program is not
// a run error: the next run (30 s later) tries again.
const LOGIN_WAIT_MS = 20000;
// This file runs as APPDIR/updater/main.js. install.sh --allow-hyprpaper-fade writes the
// marker APPDIR/allow-hyprpaper-fade: the user accepts the fade of hyprpaper 0.8.5.
const FADE_MARKER = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('allow-hyprpaper-fade');

const oneLine = text => String(text).replace(/\s*\n\s*/g, ' ').trim();
const messageOf = e => (e && e.message !== undefined ? e.message : String(e));
const warn = text => printerr(`${NAME}: warning: ${oneLine(text)}`);

// The environment of the process as an object.
function environment() {
    const env = {};
    for (const entry of GLib.get_environ()) {
        const at = entry.indexOf('=');
        if (at > 0) env[entry.slice(0, at)] = entry.slice(at + 1);
    }
    return env;
}

// An unknown value is not a run error: the map still updates, so the failure banner
// would be wrong. Warn and use the default.
function choice(env, variable, allowed, fallback) {
    const value = env[variable];
    if (!value) return fallback;
    if (allowed.includes(value)) return value;
    warn(`${variable}=${value} is not ${allowed.join(' or ')}; using ${fallback}`);
    return fallback;
}

// The session ended: the timer stops itself (spec 5.7). A failure is a warning only,
// because the run did its work. --no-block returns at once; the 2 s limit keeps a run
// that used its 22 s budget inside TimeoutStartSec=25s.
async function stopTimer() {
    print(`${NAME}: the session ended; stopping the timer`);
    const argv = ['systemctl', '--user', 'stop', '--no-block', TIMER];
    try {
        const result = await realRunner.run(argv, {timeoutMs: 2000});
        if (result.status !== 0)
            warn(`cannot stop the timer: ${argv.join(' ')} failed with status ${result.status}: ${result.stderr}`);
    } catch (e) {
        warn(`cannot stop the timer: ${messageOf(e)}`);
    }
}

// The options of checkHyprpaper. The verdict is cached for each hyprpaper process, next
// to the state file: the commands run again only when a new hyprpaper starts. The cache
// can be the first file in the runtime folder: make the folder with mode 0700 first
// (pictureFolder), as the run does for the pictures.
// The pid lets the check see a hyprpaper that runs an old, replaced binary.
function hyprpaperCheckOptions(paths) {
    const found = processIdentity('hyprpaper');
    return {
        identity: found?.identity ?? null,
        pid: found?.pid ?? null,
        cacheFile: GLib.build_filenamev([paths.runtimeDir, 'hyprpaper-check.json']),
        readFile: path => new TextDecoder().decode(GLib.file_get_contents(path)[1]),
        writeFile: (path, text) => {
            pictureFolder(paths.runtimeDir);
            writeTextAtomic(path, text);
        },
    };
}

async function main() {
    // The time budget starts here, before the first command.
    const deadline = monotonicMs() + RUN_BUDGET_MS;
    const env = environment();
    const compositor = detectCompositor(env);
    if (!compositor) throw new Error(NO_COMPOSITOR);
    // Before the wallpaper program check: after the session the program does not run.
    // A missing socket variable is a run error (exit 1).
    if (sessionEnded(compositor, env)) {
        await stopTimer();
        return;
    }
    let result;
    try {
        const names = processNames();
        const detected = detectBackend(compositor.name, names);
        const paths = appPaths();
        // A hyprpaper without the in-place fix runs only in fade mode.
        const backend = await resolveHyprpaper(detected, {
            runner: realRunner,
            allowFade: FADE_MARKER.query_exists(null),
            checkOptions: detected.name === 'hyprpaper' ? hyprpaperCheckOptions(paths) : undefined,
        });
        // One line for each hyprpaper process: a check from the cache prints nothing.
        if (backend.fade && !backend.fadeCached)
            print(`${NAME}: ${backend.fadeDetail}: fade mode (--allow-hyprpaper-fade); the map changes only when the data changes`);
        // swaybg or hyprpaper next to awww can cover the map: a warning in each run.
        for (const text of coverWarnings(compositor.name, backend, names)) warn(text);
        const base = apiBase();
        result = await runOnce({
            session: createSession({base}),
            env,
            runner: realRunner,
            compositor,
            backend,
            paths,
            now: Date.now(),
            deadline,
            base,
            labelMode: choice(env, 'AIR_RAID_MAP_LABEL_MODE', LABEL_MODES, backend.labelMode),
        });
    } catch (e) {
        // As in runOnce: at logout the compositor and the wallpaper program stop, also
        // before the run starts (the wallpaper program check). An error while the socket
        // is gone is a warning, and the failure banner must not start.
        if (!sessionEnded(compositor, env)) {
            // A negative age (the clock went back) is not a new session.
            const age = e?.noProgram ? socketAgeMs(compositor.socketPath(env)) : Infinity;
            if (age >= 0 && age < LOGIN_WAIT_MS) {
                print(`${NAME}: waiting for the wallpaper program: the session started less than ${LOGIN_WAIT_MS / 1000} s ago`);
                return;
            }
            throw e;
        }
        result = {sessionEnded: true, warnings: [`${messageOf(e)} (the session ended)`]};
    }
    for (const warning of result.warnings) warn(warning);
    // The session ended during the run: the run error is a warning above.
    if (result.sessionEnded) await stopTimer();
}

// Soup and the commands complete in the GLib main loop.
const loop = GLib.MainLoop.new(null, false);
let status = 0;
main().catch(e => {
    status = 1;
    printerr(`${NAME}: ${oneLine(messageOf(e))}`);
}).finally(() => loop.quit());
loop.run();
System.exit(status);
