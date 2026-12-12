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
// a comment. sh reads # as a comment only after whitespace.
const swayStart = forms => new RegExp(`^\\s*exec(?:_always)?\\s+(?:--no-startup-id\\s+)?${anyForm(forms)}(?:\\s+#.*)?\\s*$`);
// hyprland.conf: exec-once = or exec =, then the path; then only a comment.
const confStart = forms => new RegExp(`^\\s*exec(?:-once)?\\s*=\\s*${anyForm(forms)}\\s*(?:#.*)?$`);
// niri: the path as the first argument of spawn-at-startup (no shell: argv forms), or
// as the whole string of spawn-sh-at-startup (sh: shell forms).
const kdlStart = (argvForms, shForms) => new RegExp(`^\\s*(?:spawn-at-startup\\s+"${anyForm(argvForms)}"(?=$|[\\s;])|` +
    `spawn-sh-at-startup\\s+"${anyForm(shForms)}"\\s*;?\\s*(?://.*)?$)`);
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

// Block comments are removed before the lines are read; their newlines stay. Strings
// are not parsed: a false "not present" costs only a second start line.
const LUA_BLOCK = /--\[(=*)\[[\s\S]*?\]\1\]/g;
const keepNewlines = comment => comment.replace(/[^\n]/g, '');
const stripBlocks = regex => text => text.replace(regex, keepNewlines);
// KDL block comments nest: count the depth. A comment that is not closed runs to the end.
// Outside a block, a "//" comment runs to the end of the line and is removed, and a
// quoted string is copied as it is: a "/*" in them does not open a block.
function stripKdlBlocks(text) {
    let out = '';
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
        const pair = text.slice(i, i + 2);
        if (depth === 0 && pair === '//') {
            const end = text.indexOf('\n', i);
            if (end < 0) break;
            i = end - 1;
        } else if (depth === 0 && text[i] === '"') {
            const start = i;
            for (i++; i < text.length && text[i] !== '"'; i++) {
                if (text[i] === '\\') i++;
            }
            out += text.slice(start, i + 1);
        } else if (pair === '/*') {
            depth++;
            i++;
        } else if (depth > 0 && pair === '*/') {
            depth--;
            i++;
        } else if (depth === 0 || text[i] === '\n') {
            out += text[i];
        }
    }
    return out;
}
const noStrip = text => text;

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
// The shell forms inside a Lua or KDL string.
const shellFormsInString = cmd => [inString(inShell(cmd)), inString(singleQuoted(cmd))];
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
            return {file: `${configHome}/hypr/hyprland.lua`, matches: luaStart(shellFormsInString(cmd)), strip: stripBlocks(LUA_BLOCK), marker: MARKER.lua,
                line: `hl.on("hyprland.start", function() hl.exec_cmd("${inString(inShell(cmd))}") end)`};
        }
        return {file: `${configHome}/hypr/hyprland.conf`, matches: lineTest(confStart(shellForms(cmd))), strip: noStrip, marker: MARKER.hash, line: `exec-once = ${inShell(cmd)}`};
    case 'sway':
        return {file: `${configHome}/sway/config`, matches: lineTest(swayStart(shellForms(cmd))), strip: noStrip, marker: MARKER.hash, line: `exec ${inShell(cmd)}`};
    case 'niri':
        return {file: niriConfig || `${configHome}/niri/config.kdl`, matches: lineTest(kdlStart([inString(cmd)], shellFormsInString(cmd))), strip: stripKdlBlocks, marker: MARKER.kdl, line: `spawn-at-startup "${inString(cmd)}"`};
    default:
        throw new Error(`Unknown compositor: ${compositor}`);
    }
}

// True if a line of the config, without its block comments, is a start line for the path.
const hasCommand = (configText, {matches, strip}) => strip(String(configText ?? '')).split(/\r?\n/).some(matches);

export function startLine({compositor, hyprlandVersion = null, targetActive, managerEnv = {}, configText = '', home, cmd, configHome, niriConfig}) {
    const variable = COMPOSITOR_VARIABLE[compositor];
    if (targetActive && managerEnv?.[variable])
        return {needed: false, reason: 'graphical-session.target is active; the timer starts with it'};
    const target = startTarget({compositor, hyprlandVersion, home, cmd, configHome, niriConfig});
    return {needed: true, file: target.file, marker: target.marker, line: target.line, present: hasCommand(configText, target)};
}
