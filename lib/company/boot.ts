// Safety at boot, before the publisher's first tick (design A6.3, §11 row 0).
//
// A computer left off for two weeks wakes at 02:00 for the catch-up night, or when the
// founder opens it. Before anything can post, MarkOS works out Away from the last founder
// event, expires approvals that are too old or too late, and holds every approved send
// from a restored backup. Then the publisher may tick. The claim checks every rule again,
// so this is about making the state durable and visible, not the only gate.
import fs from 'node:fs'
import path from 'node:path'
import { db } from '@/lib/db'
import { notify } from '@/lib/engine/store'
import { supportDir } from '@/lib/utils/app-dirs'
import { setPausedFlag } from '@/lib/utils/jobs'
import { hrefFor } from '@/lib/ui/route-map'

/** Written by `markos.mjs restore` (and restore-data.sh); read and removed here. */
export const RESTORED_MARKER = 'restored'

export function restoredMarkerPath(): string {
  return path.join(/*turbopackIgnore: true*/ supportDir(), RESTORED_MARKER)
}

export interface SafetyReport { expired: number; heldForAway: number; heldForRestore: number; paused: boolean }

/** Approvals that can't go out now go back to draft, with one notice for all of them. */
export async function expireStaleApprovals(now: Date): Promise<number> {
  const { data, error } = await db().rpc('expire_stale_approvals', { p_now: now.toISOString() })
  if (error) throw new Error(`Could not expire old approvals: ${error.message}`)
  const rows = (data ?? []) as Array<{ id: string; product_id: string; title: string | null }>
  if (rows.length) {
    const products = new Set(rows.map(r => r.product_id))
    await notify(products.size === 1 ? rows[0].product_id : null, {
      type: 'approvals_expired',
      title: rows.length === 1 ? `Expired without posting: “${rows[0].title ?? 'a post'}”` : `${rows.length} approved posts expired without posting`,
      message: 'An approval lasts 7 days, and nothing posts more than 12 hours late without a fresh click. They are back in drafts: approve again or drop them.',
      actionUrl: hrefFor('content'),
    })
  }
  return rows.length
}

/** Hold approved sends while Away is on (dated, or 3 days without a visit). */
export async function applyAwayHold(now: Date): Promise<number> {
  const { data, error } = await db().rpc('apply_away_hold', { p_now: now.toISOString() })
  if (error) throw new Error(`Could not hold sends for Away: ${error.message}`)
  return Number(data ?? 0)
}

/** A backup was loaded: every approved send waits for Release. Then the marker goes. */
export async function applyRestoreHold(): Promise<number> {
  const marker = restoredMarkerPath()
  if (!fs.existsSync(marker)) return 0
  const { data, error } = await db().rpc('hold_restored')
  if (error) throw new Error(`Could not hold sends after a restore: ${error.message}`)
  fs.rmSync(marker, { force: true })
  return Number(data ?? 0)
}

/** Expiry, the Away hold and the restore hold. Runs on every publisher tick too. */
export async function safetySweep(now: Date): Promise<SafetyReport> {
  const heldForRestore = await applyRestoreHold()
  const expired = await expireStaleApprovals(now)
  const heldForAway = await applyAwayHold(now)
  const { data, error } = await db().from('company_controls').select('paused_at').eq('id', 1).maybeSingle()
  if (error) throw new Error(`Could not read Pause: ${error.message}`)
  const paused = Boolean(data?.paused_at)
  setPausedFlag(paused)
  return { expired, heldForAway, heldForRestore, paused }
}

/** Whether this process has reopened the drafts left mid-way (once, after the first success). */
let draftsChecked = false
/** Tests only: lets bootSafety reopen stuck drafts again. */
export function resetDraftCheckForTests(): void {
  if (!process.env.VITEST) throw new Error('resetDraftCheckForTests is for tests only')
  draftsChecked = false
}

/** Runs once at startup, after run recovery and before the publisher starts. */
export async function bootSafety(now: Date): Promise<SafetyReport> {
  // Any seed seat an old database or a restore lacks comes back (markos_ensure_seats).
  try {
    const { ensureSeats } = await import('./seats')
    const added = await ensureSeats()
    if (added) console.warn(`[markos] boot: added ${added} missing seat(s)`)
  } catch (err) {
    console.error('[markos] boot: could not check the seats:', (err as Error).message)
  }
  // The event log keeps 30 days.
  try {
    const { purgeOldEvents } = await import('./events')
    await purgeOldEvents(now.getTime())
  } catch (err) {
    console.error('[markos] boot: could not trim the event log:', (err as Error).message)
  }
  // The attention meter keeps 90 days (Slice 4b-6).
  try {
    const { purgeOldMinutes } = await import('./attention')
    await purgeOldMinutes(now.getTime())
  } catch (err) {
    console.error('[markos] boot: could not trim the attention meter:', (err as Error).message)
  }
  // A gap draft left mid-way when MarkOS stopped: its card goes back to Needs you. Once per
  // process (bootSafety is retried on every tick until the safety sweep passes, and by then a
  // draft may be live), and never a draft this process is writing.
  if (!draftsChecked) {
    try {
      const { reopenStuckDrafts } = await import('./decisions')
      const n = await reopenStuckDrafts()
      draftsChecked = true
      if (n) console.warn(`[markos] boot: ${n} unfinished draft(s) back in Needs you`)
    } catch (err) {
      console.error('[markos] boot: could not check unfinished drafts:', (err as Error).message)
    }
  }
  const report = await safetySweep(now)
  if (report.expired || report.heldForAway || report.heldForRestore) {
    console.warn(`[markos] boot safety: ${report.expired} approval(s) expired, ${report.heldForAway} held for Away, ${report.heldForRestore} held after a restore`)
  }
  return report
}
