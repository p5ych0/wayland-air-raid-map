// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';

const decoder = new TextDecoder();

const readText = path => decoder.decode(GLib.file_get_contents(path)[1]);

// The real uid in a /proc/<pid>/status text, or null.
function realUid(status) {
    const match = /^Uid:\s+(\d+)/m.exec(status);
    return match ? Number(match[1]) : null;
}

// The real uid of this process.
export function ownUid() {
    return realUid(readText('/proc/self/status'));
}

// The comm (process name) of every process in procDir whose real uid is uid. The
// wallpaper program of another user (another session on this machine) does not count.
// A process that ends during the scan is skipped.
export function processNames(procDir = '/proc', uid = ownUid()) {
    const names = new Set();
    const dir = GLib.Dir.open(procDir, 0);
    try {
        let entry;
        while ((entry = dir.read_name()) !== null) {
            if (!/^\d+$/.test(entry))
                continue;
            try {
                if (realUid(readText(`${procDir}/${entry}/status`)) !== uid)
                    continue;
                names.add(readText(`${procDir}/${entry}/comm`).trim());
            } catch (e) {
                // The process ended.
            }
        }
    } finally {
        dir.close();
    }
    return names;
}
