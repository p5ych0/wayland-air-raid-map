// SPDX-License-Identifier: MIT
import {test, run, assertDeepEqual, assertEqual, assertTrue} from '../lib/assert.js';
import {detectBackend, BACKEND_DISABLED} from '../../backends/index.js';

const names = (...list) => new Set(list);
const HYPRPAPER_OFF = 'hyprpaper on Hyprland is not supported in this version: it shows the background between ' +
    'two pictures. Use awww (start awww-daemon; it wins when both run). See the README.';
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
test('awww wins over hyprpaper', () => {
    assertEqual(detectBackend('hyprland', names('hyprpaper', 'awww-daemon')).name, 'awww');
});
test('supported daemon wins over swaybg', () => {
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
test('BACKEND_DISABLED is a Set', () => assertTrue(BACKEND_DISABLED instanceof Set));
// hyprpaper 0.8.5 makes a new surface at each change, and Hyprland shows its background
// or a fade between the pictures (docs/decisions/2026-12-12-backend-update-method.md).
test('hyprpaper on Hyprland is turned off in this version', () => {
    assertDeepEqual([...BACKEND_DISABLED], ['hyprland/hyprpaper']);
    assertEqual(message(() => detectBackend('hyprland', names('hyprpaper'))), HYPRPAPER_OFF);
    assertEqual(detectBackend('hyprland', names('hyprpaper', 'awww-daemon')).name, 'awww');
});

run();
