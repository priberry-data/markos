// The lease sweep (Slice 4b-1). Every running task, ask being routed and night holds a lease its
// process renews each minute (lib/company/work.ts, router.ts, night.ts). A lease that ran out
// means the process stopped (MarkOS was closed, the computer slept or froze): the sweep puts that
// work back, so nothing is lost and nothing fails just because MarkOS restarted. A live lease (this
// process, or a second server's) is never touched. It runs at boot and every minute.
//
// Leases fail safe: an expired lease puts work back in the queue; it never fails it.
import { db } from '@/lib/db'
import { seatRuns } from '@/lib/engine/runs'
import { nowIso, nowMs } from '@/lib/utils/clock'
import { pausedFlag } from '@/lib/utils/jobs'
import { recoverItems, setStatus } from './work'

export interface SweepReport {
  /** Tasks whose lease ran out, back in the queue. */
  requeued: string[]
  /** Waiting tasks whose time came (a plan reset passed), back in the queue. */
  resumed: string[]
  /** Asks cut off while being passed on, routed again. */
  rerouted: string[]
  /** Nights whose lease ran out, marked interrupted (this sweep is the one that marked them). */
  interrupted: Array<{ id: string; trigger: string | null; started_at: string | null }>
}

/**
 * Whether this process may start work by itself: never while Paused, and never in a server the
 * hourly post check started (MARKOS_NO_WAKE=1, Slice 4b-3): that one only posts, and starts no AI call.
 */
export function mayWake(): boolean {
  return !pausedFlag() && process.env.MARKOS_NO_WAKE !== '1'
}

/** Starts work in the background: through the scheduler (Slice 4b-2). Never throws. */
async function wakeTask(id: string) {
  try {
    const { wake } = await import('./wakes')
    wake('task', id)
  } catch { /* paused meanwhile: it stays queued */ }
}
/**
 * After Resume, at boot, and when you open MarkOS on the post check's server: the daytime tasks
 * still queued (no night: night work waits for the night's own queue) start again, through the
 * scheduler. Filtered as the night's queue is (review 4b round 2, should-fix 4): never a task
 * that is yours to do (exec 'founder'), and a repeat's task only while its repeat is active (not
 * paused, held after a restore, or deleted). Asks still routing are woken by the minute sweep.
 * Returns how many it woke.
 */
export async function wakeQueuedDaytime(): Promise<number> {
  if (!mayWake()) return 0
  const { data, error } = await db().from('tasks').select('id, origin, directive_id')
    .eq('status', 'queued').is('night_id', null).neq('exec', 'founder')
  if (error) { console.error('[markos] could not read queued work:', error.message); return 0 }
  const { runnableQueued } = await import('./routines')
  const tasks = await runnableQueued((data ?? []) as Array<{ id: string; origin: string | null; directive_id: string | null }>)
  for (const t of tasks) await wakeTask(t.id)
  return tasks.length
}

// ── a server the post check started (MARKOS_NO_WAKE), and opening MarkOS on it ─────────────────
type Interrupted = SweepReport['interrupted']
// On globalThis: instrumentation and the routes can load separate copies of this module.
const boot = globalThis as { __markosRestoredAtBoot?: boolean; __markosSkippedNights?: Interrupted }

/**
 * At boot (instrumentation.ts), after the lease sweep (review 4b round 2, must-fix 2a): a server
 * that may start work by itself starts the daytime work left queued, so daytime work starts again
 * when MarkOS reopens, including work requeued while the post check's server ran. Not after a
 * restore (the queued rows of a restored backup wait for the night or Resume, as a restored
 * night waits), not while Paused or in the post check's server (mayWake), and not in a server
 * the night shift started (MARKOS_NIGHT_BOOT=1, markos.mjs night and night-shift.sh): the
 * night's own plan takes the queued tasks, so none is woken under it and logged "Not run".
 */
export async function wakeAtBoot(restored: boolean): Promise<number> {
  boot.__markosRestoredAtBoot = restored
  if (restored || process.env.MARKOS_NIGHT_BOOT === '1') return 0
  return wakeQueuedDaytime()
}

/** Nights the post check's server marked interrupted but couldn't pick up (it starts no AI work): kept for when you open MarkOS. */
export function noteSkippedNights(nights: Interrupted): void {
  if (mayWake() || !nights.length) return
  const seen = new Set((boot.__markosSkippedNights ?? []).map(n => n.id))
  boot.__markosSkippedNights = [...(boot.__markosSkippedNights ?? []), ...nights.filter(n => !seen.has(n.id))]
}

