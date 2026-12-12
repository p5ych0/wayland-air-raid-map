// SPDX-License-Identifier: MIT
// Helper for install.sh: gjs -m updater/own-picture.js <saved.json> <folder>...
// install-cli.js uses ownTest for the restore.
// Exit 10: a saved output shows a file in one of the folders (a picture of the
// program). Exit 11: no saved output does. Any other status is an error.
// Both sides are compared after canonicalPath(): a folder can be a symbolic link, and
// hyprpaper reports the resolved path (backends/hyprpaper.js).
import GLib from 'gi://GLib';
import System from 'system';
import {canonicalPath} from './paths.js';

const OURS = 10, NOT_OURS = 11, ERROR = 2;

function inside(file, folder) {
    return file === folder || file.startsWith(folder.endsWith('/') ? folder : `${folder}/`);
}

// A test for the files of the program: true if the path is in one of the folders.
export function ownTest(folders) {
    const dirs = folders.map(canonicalPath);
    return path => typeof path === 'string' && path !== '' && dirs.some(dir => inside(canonicalPath(path), dir));
}

function main([path, ...folders]) {
    const saved = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(path)[1]));
    const outputs = saved !== null && typeof saved === 'object' ? saved.outputs ?? {} : {};
    return Object.values(outputs).some(ownTest(folders)) ? OURS : NOT_OURS;
}

// install-cli.js imports ownTest; only a run of this file checks a saved file.
if (System.programInvocationName.endsWith('own-picture.js')) {
    let status = ERROR;
    try {
        status = main(System.programArgs);
    } catch (e) {
        printerr(`wayland-air-raid-map: own-picture: ${e && e.message !== undefined ? e.message : e}`);
    }
    System.exit(status);
}
