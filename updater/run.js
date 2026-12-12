// SPDX-License-Identifier: MIT
// One run of the updater (spec 5.4): one picture for each monitor size, given to the
// wallpaper program (spec 5.5, 5.6).
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {renderPicture} from '../core/render.js';
import {acceptAlerts, acceptThreats, buildView, emptyFeed, failFeed, renderKey} from '../core/view.js';
import {isMonitor, readMonitors} from '../compositors/index.js';
import {budgetRunner, monotonicMs, RUN_BUDGET_MS} from './command.js';
import {getJson} from './net.js';
import {canonicalPath} from './paths.js';
import {pictureGroups} from './pictures.js';
import {loadGeometry, readJson, writeJsonAtomic} from './store.js';
import {VERSION} from './version.js';
import {pictureFolder, writePicture} from './writer.js';

const STATE_VERSION = 1;
// The longest time that the wallpaper program can take to show a new picture.
const SHOW_WAIT_MS = 2000;
// The time that the requests leave in the run budget: to draw, to show (2 s wait) and to save.
const NET_RESERVE_MS = 5000;
// With less time than this for the requests, the run stops before them.
const MIN_NET_MS = 1000;

const messageOf = e => (e && e.message !== undefined ? e.message : String(e));

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const isFeed = feed => isObject(feed) && 'payload' in feed &&
    typeof feed.lastSuccess === 'number' && typeof feed.lastChange === 'number' &&
    typeof feed.digest === 'string' && typeof feed.error === 'string';

// The state of the last run. A missing or damaged file, or a file of another
// version, gives the start state. A damaged field gives the start value of that field.
function readState(path) {
    const saved = readJson(path, null);
    const state = isObject(saved) && saved.version === STATE_VERSION ? saved : {};
    return {
        alerts: isFeed(state.alerts) ? state.alerts : emptyFeed(),
        threats: isFeed(state.threats) ? state.threats : emptyFeed(),
        monitors: Array.isArray(state.monitors) && state.monitors.length > 0 && state.monitors.every(isMonitor)
            ? state.monitors : null,
        renderKey: typeof state.renderKey === 'string' ? state.renderKey : '',
        pictures: isObject(state.pictures) ? state.pictures : {},
    };
}

// The variables that each compositor needs for its socket path, in the order to check.
const SOCKET_VARIABLES = {
    hyprland: ['XDG_RUNTIME_DIR', 'HYPRLAND_INSTANCE_SIGNATURE'],
    sway: ['SWAYSOCK'],
    niri: ['NIRI_SOCKET'],
};

// The socket path of the compositor. A missing variable is a run error, not the end of
// the session: the program cannot tell if the session runs.
function socketOf(compositor, env) {
    const socket = compositor.socketPath(env);
    if (socket) return socket;
    const variables = SOCKET_VARIABLES[compositor.name] ?? [];
    const missing = variables.find(variable => !env[variable]) ?? variables[0] ?? 'the socket variable';
    throw new Error(`No compositor socket: ${missing} is not set.`);
}

// True if path is a Unix socket file that nothing listens on: a connect is refused.
// After a crash (for example SIGKILL), the compositor does not delete its socket file.
// The connect does not block: a full queue or another error means "not refused".
function refused(path) {
    const type = Gio.File.new_for_path(path).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
        .get_attribute_uint32('unix::mode') & 0o170000;
    if (type !== 0o140000) return false;
    const socket = Gio.Socket.new(Gio.SocketFamily.UNIX, Gio.SocketType.STREAM, Gio.SocketProtocol.DEFAULT);
    try {
        socket.set_blocking(false);
        socket.connect(Gio.UnixSocketAddress.new(path), null);
        return false;
    } catch (e) {
        return e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CONNECTION_REFUSED);
    } finally {
        socket.close();
    }
}

// The session ended when the compositor socket is gone: the file does not exist, or
// nothing listens on it (spec 5.4, step 0).
function socketGone(socket) {
    if (!GLib.file_test(socket, GLib.FileTest.EXISTS)) return true;
    try {
        return refused(socket);
    } catch (e) {
        // The file went away during the check, or it cannot be read: decide by the file.
        return !GLib.file_test(socket, GLib.FileTest.EXISTS);
    }
}

// The session ended when the compositor socket is gone (spec 5.4, step 0). Throws if
// env gives no socket path.
export function sessionEnded(compositor, env) {
    return socketGone(socketOf(compositor, env));
}

