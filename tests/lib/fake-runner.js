// SPDX-License-Identifier: MIT
// A fake command runner for tests. table: [[RegExp, {status, stdout, stderr}], ...].
// run() matches argv.join(' ') against each pattern in order. No match rejects.
export function fakeRunner(table) {
    const runner = {
        calls: [],
        run: async argv => {
            runner.calls.push(argv);
            const line = argv.join(' ');
            for (const [pattern, result] of table) {
                if (pattern.test(line))
                    return {status: 0, stdout: '', stderr: '', ...result};
            }
            throw new Error(`fake runner: no answer for ${line}`);
        },
    };
    return runner;
}