/**
 * POST /api/opened (scripts/adopt.mjs): MarkOS was opened on the post check's server. It becomes
 * a normal server with no restart, so nothing mid-send is cut off: wakes are allowed from now on
 * (Resume, the minute sweep, the night pick-up), the daytime work left queued starts (not after a
 * restore), and an interrupted night it left alone is picked up by the usual rules. Does nothing
 * on a normal server.
 */
export async function allowWakes(
  pickUp?: (nights: Interrupted) => Promise<unknown>,
  opts: { night?: boolean } = {},
): Promise<{ adopted: boolean; woke: number; nights: number }> {
  if (process.env.MARKOS_NO_WAKE !== '1') return { adopted: false, woke: 0, nights: 0 }
  delete process.env.MARKOS_NO_WAKE
  // The night shift attached: tonight's plan takes the queued work and the night runs now, so
  // nothing is woken or picked up under it (no "Not run" lines in its log).
  if (opts.night) { boot.__markosSkippedNights = []; return { adopted: true, woke: 0, nights: 0 } }
  const woke = boot.__markosRestoredAtBoot ? 0 : await wakeQueuedDaytime()
  const nights = boot.__markosSkippedNights ?? []
  boot.__markosSkippedNights = []
  if (nights.length) {
    const run = pickUp ?? (async (n: Interrupted) => (await import('@/lib/engine/execs/night')).pickUpInterruptedNight(n))
    await run(nights).catch(err => console.error('[markos] could not pick up the interrupted night:', (err as Error).message))
  }
  return { adopted: true, woke, nights: nights.length }
}

/** Tests only. */
export function resetBootForTests(): void {
  if (!process.env.VITEST) throw new Error('resetBootForTests is for tests only')
  boot.__markosRestoredAtBoot = undefined
  boot.__markosSkippedNights = undefined
}
async function wakeRoute(id: string) {
  try {
    const { wake } = await import('./wakes')
    wake('route', id)
  } catch { /* paused meanwhile: it stays routing, and the next sweep tries again */ }
}

export async function sweepLeases(at: number = nowMs()): Promise<SweepReport> {
  const iso = new Date(at).toISOString()
  const report: SweepReport = { requeued: [], resumed: [], rerouted: [], interrupted: [] }
  const supabase = db()

  // 1. Tasks whose lease ran out go back in the queue (their seat runs are marked failed).
  const back = await recoverItems(at).catch(err => { console.error('[markos] lease sweep (tasks):', (err as Error).message); return [] })
  report.requeued = back.map(t => t.id)

  // 1b. The AI Engineer's running change whose lease ran out (7b-2): back in the queue, its copy kept.
  await import('@/lib/engineer/changes').then(m => m.requeueExpiredChanges(at)).catch(err => { console.error('[markos] lease sweep (code changes):', (err as Error).message) })

  // 2. Waiting tasks whose resume time passed: back in the queue.
  const { data: due } = await supabase.from('tasks').select('id, night_id').eq('status', 'waiting').not('resume_after', 'is', null).lte('resume_after', iso)
  const resumed: Array<{ id: string; night_id: string | null }> = []
  for (const t of due ?? []) {
    if (await setStatus(t.id as string, 'waiting', 'queued', { by: 'resume', patch: { started_at: null } }).catch(() => false)) resumed.push(t as { id: string; night_id: string | null })
  }
  report.resumed = resumed.map(t => t.id)

  // 3. Nights whose lease ran out: interrupted. Their seat runs (reports, the brief) are failed.
  const { data: nights } = await supabase.from('nights').update({
    status: 'failed', error_message: 'Interrupted — MarkOS stopped during the night shift.', finished_at: iso, lease_token: null, lease_until: null,
  }).eq('status', 'running').or(`lease_until.is.null,lease_until.lt.${iso}`).select('id, trigger, started_at')
  report.interrupted = (nights ?? []) as SweepReport['interrupted']
  for (const n of report.interrupted) {
    await seatRuns(supabase.from('agent_runs').update({ status: 'failed', error_message: 'Interrupted — MarkOS stopped while this ran.', completed_at: iso, updated_at: iso })
      .eq('night_id', n.id).eq('status', 'running'))
  }

  // 4. Asks cut off while being passed on are routed again: never "Send it again".
  const { data: routing } = await supabase.from('directives').select('id').eq('status', 'routing').or(`lease_until.is.null,lease_until.lt.${iso}`)
  const cutOff = (routing ?? []).map(d => d.id as string)

  if (mayWake()) {
    // Daytime work (no night) starts again now, so the ask it belongs to can finish today; night
    // work waits for the night's own queue (a resumed night, or the next one).
    for (const t of [...back, ...resumed]) if (!t.night_id) await wakeTask(t.id)
    for (const id of cutOff) {
      // The seat run of the cut-off routing call is closed; routing again opens a new one.
      await supabase.from('agent_runs').update({ status: 'failed', error_message: 'Interrupted — MarkOS stopped while this ran.', completed_at: iso, updated_at: iso })
        .eq('directive_id', id).eq('status', 'running').eq('run_type', 'seat:chief_of_staff')
      await wakeRoute(id)
      report.rerouted.push(id)
    }
  }
  for (const [what, n] of [['task(s) back in the queue', report.requeued.length], ['waiting task(s) resumed', report.resumed.length], ['ask(s) routed again', report.rerouted.length], ['night(s) interrupted', report.interrupted.length]] as const) {
    if (n) console.warn(`[markos] lease sweep: ${n} ${what}`)
  }
  return report
}

