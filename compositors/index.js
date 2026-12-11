// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';
import * as hyprland from './hyprland.js';
import * as sway from './sway.js';
import * as niri from './niri.js';

const ORDER = [
    ['HYPRLAND_INSTANCE_SIGNATURE', hyprland],
    ['SWAYSOCK', sway],
    ['NIRI_SOCKET', niri],
];

const socketExists = path => GLib.file_test(path, GLib.FileTest.EXISTS);

// The compositor of this session. The systemd user manager can keep a variable of an
// earlier session (for example HYPRLAND_INSTANCE_SIGNATURE after a change to Sway), so
// the first compositor whose variable is set and whose socket exists wins. If no socket
// exists, the first compositor whose variable is set: the caller then sees that the
// session ended. exists is for tests.
export function detectCompositor(env, exists = socketExists) {
    const set = ORDER.filter(([variable]) => env[variable]).map(([, compositor]) => compositor);
    const live = set.find(compositor => {
        const socket = compositor.socketPath(env);
        return socket !== null && exists(socket);
    });
    return live ?? set[0] ?? null;
}

// A monitor that a picture can be made for: a name, a physical size in whole pixels
// and a scale above 0.
export const isMonitor = m => m !== null && typeof m === 'object' && !Array.isArray(m) &&
    typeof m.name === 'string' && m.name !== '' &&
    Number.isInteger(m.width) && m.width > 0 && Number.isInteger(m.height) && m.height > 0 &&
    typeof m.scale === 'number' && Number.isFinite(m.scale) && m.scale > 0;

// AIR_RAID_MAP_DISPLAY is a test hook, not a user setting. It replaces the monitor list
// of the compositor, and no command runs. The outputs get the names OUT-1, OUT-2, ...,
// which no real compositor uses, so the pictures do not reach a real monitor.
// Format: 'WxH@S[,WxH@S...]': physical sizes, kept exactly. Same grammar as core/layout.js.
function parseOverride(text) {
    return text.split(',').map((part, i) => {
        const match = /^\s*(\d+)x(\d+)@(\d+(?:\.\d+)?)\s*$/.exec(part);
        if (!match)
            throw new Error(`Bad display override: ${part}`);
        const scale = Number(match[3]);
        if (!(scale > 0))
            throw new Error(`Bad display override scale: ${part}`);
        return {name: `OUT-${i + 1}`, width: Number(match[1]), height: Number(match[2]), scale};
    });
}

export async function readMonitors(compositor, runner, env) {
    if (env.AIR_RAID_MAP_DISPLAY)
        return parseOverride(env.AIR_RAID_MAP_DISPLAY);
    const cmd = compositor.command.join(' ');
    const result = await runner.run(compositor.command);
    if (result.status !== 0) {
        const detail = (result.stderr || '').trim();
        throw new Error(`${cmd} failed with status ${result.status}${detail ? `: ${detail}` : ''}`);
    }
    let monitors;
    try {
        monitors = compositor.parse(result.stdout);
    } catch (e) {
        throw new Error(`${cmd}: cannot read the output list: ${e.message}`);
    }
    // An entry with a missing or bad field is skipped: one bad output does not stop the run.
    monitors = monitors.filter(isMonitor);
    if (monitors.length === 0)
        throw new Error(`${cmd}: no enabled monitors`);
    return monitors;
}
