// The two stop controls (Phase 0, design §9 "Words you meet").
//
//   Pause              stops every model call and holds every send until Resume.
//   Away until <date>  holds every send and shrinks the nights. Three days without a
//                      visit starts Away silently.
//
// Any hold beats any send time, and only the founder's click releases it. The publisher's
// claim query applies the same rules in SQL (company_hold in the migration), so this file
// is for the app, the nights and the header; it is not what stops a post.
import { db } from '@/lib/db'
import { now as clockNow } from '@/lib/utils/clock'
import { cancelAllJobs, PausedError, setPausedFlag, stopAllCalls } from '@/lib/utils/jobs'
import { drainWaiting } from './wakes'

export { PausedError }

export const AUTO_AWAY_MS = 3 * 86400_000

export interface Controls {
  paused_at: string | null
  away_until: string | null
  away_auto_since: string | null
  updated_at: string | null
}

export type Hold =
  | { kind: 'none' }
  | { kind: 'paused'; since: Date }
  | { kind: 'away'; until: Date }
  | { kind: 'away_auto'; since: Date | null }

export interface HoldState {
  hold: Hold
  /** Every send waits. True for Pause and both kinds of Away. */
  holdsSends: boolean
  /** Model calls are stopped (Pause only). */
  stopsModelCalls: boolean
  /**
   * How small tonight's shift is: 'pause' = code checks and the fallback brief only;
   * 'away' = code checks, saved queries and the brief; null = a normal night.
   */
  smallNight: 'pause' | 'away' | null
  /** Approved sends already held (Away or a restored backup), waiting for Release. */
  held: number
}

const EMPTY: Controls = { paused_at: null, away_until: null, away_auto_since: null, updated_at: null }

/**
 * Pure: which hold applies at `now`. Pause beats everything; then a dated Away; then the
 * automatic one, when the last founder event is more than 3 days old, or there has never
 * been one (fail closed, same as the SQL). A visit after an automatic Away ends the Away,
 * but the sends it held stay held until Release (they carry held_reason; see `held`).
 */
export function awayState(lastEventAt: Date | string | null, controls: Controls | null, now: Date): Hold {
  const c = controls ?? EMPTY
  if (c.paused_at) return { kind: 'paused', since: new Date(c.paused_at) }
  if (c.away_until && new Date(c.away_until).getTime() > now.getTime()) return { kind: 'away', until: new Date(c.away_until) }
  const last = lastEventAt ? new Date(lastEventAt) : null
  if (!last || last.getTime() < now.getTime() - AUTO_AWAY_MS) {
    return { kind: 'away_auto', since: last ? new Date(last.getTime() + AUTO_AWAY_MS) : null }
  }
  return { kind: 'none' }
}

export function describeHold(hold: Hold): Omit<HoldState, 'hold' | 'held'> {
  return {
    holdsSends: hold.kind !== 'none',
    stopsModelCalls: hold.kind === 'paused',
    smallNight: hold.kind === 'paused' ? 'pause' : hold.kind === 'none' ? null : 'away',
  }
}

/** The controls row. A restored backup may have wiped it: it comes back empty. */
export async function getControls(): Promise<Controls> {
  const { data, error } = await db().from('company_controls')
    .select('paused_at, away_until, away_auto_since, updated_at').eq('id', 1).maybeSingle()
  if (error) throw new Error(`Could not read Pause and Away: ${error.message}`)
  if (!data) {
    await ensureRow()
    return { ...EMPTY }
  }
  syncPausedFlag(Boolean(data.paused_at))
  return data as Controls
}

async function ensureRow() {
  const { error } = await db().from('company_controls').upsert({ id: 1 }, { onConflict: 'id', ignoreDuplicates: true })
  if (error) throw new Error(`Could not set up Pause and Away: ${error.message}`)
}

async function writeControls(fields: Partial<Controls>): Promise<Controls> {
  await ensureRow()
  const { data, error } = await db().from('company_controls')
    .update({ ...fields, updated_at: clockNow().toISOString() }).eq('id', 1)
    .select('paused_at, away_until, away_auto_since, updated_at')
  if (error) throw new Error(`Could not change Pause and Away: ${error.message}`)
  if (!data?.length) throw new Error('Could not change Pause and Away: the controls row is missing.')
  syncPausedFlag(Boolean(data[0].paused_at))
  return data[0] as Controls
}