// The monitors now, and their picture groups. If the compositor gives no list, the
// last list. If no list was ever read, the run fails and does not guess a size (spec 5.5).
async function readGroups(compositor, runner, env, saved, warnings) {
    let error;
    try {
        const monitors = await readMonitors(compositor, runner, env);
        return {monitors, groups: pictureGroups(monitors)};
    } catch (e) {
        error = e;
    }
    if (saved) {
        try {
            const groups = pictureGroups(saved);
            warnings.push(`monitors: ${messageOf(error)}; using the last monitor list`);
            return {monitors: saved, groups};
        } catch (e) {
            // A damaged saved list is no list.
        }
    }
    throw new Error(`No monitor list: ${messageOf(error)}`);
}

// The file names of a group (key: WxH@S). stable: one name, rewritten with a rename.
// unique: a new name for each draw, so the wallpaper program cannot show an old copy
// of a name.
const stableName = key => `picture-${key}.png`;
const isUniqueName = (key, name) => name.startsWith(`picture-${key}-`) && name.endsWith('.png') &&
    /^\d+(?:-\d+)?$/.test(name.slice(`picture-${key}-`.length, -'.png'.length));

// The picture of the last run for group, if it is a file of ours that exists; else ''.
function previousPicture(dir, fileNames, group, pictures) {
    const path = pictures[group.key];
    if (typeof path !== 'string' || GLib.path_get_dirname(path) !== dir) return '';
    const name = GLib.path_get_basename(path);
    const ours = fileNames === 'stable' ? name === stableName(group.key) : isUniqueName(group.key, name);
    return ours && GLib.file_test(path, GLib.FileTest.IS_REGULAR) ? path : '';
}

// A new name for a group: picture-<key>-<now>.png, or picture-<key>-<now>-<n>.png if
// that file exists.
function uniqueName(dir, key, now) {
    for (let n = 0; ; n++) {
        const name = n === 0 ? `picture-${key}-${now}.png` : `picture-${key}-${now}-${n}.png`;
        if (!GLib.file_test(GLib.build_filenamev([dir, name]), GLib.FileTest.EXISTS | GLib.FileTest.IS_SYMLINK))
            return name;
    }
}

// The canonical form of path, or '' if it cannot be resolved (a link loop). The
// wallpaper program can report a path with the symbolic links resolved.
function canonical(path) {
    try {
        return canonicalPath(path);
    } catch (e) {
        return '';
    }
}

// Deletes every picture*.png, *.tmp and .goutputstream-* in dir that is not a file in
// onScreen or keep. A symbolic link in dir that resolves to such a file stays too: the
// wallpaper program can report the link. A leftover comes from a run that failed or was killed. The
// .goutputstream-* files are the temporary files of the state write (GIO
// replace_contents). onScreen null: the files on screen are not known, so every
// picture stays. Only dir is touched. A file that cannot be deleted is one warning in
// warnings (once, also after two sweeps), not an error.
function sweepRuntimeDir(dir, onScreen, keep, warnings) {
    const keepCanonical = onScreen === null ? null
        : new Set([...onScreen, ...keep].map(canonical).filter(path => path !== ''));
    const canonicalDir = canonical(dir);
    let names;
    try {
        names = Gio.File.new_for_path(dir).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    } catch (e) {
        return;
    }
    try {
        for (let info = names.next_file(null); info !== null; info = names.next_file(null)) {
            const name = info.get_name();
            const path = GLib.build_filenamev([dir, name]);
            const picture = name.startsWith('picture') && name.endsWith('.png');
            const ours = picture || name.endsWith('.tmp') || name.startsWith('.goutputstream-');
            const kept = keepCanonical === null ? picture
                : keepCanonical.has(`${canonicalDir}/${name}`) || keepCanonical.has(canonical(path));
            if (!ours || kept) continue;
            if (GLib.unlink(path) !== 0 && GLib.file_test(path, GLib.FileTest.EXISTS | GLib.FileTest.IS_SYMLINK)) {
                // Two sweeps of one run can both fail on one file.
                const warning = `old file: cannot delete ${path}`;
                if (!warnings.includes(warning)) warnings.push(warning);
            }
        }
    } finally {
        names.close(null);
    }
}

// A failed request or an invalid response keeps the last valid data and makes it
// stale. It is never a run error (spec 5.4, step 4).
function applyResponse(feed, settled, accept) {
    if (settled.status === 'rejected') return failFeed(feed, messageOf(settled.reason));
    // The feed requests send no If-None-Match, so a 304 is not a valid answer.
    if (settled.value.status !== 200) return failFeed(feed, `Unexpected HTTP ${settled.value.status}`);
    return accept(settled.value.json);
}

