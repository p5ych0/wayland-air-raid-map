// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import * as hyprland from './hyprland.js';
import * as sway from './sway.js';
import * as niri from './niri.js';

const ORDER = [
    ['HYPRLAND_INSTANCE_SIGNATURE', hyprland],
    ['SWAYSOCK', sway],
    ['NIRI_SOCKET', niri],
];

const S_IFMT = 0o170000, S_IFSOCK = 0o140000;

// True if a compositor can listen on path. False if the file does not exist, or if it is
// a Unix socket that refuses a connect: after a crash (for example SIGKILL) the
// compositor does not delete its socket file. The connect does not block. Any other
// answer counts as live: an accepted connect, a full accept queue (WOULD_BLOCK), no
// permission, an error other than NOT_FOUND when the file is read, and a file that is
// not a socket (the unit tests use regular files).
export function socketLive(path) {
    let mode;
    try {
        mode = Gio.File.new_for_path(path).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
            .get_attribute_uint32('unix::mode');
    } catch (e) {
        // Only a missing file is a dead socket. Any other error (for example a name that
        // is too long) is not an answer that the compositor is gone.
        return !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND);
    }
    if ((mode & S_IFMT) !== S_IFSOCK) return true;
    const socket = Gio.Socket.new(Gio.SocketFamily.UNIX, Gio.SocketType.STREAM, Gio.SocketProtocol.DEFAULT);
    try {
        socket.set_blocking(false);
        socket.connect(Gio.UnixSocketAddress.new(path), null);
        return true;
    } catch (e) {
        return !(e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CONNECTION_REFUSED) ||
            e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND));
    } finally {
        socket.close();
    }
}

// The age of a socket file in ms, from its mtime (the compositor makes it at start);
// Infinity if the file cannot be read. nowMs is for tests.
export function socketAgeMs(path, nowMs = Date.now()) {
    try {
        const info = Gio.File.new_for_path(path).query_info('time::modified,time::modified-usec',
            Gio.FileQueryInfoFlags.NONE, null);
        const mtimeMs = info.get_attribute_uint64('time::modified') * 1000 +
            info.get_attribute_uint32('time::modified-usec') / 1000;
        return nowMs - mtimeMs;
    } catch (e) {
        return Infinity;
    }
}

// The compositor of this session. The systemd user manager can keep a variable of an
// earlier session (for example HYPRLAND_INSTANCE_SIGNATURE after a change to Sway, or
// the SWAYSOCK of a Sway that crashed), so the first compositor whose variable is set
// and whose socket is live (socketLive) wins. If no socket is live, the first compositor
// whose variable is set: the caller then sees that the session ended. live is for tests.
export function detectCompositor(env, live = socketLive) {
    const set = ORDER.filter(([variable]) => env[variable]).map(([, compositor]) => compositor);
    const found = set.find(compositor => {
        const socket = compositor.socketPath(env);
        return socket !== null && live(socket);
    });
    return found ?? set[0] ?? null;
}

// A monitor that a picture can be made for: a name, a physical size in whole pixels
// and a scale above 0.
export const isMonitor = m => m !== null && typeof m === 'object' && !Array.isArray(m) &&
    typeof m.name === 'string' && m.name !== '' &&
    Number.isInteger(m.width) && m.width > 0 && Number.isInteger(m.height) && m.height > 0 &&
    typeof m.scale === 'number' && Number.isFinite(m.scale) && m.scale > 0;

// AIR_RAID_MAP_DISPLAY is a test hook, not a user setting. It replaces the monitor list
// of the compositor, and no command runs. The outputs get the names OUT-1, OUT-2, ...,
// which no real compositor uses, so the pictures do not reach a real monitor.
// Format: 'WxH@S[,WxH@S...]': physical sizes, kept exactly. Same grammar as core/layout.js.
function parseOverride(text) {
    return text.split(',').map((part, i) => {
        const match = /^\s*(\d+)x(\d+)@(\d+(?:\.\d+)?)\s*$/.exec(part);
        if (!match)
            throw new Error(`Bad display override: ${part}`);
        const scale = Number(match[3]);
        if (!(scale > 0))
            throw new Error(`Bad display override scale: ${part}`);
        return {name: `OUT-${i + 1}`, width: Number(match[1]), height: Number(match[2]), scale};
    });
}

export async function readMonitors(compositor, runner, env) {
    if (env.AIR_RAID_MAP_DISPLAY)
        return parseOverride(env.AIR_RAID_MAP_DISPLAY);
    const cmd = compositor.command.join(' ');
    const result = await runner.run(compositor.command);
    if (result.status !== 0) {
        const detail = (result.stderr || '').trim();
        throw new Error(`${cmd} failed with status ${result.status}${detail ? `: ${detail}` : ''}`);
    }
    let monitors;
    try {
        monitors = compositor.parse(result.stdout);
    } catch (e) {
        throw new Error(`${cmd}: cannot read the output list: ${e.message}`);
    }
    // An entry with a missing or bad field is skipped: one bad output does not stop the run.
    monitors = monitors.filter(isMonitor);
    if (monitors.length === 0)
        throw new Error(`${cmd}: no enabled monitors`);
    return monitors;
}
