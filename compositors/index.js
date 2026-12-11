// SPDX-License-Identifier: MIT
import * as hyprland from './hyprland.js';
import * as sway from './sway.js';
import * as niri from './niri.js';
import {parseDisplayOverride} from '../core/layout.js';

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

export async function readMonitors(compositor, runner, env) {
    if (env.AIR_RAID_MAP_DISPLAY) {
        return parseDisplayOverride(env.AIR_RAID_MAP_DISPLAY).monitors.map((m, i) =>
            ({name: `OUT-${i + 1}`, width: Math.round(m.width * m.scale), height: Math.round(m.height * m.scale), scale: m.scale}));
    }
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
