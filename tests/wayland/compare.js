// SPDX-License-Identifier: MIT
// Checks that a screenshot of one output shows the wallpaper picture of that output
// 1:1: the whole picture, not cut, not stretched, not moved (spec 5.5, GNOME spec 5.6).
// Adapted from gnome-air-raid-map 0.1.1 tests/gnome/compare.js, with the same rules.
// Usage: gjs -m tests/wayland/compare.js [--skip-top <px>] <picture.png> <screen.png>
// screen.png: `grim -o <output>`, in physical pixels.
// --skip-top: the screenshot rows above <px> are not sampled (a status bar covers them).
//
// The picture must have the size of the screenshot: the updater draws one picture for
// each output at its physical size, and the wallpaper program shows it 1:1. The check
// samples a 5 x 5 grid over the screenshot (below --skip-top). It prints
// "match <matches>/25", and a "#" line for each sample that does not match. Exit 1 if a
// sample does not match or the sizes differ. It also checks every 16th pixel in x and y
// with the same rule and prints "dense <matches>/<samples>" (added for Wayland).
//
// A sample matches if each channel of the screenshot pixel is at most 12 outside the
// range of the picture pixels in the footprint of the screen pixel, plus one pixel on
// each side. In a flat area this is the plain rule "differs by 12 or less". Near an
// edge it accepts filtering, but not a shift of more than one pixel.
import GdkPixbuf from 'gi://GdkPixbuf';
import System from 'system';
import {pixelReaderFromPath} from '../lib/pixels.js';

const TOLERANCE = 12, GRID = 5, DENSE = 16;

const args = [...ARGV];
let skipTop = 0;
if (args[0] === '--skip-top') {
    skipTop = Number(args[1]);
    args.splice(0, 2);
}
if (args.length !== 2 || !(skipTop >= 0)) {
    printerr('usage: compare.js [--skip-top <px>] <picture.png> <screen.png>');
    System.exit(2);
}
const [picturePath, screenPath] = args;

function image(path) {
    const [format, width, height] = GdkPixbuf.Pixbuf.get_file_info(path);
    if (!format) throw new Error(`not a picture: ${path}`);
    return {width, height, at: pixelReaderFromPath(path)};
}

const picture = image(picturePath), screen = image(screenPath);
if (picture.width !== screen.width || picture.height !== screen.height) {
    print(`# picture ${picture.width}x${picture.height} is not the screen size ${screen.width}x${screen.height}`);
    print(`match 0/${GRID * GRID}`);
    System.exit(1);
}
if (skipTop >= screen.height) {
    print(`# --skip-top ${skipTop} leaves no rows of the ${screen.height}-row screen`);
    System.exit(2);
}

const clamp = (v, max) => Math.min(Math.max(v, 0), max - 1);

// The range of each channel in the picture over the box of half-size r around (x, y).
function pictureRange(x, y, r) {
    const lo = [255, 255, 255], hi = [0, 0, 0];
    for (let py = clamp(Math.floor(y - r), picture.height); py <= clamp(Math.floor(y + r), picture.height); py++) {
        for (let px = clamp(Math.floor(x - r), picture.width); px <= clamp(Math.floor(x + r), picture.width); px++) {
            const rgb = picture.at(px, py);
            for (let k = 0; k < 3; k++) {
                lo[k] = Math.min(lo[k], rgb[k]);
                hi[k] = Math.max(hi[k], rgb[k]);
            }
        }
    }
    return {lo, hi};
}

// One screen pixel is one picture pixel: the footprint is the pixel, plus one on each side.
const reach = 1.5;
const matchesAt = (x, y) => {
    const shown = screen.at(x, y);
    const {lo, hi} = pictureRange(x + 0.5, y + 0.5, reach);
    return {ok: shown.every((v, k) => v >= lo[k] - TOLERANCE && v <= hi[k] + TOLERANCE), shown, lo, hi};
};

let matches = 0;
for (let j = 0; j < GRID; j++) {
    for (let i = 0; i < GRID; i++) {
        const x = Math.floor((i + 0.5) * screen.width / GRID);
        const y = Math.floor(skipTop + (j + 0.5) * (screen.height - skipTop) / GRID);
        const {ok, shown, lo, hi} = matchesAt(x, y);
        if (ok) matches++;
        else print(`# screen (${x}, ${y}) is [${shown}], picture is [${lo}]..[${hi}]`);
    }
}
print(`match ${matches}/${GRID * GRID}`);

// Added for Wayland: the 5 x 5 grid often falls on the flat background, so a picture
// that is moved or cut could pass it. The same rule on every DENSE-th pixel finds that.
let dense = 0, denseBad = 0;
for (let y = skipTop + (DENSE >> 1); y < screen.height; y += DENSE) {
    for (let x = DENSE >> 1; x < screen.width; x += DENSE) {
        dense++;
        const {ok, shown, lo, hi} = matchesAt(x, y);
        if (!ok && ++denseBad <= 5)
            print(`# dense: screen (${x}, ${y}) is [${shown}], picture is [${lo}]..[${hi}]`);
    }
}
print(`dense ${dense - denseBad}/${dense}`);
System.exit(matches === GRID * GRID && denseBad === 0 ? 0 : 1);
