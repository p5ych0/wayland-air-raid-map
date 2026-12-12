// SPDX-License-Identifier: MIT
// Decides whether the user needs a start line in the compositor config (spec 4.2, 5.8).

const COMPOSITOR_VARIABLE = {
    hyprland: 'HYPRLAND_INSTANCE_SIGNATURE',
    sway: 'SWAYSOCK',
    niri: 'NIRI_SOCKET',
};

// Start-line matchers (spec 5.8, step 4), for the line-based configs only: the install
// does not edit a Lua or KDL config, so it does not look for the line there. The path
// counts only in the executable position of a start line: a key binding, a wrapper
// such as "exec echo <path>" or any other mention is not a start line. A false "present" is worse than a second start
// line, because systemctl start is idempotent. forms: the path as the config can
// write it. A line that starts with a comment marker does not match.
const escape = text => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const anyForm = forms => `(?:${forms.map(escape).join('|')})`;
// Sway: exec or exec_always, then --no-startup-id or nothing, then the path; then only
// a comment. sh reads # as a comment only after whitespace.
const swayStart = forms => new RegExp(`^\\s*exec(?:_always)?\\s+(?:--no-startup-id\\s+)?${anyForm(forms)}(?:\\s+#.*)?\\s*$`);
// hyprland.conf: exec-once = or exec =, then the path; then only a comment.
const confStart = forms => new RegExp(`^\\s*exec(?:-once)?\\s*=\\s*${anyForm(forms)}\\s*(?:#.*)?$`);
const lineTest = regex => line => regex.test(line);

// The logical lines (commands) of a config, as its parser reads them. A physical line
// that continues an earlier line is never a start line on its own. Only "\n" ends a
// physical line, so a line that ends with "\\\r" does not go on.
// - Sway (sway/config.c, getline_with_cont): a line that ends with "\\" and a newline
//   goes on in the next line, unless the logical line starts with "#" in column 1. The
//   "\\" and the newline are removed.
// - hyprlang (src/config.cpp, getNextLine): a line that ends with "\\" goes on in the
//   next line, also a comment. The "\\", the spaces and tabs before it and the newline
//   are removed.
function logicalLines(text, {commentGoesOn}) {
    const physical = text.split('\n');
    if (text.endsWith('\n')) physical.pop();
    const lines = [];
    for (let i = 0; i < physical.length; i++) {
        let line = physical[i];
        while (line.endsWith('\\') && i + 1 < physical.length && (commentGoesOn || !line.startsWith('#')))
            line = (commentGoesOn ? line.slice(0, -1).replace(/[ \t]+$/, '') : line.slice(0, -1)) + physical[++i];
        lines.push(line);
    }
    return lines;
}
const swayLines = text => logicalLines(text, {commentGoesOn: false});
const hyprlangLines = text => logicalLines(text, {commentGoesOn: true});

// The marker comment, in the comment syntax of each config format. install.sh
// --add-start-line writes only the "#" form, above the line in a line-based config.
// For Lua and KDL, install.sh uses the marker only to find the format: it prints the
// line and does not edit the file.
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
// The forms of the path for sh: as generated, in single or double quotes, or as it is
// if it needs no quotes. An unquoted path with a space runs another program.
const shellForms = cmd => [inShell(cmd), singleQuoted(cmd), `"${inString(cmd)}"`, ...(inShell(cmd) === cmd ? [cmd] : [])];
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
            return {file: `${configHome}/hypr/hyprland.lua`, matches: null, marker: MARKER.lua,
                line: `hl.on("hyprland.start", function() hl.exec_cmd("${inString(inShell(cmd))}") end)`};
        }
        return {file: `${configHome}/hypr/hyprland.conf`, matches: lineTest(confStart(shellForms(cmd))), lines: hyprlangLines, marker: MARKER.hash, line: `exec-once = ${inShell(cmd)}`};
    case 'sway':
        return {file: `${configHome}/sway/config`, matches: lineTest(swayStart(shellForms(cmd))), lines: swayLines, marker: MARKER.hash, line: `exec ${inShell(cmd)}`};
    case 'niri':
        return {file: niriConfig || `${configHome}/niri/config.kdl`, matches: null, marker: MARKER.kdl, line: `spawn-at-startup "${inString(cmd)}"`};
    default:
        throw new Error(`Unknown compositor: ${compositor}`);
    }
}

// True if a command of a line-based config is a start line for the path. Always false
// for Lua and KDL (no matcher).
const hasCommand = (configText, {matches, lines}) =>
    matches !== null && lines(String(configText ?? '')).map(line => line.replace(/\r$/, '')).some(matches);

export function startLine({compositor, hyprlandVersion = null, targetActive, managerEnv = {}, configText = '', home, cmd, configHome, niriConfig}) {
    const variable = COMPOSITOR_VARIABLE[compositor];
    if (targetActive && managerEnv?.[variable])
        return {needed: false, reason: 'graphical-session.target is active; the timer starts with it'};
    const target = startTarget({compositor, hyprlandVersion, home, cmd, configHome, niriConfig});
    return {needed: true, file: target.file, marker: target.marker, line: target.line, present: hasCommand(configText, target)};
}
