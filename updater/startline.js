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

// Quoting for the generated lines. Lua and KDL strings: escape \ and ". Sway and
// hyprland.conf pass the rest of the line to sh -c: single quotes unless the path is plain.
const inString = cmd => cmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const inShell = cmd => (/^[A-Za-z0-9_./-]+$/.test(cmd) ? cmd : `'${cmd.replace(/'/g, "'\\''")}'`);
const CONTROL = /[\x00-\x1f\x7f]/;
// The Sway and hyprland.conf parsers expand $ and read # as a comment; quotes do not help.
const PARSER_CHAR = /[$#`]/;

// The config file and the line for a compositor. configHome: the folder for
// ~/.config (XDG_CONFIG_HOME). niriConfig: the NIRI_CONFIG path, if set.
export function startTarget({compositor, hyprlandVersion = null, home, cmd, configHome = `${home}/.config`, niriConfig = ''}) {
    if (CONTROL.test(cmd)) throw new Error(`The install path contains a control character: ${cmd}`);
    if ((compositor === 'sway' || (compositor === 'hyprland' && !usesLua(hyprlandVersion))) && PARSER_CHAR.test(cmd))
        throw new Error(`The install path contains a character that the compositor config cannot hold: ${PARSER_CHAR.exec(cmd)[0]}`);
    switch (compositor) {
    case 'hyprland':
        if (usesLua(hyprlandVersion)) {
            return {file: `${configHome}/hypr/hyprland.lua`, markers: LUA, forms: [inString(inShell(cmd)), inString(cmd)],
                line: `hl.on("hyprland.start", function() hl.exec_cmd("${inString(inShell(cmd))}") end)`};
        }
        return {file: `${configHome}/hypr/hyprland.conf`, markers: HASH, forms: [inShell(cmd), `"${inString(cmd)}"`, cmd], line: `exec-once = ${inShell(cmd)}`};
    case 'sway':
        return {file: `${configHome}/sway/config`, markers: HASH, forms: [inShell(cmd), `"${inString(cmd)}"`, cmd], line: `exec ${inShell(cmd)}`};
    case 'niri':
        return {file: niriConfig || `${configHome}/niri/config.kdl`, markers: KDL, forms: [inString(cmd)], line: `spawn-at-startup "${inString(cmd)}"`};
    default:
        throw new Error(`Unknown compositor: ${compositor}`);
    }
}

// The next character after the command must end the token.
const TOKEN_END = /^(?:$|[\s"')\;])/;

// True if one of the forms is on a line, and no comment marker comes before it.
function hasCommand(configText, forms, markers) {
    for (const line of String(configText ?? '').split(/\r?\n/)) {
        for (const form of forms) {
            for (let at = line.indexOf(form); at >= 0; at = line.indexOf(form, at + 1)) {
                const before = line.slice(0, at);
                if (markers.some(m => before.includes(m))) continue;
                if (TOKEN_END.test(line.slice(at + form.length))) return true;
            }
        }
    }
    return false;
}

export function startLine({compositor, hyprlandVersion = null, targetActive, managerEnv = {}, configText = '', home, cmd, configHome, niriConfig}) {
    const variable = COMPOSITOR_VARIABLE[compositor];
    if (targetActive && managerEnv?.[variable])
        return {needed: false, reason: 'graphical-session.target is active; the timer starts with it'};
    const target = startTarget({compositor, hyprlandVersion, home, cmd, configHome, niriConfig});
    return {needed: true, file: target.file, line: target.line, present: hasCommand(configText, target.forms, target.markers)};
}
