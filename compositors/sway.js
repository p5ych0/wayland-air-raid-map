// SPDX-License-Identifier: MIT
// Monitor list from `swaymsg -r -t get_outputs`.
export const name = 'sway';
export const command = ['swaymsg', '-r', '-t', 'get_outputs'];

const SWAPPED = new Set(['90', '270', 'flipped-90', 'flipped-270']);

export function parse(text) {
    const list = JSON.parse(text);
    if (!Array.isArray(list))
        throw new Error('swaymsg: expected a JSON array');
    return list.filter(o => o.active && o.current_mode).map(o => {
        const {width, height} = o.current_mode;
        const swap = SWAPPED.has(o.transform);
        return {name: o.name, width: swap ? height : width, height: swap ? width : height, scale: o.scale};
    });
}

export function socketPath(env) {
    return env.SWAYSOCK || null;
}
