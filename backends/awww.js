// SPDX-License-Identifier: MIT
// Backend for awww (and its old name, swww). Formats checked against awww 0.12.1:
// client/src/main.rs (JSON), common/src/ipc/types.rs (text, Display for BgInfo).
import GLib from 'gi://GLib';

const TEXT_LINE = /^(?:[^\s:]*: )?([^\s:]+): \d+x\d+, scale: \S+, currently displaying: (image|color): (.*)$/;

// argv starts with the program name.
function failure(argv, result) {
    return new Error(`${argv.join(' ')} failed (status ${result.status}): ${result.stderr.trim()}`);
}

// JSON form: {"<namespace>": [{name, width, height, scale, displaying: {image: PATH} | {color: "#..."}}]}
function parseJson(text) {
    const data = JSON.parse(text);
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('unexpected JSON');
    const map = new Map();
    for (const list of Object.values(data)) {
        if (!Array.isArray(list)) throw new Error('unexpected JSON');
        for (const item of list) {
            const path = item?.displaying?.image;
            if (typeof item?.name === 'string' && typeof path === 'string' && path.startsWith('/'))
                map.set(item.name, path);
        }
    }
    return map;
}

// Text form: one line per output, "<namespace>: <name>: WxH, scale: S, currently displaying: image: PATH".
function parseText(text) {
    const map = new Map();
    for (const line of text.split('\n')) {
        const m = TEXT_LINE.exec(line);
        if (m && m[2] === 'image' && m[3].startsWith('/')) map.set(m[1], m[3]);
    }
    return map;
}

export function makeAwww(binary = 'awww') {
    const backend = {
        name: 'awww',
        fileNames: 'stable',
        labelMode: 'updated',

        async shown(runner) {
            const json = [binary, 'query', '--json'];
            try {
                const result = await runner.run(json);
                if (result.status === 0) return parseJson(result.stdout);
            } catch (e) {
                // Fall back to the text form below.
            }
            const text = [binary, 'query'];
            const result = await runner.run(text);
            if (result.status !== 0) throw failure(text, result);
            return parseText(result.stdout);
        },

        // The options of the hyprpaper show call do not apply to awww.
        async show(runner, map, _options = {}) {
            // awww splits the -o value on ',', so a comma in an output name cannot be sent.
            for (const output of map.keys()) {
                if (output.includes(',')) throw new Error(`awww cannot use an output name with a comma: ${output}`);
            }
            const byPath = new Map();
            for (const [output, path] of map) {
                if (!byPath.has(path)) byPath.set(path, []);
                byPath.get(path).push(output);
            }
            for (const [path, outputs] of byPath) {
                const argv = [binary, 'img', '-o', outputs.join(','), '--resize', 'crop',
                    '--transition-type', 'none', path];
                const result = await runner.run(argv);
                if (result.status !== 0) throw failure(argv.slice(0, 2), result);
            }
        },

        async save(runner) {
            return {outputs: Object.fromEntries(await backend.shown(runner))};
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
    };
    return backend;
}

export const awww = makeAwww('awww');
