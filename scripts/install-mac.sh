#!/bin/zsh
# MarkOS in one command: checks this Mac, installs, sets up the database (no Docker),
# and puts MarkOS on your Desktop. Safe to run again.
#   ./install.sh            the usual install
#   ./install.sh --docker   database in Docker instead (needs Colima, Docker, Supabase CLI)
set -e
cd "$(dirname "$0")/.."
NODE="$HOME/.local/node-arm64/bin/node"; [ -x "$NODE" ] || NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "MarkOS needs Node 22 or newer: https://nodejs.org"; exit 1; }
export PATH="$(dirname "$NODE"):$PATH"
# lib-start.sh (the database setup below, the Desktop app, the night shift) runs with a fixed PATH,
# which misses Node from nvm, fnm or volta, so tell it which Node this is. process.execPath is the
# binary itself, not a version manager's shim or per-shell link.
SUPPORT="${MARKOS_HOME:-$HOME/Library/Application Support/MarkOS}"
mkdir -p "$SUPPORT"
"$NODE" -p process.execPath > "$SUPPORT/node-path"

echo "1/4  Checking this Mac…"
./scripts/preflight.sh "$@"
echo "\n2/4  Installing (a minute or two)…"
# npm has its own short retries; a dropped connection or a registry hiccup can still fail the whole
# install, so try it three times before giving up.
n=1
until npm install --no-audit --no-fund --loglevel=error; do
  [ "$n" -ge 3 ] && { echo "MarkOS: installing the parts it needs didn't work after 3 tries. Check your connection and run this again."; exit 1; }
  echo "That didn't work (often a passing network problem). Trying again…"; sleep $((10 * n)); n=$((n + 1))
done
echo "\n3/4  Setting up the database…"
./scripts/setup-db.sh "$@"
echo "\n4/4  Putting MarkOS on your Desktop…"
if [ -n "$MARKOS_NO_SHORTCUT" ]; then echo "Skipped (MARKOS_NO_SHORTCUT)."; else ./scripts/make-desktop-app.sh; fi
# The night shift is what makes MarkOS work while you sleep: schedule it now (launchd runs a
# missed night when the Mac wakes). A failure is a warning, never a failed install.
# Same rule as scheduleAtInstall (night-schedule.mjs): MARKOS_NO_SCHEDULE always skips it; CI
# skips it unless MARKOS_FORCE_SCHEDULE asks for it.
if [ -z "$MARKOS_NO_SCHEDULE" ] && { [ -z "$CI" ] || [ -n "$MARKOS_FORCE_SCHEDULE" ]; }; then
  echo "\nScheduling the night shift…"
  "$NODE" scripts/markos.mjs night-shift || echo "  ! Couldn't schedule the night shift. Run later: node scripts/markos.mjs night-shift"
fi

print "\nDone. MarkOS is on your Desktop (the first start builds it, about a minute)."
print "First stop: Settings → Your AI, then Test AI connection."
# Open it now, like an app after it installs: only for a person at a terminal, never in CI.
if [ -t 1 ] && [ -z "$CI" ] && [ -z "$MARKOS_NO_OPEN" ]; then
  print "\nOpening MarkOS…"
  open "${MARKOS_APP:-$HOME/Desktop/MarkOS.app}"
fi
