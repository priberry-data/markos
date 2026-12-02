#!/bin/zsh
# Restore MarkOS's data from a backup made by backup-data.sh — e.g. on a new Mac.
#   ./scripts/restore-data.sh ~/"Library/Mobile Documents/com~apple~CloudDocs/MarkOS Backups/markos-2026-10-17-0230.sql.gz"
# It rebuilds the database from the repo's schema first, so it REPLACES
# whatever data is in the local database now. It asks before doing that, checks the
# backup first, and puts the current data back if the backup won't load.
set -e
REPO="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$HOME/Library/Logs/MarkOS"
source "$REPO/scripts/lib-start.sh"   # Docker, and this install's database secret
DB="supabase_db_$(grep -m1 '^project_id' "$REPO/supabase/config.toml" | cut -d'"' -f2)"
# Absolute, so a path relative to where it was run still works after the cd below.
FILE="${1:A}"
[ -n "$1" ] && [ -f "$FILE" ] || { echo "Usage: $0 <backup .sql.gz>"; exit 1; }
read "?This replaces all MarkOS data on this Mac with $FILE. Type yes to continue: " ok
[ "$ok" = "yes" ] || { echo "Cancelled."; exit 1; }
cd "$REPO"
if native_db; then
  "$NODE" "$REPO/scripts/native-db.mjs" start
  "$NODE" "$REPO/scripts/native-db.mjs" restore "$FILE"
  echo "Restored from $FILE"
  echo "Backups never hold your X or LinkedIn sign-ins: connect them again in Settings."
  exit 0
fi
# Never wipe first and hope: check the backup, keep a private copy of today's data, and put it
# back if the backup won't load.
gunzip -t "$FILE" 2>/dev/null || { echo "That backup file is damaged (its gzip check failed). Nothing was changed."; exit 1; }
SAFE_DIR="$SUPPORT/restore-safety"
( umask 077; mkdir -p "$SAFE_DIR" ); chmod 700 "$SAFE_DIR"
SAFE="$SAFE_DIR/before-restore-$(date +%Y%m%d-%H%M%S).sql.gz"
# Everything in public, connected accounts included, so a failed restore loses nothing. Owner-only,
# and deleted once the restore has worked.
( umask 077; setopt pipefail; docker exec "$DB" pg_dump -U postgres --data-only --schema=public --no-owner --no-privileges postgres | gzip > "$SAFE" ) \
  || { rm -f "$SAFE"; echo "Couldn't save a copy of your current data, so nothing was changed."; exit 1; }
# load FILE [hold]: rebuild the empty schema, then one transaction, loaded as the stack's
# superuser with triggers paused, so rows that point at each other (sub-products, replies) load
# in any order, and the first error stops it with nothing loaded. The schema seeds the settings
# and controls rows; the backup carries the real ones. With hold, the last steps:
# restore-hold.sql sends every approved or going-out post back to drafts (a backup's old
# approvals never go out by themselves), and markos_after_restore (see the migration) keeps a
# Pause that was on and re-applies the rules a backup from before Phase 0 doesn't carry.
# pg_dump's output empties search_path, hence public. below.
# A backup never lifts Pause: read it before the reset wipes it. If it can't be read, nothing is
# changed (a guess of "not paused" would let a restore lift it).
PAUSED="$(docker exec -i "$DB" psql -U postgres -tAq -c "select coalesce(paused_at::text, 'off') from company_controls where id = 1" 2>/dev/null)" \
  || { rm -f "$SAFE"; echo "Couldn't read whether MarkOS is Paused, so nothing was changed."; exit 1; }
# A backup never turns a seat back on (Restore rule 16): the seats off, retired (6a-3, rule 22) or tripped now stay so,
# and a night limit now is kept (5b-4; read through to_jsonb, so a database from before 5b reads null).
SEATS_OFF="$(docker exec -i "$DB" psql -U postgres -tAq -c "select coalesce(jsonb_agg(jsonb_build_object('key', key, 'status', status, 'tripped_at', tripped_at, 'tripped_reason', tripped_reason, 'night_calls', to_jsonb(s) -> 'night_calls', 'waiting_for', to_jsonb(s) -> 'waiting_for')) filter (where status in ('off', 'retired') or tripped_at is not null or to_jsonb(s) ->> 'night_calls' is not null), '[]'::jsonb)::text from seats s" 2>/dev/null)" \
  || { rm -f "$SAFE"; echo "Couldn't read which team members are off, so nothing was changed."; exit 1; }
SEATS_SQL=${SEATS_OFF//"'"/"''"}
load() {
  supabase db reset || return 1
  {
    echo "set session_replication_role = replica;"
    echo "delete from public.profiles;"
    echo "delete from public.company_controls;"
    # Seeded by the migrations too (markos_ensure_seats); a backup from after Slice 3a carries
    # its own seats rows, and markos_after_restore puts back any the backup lacks.
    echo "delete from public.seats;"
    gunzip -c "$1"
    echo "set session_replication_role = origin;"
    if [ "$2" = hold ]; then
      cat "$REPO/scripts/restore-hold.sql"
      echo "select public.markos_after_restore(nullif('${PAUSED//[^0-9:+. -]/}', '')::timestamptz);"
      echo "select public.markos_keep_seat_controls('${SEATS_SQL}'::jsonb);"
    fi
  } | docker exec -i "$DB" psql -U supabase_admin -d postgres -q -v ON_ERROR_STOP=1 --single-transaction
}
set +e
load "$FILE" hold
ok=$?
if [ $ok -ne 0 ]; then
  echo "The backup didn't load. Putting your data back as it was..."
  # Today's data, as it was: its own controls row (Pause included) and holds; no marker.
  if load "$SAFE"; then
    rm -f "$SAFE"
    own_keys >/dev/null 2>&1
    echo "Your data is back as it was. Nothing from $FILE was loaded."
  else
    echo "Couldn't put your data back automatically. Your copy is safe at: $SAFE"
    echo "Restore it with: ./scripts/restore-data.sh \"$SAFE\""
  fi
  exit 1
fi
set -e
rm -f "$SAFE"
# A second layer: MarkOS also holds approved sends when it next sees this marker (a no-op after
# the steps above). Written only after a load that worked, so a failed restore holds nothing.
"$NODE" -e 'import("./scripts/paths.mjs").then(({ supportDir }) => { const fs = require("fs"), p = require("path"); fs.mkdirSync(supportDir(), { recursive: true }); fs.writeFileSync(p.join(supportDir(), "restored"), new Date().toISOString() + "\n") })'
own_keys || echo "Restored, but couldn't write the database keys: run ./scripts/setup-db.sh"
echo "Restored from $FILE"
echo "Backups never hold your X or LinkedIn sign-ins: connect them again in Settings."
