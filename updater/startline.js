// SPDX-License-Identifier: MIT
// Decides whether the user needs a start line in the compositor config (spec 4.2, 5.8).

const COMPOSITOR_VARIABLE = {
    hyprland: 'HYPRLAND_INSTANCE_SIGNATURE',
    sway: 'SWAYSOCK',
    niri: 'NIRI_SOCKET',
};

// Start-line matchers (spec 5.8, step 4). The path counts only in the executable
// position of a start line: a key binding, a wrapper such as "exec echo <path>" or any
// other mention is not a start line. A false "present" is worse than a second start
// line, because systemctl start is idempotent. forms: the path as the config can
// write it. A line that starts with a comment marker does not match.
const escape = text => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const anyForm = forms => `(?:${forms.map(escape).join('|')})`;
// Sway: exec or exec_always, then --no-startup-id or nothing, then the path; then only
// a comment.
const swayStart = forms => new RegExp(`^\\s*exec(?:_always)?\\s+(?:--no-startup-id\\s+)?${anyForm(forms)}\\s*(?:#.*)?$`);
// hyprland.conf: exec-once = or exec =, then the path; then only a comment.
const confStart = forms => new RegExp(`^\\s*exec(?:-once)?\\s*=\\s*${anyForm(forms)}\\s*(?:#.*)?$`);
// niri: the path as the first argument of spawn-at-startup, or as the whole string of
// spawn-sh-at-startup.
const kdlStart = forms => new RegExp(`^\\s*(?:spawn-at-startup\\s+"${anyForm(forms)}"(?=$|[\\s;])|` +
    `spawn-sh-at-startup\\s+"${anyForm(forms)}"\\s*;?\\s*(?://.*)?$)`);
// Lua: a whole hyprland.start handler on one line, with the path as the first word of
// the hl.exec_cmd string. No comment marker and no hl.bind before it.
function luaStart(forms) {
    const call = new RegExp(`hl\\.exec_cmd\\(\\s*"${anyForm(forms)}(?:"|\\s)`);
    return line => {
        const match = call.exec(line);
        if (!match) return false;
        const before = line.slice(0, match.index);
        return before.includes('hl.on(') && before.includes('hyprland.start') &&
            !before.includes('hl.bind') && !before.includes('--');
    };
}
const lineTest = regex => line => regex.test(line);

// The comment line that install.sh --add-start-line writes above the line, in the
// comment syntax of each config format.
const ADDED = 'added by wayland-air-raid-map';
const MARKER = {hash: `# ${ADDED}`, lua: `-- ${ADDED}`, kdl: `// ${ADDED}`};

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
const singleQuoted = cmd => `'${cmd.replace(/'/g, "'\\''")}'`;
const inShell = cmd => (/^[A-Za-z0-9_./-]+$/.test(cmd) ? cmd : singleQuoted(cmd));
// The forms of the path in a Sway or hyprland.conf line: as generated, in single or
// double quotes, or as it is.
const shellForms = cmd => [inShell(cmd), singleQuoted(cmd), `"${inString(cmd)}"`, cmd];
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
            return {file: `${configHome}/hypr/hyprland.lua`, matches: luaStart([inString(inShell(cmd)), inString(cmd)]), marker: MARKER.lua,
                line: `hl.on("hyprland.start", function() hl.exec_cmd("${inString(inShell(cmd))}") end)`};
        }
        return {file: `${configHome}/hypr/hyprland.conf`, matches: lineTest(confStart(shellForms(cmd))), marker: MARKER.hash, line: `exec-once = ${inShell(cmd)}`};
    case 'sway':
        return {file: `${configHome}/sway/config`, matches: lineTest(swayStart(shellForms(cmd))), marker: MARKER.hash, line: `exec ${inShell(cmd)}`};
    case 'niri':
        return {file: niriConfig || `${configHome}/niri/config.kdl`, matches: lineTest(kdlStart([inString(cmd)])), marker: MARKER.kdl, line: `spawn-at-startup "${inString(cmd)}"`};
    default:
        throw new Error(`Unknown compositor: ${compositor}`);
    }
}

// True if a line of the config is a start line for the path.
const hasCommand = (configText, matches) => String(configText ?? '').split(/\r?\n/).some(matches);

export function startLine({compositor, hyprlandVersion = null, targetActive, managerEnv = {}, configText = '', home, cmd, configHome, niriConfig}) {
    const variable = COMPOSITOR_VARIABLE[compositor];
    if (targetActive && managerEnv?.[variable])
        return {needed: false, reason: 'graphical-session.target is active; the timer starts with it'};
    const target = startTarget({compositor, hyprlandVersion, home, cmd, configHome, niriConfig});
    return {needed: true, file: target.file, marker: target.marker, line: target.line, present: hasCommand(configText, target.matches)};
}
