// SPDX-License-Identifier: MIT
// Decides whether the user needs a start line in the compositor config (spec 4.2, 5.8).

const COMPOSITOR_VARIABLE = {
    hyprland: 'HYPRLAND_INSTANCE_SIGNATURE',
    sway: 'SWAYSOCK',
    niri: 'NIRI_SOCKET',
};

// Comment markers of each config format. A line counts only before the first marker.
const LUA = ['--'];
const HASH = ['#'];
const KDL = ['//', '/-'];

// 'v0.57.0' or '0.57.0' to [0, 57]; null if the text has no version.
function parseVersion(text) {
    const match = /^v?(\d+)\.(\d+)/.exec(String(text ?? '').trim());
    return match ? [Number(match[1]), Number(match[2])] : null;
}

// Hyprland 0.55 and newer reads Lua. An unknown version counts as new.
function usesLua(hyprlandVersion) {
    const version = parseVersion(hyprlandVersion);
    if (!version) return true;
    return version[0] > 0 || version[1] >= 55;
}

// The config file and the line for a compositor. configHome: the folder for
// ~/.config (XDG_CONFIG_HOME). niriConfig: the NIRI_CONFIG path, if set.
export function startTarget({compositor, hyprlandVersion = null, home, cmd, configHome = `${home}/.config`, niriConfig = ''}) {
    switch (compositor) {
    case 'hyprland':
        if (usesLua(hyprlandVersion)) {
            return {file: `${configHome}/hypr/hyprland.lua`, markers: LUA,
                line: `hl.on("hyprland.start", function() hl.exec_cmd("${cmd}") end)`};
        }
        return {file: `${configHome}/hypr/hyprland.conf`, markers: HASH, line: `exec-once = ${cmd}`};
    case 'sway':
        return {file: `${configHome}/sway/config`, markers: HASH, line: `exec ${cmd}`};
    case 'niri':
        return {file: niriConfig || `${configHome}/niri/config.kdl`, markers: KDL, line: `spawn-at-startup "${cmd}"`};
    default:
        throw new Error(`Unknown compositor: ${compositor}`);
    }
}

// True if cmd is on a line before any comment marker of that line.
function hasCommand(configText, cmd, markers) {
    for (const line of String(configText ?? '').split('\n')) {
        const at = line.indexOf(cmd);
        if (at < 0) continue;
        const comment = Math.min(...markers.map(m => {
            const i = line.indexOf(m);
            return i < 0 ? Infinity : i;
        }));
        if (at < comment) return true;
    }
    return false;
}

export function startLine({compositor, hyprlandVersion = null, targetActive, managerEnv = {}, configText = '', home, cmd, configHome, niriConfig}) {
    const variable = COMPOSITOR_VARIABLE[compositor];
    if (targetActive && managerEnv?.[variable])
        return {needed: false, reason: 'graphical-session.target is active; the timer starts with it'};
    const target = startTarget({compositor, hyprlandVersion, home, cmd, configHome, niriConfig});
    return {needed: true, file: target.file, line: target.line, present: hasCommand(configText, cmd, target.markers)};
}
