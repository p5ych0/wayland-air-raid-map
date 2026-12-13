// SPDX-License-Identifier: MIT
// Tells a hyprpaper that changes the picture in place from hyprpaper 0.8.5, which flickers.
// Upstream commit c642b41 (6 commits after v0.8.5) fixes it. A git build of that commit
// still prints "hyprpaper v0.8.5", so the check also reads the pacman package version.
// The commands see the binary on disk. A running hyprpaper whose binary was replaced
// after it started (an update with no restart) is still the old program: no fix.
import {exeReplaced} from '../updater/processes.js';

const CHECK_TIMEOUT_MS = 2000;
const FIXED_AFTER = [0, 8, 5];
const FIXED_REVISION = 6;
// The detail when the running hyprpaper is older than its binary on disk.
export const REPLACED_DETAIL = 'hyprpaper (updated, not restarted)';

function compare(a, b) {
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    }
    return 0;
}

// 'hyprpaper v0.8.5' -> [0, 8, 5], or null.
export function parseHyprpaperVersion(text) {
    const m = /hyprpaper v(\d+)\.(\d+)\.(\d+)/.exec(text ?? '');
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// 'hyprpaper-git 0.8.5.r6.gc642b41-1' -> {version: [0, 8, 5], revision: 6}, or null.
// A version with no .rN part has revision 0.
export function parsePacmanGit(text) {
    const m = /^hyprpaper-git (\d+)\.(\d+)\.(\d+)(?:\.r(\d+))?/m.exec(text ?? '');
    if (!m) return null;
    return {version: [Number(m[1]), Number(m[2]), Number(m[3])], revision: Number(m[4] ?? 0)};
}

export function hasInPlaceFix({versionText, pacmanText}) {
    const version = parseHyprpaperVersion(versionText);
    if (version && compare(version, FIXED_AFTER) > 0) return true;
    const git = parsePacmanGit(pacmanText);
    if (!git) return false;
    const order = compare(git.version, FIXED_AFTER);
    return order > 0 || (order === 0 && git.revision >= FIXED_REVISION);
}

function describe({versionText, pacmanText}) {
    const git = parsePacmanGit(pacmanText);
    if (git) {
        const base = git.version.join('.');
        return `hyprpaper-git ${git.revision > 0 ? `${base}.r${git.revision}` : base}`;
    }
    const version = parseHyprpaperVersion(versionText);
    return version ? `hyprpaper ${version.join('.')}` : 'hyprpaper (version unknown)';
}

// runCommand (updater/command.js) rejects with '<program>: not found' when the program
// does not exist.
const NOT_FOUND = /: not found$/;

// Returns {text, final}. A command that fails or is missing gives text null. final is
// false when the command timed out or threw for another reason: that is not an answer,
// so the verdict must not go into the cache.
async function outputOf(runner, argv) {
    try {
        const result = await runner.run(argv, {timeoutMs: CHECK_TIMEOUT_MS});
        return {text: result.status === 0 ? result.stdout : null, final: true};
    } catch (e) {
        return {text: null, final: NOT_FOUND.test(String(e?.message ?? e))};
    }
}

function readCache(readFile, cacheFile) {
    try {
        const cache = JSON.parse(readFile(cacheFile));
        if (cache && typeof cache.identity === 'string' && typeof cache.fixed === 'boolean' &&
            typeof cache.detail === 'string') return cache;
    } catch (e) {
        // No cache, or a cache that is not valid.
    }
    return null;
}

// identity is '<pid>:<starttime>' of the running hyprpaper, or null. The verdict is
// cached per identity: a new process runs the commands again. pid is the pid of the
// running hyprpaper, or null: when its binary was replaced, the verdict is "no fix" with
// no command. That verdict is final for the process, so it goes into the cache too. A
// cached verdict comes first: it is from the binary that the process runs. A verdict after a command
// that timed out (or threw for a reason other than "not found") is used for this run but
// is not cached, so the next run checks again. Returns {fixed, detail, cached}: cached is
// true when the cache answered and no command ran.
export async function checkHyprpaper(runner, {identity, pid = null, procDir = '/proc', cacheFile, readFile, writeFile}) {
    if (identity !== null) {
        const cache = readCache(readFile, cacheFile);
        if (cache && cache.identity === identity) return {fixed: cache.fixed, detail: cache.detail, cached: true};
    }
    let verdict, final = true;
    if (pid !== null && exeReplaced(pid, procDir)) {
        verdict = {fixed: false, detail: REPLACED_DETAIL};
    } else {
        const version = await outputOf(runner, ['hyprpaper', '--version']);
        const pacman = await outputOf(runner, ['pacman', '-Q', 'hyprpaper-git']);
        const texts = {versionText: version.text, pacmanText: pacman.text};
        verdict = {fixed: hasInPlaceFix(texts), detail: describe(texts)};
        final = version.final && pacman.final;
    }
    if (identity !== null && final) {
        try {
            writeFile(cacheFile, JSON.stringify({identity, ...verdict}));
        } catch (e) {
            // The verdict is correct without the cache.
        }
    }
    return {...verdict, cached: false};
}
