// SPDX-License-Identifier: MIT
// Helper for install.sh: gjs -m updater/install-cli.js <command> [args]
//   detect [--allow-hyprpaper-fade]
//                    -> {compositor, backend, covers, fade}: covers are the programs that
//                       can cover awww (swaybg, hyprpaper), with a warning on stderr.
//                       fade is true for a hyprpaper without the in-place fix (0.8.5).
//                       Without the flag, detect refuses that hyprpaper.
//   startline [<name>...]
//                    -> the startLine result for this session (spec 5.8). The names
//                       count as absent from the manager environment: an earlier
//                       install imported them, and the session does not give them.
//   startline-for <command>
//                    -> {compositor, ...the startLine result} for a command, without
//                       the graphical-session.target check: always needed. For
//                       awww-daemon (the target does not start it), and for the start
//                       command when the user gives --add-start-line.
//   banner-sizes     -> {sizes: "<W>x<H> ..."}: the physical sizes of the monitors, once
//                       each, for the full-size failure banners (updater/banner.js)
//   save             -> {backend, outputs}: the wallpaper now, for uninstall
//   restore <file> [<folder>...]
//                    -> {restored, cleared}: gives the saved wallpaper back (pictures and
//                       colors); fails if a saved picture is missing. Then fills each
//                       output that still shows a file in a folder of the program with
//                       black (cleared), so that the frozen map does not stay.
//   clear-own [<folder>...]
//                    -> {cleared}: the second part of restore only, when nothing is saved
//   disabled-pairs   -> the pairs of BACKEND_DISABLED, one "compositor/backend" in a
//                       line (not JSON): install.sh writes them to APPDIR/disabled-pairs
//                       for failed.sh. No pair is turned off now: the output is empty.
// Success: JSON on stdout (disabled-pairs: lines), exit 0. Failure: one line on stderr, exit 1.
import GLib from 'gi://GLib';
import System from 'system';
import {BACKEND_DISABLED, coveringPrograms, coverWarnings, detectBackend, resolveHyprpaper} from '../backends/index.js';
import {detectCompositor, readMonitors, socketLive} from '../compositors/index.js';
import {PIXEL_CAP} from '../core/layout.js';
import {realRunner} from './command.js';
import {ownTest} from './own-picture.js';
import {processIdentity, processNames} from './processes.js';
import {startLine, startTarget} from './startline.js';

const NAME = 'wayland-air-raid-map';
const NO_COMPOSITOR = 'No supported compositor: HYPRLAND_INSTANCE_SIGNATURE, SWAYSOCK and NIRI_SOCKET are not set.';
const ALLOW_FADE = '--allow-hyprpaper-fade';

const TITLE = {hyprland: 'Hyprland', sway: 'Sway', niri: 'niri'};
// The variables of the socket path of each compositor, in the order to check (as
// SOCKET_VARIABLES in updater/run.js).
const SOCKET_VARIABLES = {
    hyprland: ['XDG_RUNTIME_DIR', 'HYPRLAND_INSTANCE_SIGNATURE'],
    sway: ['SWAYSOCK'],
    niri: ['NIRI_SOCKET'],
};

const oneLine = text => String(text).replace(/\s*\n\s*/g, ' ').trim();
const messageOf = e => (e && e.message !== undefined ? e.message : String(e));
const ok = value => ({status: 0, stdout: `${JSON.stringify(value)}\n`, stderr: ''});
const fail = text => ({status: 1, stdout: '', stderr: `${NAME}: ${oneLine(text)}`});

function requireCompositor(env) {
    const compositor = detectCompositor(env);
    if (!compositor) throw new Error(NO_COMPOSITOR);
    return compositor;
}

// 'tag' of `hyprctl version -j` without the leading v; null if anything fails.
async function hyprlandVersion(runner) {
    try {
        const result = await runner.run(['hyprctl', 'version', '-j']);
        if (result.status !== 0) return null;
        const tag = JSON.parse(result.stdout).tag;
        return typeof tag === 'string' ? tag.replace(/^v/, '') : null;
    } catch (e) {
        return null;
    }
}

async function isTargetActive(runner) {
    try {
        const result = await runner.run(['systemctl', '--user', 'is-active', 'graphical-session.target']);
        return result.status === 0 && result.stdout.trim() === 'active';
    } catch (e) {
        return false;
    }
}

