// SPDX-License-Identifier: MIT
import {makeAwww} from './awww.js';
import {checkHyprpaper, REPLACED_DETAIL} from './hyprpaper-check.js';
import {hyprpaper} from './hyprpaper.js';

// 'compositor/backend' pairs that are turned off in this version. No pair is turned off.
// hyprland/hyprpaper is on: resolveHyprpaper refuses a hyprpaper 0.8.5, which makes a new
// surface at each change (docs/decisions/2026-12-12-backend-update-method.md), unless
// the user accepts the fade.
export const BACKEND_DISABLED = new Set();

const DISPLAY = {hyprland: 'Hyprland', sway: 'Sway', niri: 'niri'};

// The supported programs: the process to start, the backend name, and its compositors.
const PROGRAMS = [
    {process: 'awww-daemon', backend: 'awww', compositors: ['hyprland', 'sway', 'niri']},
    {process: 'hyprpaper', backend: 'hyprpaper', compositors: ['hyprland']},
];

// Why a pair is turned off, for the refusal message.
const DISABLED_REASON = {};

const SWAYBG = 'swaybg is not supported: it cannot change the picture without a restart. Use awww instead. Run ./install.sh for the steps.';

// The programs with at least one pair that is not turned off, with those compositors.
function enabledPrograms(disabled) {
    return PROGRAMS
        .map(p => ({...p, compositors: p.compositors.filter(c => !disabled.has(`${c}/${p.backend}`))}))
        .filter(p => p.compositors.length > 0);
}

function noneMessage(disabled) {
    const list = enabledPrograms(disabled)
        .map(p => `${p.process} (${p.compositors.map(c => DISPLAY[c]).join(', ')})`);
    return `No supported wallpaper program runs. Start ${list.join(' or ')}.`;
}

function useMessage(disabled) {
    return `Use ${enabledPrograms(disabled).map(p => p.backend).join(' or ')}.`;
}

// hyprpaper on a compositor other than Hyprland. While hyprland/hyprpaper is turned off,
// hyprpaper is not supported anywhere.
function hyprpaperElsewhereMessage(disabled, display) {
    return disabled.has('hyprland/hyprpaper')
        ? 'hyprpaper is not supported in this version. Use awww (start awww-daemon). See the README.'
        : `hyprpaper is supported only on Hyprland. Use awww on ${display}.`;
}

function disabledMessage(pair, backendName, display) {
    const reason = DISABLED_REASON[pair];
    return reason
        ? `${backendName} on ${display} is not supported in this version: ${reason}. See the README.`
        : `${backendName} on ${display} is not supported in this version. See the README.`;
}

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
            throw new Error(hyprpaperElsewhereMessage(disabled, display));
        backend = hyprpaper;
    }
    if (backend === null) {
        if (names.has('swaybg'))
            throw new Error(SWAYBG);
        for (const other of ['mpvpaper', 'wpaperd']) {
            if (names.has(other))
                throw new Error(`${other} is not supported. ${useMessage(disabled)}`);
        }
        // noProgram: updater/main.js waits for the program at the start of a session.
        throw Object.assign(new Error(noneMessage(disabled)), {noProgram: true});
    }
    const pair = `${compositorName}/${backend.name}`;
    if (disabled.has(pair))
        throw new Error(disabledMessage(pair, backend.name, display));
    return backend;
}

// The message when the hyprpaper has no in-place fix and the user did not accept the fade.
// detail comes from checkHyprpaper, for example 'hyprpaper 0.8.5' or 'hyprpaper-git 0.8.5.r3'.
// An old hyprpaper-git is installed already: the user must update it, not install it.
// A hyprpaper that was updated but not restarted runs the old binary: the user must restart it.
const fadeRefusal = detail => `${detail} shows a short fade at each change of the map. ` + (detail === REPLACED_DETAIL
    ? 'Restart hyprpaper (log out and in) and run ./install.sh again. Or run ./install.sh --allow-hyprpaper-fade ' +
      'to accept the fade; or use awww (start awww-daemon). See the README.'
    : 'Choose one: ' + (detail.startsWith('hyprpaper-git')
        ? 'update hyprpaper-git from the AUR to 0.8.5.r6 or later'
        : 'install hyprpaper-git from the AUR') +
    ', or wait for a hyprpaper release after 0.8.5; ' +
    'run ./install.sh --allow-hyprpaper-fade to accept the fade; or use awww (start awww-daemon). See the README.');

// Returns the backend to use. A backend other than hyprpaper does not change. Every
// hyprpaper has the label mode unchanged (hyprpaper.js), so the picture changes only when
// the data changes. A hyprpaper with the in-place fix can show one black frame at a change
// (docs/decisions/2026-12-12-backend-update-method.md); it is returned as it is and needs
// no flag. A hyprpaper without the fix is used only when allowFade is true (fewer fades).
// fadeDetail and fadeCached come from the check. Otherwise it throws the refusal.
// checkOptions go to check (checkHyprpaper: identity, pid, procDir, cacheFile, readFile, writeFile).
export async function resolveHyprpaper(backend, {runner, allowFade, check = checkHyprpaper, checkOptions}) {
    if (backend.name !== 'hyprpaper') return backend;
    const {fixed, detail, cached} = await check(runner, checkOptions);
    if (fixed) return backend;
    if (!allowFade) throw new Error(fadeRefusal(detail));
    return {...backend, fade: true, fadeDetail: detail, fadeCached: cached === true};
}

// The programs that draw a background surface next to awww. awww is chosen when one of
// them runs too, but the compositor draws a background surface that is made later above
// an earlier one. In the Sway test container, swaybg covered awww after "swaymsg reload"
// (Sway starts swaybg again) and when swaybg started after awww-daemon
// (docs/decisions/2026-12-12-backend-update-method.md). hyprpaper makes new surfaces too.
const COVERING = ['swaybg', 'hyprpaper'];

// The programs of COVERING that run next to the chosen awww backend (awww or swww).
export function coveringPrograms(backend, names) {
    return backend.name === 'awww' ? COVERING.filter(name => names.has(name)) : [];
}

// One warning line for each program of coveringPrograms, with the steps to stop it.
// install.sh prints the steps with the config file path.
export function coverWarnings(compositorName, backend, names) {
    const display = DISPLAY[compositorName] ?? compositorName;
    return coveringPrograms(backend, names).map(name => (name === 'swaybg'
        ? 'swaybg runs too: it covers the map of awww when it starts after awww-daemon (Sway starts it again at each ' +
          `reload). Remove the line that starts swaybg from the ${display} config (in Sway: the "output * bg" line), ` +
          `then stop swaybg: ${compositorName === 'sway' ? 'swaymsg reload' : 'pkill -x swaybg'}. ./install.sh prints the steps.`
        : `hyprpaper runs too: it can cover the map of awww. Remove the line that starts hyprpaper from the ${display} ` +
          'config, then stop hyprpaper: pkill -x hyprpaper. ./install.sh prints the steps.'));
}