export async function lastFounderEventAt(): Promise<string | null> {
  const { data, error } = await db().from('founder_events').select('at').order('at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(`Could not read your last visit: ${error.message}`)
  return (data?.at as string | undefined) ?? null
}

/** How many approved sends are held, waiting for the founder's Release. */
export async function heldCount(): Promise<number> {
  const { count, error } = await db().from('content_items').select('id', { count: 'exact', head: true })
    .eq('status', 'approved').not('held_reason', 'is', null)
  if (error) throw new Error(`Could not count held sends: ${error.message}`)
  return count ?? 0
}

/**
 * Everything the nights, the publisher's helpers and the header need, at `now`.
 * lib/engine/execs/night.ts calls this to decide how small tonight's shift is.
 */
export async function holdState(now: Date = clockNow()): Promise<HoldState> {
  const [controls, last, held] = await Promise.all([getControls(), lastFounderEventAt(), heldCount()])
  const hold = awayState(last, controls, now)
  return { hold, held, ...describeHold(hold) }
}

export async function isPaused(): Promise<boolean> {
  return Boolean((await getControls()).paused_at)
}

/** Throws when Paused. Entry points call it before they write a row for new work. */
export async function assertNotPaused(): Promise<void> {
  if (await isPaused()) throw new PausedError()
}

/** Pause: every model call stops (running jobs are aborted) and every send is held. */
export async function pause(): Promise<Controls> {
  const c = await getControls()
  if (c.paused_at) return c
  const out = await writeControls({ paused_at: clockNow().toISOString() })
  const stopped = cancelAllJobs('Paused by you')
  // Work waiting for its place (Slice 4b-2) is dropped from the queue; it stays queued in the database.
  drainWaiting('Paused by you')
  // AI calls made inside a request (not a job) stop too: Pause stops every model call.
  const calls = stopAllCalls()
  if (stopped.length || calls) console.warn(`[markos] Pause stopped ${stopped.length} running job(s) and ${calls} AI call(s)`)
  await refreshNextPost()
  return out
}

/** Resume: daytime work left queued by the Pause starts again, and the post check learns sends may go. */
export async function resume(): Promise<Controls> {
  const c = await writeControls({ paused_at: null })
  try {
    const { wakeQueuedDaytime } = await import('./leases')
    await wakeQueuedDaytime()
  } catch (err) {
    console.error('[markos] could not restart queued work after Resume:', (err as Error).message)
  }
  // Drafts that were due for the Checker while Paused go back to it (never throws).
  const { requeueChecks } = await import('./checker')
  await requeueChecks()
  await refreshNextPost()
  return c
}

/**
 * next-post.json (Slice 4b-3) says whether sends are held. Rewritten whenever Pause, Away or
 * Release change that, so the hourly post check never keeps reading "held" after you're back.
 * Never throws.
 */
async function refreshNextPost(): Promise<void> {
  try {
    const { writeNextPost } = await import('@/lib/social/next-post')
    await writeNextPost()
  } catch { /* writeNextPost logs its own trouble */ }
}

/** Away until a date: every send waits, and the nights shrink, until then. */
export async function setAway(until: Date | string): Promise<Controls> {
  const at = new Date(until)
  if (Number.isNaN(at.getTime())) throw new Error('Pick a date for Away')
  if (at.getTime() <= clockNow().getTime()) throw new Error('Pick a date after today for Away')
  const c = await writeControls({ away_until: at.toISOString() })
  // Hold what is approved now, so it stays held even after Away ends.
  const { error } = await db().rpc('apply_away_hold', { p_now: clockNow().toISOString() })
  if (error) throw new Error(`Could not hold sends for Away: ${error.message}`)
  await refreshNextPost()
  return c
}

/** Back early, or a visit after an automatic Away. Held sends stay held until Release. */
export async function endAway(): Promise<Controls> {
  const c = await writeControls({ away_until: null, away_auto_since: null })
  await refreshNextPost()
  return c
}

/**
 * The founder's Release click: held sends may go out again. It does NOT refresh their
 * approval age, so a send approved more than 7 days ago still expires instead of posting.
 */
export async function release(): Promise<number> {
  const { data, error } = await db().from('content_items').update({ held_reason: null })
    .eq('status', 'approved').in('held_reason', ['away', 'restored']).select('id')
  if (error) throw new Error(`Could not release held sends: ${error.message}`)
  await db().from('notifications').update({ read: true }).eq('type', 'held_sends').eq('read', false)
  await refreshNextPost()
  return data?.length ?? 0
}

/**
 * The founder opened MarkOS. Holds first, then the visit (record_founder_visit in SQL), so
 * the visit that clears the 3-day condition can never release anything by itself.
 */
export async function recordFounderVisit(path: string | null, now: Date = clockNow()): Promise<{ hold: string | null; held: number }> {
  const { data, error } = await db().rpc('record_founder_visit', { p_now: now.toISOString(), p_path: path })
  if (error) throw new Error(`Could not record your visit: ${error.message}`)
  // A visit ends an automatic Away: if next-post.json still says held, the post check learns it
  // may post again (held sends still wait for Release).
  if (!(data as { hold: string | null } | null)?.hold) {
    try {
      const { refreshIfHeld } = await import('@/lib/social/next-post')
      await refreshIfHeld()
    } catch { /* never fails the visit */ }
  }
  return data as { hold: string | null; held: number }
}

// ---- the in-process Pause flag (lib/utils/jobs.ts reads it synchronously) ----------------
function syncPausedFlag(paused: boolean) { setPausedFlag(paused) }

/** The plain shape the header and banners get (and the control routes return). */
export interface ControlsView {
  kind: Hold['kind']
  until: string | null
  since: string | null
  held: number
}

export function toView(s: HoldState): ControlsView {
  const h = s.hold
  return {
    kind: h.kind,
    until: h.kind === 'away' ? h.until.toISOString() : null,
    since: h.kind === 'paused' || h.kind === 'away_auto' ? (h.since ? h.since.toISOString() : null) : null,
    held: s.held,
  }
}
