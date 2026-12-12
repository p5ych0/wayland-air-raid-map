// SPDX-License-Identifier: MIT
// Backend for awww (and its old name, swww). Formats checked against awww 0.12.1:
// client/src/main.rs (JSON), common/src/ipc/types.rs (text, Display for BgInfo).
import GLib from 'gi://GLib';

const TEXT_LINE = /^(?:[^\s:]*: )?([^\s:]+): \d+x\d+, scale: \S+, currently displaying: (image|color): (.*)$/;

// argv starts with the program name.
function failure(argv, result) {
    return new Error(`${argv.join(' ')} failed (status ${result.status}): ${result.stderr.trim()}`);
}

// The JSON color of awww 0.12.1: "#" and the hex of a little-endian u32 of [r, g, b, a],
// without leading zeros. Checked in a container: 3a6b35 is "#ff356b3a", ff00aa is
// "#ffaa00ff", and a new daemon shows "#0". Returns "rrggbb", or null.
function jsonColor(text) {
    const match = /^#([0-9a-fA-F]{1,8})$/.exec(String(text));
    if (!match) return null;
    const n = parseInt(match[1], 16);
    return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// Both forms give {images: Map output -> path, colors: Map output -> "rrggbb"}.
// JSON form: {"<namespace>": [{name, width, height, scale, displaying: {image: PATH} | {color: "#..."}}]}
// withColors: read the colors (only for a version whose color format is known).
function parseJson(text, withColors) {
    const data = JSON.parse(text);
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new Error('unexpected JSON');
    const images = new Map(), colors = new Map();
    for (const list of Object.values(data)) {
        if (!Array.isArray(list)) throw new Error('unexpected JSON');
        for (const item of list) {
            if (typeof item?.name !== 'string') continue;
            const path = item?.displaying?.image;
            const color = withColors ? jsonColor(item?.displaying?.color) : null;
            if (typeof path === 'string' && path.startsWith('/')) images.set(item.name, path);
            else if (color !== null) colors.set(item.name, color);
        }
    }
    return {images, colors};
}

// Text form: one line per output, "<namespace>: <name>: WxH, scale: S, currently
// displaying: image: PATH" or "... color: RRGGBB".
function parseText(text, withColors) {
    const images = new Map(), colors = new Map();
    for (const line of text.split('\n')) {
        const m = TEXT_LINE.exec(line);
        if (m && m[2] === 'image' && m[3].startsWith('/')) images.set(m[1], m[3]);
        else if (withColors && m && m[2] === 'color' && /^[0-9a-fA-F]{6}$/.test(m[3])) colors.set(m[1], m[3].toLowerCase());
    }
    return {images, colors};
}

// groups: Map key -> [outputs]; an output name with a comma cannot be sent.
function byValue(map) {
    const groups = new Map();
    for (const [output, value] of map) {
        if (output.includes(',')) throw new Error(`awww cannot use an output name with a comma: ${output}`);
        if (!groups.has(value)) groups.set(value, []);
        groups.get(value).push(output);
    }
    return groups;
}

export function makeAwww(binary = 'awww') {
    const backend = {
        name: 'awww',
        fileNames: 'stable',
        labelMode: 'updated',

        // {images, colors}: what each output shows now. colors is empty unless withColors.
        async displayed(runner, withColors = false) {
            const json = [binary, 'query', '--json'];
            try {
                const result = await runner.run(json);
                if (result.status === 0) return parseJson(result.stdout, withColors);
            } catch (e) {
                // Fall back to the text form below.
            }
            const text = [binary, 'query'];
            const result = await runner.run(text);
            if (result.status !== 0) throw failure(text, result);
            return parseText(result.stdout, withColors);
        },

        // True if "<binary> --version" is 0.12.x: the color format was checked with
        // awww 0.12.1 only. Any other answer (or a failure) is false: never guess a byte order.
        async knownColorFormat(runner) {
            try {
                const result = await runner.run([binary, '--version']);
                return result.status === 0 && new RegExp(`^${binary} 0\\.12\\.\\d+\\b`).test(result.stdout.trim());
            } catch (e) {
                return false;
            }
        },

        // The picture of each output that shows a picture (Map output -> path).
        async shown(runner) {
            return (await backend.displayed(runner)).images;
        },

        // The options of the hyprpaper show call do not apply to awww.
        async show(runner, map, _options = {}) {
            // awww splits the -o value on ',', so a comma in an output name cannot be sent.
            for (const [path, outputs] of byValue(map)) {
                const argv = [binary, 'img', '-o', outputs.join(','), '--resize', 'crop',
                    '--transition-type', 'none', path];
                const result = await runner.run(argv);
                if (result.status !== 0) throw failure(argv.slice(0, 2), result);
            }
        },

        // colors: Map output -> "rrggbb". awww clear fills the outputs with the color.
        async fill(runner, colors) {
            for (const [color, outputs] of byValue(colors)) {
                const argv = [binary, 'clear', '-o', outputs.join(','), color];
                const result = await runner.run(argv);
                if (result.status !== 0) throw failure(argv.slice(0, 2), result);
            }
        },

        // A new awww-daemon shows a color, not a picture: save the colors too, so that
        // the uninstall can put them back. Only for awww 0.12.x; with another version, an
        // output with a color is saved as nothing, and the uninstall fills it with black
        // if it shows the map (clearOwn).
        async save(runner) {
            const {images, colors} = await backend.displayed(runner, await backend.knownColorFormat(runner));
            return {outputs: Object.fromEntries(images), colors: Object.fromEntries(colors)};
        },

        // Shows each saved picture that still exists, and each saved color. Returns
        // {restored: outputs, skipped: {output: path}}: a missing picture (for example on
        // a drive that is not mounted) is skipped and reported, so the caller can keep
        // the saved file. A file of an earlier version has no colors.
        async restore(runner, saved) {
            const map = new Map();
            const skipped = {};
            for (const [output, path] of Object.entries(saved?.outputs ?? {})) {
                if (GLib.file_test(path, GLib.FileTest.EXISTS)) map.set(output, path);
                else skipped[output] = path;
            }
            const colors = new Map(Object.entries(saved?.colors ?? {})
                .filter(([output, color]) => !map.has(output) && !(output in skipped) &&
                    typeof color === 'string' && /^[0-9a-f]{6}$/.test(color)));
            await backend.show(runner, map);
            await backend.fill(runner, colors);
            return {restored: [...map.keys(), ...colors.keys()], skipped};
        },

        // Fills each output that shows a picture of the program (isOwn(path) is true)
        // with black. Returns those outputs.
        async clearOwn(runner, isOwn) {
            const own = [...(await backend.shown(runner))].filter(([, path]) => isOwn(path)).map(([output]) => output);
            await backend.fill(runner, new Map(own.map(output => [output, '000000'])));
            return own;
        },
    };
    return backend;
}

export const awww = makeAwww('awww');
