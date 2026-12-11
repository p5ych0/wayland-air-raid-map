// SPDX-License-Identifier: MIT
// A fake command runner for tests. table: [[RegExp, response], ...].
// run() matches argv.join(' ') against each pattern in order. No match rejects.
// A response is one of:
//   {status, stdout, stderr}  returned every time;
//   [response, ...]           consumed in order, the last one repeats;
//   (argv) => result          called on each match.
export function fakeRunner(table) {
    const used = new Map();
    const runner = {
        calls: [],
        run: async argv => {
            runner.calls.push(argv);
            const line = argv.join(' ');
            for (const [pattern, response] of table) {
                if (!pattern.test(line)) continue;
                let result = response;
                if (Array.isArray(response)) {
                    const n = used.get(response) ?? 0;
                    used.set(response, n + 1);
                    result = response[Math.min(n, response.length - 1)];
                }
                if (typeof result === 'function') result = result(argv);
                return {status: 0, stdout: '', stderr: '', ...result};
            }
            throw new Error(`fake runner: no answer for ${line}`);
        },
    };
    return runner;
}
