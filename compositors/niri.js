// SPDX-License-Identifier: MIT
// Monitor list from `niri msg --json outputs`.
export const name = 'niri';
export const command = ['niri', 'msg', '--json', 'outputs'];

const SWAPPED = new Set(['90', '270', 'Flipped90', 'Flipped270']);

export function parse(text) {
    const outputs = JSON.parse(text);
    if (outputs === null || typeof outputs !== 'object' || Array.isArray(outputs))
        throw new Error('niri: expected a JSON object');
    return Object.entries(outputs)
        .filter(([, o]) => o.logical && o.current_mode !== null && o.current_mode !== undefined)
        .map(([key, o]) => {
            const {width, height} = o.modes[o.current_mode];
            const swap = SWAPPED.has(o.logical.transform);
            return {
                name: o.name || key,
                width: swap ? height : width,
                height: swap ? width : height,
                scale: o.logical.scale,
            };
        });
}

export function socketPath(env) {
    return env.NIRI_SOCKET || null;
}
