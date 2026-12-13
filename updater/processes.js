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

// {identity: '<pid>:<starttime>', pid} of the first process of uid with this comm, or
// null. The start time is field 22 of /proc/<pid>/stat: the 20th field after the last ")"
// (the comm can hold spaces and ")"). A pid with another start time is another process.
export function processIdentity(name, procDir = '/proc', uid = ownUid()) {
    const dir = GLib.Dir.open(procDir, 0);
    try {
        let entry;
        while ((entry = dir.read_name()) !== null) {
            if (!/^\d+$/.test(entry))
                continue;
            try {
                if (realUid(readText(`${procDir}/${entry}/status`)) !== uid)
                    continue;
                if (readText(`${procDir}/${entry}/comm`).trim() !== name)
                    continue;
                const stat = readText(`${procDir}/${entry}/stat`);
                const fields = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
                if (fields.length >= 20)
                    return {identity: `${entry}:${fields[19]}`, pid: Number(entry)};
            } catch (e) {
                // The process ended.
            }
        }
    } finally {
        dir.close();
    }
    return null;
}

// True when the binary of the process was replaced or removed after the process started
// (for example by a package update): the /proc/<pid>/exe link then ends in " (deleted)".
// A link that cannot be read (the process ended, or no access) gives false.
export function exeReplaced(pid, procDir = '/proc') {
    try {
        return GLib.file_read_link(`${procDir}/${pid}/exe`).endsWith(' (deleted)');
    } catch (e) {
        return false;
    }
}
