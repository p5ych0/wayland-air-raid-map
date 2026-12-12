// SPDX-License-Identifier: MIT
// Small picture helpers for the scenarios of tests/wayland.
// Usage: gjs -m tests/wayland/probe.js <command> [args]
//   size <png>                    -> "W H"
//   pixel <png> <x> <y>           -> "R G B"
//   point <w> <h> <lon> <lat>     -> "X Y": the pixel of a map point on a monitor of
//                                    w x h logical pixels (core/render.js mapTransform)
//   clear-band <png> <rows>       -> exit 0 if the rows 0 .. rows-1 have only the map
//                                    background color #0e1722 (no text, no map); else a
//                                    "#" line with the first other pixel, exit 1
//   drawn-band <png> <rows>       -> exit 0 if the rows 0 .. rows-1 have a pixel that is
//                                    not the background color (something covers the
//                                    wallpaper there, for example a status bar)
//   fill-box <png> <scale>        -> exit 0 if the red fill of the map square (#cf4655)
//                                    does not touch an edge of the picture, and the
//                                    center of its bounding box is within 2 px of the
//                                    center of the map area; prints one "#" line
//   banner <screen.png>           -> exit 0 if the screenshot shows the failure banner of
//                                    spec 5.7: the edges are the background color #0e1722,
//                                    and the title color #f2c879 is in the middle; prints
//                                    one "#" line
//   state <state.json> <key...>   -> the JSON of the value at the key path (null if none)
//   picture <state.json> <output> -> the picture file of the output in the state of the last
//                                    run: pictures[<W>x<H>@<scale>] of the monitor with that
//                                    name; nothing (exit 1) if there is none
//   outputs <compositor> <outputs.json>
//                                 -> "<name> <W>x<H>@<scale> <x> <y>" for each active output,
//                                    sorted by name. The JSON: `swaymsg -r -t get_outputs`,
//                                    `hyprctl -j monitors` or `niri msg --json outputs`
//   bar-zone <outputs.json> <workspaces.json>
//                                 -> "<name> <rows>": the logical rows of a top bar zone (Sway)
//   reserved-top <monitors.json>  -> "<name> <rows>": the logical rows that Hyprland
//                                    reserves at the top of each monitor (a bar)
//   band-height <picture.png> <screen.png>
//                                 -> "<rows>": the rows at the top of the screenshot that do
//                                    not show the picture (a bar covers them)
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import System from 'system';
import {prepareGeometry, project} from '../../core/mapdata.js';
import {mapTransform, toScreen} from '../../core/render.js';
import {syntheticCollection} from '../lib/fixtures.js';
import {pixelReaderFromPath} from '../lib/pixels.js';

const BACKGROUND = [0x0e, 0x17, 0x22];
const RED = [0xcf, 0x46, 0x55];

function size(path) {
    const [format, width, height] = GdkPixbuf.Pixbuf.get_file_info(path);
    if (!format) throw new Error(`not a picture: ${path}`);
    return [width, height];
}

// The first pixel in rows 0 .. rows-1 for which test(rgb) is true, or null.
function findInBand(path, rows, test) {
    const [width, height] = size(path);
    const at = pixelReaderFromPath(path);
    for (let y = 0; y < Math.min(rows, height); y++) {
        for (let x = 0; x < width; x++) {
            const rgb = at(x, y);
            if (test(rgb)) return {x, y, rgb};
        }
    }
    return null;
}

const readJson = path => JSON.parse(new TextDecoder().decode(GLib.file_get_contents(path)[1]));

const near = (a, b, tolerance) => a.every((v, k) => Math.abs(v - b[k]) <= tolerance);

