import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSource } from '../source'

// Slice 5b-6, part 1 (D56): one clock. Every now() left in the latest body of a database function
// is listed here with why it may read the database's clock instead of the app's. A new now() in a
// function that runs during a night, a brief or a send fails this test until it takes the app's
// time as a parameter (as markos_start_night does) or is listed.

const ALLOWED: Record<string, string> = {
  'update_social_tokens_updated_at/0': 'stamps when a connection’s token row changed; nothing is scheduled from it',
  'content_items_stamp_approval/0': 'a fallback only: both writers that approve (lib/engine/items.ts and the bulk route) send approved_at from the app’s clock',
  'markos_restore_backfills/0': 'runs after a restore, which happens in real time',
  'markos_backfill_decisions/0': 'restore and migration backfill of old rows',
  'markos_backfill_countdowns/0': 'restore and migration backfill: gives restored cards at least 3 real days',
  'markos_retire_seats/0': 'boot and restore: closes work for retired seats, in real time',
  'markos_insert_routine/1': 'a fallback only: lib/company/routines.ts sends created_at from the app’s clock',
  'markos_start_night/1': 'the old one-argument form, kept for an older caller; the app calls the three-argument form with its time',
  'markos_start_night/3': 'a fallback only, when p_now is null; the app always sends it',
  'markos_waiting_decisions/3': 'the one-hour expiry of a record left by a morning email cut off mid-send; p_before is a day back, not now, and the 14-day test leaves the email off',
  'markos_ensure_gap_cards/0': 'the record it writes has no night, and records with no night never expire by time',
}

const FN = /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?(\w+)\s*\(([^)]*)\)[\s\S]*?\$(\w*)\$([\s\S]*?)\$\3\$/gi

/** The latest body of every function, by name and number of arguments. */
function latestBodies(): Map<string, { file: string; body: string }> {
  const dir = 'supabase/migrations'
  const out = new Map<string, { file: string; body: string }>()
  for (const file of readdirSync(join(process.cwd(), dir)).filter(f => f.endsWith('.sql')).sort()) {
    const src = readSource(`${dir}/${file}`)
    for (const m of src.matchAll(FN)) {
      const args = m[2].trim()
      const n = args ? args.split(',').length : 0
      out.set(`${m[1]}/${n}`, { file, body: m[4].replace(/--.*$/gm, '') })
    }
  }
  return out
}

describe('the SQL clock (5b-6)', () => {
  const bodies = latestBodies()
  // now() and every other way to read the database's clock in a function body.
  const CLOCK = /\bnow\(\)|\b(current_timestamp|clock_timestamp|statement_timestamp|transaction_timestamp|localtimestamp|current_date|current_time)\b/i
  const usingNow = [...bodies].filter(([, v]) => CLOCK.test(v.body)).map(([k]) => k).sort()

  it('every now() left in a function is on the list, with why', () => {
    expect(bodies.size).toBeGreaterThan(30)
    expect(usingNow.filter(k => !(k in ALLOWED)), 'add the app’s time as a parameter, or list it with why').toEqual([])
  })

  it('the list holds nothing stale: each entry still reads now()', () => {
    expect(Object.keys(ALLOWED).filter(k => !usingNow.includes(k))).toEqual([])
  })

  it('a night’s started_at comes from the app’s time', () => {
    const start = bodies.get('markos_start_night/3')!.body
    expect(start).toMatch(/insert into nights \([^)]*started_at\)\s*values \([^)]*p_now\)/)
    expect(readSource('lib/engine/execs/night.ts')).toMatch(/rpc\('markos_start_night', \{ p_trigger: trigger, p_now: nowIso\(\)/)
  })
})
