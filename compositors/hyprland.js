// SPDX-License-Identifier: MIT
// Monitor list from `hyprctl -j monitors`.
export const name = 'hyprland';
export const command = ['hyprctl', '-j', 'monitors'];

export function parse(text) {
    const list = JSON.parse(text);
    if (!Array.isArray(list))
        throw new Error('hyprctl: expected a JSON array');
    return list.filter(m => !m.disabled).map(m => {
        const swap = m.transform % 2 === 1;
        return {
            name: m.name,
            width: swap ? m.height : m.width,
            height: swap ? m.width : m.height,
            scale: m.scale,
        };
    });
}

export function socketPath(env) {
    if (!env.XDG_RUNTIME_DIR || !env.HYPRLAND_INSTANCE_SIGNATURE)
        return null;
    return `${env.XDG_RUNTIME_DIR}/hypr/${env.HYPRLAND_INSTANCE_SIGNATURE}/.socket.sock`;
}
