// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';

const MAX_HOPS = 40;

// The absolute path with every symbolic link resolved, like std::filesystem::canonical.
// When a component does not exist, the rest of the path is appended as it is.
export function canonicalPath(path) {
    const todo = (path.startsWith('/') ? path : GLib.build_filenamev([GLib.get_current_dir(), path]))
        .split('/').filter(part => part !== '');
    const done = [];
    let hops = 0;
    while (todo.length > 0) {
        const part = todo.shift();
        if (part === '.') continue;
        if (part === '..') {
            done.pop();
            continue;
        }
        const here = `/${[...done, part].join('/')}`;
        if (!GLib.file_test(here, GLib.FileTest.EXISTS | GLib.FileTest.IS_SYMLINK)) {
            return `/${[...done, part, ...todo].join('/')}`;
        }
        if (GLib.file_test(here, GLib.FileTest.IS_SYMLINK)) {
            if (++hops > MAX_HOPS) throw new Error(`Too many symbolic links: ${path}`);
            const target = GLib.file_read_link(here);
            if (target.startsWith('/')) done.length = 0;
            todo.unshift(...target.split('/').filter(piece => piece !== ''));
            continue;
        }
        done.push(part);
    }
    return `/${done.join('/')}`;
}
