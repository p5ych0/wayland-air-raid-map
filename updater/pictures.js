// SPDX-License-Identifier: MIT
import {PIXEL_CAP, pictureLayout} from '../core/layout.js';

// One group for each distinct width, height and scale, in first-seen order. All
// outputs of a group show the same picture.
export function pictureGroups(monitors, cap = PIXEL_CAP) {
    const groups = new Map();
    for (const {name, width, height, scale} of monitors) {
        const key = `${width}x${height}@${scale}`;
        let group = groups.get(key);
        if (!group) {
            group = {
                key,
                outputs: [],
                layout: pictureLayout({mode: 'physical', monitors: [{x: 0, y: 0, width, height, scale, primary: true}]}, cap),
            };
            groups.set(key, group);
        }
        group.outputs.push(name);
    }
    return [...groups.values()];
}
