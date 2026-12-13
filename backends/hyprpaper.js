// SPDX-License-Identifier: MIT
// Backend for hyprpaper 0.8.5 (Hyprland only). Formats checked against upstream source:
// - hyprwm/Hyprland hyprctl/src/hyprpaper/Hyprpaper.cpp: `wallpaper` takes one argument
//   "MON, PATH, FIT" (split on ','), prints nothing on success; a failure prints
//   "error: <text>" on stdout and hyprctl exits with 1. `listactive` prints "MON: PATH" per line.
// - hyprwm/hyprpaper src/ipc/IPC.cpp: the daemon accepts an absolute path that exists.
// - hyprwm/hyprland-wiki content/hypr-ecosystem/user/hyprpaper.md (IPC section).
// hyprctl runs std::filesystem::canonical on the path, so listactive reports the resolved path.
import Cairo from 'cairo';
import GLib from 'gi://GLib';
import {canonicalPath} from '../updater/paths.js';
import {renameFile, writePng} from '../updater/writer.js';

const FIT_MODE = 'cover';
const ACTIVE_LINE = /^([^\s:][^:]*): (\/.*)$/;
const ERROR_TEXT = /^error:/m;
// hyprpaper before 0.8 needs a preload call and lists "MON = PATH". Some distributions
// still ship it.
const OLD_ACTIVE_LINE = /^\S+ = \//m;
const PRELOAD_TEXT = /preload/i;
const OLD_VERSION = 'hyprpaper 0.8 or newer is required (found an older version).';
// The black picture of clearOwn. It is in XDG_RUNTIME_DIR, but not in the folders of the
// program that the uninstall deletes, so it stays on screen and goes away at logout.
const CLEARED = 'wayland-air-raid-map-cleared.png';
const CLEARED_SIZE = 16;

function failure(argv, result) {
    const text = (result.stdout.trim() + ' ' + result.stderr.trim()).trim();
    return new Error(`hyprctl ${argv.slice(1).join(' ')} failed (status ${result.status}): ${text}`);
}

// hyprctl reports a failure with exit 1 and "error: ..." on stdout.
// The "error:" check also covers an exit status 0 with that text.
// isOld(result) tells if the reply comes from a hyprpaper older than 0.8.
async function hyprctl(runner, argv, isOld) {
    const result = await runner.run(argv);
    if (isOld(result)) throw new Error(OLD_VERSION);
    if (result.status !== 0 || ERROR_TEXT.test(result.stdout)) throw failure(argv, result);
    return result.stdout;
}

// Writes a black PNG at path. A temporary file and a rename: hyprpaper never reads a
// half-written file.
function writeBlack(path) {
    const surface = new Cairo.ImageSurface(Cairo.Format.RGB24, CLEARED_SIZE, CLEARED_SIZE);
    try {
        const cr = new Cairo.Context(surface);
        cr.setSourceRGB(0, 0, 0);
        cr.paint();
        cr.$dispose();
        writePng(surface, `${path}.tmp`);
        renameFile(`${path}.tmp`, path);
    } finally {
        surface.finish();
    }
}

function sleep(ms) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

