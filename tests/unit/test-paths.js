// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {test, run, assertEqual, assertThrows} from '../lib/assert.js';
import {canonicalPath} from '../../updater/paths.js';
import {removeTree} from '../lib/files.js';

const tmp = GLib.dir_make_tmp('paths-test-XXXXXX');
const p = (...parts) => GLib.build_filenamev([tmp, ...parts]);
const link = (target, at) => Gio.File.new_for_path(at).make_symbolic_link(target, null);
GLib.mkdir_with_parents(p('real', 'sub'), 0o755);
GLib.file_set_contents(p('real', 'sub', 'a.png'), 'x');
link(p('real'), p('dirlink'));
link('real/sub', p('rel'));
link('../sub', p('real', 'sub', 'up'));
link('loop2', p('loop1'));
link('loop1', p('loop2'));
const real = GLib.canonicalize_filename(tmp, null);

test('a plain path stays', () => assertEqual(canonicalPath(p('real', 'sub', 'a.png')), `${real}/real/sub/a.png`));
test('a symlinked directory resolves', () => assertEqual(canonicalPath(p('dirlink', 'sub', 'a.png')), `${real}/real/sub/a.png`));
test('a relative symlink resolves', () => assertEqual(canonicalPath(p('rel', 'a.png')), `${real}/real/sub/a.png`));
test('a relative link with .. resolves', () => assertEqual(canonicalPath(p('real', 'sub', 'up', 'a.png')), `${real}/real/sub/a.png`));
test('. and .. are removed', () => assertEqual(canonicalPath(p('real', '.', 'sub', '..', 'sub', 'a.png')), `${real}/real/sub/a.png`));
test('a missing component keeps the rest as is', () =>
    assertEqual(canonicalPath(p('dirlink', 'none', 'x', '..', 'y.png')), `${real}/real/none/x/../y.png`));
test('a loop throws after too many hops', () => assertThrows(() => canonicalPath(p('loop1', 'a.png'))));
test('a loop error says so', () => {
    try {
        canonicalPath(p('loop1'));
    } catch (e) {
        assertEqual(/Too many/.test(e.message), true);
        return;
    }
    throw new Error('expected a throw');
});

run();
removeTree(tmp);
