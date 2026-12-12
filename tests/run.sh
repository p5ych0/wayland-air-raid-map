#!/usr/bin/env bash
# Runs every tests/unit/test-*.js with GJS and every tests/unit/test-*.sh with bash;
# exits non-zero if any file fails.
#
# The tests need the runtime dependencies (gjs, the Soup 3.0, Pango, PangoCairo and
# cairo typelibs; see updater/deps.js) and these test dependencies, which the updater
# does not need:
# - the GdkPixbuf 2.0 typelib with its PNG loader (the tests read the pictures back);
# - timeout from coreutils, and sh, sleep and echo (test-command.js);
# - optional: dbus-run-session (test-banner.js), pacman, rpm or dpkg (test-check-deps.js) and
#   /etc/ssl/certs/ca-certificates.crt (test-net.js). A test that needs a missing
#   optional item prints '# skip: ...'.
# A file that runs for more than 600 s fails, so a test that waits forever (#7)
# does not stop the suite.
set -u
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export TZ=UTC LC_ALL=C.UTF-8
status=0
for file in "$root"/tests/unit/test-*.js "$root"/tests/unit/test-*.sh; do
    [ -e "$file" ] || continue
    name=$(basename "$file")
    echo "# $name"
    code=0
    case $name in
        *.sh) timeout 600 bash "$file" || code=$? ;;
        *) timeout 600 gjs -m "$file" || code=$? ;;
    esac
    # timeout exits 124 when the time limit stops the file.
    [ $code -ne 124 ] || echo "not ok - $name: timeout after 600 s"
    [ $code -eq 0 ] || status=1
done
exit $status