/**
 * At boot only: a seat run still marked running whose task, ask and night all hold no live lease
 * was cut off when MarkOS stopped. A seat run of live work (a second server's) is left alone.
 */
export async function closeOrphanSeatRuns(at: number = nowMs()): Promise<number> {
  const supabase = db()
  const iso = new Date(at).toISOString()
  const { data: runs } = await seatRuns(supabase.from('agent_runs').select('id, task_id, directive_id, night_id').eq('status', 'running'))
  if (!runs?.length) return 0
  const ids = (k: 'task_id' | 'directive_id' | 'night_id') => [...new Set(runs.map(r => r[k] as string | null).filter((x): x is string => !!x))]
  const live = async (table: 'tasks' | 'directives' | 'nights', list: string[]) => {
    if (!list.length) return new Set<string>()
    const { data } = await supabase.from(table).select('id').in('id', list).gt('lease_until', iso)
    return new Set((data ?? []).map(r => r.id as string))
  }
  const [t, d, n] = await Promise.all([live('tasks', ids('task_id')), live('directives', ids('directive_id')), live('nights', ids('night_id'))])
  const dead = runs.filter(r => !(r.task_id && t.has(r.task_id as string)) && !(r.directive_id && d.has(r.directive_id as string)) && !(r.night_id && n.has(r.night_id as string)))
  if (!dead.length) return 0
  await seatRuns(supabase.from('agent_runs').update({ status: 'failed', error_message: 'Interrupted — MarkOS stopped while this ran.', completed_at: nowIso(), updated_at: nowIso() })
    .in('id', dead.map(r => r.id as string)).eq('status', 'running'))
  return dead.length
}

// ── the minute sweep ─────────────────────────────────────────────────────────────────────────
// On globalThis: instrumentation and the routes can load separate copies of this module.
const shared = globalThis as { __markosLeaseSweep?: NodeJS.Timeout }

/** Every minute while the server runs (started in instrumentation.ts beside the publisher). */
export function startLeaseSweep(onInterrupted?: (r: SweepReport) => Promise<void>): void {
  if (shared.__markosLeaseSweep) return
  const tick = () => sweepLeases()
    .then(async r => { if (r.interrupted.length && onInterrupted) await onInterrupted(r) })
    // The outbox (Slice 4b-3): a send still claimed after 10 minutes becomes unsure.
    .then(async () => { const { sweepOutbox } = await import('./outbox'); await sweepOutbox() })
    // Drafts not checked yet go back to the Checker when it can read them (5a review): a new day
    // for its daily ten, a call that failed (at most 3 tries a draft).
    .then(async () => { const { requeueChecks } = await import('./checker'); await requeueChecks() })
    .catch(err => console.error('[markos] lease sweep:', (err as Error).message))
  shared.__markosLeaseSweep = setInterval(tick, 60_000)
  shared.__markosLeaseSweep.unref?.()
}