// Returns {sessionEnded, drew, shown, warnings}. shown maps each current output to the
// picture that the wallpaper program shows after the run. warnings has one line for
// each failed request and for each fallback; the data in the picture is then stale,
// but the run did its work. Rejects only on a run error: no monitor list now and none
// in the state file, or an error while drawing, writing or showing a picture. After a
// run error the state file keeps the saved data, so the next run tries again. With
// stable names, a run that draws first clears the saved render key.
// version is the program version in the render key (core/view.js renderKey).
// deadline (monotonic ms, default: 22 s from now) is the end of the time budget of the
// run. Every command gets the time that is left, 5 s at most; a command with less than
// 300 ms left does not start and the run rejects. The network requests get the time
// that is left minus NET_RESERVE_MS, 15 s at most. With less than 1 s for them, the
// run stops after the monitor list: no request, no query, no sweep, no draw, no show
// and no state write. The screen keeps its picture; this is not a run error.
//
// A run error while the compositor socket is gone is the end of the session too: at
// logout the wallpaper program and the compositor stop during the run, and the failure
// banner must not start. The result then has sessionEnded true and the error as a warning.
export async function runOnce(options) {
    // Step 0: no request and no command after the session ended.
    const socket = socketOf(options.compositor, options.env);
    if (socketGone(socket))
        return {sessionEnded: true, drew: false, shown: new Map(), warnings: []};
    const deadline = options.deadline ?? monotonicMs() + RUN_BUDGET_MS;
    try {
        return await runSteps({...options, runner: budgetRunner(options.runner, deadline)});
    } catch (e) {
        if (!socketGone(socket)) throw e;
        return {sessionEnded: true, drew: false, shown: new Map(), warnings: [`${messageOf(e)} (the session ended)`]};
    }
}

