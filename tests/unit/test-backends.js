// SPDX-License-Identifier: MIT
import {test, run, assertDeepEqual, assertEqual, assertTrue} from '../lib/assert.js';
import {coverWarnings, coveringPrograms, detectBackend, BACKEND_DISABLED} from '../../backends/index.js';

const names = (...list) => new Set(list);
const HYPRPAPER_OFF = 'hyprpaper on Hyprland is not supported in this version: it shows the background between ' +
    'two pictures. Use awww: start awww-daemon, remove the line that starts hyprpaper, and run pkill -x hyprpaper ' +
    '(hyprpaper can cover awww). See the README.';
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
test('no daemon: the message names only the pairs that are not turned off', () => {
    assertEqual(message(() => detectBackend('sway', names('bash'))),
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
    assertEqual(message(() => detectBackend('niri', names('mpvpaper'))), 'mpvpaper is not supported. Use awww.');
    assertEqual(message(() => detectBackend('niri', names('wpaperd'))), 'wpaperd is not supported. Use awww.');
});
test('swaybg is reported before mpvpaper', () => {
    assertEqual(message(() => detectBackend('sway', names('mpvpaper', 'swaybg'))).startsWith('swaybg is not supported'), true);
});
test('hyprpaper on sway refused', () => {
    assertEqual(message(() => detectBackend('sway', names('hyprpaper'), new Set())),
        'hyprpaper is supported only on Hyprland. Use awww on Sway.');
    assertEqual(message(() => detectBackend('niri', names('hyprpaper'), new Set())),
        'hyprpaper is supported only on Hyprland. Use awww on niri.');
});
test('hyprpaper on sway refused while hyprpaper is turned off on Hyprland', () => {
    for (const compositor of ['sway', 'niri']) {
        assertEqual(message(() => detectBackend(compositor, names('hyprpaper'))),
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
    assertEqual(message(() => detectBackend('hyprland', names('hyprpaper'), new Set(['hyprland/hyprpaper']))),
        HYPRPAPER_OFF);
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
// hyprpaper 0.8.5 makes a new surface at each change, and Hyprland shows its background
// or a fade between the pictures (docs/decisions/2026-12-12-backend-update-method.md).
test('hyprpaper on Hyprland is turned off in this version', () => {
    assertDeepEqual([...BACKEND_DISABLED], ['hyprland/hyprpaper']);
    assertEqual(message(() => detectBackend('hyprland', names('hyprpaper'))), HYPRPAPER_OFF);
    assertEqual(detectBackend('hyprland', names('hyprpaper', 'awww-daemon')).name, 'awww');
});

run();
