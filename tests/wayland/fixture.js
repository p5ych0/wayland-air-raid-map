// SPDX-License-Identifier: MIT
// Writes the files of tests/lib/fixture-server.js for the Wayland scenarios, so that
// every run draws the same map without NEPTUN (adapted from
// gnome-air-raid-map 0.1.1 tests/gnome/scenarios/fixture.js).
// Usage: gjs -m fixture.js <dir> [same | flip]
// The map is the synthetic square of tests/lib/fixtures.js with the synthetic threats.
// The server sends alerts-a.json and alerts-b.json in turn, one for each request.
// - same (default): both files have a red alert on the square. Every run draws the
//   same alerts.
// - flip: alerts-b.json has a yellow alert. Each run then draws the other color.
import GLib from 'gi://GLib';
import System from 'system';
import {syntheticCollection, syntheticThreats} from '../lib/fixtures.js';

const [dir, mode = 'same'] = ARGV;
if (!dir || !['same', 'flip'].includes(mode)) {
    printerr('usage: fixture.js <dir> [same | flip]');
    System.exit(2);
}
const write = (name, text) => GLib.file_set_contents(GLib.build_filenamev([dir, name]), text);

GLib.mkdir_with_parents(dir, 0o755);
const square = JSON.stringify(syntheticCollection());
write('oblasts.geojson', square);
write('raions.geojson', square);
write('alerts-a.json', JSON.stringify({oblasts: [{key: 'test', level: 'red'}], raions: []}));
write('alerts-b.json', JSON.stringify({oblasts: [{key: 'test', level: mode === 'flip' ? 'yellow' : 'red'}], raions: []}));
write('threats.json', JSON.stringify({threats: syntheticThreats()}));