async function runSteps({session, env, runner, compositor, backend, paths, now, base,
    labelMode = backend.labelMode, version = VERSION}) {
    const warnings = [];
    const state = readState(paths.statePath);
    // Before the requests: a run that cannot draw does not poll the server.
    const {monitors, groups} = await readGroups(compositor, runner, env, state.monitors, warnings);

    // All requests start at the same time, so the slowest request sets the network
    // time: one deadline, not two in a row (TimeoutStartSec=25s, spec 5.7).
    const netLimit = Math.min(15000, Math.floor(runner.remaining()) - NET_RESERVE_MS);
    // Too little time for the requests: the run changes nothing, and the screen keeps its picture.
    if (netLimit < MIN_NET_MS) {
        return {sessionEnded: false, drew: false, shown: new Map(),
            warnings: [...warnings, 'no time left for the requests; the picture stays']};
    }
    const [boundaries, alertsResponse, threatsResponse] = await Promise.allSettled([
        loadGeometry(session, base, paths.cacheDir, now, {deadlineMs: netLimit}),
        getJson(session, `${base}/api/v1/alerts`, {deadlineMs: netLimit}),
        getJson(session, `${base}/api/v1/threats`, {deadlineMs: netLimit}),
    ]);
    // Without boundaries the picture shows the loading message, and the alerts are
    // checked only for their shape. This is not a run error.
    const loaded = boundaries.status === 'fulfilled';
    const geometry = loaded ? boundaries.value.geometry : null;
    const geometryVersion = loaded ? boundaries.value.version : null;
    if (!loaded) warnings.push(`boundaries: ${messageOf(boundaries.reason)}`);
    else for (const warning of boundaries.value.warnings) warnings.push(`boundary cache: ${warning}`);
    const alerts = applyResponse(state.alerts, alertsResponse,
        payload => acceptAlerts(state.alerts, payload, geometry, now));
    const threats = applyResponse(state.threats, threatsResponse,
        payload => acceptThreats(state.threats, payload, now));
    if (alerts.error) warnings.push(`alerts: ${alerts.error}`);
    if (threats.error) warnings.push(`threats: ${threats.error}`);

    const view = buildView(alerts, threats, geometry, now, labelMode);
    // The backend name is in the key: another wallpaper program uses other file names.
    const key = renderKey(view, groups.map(g => g.layout), geometryVersion, `${version}+${backend.name}`);
    const dir = Gio.File.new_for_path(paths.runtimeDir).get_path();
    const previous = new Map(groups.map(g => [g.key, previousPicture(dir, backend.fileNames, g, state.pictures)]));
    const drew = key !== state.renderKey || [...previous.values()].includes('');

    // What the wallpaper program shows now, on every output that it reports: also on an
    // output that is not in the monitor list (a saved list, or an output that came
    // during the requests). null: the query failed, so any picture can be on screen,
    // and every output gets the picture again.
    let onScreen = null;
    try {
        onScreen = await backend.shown(runner);
    } catch (e) {
        warnings.push(`wallpaper program: ${messageOf(e)}; showing the picture on every monitor`);
    }

    // The new file names come before the sweep, so that a new name is never the name of
    // a file that the sweep deletes.
    const pictures = {};
    for (const group of groups) {
        if (!drew) pictures[group.key] = previous.get(group.key);
        else if (backend.fileNames === 'stable') pictures[group.key] = GLib.build_filenamev([dir, stableName(group.key)]);
        else pictures[group.key] = GLib.build_filenamev([dir, uniqueName(dir, group.key, now)]);
    }
    const wanted = new Map();
    for (const group of groups)
        for (const output of group.outputs) wanted.set(output, pictures[group.key]);

    // Earlier runs that were killed or failed can have left files: delete them before
    // this run makes new ones. The files on screen stay. The saved pictures stay unless
    // this run replaces them. Without a query no picture goes: after a failed state write
    // or a kill after the show call, an output can show a file that the state file does
    // not name. So while the query fails, the folder can grow by one picture each run;
    // the first run with an answer deletes the old pictures.
    const shownPaths = onScreen && [...onScreen.values()];
    sweepRuntimeDir(dir, shownPaths, drew ? [] : previous.values(), warnings);
    let finished = false;
    try {
        if (drew) {
            // stable: the new files replace the saved pictures. First the saved render key
            // goes, so that a failed state write after the show (or a kill) cannot make the
            // next run take the new files for the saved view. The saved feeds stay.
            if (backend.fileNames === 'stable') {
                // The state file is in the picture folder: the write must not make the
                // folder with mode 0755.
                pictureFolder(dir);
                try {
                    writeJsonAtomic(paths.statePath, {version: STATE_VERSION, ...state, renderKey: ''});
                } catch (e) {
                    throw new Error(`state file: cannot clear the saved picture key: ${messageOf(e)}`);
                }
            }
            for (const group of groups) {
                // stable: write a temporary file and rename it, so the wallpaper program never
                // reads a half-written file. unique: no output shows the new name yet.
                writePicture(renderPicture(group.layout, geometry, view), dir,
                    backend.fileNames === 'stable' ? 'rename' : 'in-place',
                    GLib.path_get_basename(pictures[group.key]));
            }
        }

        // After a draw every output gets the picture: awww must read a stable file again.
        // Otherwise only the outputs that show another file.
        const toShow = new Map();
        for (const [output, path] of wanted) {
            const current = onScreen?.get(output);
            if (drew || current === undefined || canonical(current) !== canonical(path)) toShow.set(output, path);
        }
        // hyprpaper waits up to 2 s for the picture, but not past the deadline.
        if (toShow.size > 0) await backend.show(runner, toShow, {limitMs: Math.min(SHOW_WAIT_MS, Math.floor(runner.remaining()))});
        // Every current output now shows its wanted picture (the same file for the outputs
        // that got no show call). The other outputs still show what the query reported.
        // Without that answer, ask again: an output outside the monitor list can show a
        // picture of ours. No answer again: null, so every picture stays.
        let stillShown = null;
        if (onScreen) {
            stillShown = [...onScreen].filter(([output]) => !toShow.has(output)).map(([, path]) => path);
        } else {
            try {
                stillShown = [...(await backend.shown(runner)).values()];
            } catch (e) {
                // The first query gave the warning.
            }
        }
        // The picture is good even if the state cannot be saved; the next run then draws again.
        try {
            writeJsonAtomic(paths.statePath, {
                version: STATE_VERSION, alerts, threats, monitors, renderKey: key, pictures,
            });
        } catch (e) {
            warnings.push(`state file: ${messageOf(e)}`);
        }
        // No output shows an old picture now: delete it.
        sweepRuntimeDir(dir, stillShown, wanted.values(), warnings);
        finished = true;
        return {sessionEnded: false, drew, shown: wanted, warnings};
    } finally {
        // After a run error, keep every file that an output can show: the saved
        // pictures, the files on screen and the new pictures. Delete only leftovers.
        if (!finished)
            sweepRuntimeDir(dir, shownPaths, [...previous.values(), ...wanted.values()], warnings);
    }
}