export function makeHyprpaper({intervalMs = 100, limitMs = 2000} = {}) {
    const backend = {
        name: 'hyprpaper',
        fileNames: 'unique',
        // unchanged: the picture changes only when the data changes. hyprpaper 0.8.5 shows a
        // fade, and hyprpaper with the in-place fix can show one black frame, at a change.
        labelMode: 'unchanged',

        timeoutMessage: (limit = limitMs) => `hyprpaper did not show the new picture in ${limit / 1000} s`,

        async shown(runner) {
            const text = await hyprctl(runner, ['hyprctl', 'hyprpaper', 'listactive'],
                result => OLD_ACTIVE_LINE.test(result.stdout));
            const map = new Map();
            for (const line of text.split('\n')) {
                const m = ACTIVE_LINE.exec(line);
                if (m) map.set(m[1], m[2]);
            }
            return map;
        },

        // options.limitMs can make the wait shorter than limitMs (the time left in the run).
        async show(runner, map, options = {}) {
            if (map.size === 0) return;
            const limit = Math.min(limitMs, options.limitMs ?? Infinity);
            // hyprctl joins the arguments with ',', so a comma cannot be escaped.
            for (const [output, path] of map) {
                for (const value of [output, path]) {
                    if (value.includes(',')) throw new Error(`hyprpaper cannot use a name or path with a comma: ${value}`);
                }
            }
            // hyprctl resolves symbolic links before it sends the path, so listactive shows that form.
            // A path that cannot be resolved (a link loop) fails here, before any call.
            const expected = [...map].map(([output, path]) => [output, canonicalPath(path)]);
            // 0.8 prints nothing on success. An old hyprpaper asks for a preload call. The
            // path is removed first: a reply that repeats a path with "preload" in it is not old.
            for (const [output, path] of map) {
                await hyprctl(runner, ['hyprctl', 'hyprpaper', 'wallpaper', `${output}, ${path}, ${FIT_MODE}`],
                    result => PRELOAD_TEXT.test(`${result.stdout}\n${result.stderr}`.split(path).join('')));
            }
            const start = GLib.get_monotonic_time();
            for (;;) {
                const now = await backend.shown(runner);
                if (expected.every(([output, path]) => now.get(output) === path)) return;
                if ((GLib.get_monotonic_time() - start) / 1000 >= limit) throw new Error(backend.timeoutMessage(limit));
                await sleep(intervalMs);
            }
        },

        // The black picture of clearOwn (in runtimeDir) is not a wallpaper of the user and
        // goes away at logout (#14). Each output that shows it is left out, so the next
        // uninstall clears it again. If every output shows it, all stay in: the install
        // check (the own folders of install.sh) then saves nothing, with a warning.
        async save(runner, {runtimeDir = GLib.get_user_runtime_dir()} = {}) {
            const shown = [...await backend.shown(runner)];
            const black = canonicalPath(GLib.build_filenamev([runtimeDir, CLEARED]));
            const user = shown.filter(([, path]) => path !== black);
            return {outputs: Object.fromEntries(user.length > 0 ? user : shown)};
        },

        // Shows each saved picture that still exists. Returns {restored: outputs,
        // skipped: {output: path}}: a missing picture (for example on a drive that is
        // not mounted) is skipped and reported, so the caller can keep the saved file.
        async restore(runner, saved) {
            const map = new Map();
            const skipped = {};
            for (const [output, path] of Object.entries(saved?.outputs ?? {})) {
                if (GLib.file_test(path, GLib.FileTest.EXISTS)) map.set(output, path);
                else skipped[output] = path;
            }
            await backend.show(runner, map);
            return {restored: [...map.keys()], skipped};
        },

        // hyprpaper has no fill color, as awww clear has. Shows a black picture with cover on
        // each output that shows a picture of the program (isOwn(path) is true), so that the
        // frozen map does not stay: in the label mode unchanged it looks current. The
        // picture goes in runtimeDir (XDG_RUNTIME_DIR). An output that already shows it
        // stays as it is. Returns the outputs that get it.
        async clearOwn(runner, isOwn, {runtimeDir = GLib.get_user_runtime_dir()} = {}) {
            const black = GLib.build_filenamev([runtimeDir, CLEARED]);
            const shownBlack = canonicalPath(black);
            const own = [...(await backend.shown(runner))].filter(([, path]) => isOwn(path) && path !== shownBlack)
                .map(([output]) => output);
            if (own.length === 0) return own;
            writeBlack(black);
            await backend.show(runner, new Map(own.map(output => [output, black])));
            return own;
        },
    };
    return backend;
}

export const hyprpaper = makeHyprpaper();