async function managerEnvironment(runner) {
    const env = {};
    try {
        const result = await runner.run(['systemctl', '--user', 'show-environment']);
        if (result.status !== 0) return env;
        for (const line of result.stdout.split('\n')) {
            const at = line.indexOf('=');
            if (at > 0) env[line.slice(0, at)] = line.slice(at + 1);
        }
    } catch (e) {
        // No manager environment: the variable is missing.
    }
    return env;
}

// cmd: the command of the line, without the graphical-session.target check; null for
// the start command of the program, with the check. absent: the names that count as
// absent from the manager environment.
async function startLineCommand({env, runner, readFile}, cmd = null, absent = []) {
    const compositor = requireCompositor(env);
    const home = env.HOME;
    if (!home) throw new Error('HOME is not set.');
    const forProgram = cmd === null;
    const input = {
        compositor: compositor.name,
        hyprlandVersion: compositor.name === 'hyprland' ? await hyprlandVersion(runner) : null,
        targetActive: forProgram ? await isTargetActive(runner) : false,
        managerEnv: forProgram ? await managerEnvironment(runner) : {},
        configText: '',
        home,
        // The same folder as APPDIR in install.sh.
        cmd: forProgram ? `${env.XDG_DATA_HOME || `${home}/.local/share`}/wayland-air-raid-map/start` : cmd,
        configHome: env.XDG_CONFIG_HOME || `${home}/.config`,
        niriConfig: env.NIRI_CONFIG || '',
    };
    for (const name of absent) delete input.managerEnv[name];
    // A Lua or KDL config is not read: the install does not look for the line there.
    const first = startLine(input);
    if (first.needed && startTarget(input).matches !== null) input.configText = readFile(first.file) ?? '';
    return startLine(input);
}

// Fills each output that shows a file in one of the folders with black: awww with
// awww clear, hyprpaper with a black picture in XDG_RUNTIME_DIR (backends/hyprpaper.js).
async function clearOwn(backend, runner, folders, env) {
    if (folders.length === 0 || typeof backend.clearOwn !== 'function') return [];
    return backend.clearOwn(runner, ownTest(folders), runtimeOptions(env));
}

// The folder of the black picture of hyprpaper (backends/hyprpaper.js save and clearOwn).
function runtimeOptions(env) {
    return env.XDG_RUNTIME_DIR ? {runtimeDir: env.XDG_RUNTIME_DIR} : {};
}

