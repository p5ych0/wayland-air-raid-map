#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# The collector of the 24-hour soak (spec 7.4, checks 4 and 5; plan Task 13). It works at
# any time: while the soak runs (the verdicts use the data so far, with PENDING lines),
# and after the end (the final verdicts).
# Usage: tests/leak/soak-report.sh [<soak folder>]   (default: tests/leak/out/soak-latest)
# Prints the state of the soak (running or ended, the planned end of each role, the last
# lines of soak.log), then the output of tests/leak/summarize.js --soak.
# The files of a VM role come over ssh every 300 s (tests/leak/soak.sh), so while the
# soak runs they can be up to 5 minutes old.
# Exit status: the status of summarize.js: 0 if every check passes (so far), 1 if a check
# fails, 2 for a usage error.
set -u -o pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir=${1:-$here/out/soak-latest}
[ -f "$dir/info.txt" ] || { echo "usage: $0 [<soak folder>]: no info.txt in $dir" >&2; exit 2; }
dir=$(cd "$dir" && pwd -P)

start=$(sed -n 's/^start \([0-9]*\) .*/\1/p' "$dir/info.txt")
echo "# soak folder: $dir"
if [ -f "$dir/done" ]; then
    echo "# state: ended at $(cat "$dir/done")"
elif [ -f "$dir/aborted" ]; then
    echo "# state: aborted: $(cat "$dir/aborted")"
else
    pid=$(cat "$dir/../soak.lock" 2> /dev/null)
    if [ -n "$pid" ] && kill -0 "$pid" 2> /dev/null && [ "$(readlink -f "$dir/../soak-latest")" = "$dir" ]; then
        echo "# state: running (soak.sh PID $pid)"
    else
        echo "# state: not running, and no done file: soak.sh stopped without a record (for example SIGKILL)"
    fi
fi
while read -r _ name _ _ _ seconds _; do
    # The sampler of the role starts a few minutes after soak.sh: its first sample.
    first=$(grep -v '^#' "$dir/$name/samples.tsv" 2> /dev/null | head -n 1 | cut -f1)
    [[ $first =~ ^[0-9]+$ ]] || first=$start
    printf '# %s: planned end %s' "$name" "$(date -d "@$((first + seconds))" -Is)"
    [ ! -f "$dir/$name/stopped" ] || printf '; machine stopped %s' "$(cat "$dir/$name/stopped")"
    echo
done < <(grep '^role ' "$dir/info.txt")
echo "# last lines of soak.log:"
tail -n 3 "$dir/soak.log" 2> /dev/null | sed 's/^/#   /'
echo
gjs -m "$here/summarize.js" --soak "$dir"
