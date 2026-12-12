// SPDX-License-Identifier: MIT
// The failure banner (spec 5.7). The install draws it once. When a run fails, the
// failure unit (failed.sh) shows it in the middle of each monitor, on #0e1722.
// hyprpaper 0.8.5 has no fill color: "contain" fills the rest of the monitor with black.
// So the install also draws the banner at the full size of each monitor
// (banner-<W>x<H>.png, physical pixels after rotation), and failed.sh shows that file
// with "cover".
// As a script: gjs -m updater/banner.js <out.png> [<W>x<H> ...]
//   draws <out.png> (1200x360) and one banner-<W>x<H>.png in the same folder for each
//   size. A bad size (not <W>x<H>, 0, or more pixels than the picture cap) gives exit 2,
//   and nothing is drawn.
import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import PangoCairo from 'gi://PangoCairo';
import System from 'system';
import {parseColor, parseFont} from '../core/canvas.js';
import {PIXEL_CAP} from '../core/layout.js';
import {removeFile, renameFile, writePng} from './writer.js';

const WIDTH = 1200, HEIGHT = 360;
// The map background (core/render.js) and the primary-color of the failure unit.
const BACKGROUND = '#0e1722';
const LINES = [
    {text: 'НЕ ОНОВЛЮЄТЬСЯ', font: '700 34px sans-serif', color: '#f2c879'},
    {text: 'Дані на шпалерах можуть бути застарілими', font: '400 20px sans-serif', color: '#e6edf5'},
    {text: 'Дотримуйтеся офіційних сигналів тривоги.', font: '400 20px sans-serif', color: '#a8bdcf'},
];
// The space below the title and below the second line.
const GAPS = [18, 6];

function setColor(cr, css) {
    const [r, g, b, a] = parseColor(css);
    cr.setSourceRGBA(r, g, b, a);
}

// The file name of the full-size banner for a monitor of width x height physical pixels.
export function bannerName(width, height) {
    return `banner-${width}x${height}.png`;
}

// Draws the banner as a PNG at path: 1200x360, or the 1200x360 banner in the middle of
// a width x height picture on the same background. It writes path.tmp and renames it over
// path, so the wallpaper program never shows a half-written banner. Throws if it cannot
// write the file.
export function drawBanner(path, {width = WIDTH, height = HEIGHT} = {}) {
    const surface = new Cairo.ImageSurface(Cairo.Format.RGB24, width, height);
    const cr = new Cairo.Context(surface);
    try {
        setColor(cr, BACKGROUND);
        cr.paint();
        // Whole pixels: the text is the same as in the small banner.
        cr.translate(Math.floor((width - WIDTH) / 2), Math.floor((height - HEIGHT) / 2));
        const layouts = LINES.map(({text, font}) => {
            const layout = PangoCairo.create_layout(cr);
            layout.set_font_description(parseFont(font));
            layout.set_text(text, -1);
            return layout;
        });
        // The top of each line, from the top of the first line.
        const extents = layouts.map(layout => layout.get_pixel_extents());
        const tops = [];
        let y = 0;
        extents.forEach(([, logical], i) => {
            tops.push(y);
            y += logical.height + (GAPS[i] ?? 0);
        });
        // Center the visible text, not the line boxes: the capital title has
        // empty space above it, and the last line has descenders below it.
        const last = extents.length - 1;
        const inkTop = tops[0] + extents[0][0].y;
        const inkBottom = tops[last] + extents[last][0].y + extents[last][0].height;
        const offset = Math.round((HEIGHT - inkTop - inkBottom) / 2);
        // Filled glyph outlines, as in core/render.js: grayscale antialiasing.
        layouts.forEach((layout, i) => {
            cr.newPath();
            cr.moveTo(Math.round((WIDTH - extents[i][1].width) / 2), offset + tops[i]);
            PangoCairo.layout_path(cr, layout);
            setColor(cr, LINES[i].color);
            cr.fill();
        });

        const temporary = `${path}.tmp`;
        try {
            writePng(surface, temporary);
            renameFile(temporary, path);
        } catch (e) {
            try {
                removeFile(temporary);
            } catch (removeError) {
                logError(removeError);
            }
            throw e;
        }
    } finally {
        cr.$dispose();
        surface.finish();
    }
}

const isMain = Gio.File.new_for_uri(import.meta.url)
    .equal(Gio.File.new_for_commandline_arg(System.programInvocationName));
// '<W>x<H>' to [W, H]; null if it is not a size that a picture can have.
function parseSize(text) {
    const match = /^([1-9][0-9]{0,5})x([1-9][0-9]{0,5})$/.exec(text);
    if (!match) return null;
    const [width, height] = [Number(match[1]), Number(match[2])];
    return width * height <= PIXEL_CAP ? [width, height] : null;
}

if (isMain) {
    const [out, ...sizeArgs] = ARGV;
    const sizes = sizeArgs.map(parseSize);
    const bad = sizeArgs.find((_, i) => sizes[i] === null);
    if (!out || bad !== undefined) {
        printerr('usage: gjs -m updater/banner.js <out.png> [<W>x<H> ...]');
        if (bad !== undefined) printerr(`wayland-air-raid-map: not a banner size: ${bad}`);
        System.exit(2);
    }
    try {
        drawBanner(out);
        const dir = GLib.path_get_dirname(out);
        for (const name of new Set(sizes.map(([width, height]) => bannerName(width, height)))) {
            const [width, height] = parseSize(name.slice('banner-'.length, -'.png'.length));
            drawBanner(GLib.build_filenamev([dir, name]), {width, height});
        }
    } catch (e) {
        printerr(`wayland-air-raid-map: cannot draw the banner: ${e && e.message !== undefined ? e.message : e}`);
        System.exit(1);
    }
}