// argv: the arguments after the script name. Returns {status, stdout, stderr}.
// readFile(path) returns the text, or null if the file does not exist.
// live(path) is socketLive; tests give another one.
// hyprpaperPid is the pid of the running hyprpaper, or null; procDir is /proc or a test folder.
export async function runCli(argv, {env, runner, procNames, readFile, live = socketLive, hyprpaperPid = null, procDir = '/proc'}) {
    try {
        const [command, ...args] = argv;
        switch (command) {
        case 'detect': {
            const unknown = args.find(arg => arg !== ALLOW_FADE);
            if (unknown !== undefined) throw new Error(`detect: unknown argument ${unknown}. Use ${ALLOW_FADE}.`);
            const compositor = requireCompositor(env);
            // A shell of an earlier session (tmux, ssh) can keep the variable of a
            // compositor that is gone. The install would import that dead socket into the
            // manager, and the first run would stop the timer.
            const title = TITLE[compositor.name] ?? compositor.name;
            const socket = compositor.socketPath(env);
            if (socket === null) {
                const variables = SOCKET_VARIABLES[compositor.name] ?? [];
                const missing = variables.find(variable => !env[variable]) ?? variables[0] ?? 'the socket variable';
                throw new Error(`cannot find the ${title} socket: ${missing} is not set`);
            }
            if (!live(socket))
                throw new Error(`the ${title} socket is not live; run ./install.sh from a terminal in the running session`);
            // The install checks hyprpaper with no cache (identity null): the check always
            // runs. The runs of the updater keep their own cache. The pid lets the check
            // see a hyprpaper that runs an old, replaced binary.
            const backend = await resolveHyprpaper(detectBackend(compositor.name, procNames), {
                runner,
                allowFade: args.includes(ALLOW_FADE),
                checkOptions: {identity: null, pid: hyprpaperPid, procDir},
            });
            // swaybg or hyprpaper next to awww: a warning, and the install goes on.
            const warnings = coverWarnings(compositor.name, backend, procNames);
            return {...ok({compositor: compositor.name, backend: backend.name, covers: coveringPrograms(backend, procNames),
                fade: backend.fade === true,
                ...(backend.fade === true ? {detail: backend.fadeDetail} : {})}),
                stderr: warnings.map(text => `${NAME}: warning: ${text}`).join('\n')};
        }
        case 'startline':
            return ok(await startLineCommand({env, runner, readFile}, null, args));
        case 'startline-for':
            if (!args[0]) throw new Error('startline-for needs a command.');
            return ok({compositor: requireCompositor(env).name, ...await startLineCommand({env, runner, readFile}, args[0])});
        case 'banner-sizes': {
            // A banner above the picture size cap is not drawn: failed.sh then shows the
            // small banner on that monitor.
            const monitors = await readMonitors(requireCompositor(env), runner, env);
            const sizes = new Set(monitors.filter(m => m.width * m.height <= PIXEL_CAP).map(m => `${m.width}x${m.height}`));
            return ok({sizes: [...sizes].join(' ')});
        }
        case 'save': {
            const compositor = requireCompositor(env);
            const backend = detectBackend(compositor.name, procNames);
            return ok({backend: backend.name, ...await backend.save(runner, runtimeOptions(env))});
        }
        case 'restore': {
            if (!args[0]) throw new Error('restore needs the file of the saved wallpaper.');
            const text = readFile(args[0]);
            if (text === null) throw new Error(`${args[0]}: no such file`);
            let saved;
            try {
                saved = JSON.parse(text);
            } catch (e) {
                throw new Error(`${args[0]}: cannot read the saved wallpaper: ${messageOf(e)}`);
            }
            const compositor = requireCompositor(env);
            const backend = detectBackend(compositor.name, procNames);
            if (saved?.backend !== backend.name)
                throw new Error(`The saved wallpaper is from ${saved?.backend}, but ${backend.name} runs. Start ${saved?.backend} and try again.`);
            const {restored, skipped} = await backend.restore(runner, saved);
            const cleared = await clearOwn(backend, runner, args.slice(1), env);
            // A missing picture of the program is not a missing wallpaper: an older install
            // could save the black picture of hyprpaper, which goes away at logout (#14).
            const isOwn = ownTest(args.slice(1));
            const missing = Object.entries(skipped ?? {}).filter(([, path]) => !isOwn(path));
            if (missing.length > 0) {
                const done = restored?.length ? `restored ${restored.join(', ')}; ` : '';
                const map = cleared.length ? `; cleared the map from ${cleared.join(', ')}` : '';
                throw new Error(`${done}saved wallpaper missing for ${missing.map(([output]) => output).join(', ')}: ` +
                    `${missing.map(([, path]) => path).join(', ')}${map}`);
            }
            return ok({restored, cleared});
        }
        case 'clear-own': {
            const compositor = requireCompositor(env);
            const backend = detectBackend(compositor.name, procNames);
            return ok({cleared: await clearOwn(backend, runner, args, env)});
        }
        case 'disabled-pairs':
            return {status: 0, stdout: [...BACKEND_DISABLED].map(pair => `${pair}\n`).join(''), stderr: ''};
        default:
            throw new Error(`Unknown command: ${command ?? '(none)'}. Use detect, startline, startline-for <command>, banner-sizes, save, restore <file>, clear-own or disabled-pairs.`);
        }
    } catch (e) {
        return fail(messageOf(e));
    }
}

function environment() {
    const env = {};
    for (const entry of GLib.get_environ()) {
        const at = entry.indexOf('=');
        if (at > 0) env[entry.slice(0, at)] = entry.slice(at + 1);
    }
    return env;
}

function readFile(path) {
    if (!GLib.file_test(path, GLib.FileTest.EXISTS)) return null;
    return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
}

if (System.programInvocationName.endsWith('install-cli.js')) {
    const loop = GLib.MainLoop.new(null, false);
    let status = 0;
    runCli(System.programArgs, {env: environment(), runner: realRunner, procNames: processNames(), readFile,
        hyprpaperPid: processIdentity('hyprpaper')?.pid ?? null}).then(result => {
        if (result.stdout) print(result.stdout.replace(/\n$/, ''));
        if (result.stderr) printerr(result.stderr);
        status = result.status;
    }).finally(() => loop.quit());
    loop.run();
    System.exit(status);
}
