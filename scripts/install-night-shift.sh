#!/bin/zsh
# Schedules the night shift with launchd: every day at 02:00. If the Mac is
# asleep then, launchd runs it as soon as the Mac wakes.
#   ./scripts/install-night-shift.sh            install or update
#   ./scripts/install-night-shift.sh remove     uninstall
# Optional, so the Mac wakes itself for it (needs your password):
#   sudo pmset repeat wake MTWRFSU 01:55:00
set -e
REPO="$(cd "$(dirname "$0")/.." && pwd)"
# markos.mjs passes the label (a second install gets its own) and the settings to carry, because
# launchd starts the job without the shell's environment.
# MARKOS_SCHEDULE_KIND=posts schedules the hourly post check instead (Slice 4b-3): markos.mjs
# publish, every hour from 07:00 to 23:00, run with this install's node (MARKOS_NODE).
KIND="${MARKOS_SCHEDULE_KIND:-night}"
if [ "$KIND" = posts ]; then
  LABEL="${MARKOS_NIGHT_LABEL:-local.markos.posts}"
  case "$LABEL" in local.markos.posts|local.markos.posts-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;; *) echo "Bad post-check label." >&2; exit 1 ;; esac
  [ -x "${MARKOS_NODE:-}" ] || { echo "MARKOS_NODE must name node." >&2; exit 1; }
else
  LABEL="${MARKOS_NIGHT_LABEL:-local.markos.night-shift}"
  case "$LABEL" in local.markos.night-shift|local.markos.night-shift-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;; *) echo "Bad night-shift label." >&2; exit 1 ;; esac
fi
xml() { local v="$1"; v="${v//&/&amp;}"; v="${v//</&lt;}"; v="${v//>/&gt;}"; printf '%s' "$v"; }
ENVXML=""
for k in ${=MARKOS_NIGHT_ENV_KEYS}; do
  case "$k" in MARKOS_HOME|MARKOS_PORT|MARKOS_PG_PORT|MARKOS_REST_PORT) ;; *) continue ;; esac
  ENVXML="$ENVXML<key>$k</key><string>$(xml "${(P)k}")</string>"
done
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
HOUR="${MARKOS_NIGHT_HOUR:-2}"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
if [ "$1" = "remove" ]; then
  rm -f "$PLIST"
  [ "$KIND" = posts ] && echo "Post check removed." || echo "Night shift removed."
  exit 0
fi

# The job's own log: in this install's folder when it has one (MARKOS_HOME, as in scripts/paths.mjs).
LOGDIR="${MARKOS_HOME:+$MARKOS_HOME/logs}"
LOGDIR="${LOGDIR:-$HOME/Library/Logs/MarkOS}"
JOBLOG="$LOGDIR/launchd-night$( [ "$LABEL" = local.markos.night-shift ] || printf '%s' "-${LABEL##*-}" ).log"
PROGRAM="<string>/bin/zsh</string><string>$REPO/scripts/night-shift.sh</string>"
WHEN="<dict><key>Hour</key><integer>$HOUR</integer><key>Minute</key><integer>0</integer></dict>"
if [ "$KIND" = posts ]; then
  JOBLOG="$LOGDIR/launchd-posts$( [ "$LABEL" = local.markos.posts ] || printf '%s' "-${LABEL##*-}" ).log"
  PROGRAM="<string>$(xml "$MARKOS_NODE")</string><string>$(xml "$REPO/scripts/markos.mjs")</string><string>publish</string>"
  WHEN="<array>"
  for h in $(seq 7 23); do WHEN="$WHEN<dict><key>Hour</key><integer>$h</integer><key>Minute</key><integer>0</integer></dict>"; done
  WHEN="$WHEN</array>"
fi
mkdir -p "$HOME/Library/LaunchAgents" "$LOGDIR"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>$PROGRAM</array>
$( [ -n "$ENVXML" ] && printf '  <key>EnvironmentVariables</key>\n  <dict>%s</dict>\n' "$ENVXML" )
  <key>StartCalendarInterval</key>
  $WHEN
  <key>StandardOutPath</key><string>$(xml "$JOBLOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$JOBLOG")</string>
</dict>
</plist>
PLIST
launchctl bootstrap "gui/$(id -u)" "$PLIST"
if [ "$KIND" = posts ]; then echo "Post check scheduled every hour from 07:00 to 23:00 ($PLIST)."
else echo "Night shift scheduled for ${HOUR}:00 every day ($PLIST)."; fi
