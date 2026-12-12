// SPDX-License-Identifier: MIT
import {makeAwww} from './awww.js';
import {hyprpaper} from './hyprpaper.js';

// 'compositor/backend' pairs that are turned off in this version.
export const BACKEND_DISABLED = new Set();

const DISPLAY = {hyprland: 'Hyprland', sway: 'Sway', niri: 'niri'};

const NONE = 'No supported wallpaper program runs. Start awww-daemon (Hyprland, Sway, niri) or hyprpaper (Hyprland).';
const SWAYBG = 'swaybg is not supported: it cannot change the picture without a restart. Use awww instead. Run ./install.sh for the steps.';

// names: the process names (Set). Returns the backend for the program that runs.
export function detectBackend(compositorName, names, disabled = BACKEND_DISABLED) {
    const display = DISPLAY[compositorName] ?? compositorName;
    let backend = null;
    if (names.has('awww-daemon'))
        backend = makeAwww('awww');
    else if (names.has('swww-daemon'))
        backend = makeAwww('swww');
    else if (names.has('hyprpaper')) {
        if (compositorName !== 'hyprland')
            throw new Error(`hyprpaper is supported only on Hyprland. Use awww on ${display}.`);
        backend = hyprpaper;
    }
    if (backend === null) {
        if (names.has('swaybg'))
            throw new Error(SWAYBG);
        for (const other of ['mpvpaper', 'wpaperd']) {
            if (names.has(other))
                throw new Error(`${other} is not supported. Use awww or hyprpaper.`);
        }
        throw new Error(NONE);
    }
    if (disabled.has(`${compositorName}/${backend.name}`))
        throw new Error(`${backend.name} on ${display} is not supported in this version. See the README.`);
    return backend;
}
