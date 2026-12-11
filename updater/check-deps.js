// SPDX-License-Identifier: MIT
// Checks the libraries that the updater needs (spec 5.8,
// install step 1). install.sh runs it before it installs anything.
// Usage: gjs -m updater/check-deps.js
// Exit 0: all items load. Exit 1: one line on stderr for each missing item, with
// the package that has it.
import GLib from 'gi://GLib';
import System from 'system';
import {CHECKS, family} from './deps.js';

const FAMILIES = ['Arch', 'Fedora', 'Debian, Ubuntu'];

function packageText(packages, index) {
    if (index >= 0) return packages[index];
    if (new Set(packages).size === 1) return packages[0];
    // Join the families that have the same package name.
    const groups = new Map();
    packages.forEach((name, i) => groups.set(name, [...(groups.get(name) ?? []), FAMILIES[i]]));
    return [...groups].map(([name, families]) => `${name} (${families.join(', ')})`).join(' or ');
}

async function main() {
    const index = family();
    let missing = 0;
    for (const {name, packages, load} of CHECKS) {
        try {
            await load();
        } catch (e) {
            ++missing;
            printerr(`wayland-air-raid-map: missing ${name}: install the package ${packageText(packages, index)}`);
        }
    }
    return missing === 0 ? 0 : 1;
}

// A dynamic import completes in the GLib main loop.
const loop = GLib.MainLoop.new(null, false);
let status = 1;
main().then(code => {
    status = code;
}, e => {
    printerr(`wayland-air-raid-map: the dependency check failed: ${e}`);
}).finally(() => loop.quit());
loop.run();
System.exit(status);
