// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';

// The comm (process name) of every process in procDir. A process that ends during
// the scan is skipped.
export function processNames(procDir = '/proc') {
    const names = new Set();
    const decoder = new TextDecoder();
    const dir = GLib.Dir.open(procDir, 0);
    try {
        let entry;
        while ((entry = dir.read_name()) !== null) {
            if (!/^\d+$/.test(entry))
                continue;
            try {
                const [, bytes] = GLib.file_get_contents(`${procDir}/${entry}/comm`);
                names.add(decoder.decode(bytes).trim());
            } catch (e) {
                // The process ended.
            }
        }
    } finally {
        dir.close();
    }
    return names;
}
