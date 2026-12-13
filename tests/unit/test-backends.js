// SPDX-License-Identifier: MIT
import {test, run, assertDeepEqual, assertEqual, assertTrue} from '../lib/assert.js';
import {coverWarnings, coveringPrograms, detectBackend, resolveHyprpaper, BACKEND_DISABLED} from '../../backends/index.js';

const names = (...list) => new Set(list);
const HYPRPAPER_ON_HYPRLAND = new Set(['hyprland/hyprpaper']);
const message = fn => {
    try {
        fn();
    } catch (e) {
        return e.message;
    }
    return null;
};

test('no daemon names supported programs', () => {
    assertEqual(message(() => detectBackend('sway', names('bash'), new Set())),
        'No supported wallpaper program runs. Start awww-daemon (Hyprland, Sway, niri) or hyprpaper (Hyprland).');
});
test('no daemon on Hyprland names awww-daemon and hyprpaper', () => {
    assertEqual(message(() => detectBackend('hyprland', names('bash'))),
        'No supported wallpaper program runs. Start awww-daemon (Hyprland, Sway, niri) or hyprpaper (Hyprland).');
});
test('no daemon: the message names only the pairs that are not turned off', () => {
    assertEqual(message(() => detectBackend('sway', names('bash'), HYPRPAPER_ON_HYPRLAND)),
        'No supported wallpaper program runs. Start awww-daemon (Hyprland, Sway, niri).');
    assertEqual(message(() => detectBackend('sway', names('bash'), new Set(['sway/awww']))),
        'No supported wallpaper program runs. Start awww-daemon (Hyprland, niri) or hyprpaper (Hyprland).');
});
test('swaybg message', () => {
    assertEqual(message(() => detectBackend('sway', names('swaybg'))),
        'swaybg is not supported: it cannot change the picture without a restart. Use awww instead. Run ./install.sh for the steps.');
});
test('mpvpaper message', () => {
    assertEqual(message(() => detectBackend('niri', names('mpvpaper'), new Set())), 'mpvpaper is not supported. Use awww or hyprpaper.');
    assertEqual(message(() => detectBackend('niri', names('wpaperd'), new Set())), 'wpaperd is not supported. Use awww or hyprpaper.');
});
test('mpvpaper message names only the programs that are not turned off', () => {
    assertEqual(message(() => detectBackend('niri', names('mpvpaper'), HYPRPAPER_ON_HYPRLAND)), 'mpvpaper is not supported. Use awww.');
    assertEqual(message(() => detectBackend('niri', names('wpaperd'), HYPRPAPER_ON_HYPRLAND)), 'wpaperd is not supported. Use awww.');
});
test('swaybg is reported before mpvpaper', () => {
    assertEqual(message(() => detectBackend('sway', names('mpvpaper', 'swaybg'))).startsWith('swaybg is not supported'), true);
});
test('hyprpaper on sway refused', () => {
    assertEqual(message(() => detectBackend('sway', names('hyprpaper'))),
        'hyprpaper is supported only on Hyprland. Use awww on Sway.');
    assertEqual(message(() => detectBackend('sway', names('hyprpaper'), new Set())),
        'hyprpaper is supported only on Hyprland. Use awww on Sway.');
    assertEqual(message(() => detectBackend('niri', names('hyprpaper'), new Set())),
        'hyprpaper is supported only on Hyprland. Use awww on niri.');
});
test('hyprpaper on sway refused while hyprpaper is turned off on Hyprland', () => {
    for (const compositor of ['sway', 'niri']) {
        assertEqual(message(() => detectBackend(compositor, names('hyprpaper'), HYPRPAPER_ON_HYPRLAND)),
            'hyprpaper is not supported in this version. Use awww (start awww-daemon). See the README.');
    }
});
test('hyprpaper on hyprland', () => {
    assertEqual(detectBackend('hyprland', names('hyprpaper'), new Set()).name, 'hyprpaper');
});
test('awww is chosen over hyprpaper', () => {
    assertEqual(detectBackend('hyprland', names('hyprpaper', 'awww-daemon')).name, 'awww');
});
test('awww is chosen over swaybg', () => {
    assertEqual(detectBackend('sway', names('swaybg', 'awww-daemon')).name, 'awww');
});
test('swww fallback', async () => {
    const backend = detectBackend('sway', names('swww-daemon'));
    assertEqual(backend.name, 'awww');
    const calls = [];
    await backend.show({run: async argv => {
        calls.push(argv[0]);
        return {status: 0, stdout: '', stderr: ''};
    }}, new Map([['A', '/a.png']]));
    assertEqual(calls[0], 'swww');
});
test('awww-daemon uses the awww binary', async () => {
    const calls = [];
    await detectBackend('sway', names('awww-daemon')).show({run: async argv => {
        calls.push(argv[0]);
        return {status: 0, stdout: '', stderr: ''};
    }}, new Map([['A', '/a.png']]));
    assertEqual(calls[0], 'awww');
});
test('disabled pair refused', () => {
    assertEqual(message(() => detectBackend('hyprland', names('hyprpaper'), HYPRPAPER_ON_HYPRLAND)),
        'hyprpaper on Hyprland is not supported in this version. See the README.');
    assertEqual(message(() => detectBackend('niri', names('awww-daemon'), new Set(['niri/awww']))),
        'awww on niri is not supported in this version. See the README.');
});
// awww is chosen, but a background surface that is made later is drawn above it: Sway
// starts swaybg again at each reload (docs/decisions/2026-12-12-backend-update-method.md).
test('coveringPrograms: swaybg and hyprpaper next to awww', () => {
    const awww = detectBackend('sway', names('awww-daemon'));
    assertDeepEqual(coveringPrograms(awww, names('awww-daemon')), []);
    assertDeepEqual(coveringPrograms(awww, names('awww-daemon', 'swaybg', 'hyprpaper', 'mpvpaper')), ['swaybg', 'hyprpaper']);
    assertDeepEqual(coveringPrograms(detectBackend('sway', names('swww-daemon')), names('swww-daemon', 'swaybg')), ['swaybg']);
    assertDeepEqual(coveringPrograms(detectBackend('hyprland', names('hyprpaper'), new Set()), names('hyprpaper', 'swaybg')), []);
});
test('coverWarnings: one line for each program, with the steps', () => {
    const awww = detectBackend('sway', names('awww-daemon'));
    assertDeepEqual(coverWarnings('sway', awww, names('awww-daemon', 'swaybg')), [
        'swaybg runs too: it covers the map of awww when it starts after awww-daemon (Sway starts it again at each ' +
        'reload). Remove the line that starts swaybg from the Sway config (in Sway: the "output * bg" line), then ' +
        'stop swaybg: swaymsg reload. ./install.sh prints the steps.']);
    assertDeepEqual(coverWarnings('niri', awww, names('awww-daemon', 'swaybg')), [
        'swaybg runs too: it covers the map of awww when it starts after awww-daemon (Sway starts it again at each ' +
        'reload). Remove the line that starts swaybg from the niri config (in Sway: the "output * bg" line), then ' +
        'stop swaybg: pkill -x swaybg. ./install.sh prints the steps.']);
    assertDeepEqual(coverWarnings('hyprland', awww, names('awww-daemon', 'hyprpaper')), [
        'hyprpaper runs too: it can cover the map of awww. Remove the line that starts hyprpaper from the Hyprland ' +
        'config, then stop hyprpaper: pkill -x hyprpaper. ./install.sh prints the steps.']);
    assertDeepEqual(coverWarnings('hyprland', awww, names('awww-daemon')), []);
});
test('BACKEND_DISABLED is a Set', () => assertTrue(BACKEND_DISABLED instanceof Set));
test('no pair is turned off in this version', () => {
    assertDeepEqual([...BACKEND_DISABLED], []);
    assertEqual(detectBackend('hyprland', names('hyprpaper')).name, 'hyprpaper');
    assertEqual(detectBackend('hyprland', names('hyprpaper', 'awww-daemon')).name, 'awww');
});

