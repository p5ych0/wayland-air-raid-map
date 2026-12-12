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
//   state <state.json> <key...>   -> the JSON of the value at the key path (null if none)
//   outputs <get_outputs.json>    -> "<name> <W>x<H>@<scale> <x> <y>" for each active output
//   bar-zone <outputs.json> <workspaces.json>
//                                 -> "<name> <rows>": the logical rows of a top bar zone
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import System from 'system';
import {prepareGeometry, project} from '../../core/mapdata.js';
import {mapTransform, toScreen} from '../../core/render.js';
import {syntheticCollection} from '../lib/fixtures.js';
import {pixelReaderFromPath} from '../lib/pixels.js';

const BACKGROUND = [0x0e, 0x17, 0x22];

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
case 'outputs': {
    // From `swaymsg -r -t get_outputs`: one line for each active output, with the size
    // that compositors/sway.js gives (physical, after rotation):
    // "<name> <width>x<height>@<scale> <logical x> <logical y>".
    for (const o of readJson(args[0]).filter(o => o.active && o.current_mode)) {
        const swap = ['90', '270', 'flipped-90', 'flipped-270'].includes(o.transform);
        const {width, height} = o.current_mode;
        print(`${o.name} ${swap ? height : width}x${swap ? width : height}@${o.scale} ${o.rect.x} ${o.rect.y}`);
    }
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
case 'state': {
    // The value at a key path, for example "wanted HEADLESS-1".
    let value = readJson(args[0]);
    for (const key of args.slice(1)) value = value?.[key];
    print(JSON.stringify(value ?? null));
    break;
}
default:
    printerr('usage: probe.js size|pixel|point|clear-band|drawn-band|state|outputs|bar-zone ...');
    status = 2;
}
System.exit(status);