const [command, ...args] = ARGV;
let status = 0;
switch (command) {
case 'size':
    print(size(args[0]).join(' '));
    break;
case 'pixel':
    print(pixelReaderFromPath(args[0])(Number(args[1]), Number(args[2])).join(' '));
    break;
case 'point': {
    const [w, h, lon, lat] = args.map(Number);
    const geometry = prepareGeometry(syntheticCollection());
    const [x, y] = toScreen(mapTransform(geometry.bounds, w, h), project([lon, lat]));
    print(`${Math.round(x)} ${Math.round(y)}`);
    break;
}
case 'clear-band': {
    const found = findInBand(args[0], Number(args[1]), rgb => !near(rgb, BACKGROUND, 2));
    if (found) {
        print(`# (${found.x}, ${found.y}) is [${found.rgb}], not the background [${BACKGROUND}]`);
        status = 1;
    }
    break;
}
case 'drawn-band': {
    const found = findInBand(args[0], Number(args[1]), rgb => !near(rgb, BACKGROUND, 12));
    if (!found) {
        print(`# the rows 0..${Number(args[1]) - 1} have only the background color`);
        status = 1;
    }
    break;
}
case 'fill-box': {
    // The bounding box of the rows and the columns in which at least half as many
    // pixels have the red fill as in the fullest one: the square. A small red mark (the
    // legend dot) and the markers and the label in the square do not move it.
    const [width, height] = size(args[0]);
    const scale = Number(args[1]);
    const at = pixelReaderFromPath(args[0]);
    const rows = new Array(height).fill(0), columns = new Array(width).fill(0);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (near(at(x, y), RED, 12)) {
                rows[y]++;
                columns[x]++;
            }
        }
    }
    const span = counts => {
        const half = Math.max(...counts) / 2;
        return [counts.findIndex(c => c > 0 && c >= half), counts.findLastIndex(c => c > 0 && c >= half)];
    };
    const [x0, x1] = span(columns), [y0, y1] = span(rows);
    if (x0 < 0 || y0 < 0) {
        print('# no red fill');
        status = 1;
        break;
    }
    // Margins: the pixels between the box and each edge. 0 means that the fill touches
    // the edge, so it can be cut: each margin must be at least 1.
    const margins = [x0, y0, width - 1 - x1, height - 1 - y1];
    const center = [(x0 + x1 + 1) / 2, (y0 + y1 + 1) / 2];
    // mapTransform centers the map horizontally, and vertically in the logical rows
    // 65 .. h-35 (65 + (h - 100 - map height) / 2): 15 logical rows below the center of
    // the output. Here the square is the whole map (tests/lib/fixtures.js).
    const expected = [width / 2, height / 2 + 15 * scale];
    const off = center.map((v, k) => Math.abs(v - expected[k]));
    const ok = margins.every(m => m >= 1) && off.every(d => d <= 2);
    print(`# ${width}x${height}@${scale}: box x ${x0}..${x1}, y ${y0}..${y1}; margins left ${margins[0]}, ` +
        `top ${margins[1]}, right ${margins[2]}, bottom ${margins[3]}; center (${center}), expected ` +
        `(${expected}), off (${off})${ok ? '' : ': FAIL'}`);
    if (!ok) status = 1;
    break;
}
case 'outputs': {
    // One line for each active output, with the size that compositors/*.js gives
    // (physical, after rotation): "<name> <width>x<height>@<scale> <logical x> <logical y>".
    // The code is separate from compositors/*.js, so that the test does not check the
    // parsers with themselves.
    const data = readJson(args[1]);
    let list;
    switch (args[0]) {
    case 'sway':
        list = data.filter(o => o.active && o.current_mode).map(o => {
            const swap = ['90', '270', 'flipped-90', 'flipped-270'].includes(o.transform);
            const {width, height} = o.current_mode;
            return [o.name, swap ? height : width, swap ? width : height, o.scale, o.rect.x, o.rect.y];
        });
        break;
    case 'hyprland':
        // width and height: the mode, before the transform (0-7; odd values turn by 90°).
        list = data.filter(m => !m.disabled).map(m => {
            const swap = m.transform % 2 === 1;
            return [m.name, swap ? m.height : m.width, swap ? m.width : m.height, m.scale, m.x, m.y];
        });
        break;
    case 'niri':
        list = Object.values(data).filter(o => o.logical && o.current_mode !== null).map(o => {
            const swap = ['90', '270', 'Flipped90', 'Flipped270'].includes(o.logical.transform);
            const {width, height} = o.modes[o.current_mode];
            return [o.name, swap ? height : width, swap ? width : height, o.logical.scale, o.logical.x, o.logical.y];
        });
        break;
    default:
        throw new Error(`unknown compositor: ${args[0]}`);
    }
    list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (const [name, width, height, scale, x, y] of list)
        print(`${name} ${width}x${height}@${scale} ${x} ${y}`);
    break;
}
case 'reserved-top': {
    // hyprctl -j monitors: "reserved" is [left, top, right, bottom] in logical pixels.
    for (const m of readJson(args[0]).filter(m => !m.disabled))
        print(`${m.name} ${Array.isArray(m.reserved) ? m.reserved[1] : 0}`);
    break;
}
case 'band-height': {
    // The first row from the top in which every 8th pixel of the screenshot is within 12 of
    // the picture. The two files must have the same size.
    const [pw, ph] = size(args[0]), [sw, sh] = size(args[1]);
    if (pw !== sw || ph !== sh) throw new Error(`the sizes differ: ${pw}x${ph} and ${sw}x${sh}`);
    const picture = pixelReaderFromPath(args[0]), screen = pixelReaderFromPath(args[1]);
    let y = 0;
    for (; y < sh; y++) {
        let same = true;
        for (let x = 0; x < sw && same; x += 8) same = near(picture(x, y), screen(x, y), 12);
        if (same) break;
    }
    print(String(y));
    break;
}
case 'bar-zone': {
    // From get_outputs and get_workspaces: "<name> <rows>" for each active output, the
    // logical rows at the top that a layer-shell exclusive zone (a bar) takes.
    const workspaces = readJson(args[1]);
    for (const o of readJson(args[0]).filter(o => o.active)) {
        const ws = workspaces.find(w => w.output === o.name && w.visible);
        print(`${o.name} ${ws ? ws.rect.y - o.rect.y : 0}`);
    }
    break;
}
case 'banner': {
    // Points on the edges (2 px in) and the title text of updater/banner.js in the middle
    // 1200x360 box.
    const [width, height] = size(args[0]);
    const at = pixelReaderFromPath(args[0]);
    const edges = [];
    for (const fx of [0, 0.25, 0.5, 0.75, 1]) {
        for (const fy of [0, 1]) edges.push([Math.round(fx * (width - 5)) + 2, fy ? height - 3 : 2]);
        edges.push([fx ? width - 3 : 2, Math.round(fx * (height - 5)) + 2]);
    }
    const bad = edges.filter(([x, y]) => !near(at(x, y), BACKGROUND, 12));
    let title = 0;
    const left = Math.max(0, Math.floor(width / 2 - 600)), top = Math.max(0, Math.floor(height / 2 - 180));
    for (let y = top; y < Math.min(height, top + 360); y += 2) {
        for (let x = left; x < Math.min(width, left + 1200); x += 2)
            if (near(at(x, y), [0xf2, 0xc8, 0x79], 12)) title++;
    }
    const first = bad.length ? `; first: (${bad[0]}) is [${at(...bad[0])}]` : '';
    print(`# ${width}x${height}: ${edges.length - bad.length}/${edges.length} edge points are the background${first}; ` +
        `${title} title pixels in the middle`);
    if (bad.length || title < 50) status = 1;
    break;
}
case 'picture': {
    const state = readJson(args[0]);
    const monitor = (state.monitors ?? []).find(m => m.name === args[1]);
    const path = monitor && state.pictures?.[`${monitor.width}x${monitor.height}@${monitor.scale}`];
    if (typeof path === 'string') print(path);
    else status = 1;
    break;
}
case 'state': {
    // The value at a key path, for example "wanted HEADLESS-1".
    let value = readJson(args[0]);
    for (const key of args.slice(1)) value = value?.[key];
    print(JSON.stringify(value ?? null));
    break;
}
default:
    printerr('usage: probe.js size|pixel|point|clear-band|drawn-band|fill-box|state|outputs|bar-zone|reserved-top|band-height|banner|picture ...');
    status = 2;
}
System.exit(status);
