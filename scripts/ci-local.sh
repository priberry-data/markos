#!/bin/sh
# The checks to pass on your own computer before pushing for CI, so a red CI run (and the email it
# sends) means a problem only another system can show, never one this computer could have caught.
#   sh scripts/ci-local.sh          types, lint, the full suite, then the clock tests in two far time zones
#   sh scripts/ci-local.sh --quick  types, lint and the clock tests only
# One run at a time: the tests share the local test database.
set -e
cd "$(dirname "$0")/.."
step() { printf '\n== %s\n' "$1"; }

step "types"; npx tsc --noEmit
step "lint"; npx eslint
if [ "$1" != "--quick" ]; then step "full test suite"; npx vitest run; fi

# Date and hour edges: tests that pin a time of day once passed here and failed on CI between
# 23:00 and midnight UTC. Run every test that sets a clock in a zone behind UTC and one far ahead.
CLOCK_TESTS="$(git grep -l -E 'setClockForTests|setHours\(' -- 'tests/*.test.ts')"
for tz in Etc/GMT+1 Pacific/Kiritimati; do
  step "clock tests in $tz"
  # shellcheck disable=SC2086
  TZ="$tz" npx vitest run $CLOCK_TESTS
done
printf '\nAll local checks passed. Push for CI.\n'
