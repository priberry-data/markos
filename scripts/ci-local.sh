#!/bin/sh
# The checks to pass on your own computer before pushing for CI, so a red CI run (and the email it
# sends) means a problem only another system can show, never one this computer could have caught.
#   sh scripts/ci-local.sh          types, lint, the full suite, the Linux rehearsal, then the clock
#                                   tests in two far time zones
#   sh scripts/ci-local.sh --quick  types, lint and the clock tests only
# One run at a time: the tests share the local test database.
set -e
cd "$(dirname "$0")/.."
# The same test database CI uses (native, no Docker). Without this, a running Colima sends the
# tests to the old Docker test stack, whose schema can lag behind (3 Dec: 424 false failures).
export MARKOS_DB=native
step() { printf '\n== %s\n' "$1"; }

step "types"; npx tsc --noEmit
step "lint"; npx eslint
if [ "$1" != "--quick" ]; then step "full test suite"; npx vitest run; fi

# The Engineer's tests on Linux, bubblewrap included, in a throwaway container (scripts/ci-linux.sh:
# a rehearsal, not GitHub's runner). Only when Docker is running here.
if [ "$1" != "--quick" ]; then
  step "Linux rehearsal: tests/engineer in a container"
  if docker info >/dev/null 2>&1; then sh scripts/ci-linux.sh
  else echo "skipped: Docker isn't running on this computer, so there is no Linux rehearsal (start Colima to include it)."
  fi
fi

# Date and hour edges: tests that pin a time of day once passed here and failed on CI between
# 23:00 and midnight UTC. Run every test that sets a clock in a zone behind UTC and one far ahead.
CLOCK_TESTS="$(git grep -l -E 'setClockForTests|setHours\(' -- 'tests/*.test.ts')"
for tz in Etc/GMT+1 Pacific/Kiritimati; do
  step "clock tests in $tz"
  # shellcheck disable=SC2086
  TZ="$tz" npx vitest run $CLOCK_TESTS
done
printf '\nAll local checks passed. Push for CI.\n'
