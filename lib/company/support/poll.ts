// When the Support inbox is read (Slice 6b-2, D77): every 15 minutes while MarkOS runs, and in the
// night's "Support inbox" step. A read is code only (./imap.ts). Then the messages waiting are
// triaged, one at a time, in a place in the scheduler ranked below your asks, up to the daily cap.
//
// Pause stops both: no connection and no AI call. Support turned off (or still waiting for its
// first click) stops both. No connection, no read. A computer that slept through ticks reads once
// when it wakes, never a burst: the timer only ever has one read in flight, and a tick that finds
// the last read less than 15 minutes old does nothing.
import { db } from '@/lib/db'
import { nowMs } from '@/lib/utils/clock'
import { SUPPORT_KEY } from '@/lib/engine/schemas'
import { hasOutsideKey } from '../outside-keys'
import { InboxError, readInbox } from './imap'

export const POLL_MS = 15 * 60_000

/** Is Support taking work now: on (not off, not waiting, not tripped, not retired), and MarkOS not Paused? */
export async function supportWorking(): Promise<boolean> {
  const { isPaused } = await import('../controls')
  if (await isPaused()) return false
  const { data } = await db().from('seats').select('status, tripped_at, waiting_for').eq('key', SUPPORT_KEY).maybeSingle()
  return !!data && data.status === 'active' && !data.tripped_at && !data.waiting_for
}

export interface PollOutcome { productId: string; read: number; kept: number; error: string | null }

/**
 * Reads every connected inbox once (code only). Returns what each read found, with code's words
 * for a failure. Does nothing while Paused or while Support isn't working.
 */
export async function pollInboxes(): Promise<PollOutcome[]> {
  if (!(await supportWorking())) return []
  const { data: products } = await db().from('products').select('id').order('created_at')
  const out: PollOutcome[] = []
  for (const p of products ?? []) {
    const id = p.id as string
    if (!hasOutsideKey(id, 'imap')) continue
    try {
      const r = await readInbox(id)
      out.push({ productId: id, read: r.read, kept: r.kept, error: null })
    } catch (err) {
      out.push({ productId: id, read: 0, kept: 0, error: err instanceof InboxError ? err.message : 'MarkOS couldn’t read the inbox.' })
    }
  }
  return out
}

/**
 * Triages what waits, for every product, in a scheduler place below your asks, within the daily
 * cap. Stops at the first refusal (Paused, Support off, a cap): the rest wait for the next pass. A
 * message that fails on its own counts a try and the pass goes on to the next one.
 */
export async function triageWaiting(signal?: AbortSignal): Promise<number> {
  if (!(await supportWorking())) return 0
  const { withPlace } = await import('../wakes')
  const { nextToTriage } = await import('./messages')
  const { LeaseLost, triageMessage, wasCountedTry } = await import('./triage')
  const { data: products } = await db().from('products').select('id').order('created_at')
  let sorted = 0
  for (const p of products ?? []) {
    for (const id of await nextToTriage(p.id as string)) {
      if (signal?.aborted) return sorted
      try {
        const r = await withPlace({ name: 'Support triage', seat: SUPPORT_KEY, origin: 'routine', signal }, () => triageMessage(id, { signal }))
        if (r.state === 'triaged') sorted++
      } catch (err) {
        // Another pass took this message while its call ran (review 6b round 3): it's that pass's
        // now, so this one goes on to the next.
        if (err instanceof LeaseLost) continue
        // The message's own failure (counted; set aside after 3): on to the next. A refusal stops the pass.
        if (!wasCountedTry(err)) return sorted
      }
    }
  }
  return sorted
}

// ---- the timer -------------------------------------------------------------------------------
const shared = globalThis as { __markosInboxPoll?: ReturnType<typeof setInterval>; __markosInboxBusy?: boolean; __markosInboxLast?: number }

/** One tick: at most one read in flight, and none within 15 minutes of the last (a wake after sleep reads once). */
export async function inboxTick(): Promise<'ran' | 'busy' | 'early'> {
  if (shared.__markosInboxBusy) return 'busy'
  const now = nowMs()
  if (shared.__markosInboxLast !== undefined && now - shared.__markosInboxLast < POLL_MS - 5_000) return 'early'
  shared.__markosInboxBusy = true
  shared.__markosInboxLast = now
  try {
    const polled = await pollInboxes()
    if (polled.length) await triageWaiting()
    return 'ran'
  } finally {
    shared.__markosInboxBusy = false
  }
}

/** Tests: forget the last tick. */
export function resetInboxTickForTests(): void {
  shared.__markosInboxBusy = false
  shared.__markosInboxLast = undefined
  if (shared.__markosInboxPoll) clearInterval(shared.__markosInboxPoll)
  shared.__markosInboxPoll = undefined
}

/**
 * Started once by instrumentation.ts. Right after a restore (`restored`), the first read waits a
 * full 15 minutes, like every later one (review 6b): time to look at what came back, or Pause,
 * before MarkOS reads the inbox again and Support sorts what it finds.
 */
export function startInboxPoll(opts: { restored?: boolean } = {}): void {
  if (shared.__markosInboxPoll) return
  if (opts.restored) shared.__markosInboxLast = nowMs()
  shared.__markosInboxPoll = setInterval(() => { inboxTick().catch(() => undefined) }, 60_000)
  shared.__markosInboxPoll.unref?.()
}