// resolveHyprpaper: hyprpaper 0.8.5 makes a new surface at each change, so Hyprland
// shows a fade. A hyprpaper with the in-place fix has no fade.
const REFUSAL = 'hyprpaper 0.8.5 shows a short fade at each change of the map. Choose one: install hyprpaper-git ' +
    'from the AUR, or wait for a hyprpaper release after 0.8.5; run ./install.sh --allow-hyprpaper-fade to accept ' +
    'the fade; or use awww (start awww-daemon). See the README.';
const fakeCheck = verdict => {
    const check = async (runner, options) => {
        check.calls.push([runner, options]);
        return verdict;
    };
    check.calls = [];
    return check;
};
const FIXED = {fixed: true, detail: 'hyprpaper-git 0.8.5.r6'};
const OLD = {fixed: false, detail: 'hyprpaper 0.8.5', cached: false};
const hyprpaperBackend = () => detectBackend('hyprland', names('hyprpaper'));
const rejection = async promise => {
    try {
        await promise;
    } catch (e) {
        return e.message;
    }
    return null;
};

test('resolveHyprpaper: a fixed hyprpaper uses the unchanged mode, with no fade', async () => {
    const check = fakeCheck(FIXED);
    const runner = {run: async () => ({status: 0, stdout: '', stderr: ''})};
    const options = {identity: '1:2', cacheFile: '/c', readFile: () => null, writeFile: () => {}};
    const base = hyprpaperBackend();
    const backend = await resolveHyprpaper(base, {runner, allowFade: false, check, checkOptions: options});
    assertEqual(backend, base);
    assertEqual(backend.labelMode, 'unchanged');
    assertEqual(backend.fade, undefined);
    assertEqual(backend.fadeDetail, undefined);
    assertEqual(typeof backend.show, 'function');
    assertDeepEqual(check.calls, [[runner, options]]);
});
test('resolveHyprpaper: hyprpaper 0.8.5 with the fade marker uses the unchanged mode', async () => {
    const backend = await resolveHyprpaper(hyprpaperBackend(), {runner: {}, allowFade: true, check: fakeCheck(OLD)});
    assertEqual(backend.name, 'hyprpaper');
    assertEqual(backend.labelMode, 'unchanged');
    assertEqual(backend.fade, true);
    assertEqual(backend.fadeDetail, 'hyprpaper 0.8.5');
    assertEqual(backend.fadeCached, false);
    assertEqual(typeof backend.show, 'function');
});
// The label mode comes from backends/hyprpaper.js only: the fade backend keeps it.
test('resolveHyprpaper: the fade backend keeps the label mode of the backend', async () => {
    const base = {...hyprpaperBackend(), labelMode: 'from-backend'};
    const backend = await resolveHyprpaper(base, {runner: {}, allowFade: true, check: fakeCheck(OLD)});
    assertEqual(backend.labelMode, 'from-backend');
});
// main.js prints the fade line only when the check ran the commands (fadeCached false).
test('resolveHyprpaper: the fade backend carries the cached flag of the check', async () => {
    const backend = await resolveHyprpaper(hyprpaperBackend(),
        {runner: {}, allowFade: true, check: fakeCheck({...OLD, cached: true})});
    assertEqual(backend.fadeCached, true);
});
test('resolveHyprpaper: hyprpaper 0.8.5 without the fade marker is refused', async () => {
    assertEqual(await rejection(resolveHyprpaper(hyprpaperBackend(), {runner: {}, allowFade: false, check: fakeCheck(OLD)})),
        REFUSAL);
});
test('resolveHyprpaper: the refusal names the detail of the check', async () => {
    const check = fakeCheck({fixed: false, detail: 'hyprpaper (version unknown)'});
    assertEqual((await rejection(resolveHyprpaper(hyprpaperBackend(), {runner: {}, allowFade: false, check})))
        .startsWith('hyprpaper (version unknown) shows a short fade'), true);
});
// An old hyprpaper-git is installed already: the refusal says to update it.
test('resolveHyprpaper: the refusal for an old hyprpaper-git says to update it', async () => {
    const check = fakeCheck({fixed: false, detail: 'hyprpaper-git 0.8.5.r3'});
    assertEqual(await rejection(resolveHyprpaper(hyprpaperBackend(), {runner: {}, allowFade: false, check})),
        'hyprpaper-git 0.8.5.r3 shows a short fade at each change of the map. Choose one: update hyprpaper-git ' +
        'from the AUR to 0.8.5.r6 or later, or wait for a hyprpaper release after 0.8.5; run ./install.sh ' +
        '--allow-hyprpaper-fade to accept the fade; or use awww (start awww-daemon). See the README.');
});
// hyprpaper was updated but runs the old binary: the refusal says to restart it.
test('resolveHyprpaper: the refusal for a replaced binary says to restart hyprpaper', async () => {
    const check = fakeCheck({fixed: false, detail: 'hyprpaper (updated, not restarted)'});
    assertEqual(await rejection(resolveHyprpaper(hyprpaperBackend(), {runner: {}, allowFade: false, check})),
        'hyprpaper (updated, not restarted) shows a short fade at each change of the map. Restart hyprpaper ' +
        '(log out and in) and run ./install.sh again. Or run ./install.sh --allow-hyprpaper-fade to accept the ' +
        'fade; or use awww (start awww-daemon). See the README.');
});
test('resolveHyprpaper: awww is returned as is, with no check', async () => {
    const awww = detectBackend('hyprland', names('awww-daemon'));
    const check = fakeCheck(OLD);
    assertEqual(await resolveHyprpaper(awww, {runner: {}, allowFade: false, check}), awww);
    assertEqual(check.calls.length, 0);
});
test('fade marker with a fixed hyprpaper', async () => {
    const backend = await resolveHyprpaper(hyprpaperBackend(), {runner: {}, allowFade: true, check: fakeCheck(FIXED)});
    assertEqual(backend.labelMode, 'unchanged');
    assertEqual(backend.fade, undefined);
});

run();
