// SPDX-License-Identifier: MIT
// Backend for hyprpaper 0.8.5 (Hyprland only). Formats checked against upstream source:
// - hyprwm/Hyprland hyprctl/src/hyprpaper/Hyprpaper.cpp: `wallpaper` takes one argument
//   "MON, PATH, FIT" (split on ','), prints nothing on success; a failure prints
//   "error: <text>" on stdout and hyprctl exits with 1. `listactive` prints "MON: PATH" per line.
// - hyprwm/hyprpaper src/ipc/IPC.cpp: the daemon accepts an absolute path that exists.
// - hyprwm/hyprland-wiki content/hypr-ecosystem/user/hyprpaper.md (IPC section).
// hyprctl runs std::filesystem::canonical on the path, so listactive reports the resolved path.
import GLib from 'gi://GLib';
import {canonicalPath} from '../updater/paths.js';

const FIT_MODE = 'cover';
const ACTIVE_LINE = /^([^\s:][^:]*): (\/.*)$/;
const ERROR_TEXT = /^error:/m;

function failure(argv, result) {
    const text = (result.stdout.trim() + ' ' + result.stderr.trim()).trim();
    return new Error(`hyprctl ${argv.slice(1).join(' ')} failed (status ${result.status}): ${text}`);
}

// hyprctl reports a failure with exit 1 and "error: ..." on stdout.
// The "error:" check also covers an exit status 0 with that text.
async function hyprctl(runner, argv) {
    const result = await runner.run(argv);
    if (result.status !== 0 || ERROR_TEXT.test(result.stdout)) throw failure(argv, result);
    return result.stdout;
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
        labelMode: 'updated',

        timeoutMessage: () => `hyprpaper did not show the new picture in ${limitMs / 1000} s`,

        async shown(runner) {
            const text = await hyprctl(runner, ['hyprctl', 'hyprpaper', 'listactive']);
            const map = new Map();
            for (const line of text.split('\n')) {
                const m = ACTIVE_LINE.exec(line);
                if (m) map.set(m[1], m[2]);
            }
            return map;
        },

        async show(runner, map) {
            if (map.size === 0) return;
            // hyprctl joins the arguments with ',', so a comma cannot be escaped.
            for (const [output, path] of map) {
                for (const value of [output, path]) {
                    if (value.includes(',')) throw new Error(`hyprpaper cannot use a name or path with a comma: ${value}`);
                }
            }
            // hyprctl resolves symbolic links before it sends the path, so listactive shows that form.
            // A path that cannot be resolved (a link loop) fails here, before any call.
            const expected = [...map].map(([output, path]) => [output, canonicalPath(path)]);
            for (const [output, path] of map)
                await hyprctl(runner, ['hyprctl', 'hyprpaper', 'wallpaper', `${output}, ${path}, ${FIT_MODE}`]);
            const start = GLib.get_monotonic_time();
            for (;;) {
                const now = await backend.shown(runner);
                if (expected.every(([output, path]) => now.get(output) === path)) return;
                if ((GLib.get_monotonic_time() - start) / 1000 >= limitMs) throw new Error(backend.timeoutMessage());
                await sleep(intervalMs);
            }
        },

        async save(runner) {
            return {outputs: Object.fromEntries(await backend.shown(runner))};
        },

        async restore(runner, saved) {
            const map = new Map();
            for (const [output, path] of Object.entries(saved?.outputs ?? {})) {
                if (GLib.file_test(path, GLib.FileTest.EXISTS)) map.set(output, path);
            }
            await backend.show(runner, map);
        },
    };
    return backend;
}

export const hyprpaper = makeHyprpaper();
