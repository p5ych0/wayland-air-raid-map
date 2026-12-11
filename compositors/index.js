// SPDX-License-Identifier: MIT
import * as hyprland from './hyprland.js';
import * as sway from './sway.js';
import * as niri from './niri.js';

const ORDER = [
    ['HYPRLAND_INSTANCE_SIGNATURE', hyprland],
    ['SWAYSOCK', sway],
    ['NIRI_SOCKET', niri],
];

export function detectCompositor(env) {
    for (const [variable, compositor] of ORDER) {
        if (env[variable])
            return compositor;
    }
    return null;
}

// 'WxH@S[,WxH@S...]': physical sizes, kept exactly. Same grammar as core/layout.js.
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
    if (monitors.length === 0)
        throw new Error(`${cmd}: no enabled monitors`);
    return monitors;
}
