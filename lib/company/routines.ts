// Your own recurring jobs (Slice 4a-5, gap G, F2, F9). The only writer of `routines` and
// `routine_runs` (tests/company/routine-writers.test.ts).
//
// A routine is made only by the founder's click on a finished ask ("Repeat this"), from an ask
// they typed themselves: never from pasted or customer text, never from a decision click or another
// routine, and only when the ask became exactly one part for one seat. It copies that part's seat,
// product and task text. At most 10 are active.
//
// It runs only inside the night shift (lib/engine/execs/night.ts), on full nights, after your own
// queued work, inside the night's caps. Each run writes an ask (origin 'routine') in the routine's
// thread and one task for the seat, with no routing call (D31). Its task has origin 'routine': no
// founder authority, so it can't hand work on, and it counts against the seat's work limit.
// One run per period, ever: the routine_runs primary key. An earlier period is never replayed.
// A restored routine comes back held until you resume it (F9, markos_restore_backfills).
import { db } from '@/lib/db'
import { now, nowIso } from '@/lib/utils/clock'
import { isTaskSeat, listSeats } from './seats'

export type Cadence = 'daily' | 'weekly' | 'monthly'
export const CADENCES: readonly Cadence[] = ['daily', 'weekly', 'monthly']
/** At most this many routines are active (not paused, not deleted). */
export const MAX_ROUTINES = 10
/** At most this many run in one night, the least recently run first (tune). */
export const ROUTINES_PER_NIGHT = 5

export interface Routine {
  id: string
  name: string
  ask: string
  seat: string
  product_id: string | null
  cadence: Cadence
  weekday: number | null
  monthday: number | null
  thread_id: string | null
  source_directive_id: string | null
  created_at: string
  paused_at: string | null
  held_reason: string | null
  deleted_at: string | null
}

const COLS = 'id, name, ask, seat, product_id, cadence, weekday, monthday, thread_id, source_directive_id, created_at, paused_at, held_reason, deleted_at'

/** A refusal the founder reads. */
export class RoutineError extends Error {
  constructor(message: string) { super(message); this.name = 'RoutineError' }
}

export const REWRITE_IT = 'Rewrite it in your words to repeat it'
export const ONE_PER_PART = 'Make one repeat per part'
export const TOO_MANY = `You have ${MAX_ROUTINES} repeats already. Pause or delete one first.`

// ── periods ────────────────────────────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, '0')

/**
 * The date a night belongs to (review 4a, D2): the date of the next 07:00 after it starts, worked
 * out once when the night starts. A 02:00 night is that day's; a night started at 23:00, or by Run
 * now at 15:00, belongs to the next day, so a repeat it runs isn't run again by the 02:00 night.
 * The planner, the due list and the period a run claims all use it.
 */
export function nightDateOf(start: Date, stopHour = 7): Date {
  const at = new Date(start)
  at.setHours(stopHour, 0, 0, 0)
  if (at.getTime() <= start.getTime()) at.setDate(at.getDate() + 1)
  return at
}
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
/** Monday 0 … Sunday 6. */
const isoDay = (d: Date) => (d.getDay() + 6) % 7

/** ISO week, "2026-W51" (the week's Thursday decides its year). */
export function isoWeek(d: Date): string {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  t.setDate(t.getDate() + 3 - isoDay(t))
  const firstThursday = new Date(t.getFullYear(), 0, 4)
  firstThursday.setDate(firstThursday.getDate() + 3 - isoDay(firstThursday))
  const week = 1 + Math.round((t.getTime() - firstThursday.getTime()) / (7 * 86400_000))
  return `${t.getFullYear()}-W${pad(week)}`
}

/** The period a night at `at` (this computer's local time) falls in, for this cadence. */
export function periodOf(cadence: Cadence, at: Date): string {
  if (cadence === 'daily') return dayKey(at)
  if (cadence === 'weekly') return isoWeek(at)
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}`
}

/** The day this routine is due in the period holding `at`. */
function dueDay(r: Pick<Routine, 'cadence' | 'weekday' | 'monthday'>, at: Date): Date {
  const d = new Date(at.getFullYear(), at.getMonth(), at.getDate())
  if (r.cadence === 'weekly') d.setDate(d.getDate() - isoDay(d) + ((r.weekday ?? 1) + 6) % 7)
  if (r.cadence === 'monthly') d.setDate(r.monthday ?? 1)
  return d
}

const active = (r: Pick<Routine, 'paused_at' | 'held_reason' | 'deleted_at'>) => !r.paused_at && !r.held_reason && !r.deleted_at

type Ran = { routine_id: string; period: string; at?: string | null }

/**
 * Pure: the routines due on the night dated `at` (nightDateOf), the least recently run first (one
 * never run before them all, then the oldest), at most ROUTINES_PER_NIGHT. Due means active (not
 * paused, held or deleted), not yet run in the current period, and its due day in that period is
 * tonight or earlier (a missed Monday runs on Tuesday, once), but not before the day it was made.
 */
export function dueRoutines<R extends Routine>(routines: R[], ran: Ran[], at: Date): R[] {
  const done = new Set(ran.map(x => `${x.routine_id} ${x.period}`))
  const last = new Map<string, number>()
  for (const x of ran) {
    const t = x.at ? Date.parse(x.at) : 0
    if (t > (last.get(x.routine_id) ?? -1)) last.set(x.routine_id, t)
  }
  const today = new Date(at.getFullYear(), at.getMonth(), at.getDate())
  return routines
    .filter(active)
    .filter(r => !done.has(`${r.id} ${periodOf(r.cadence, at)}`))
    .filter(r => {
      const due = dueDay(r, at)
      const made = new Date(r.created_at)
      const madeDay = new Date(made.getFullYear(), made.getMonth(), made.getDate())
      return due.getTime() <= today.getTime() && due.getTime() >= madeDay.getTime()
    })
    .sort((a, b) => (last.get(a.id) ?? -1) - (last.get(b.id) ?? -1) || Date.parse(a.created_at) - Date.parse(b.created_at))
    .slice(0, ROUTINES_PER_NIGHT)
}

// ── words ──────────────────────────────────────────────────────────────────────────────────

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`

/** "Every night", "Every Monday", "Every month on the 1st". */
export function cadenceWords(r: Pick<Routine, 'cadence' | 'weekday' | 'monthday'>): string {
  if (r.cadence === 'daily') return 'Every night'
  if (r.cadence === 'weekly') return `Every ${WEEKDAYS[r.weekday ?? 1]}`
  return `Every month on the ${ordinal(r.monthday ?? 1)}`
}

/** The next night this routine will run, from `at` (a date, local). */
export function nextRun(r: Routine, ran: Ran[], at: Date): Date | null {
  if (!active(r)) return null
  for (let i = 0; i < 62; i++) {
    const d = new Date(at.getFullYear(), at.getMonth(), at.getDate() + i, 2)
    if (dueRoutines([r], ran, d).length) return d
  }
  return null
}

/** A run held back on this night: does the next night still fall in the same period (D5)? */
export function keepsPeriod(r: Pick<Routine, 'cadence'>, nightDate: Date): boolean {
  const next = new Date(nightDate)
  next.setDate(next.getDate() + 1)
  return periodOf(r.cadence, nightDate) === periodOf(r.cadence, next)
}

/** "Repeat · Mon 14 Dec": how a run shows in its thread. */
export function runWords(at: Date): string {
  return `Repeat · ${at.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`
}

// ── the founder's clicks ───────────────────────────────────────────────────────────────────

/**
 * "Repeat this" on a finished ask. Refuses a marked or pasted ask, any ask the founder didn't type,
 * an ask that isn't exactly one part for one seat, and an 11th active routine.
 */
export async function makeRoutine(directiveId: string, cadence: Cadence, day?: number | null): Promise<Routine> {
  if (!CADENCES.includes(cadence)) throw new RoutineError('Choose every night, every week or every month.')
  const supabase = db()
  const { data: d } = await supabase.from('directives').select('id, text, origin, tainted, pasted, status, thread_id').eq('id', directiveId).maybeSingle()
  if (!d) throw new RoutineError('That ask doesn’t exist any more.')
  if (d.tainted || (Array.isArray(d.pasted) && d.pasted.length > 0)) throw new RoutineError(REWRITE_IT)
  if (d.origin !== 'founder') throw new RoutineError('Only an ask you typed can repeat.')
  const { data: parts } = await supabase.from('tasks').select('exec, product_id, task, tainted').eq('directive_id', directiveId).is('parent_id', null)
  const seats = await listSeats()
  const real = (parts ?? []).filter(p => p.exec !== 'founder')
  if (d.status !== 'routed' || real.length !== 1 || (parts ?? []).length !== 1 || !isTaskSeat(seats, real[0].exec as string)) throw new RoutineError(ONE_PER_PART)
  if (real[0].tainted) throw new RoutineError(REWRITE_IT)
  const at = now()
  const weekday = cadence === 'weekly' ? (Number.isInteger(day) && day! >= 0 && day! <= 6 ? day! : at.getDay()) : null
  const monthday = cadence === 'monthly' ? (Number.isInteger(day) && day! >= 1 && day! <= 28 ? day! : Math.min(at.getDate(), 28)) : null
  const task = String(real[0].task)
  // One database call that locks, counts the active repeats and inserts (review 4a): a double click
  // can't make an 11th, and the same ask can't repeat twice (a unique index on its source ask).
  const { data: id, error } = await supabase.rpc('markos_insert_routine', { r: {
    name: task.length > 60 ? `${task.slice(0, 59)}…` : task,
    ask: task, seat: real[0].exec, product_id: real[0].product_id ?? null,
    cadence, weekday, monthday,
    // Runs show in the thread this ask is in.
    thread_id: (d.thread_id as string | null) ?? d.id, source_directive_id: d.id,
    created_at: nowIso(),
  } })
  if (error) throw routineDbError(error)
  const { data, error: e2 } = await supabase.from('routines').select(COLS).eq('id', id as string).single()
  if (e2) throw new RoutineError(`Couldn’t save it: ${e2.message}`)
  return data as Routine
}

export const ALREADY_REPEATS = 'This ask already repeats. Change that repeat in Settings instead.'

/** The database's refusals, in the founder's words. */
function routineDbError(error: { message: string; code?: string }): RoutineError {
  if (/MARKOS_TOO_MANY_ROUTINES/.test(error.message)) return new RoutineError(TOO_MANY)
  if (error.code === '23505' || /routines_source_active/.test(error.message)) return new RoutineError(ALREADY_REPEATS)
  return new RoutineError(`Couldn’t save it: ${error.message}`)
}

async function change(id: string, patch: Partial<Routine>): Promise<Routine> {
  const { data, error } = await db().from('routines').update(patch).eq('id', id).is('deleted_at', null).select(COLS).maybeSingle()
  if (error) throw new RoutineError(error.message)
  if (!data) throw new RoutineError('That repeat doesn’t exist any more.')
  return data as Routine
}

export function pauseRoutine(id: string): Promise<Routine> {
  return change(id, { paused_at: nowIso() })
}

/**
 * Resume clears a pause and the hold after a restore (F9). Refused when it would be an 11th: the
 * same locked count as makeRoutine, in one database call.
 */
export async function resumeRoutine(id: string): Promise<Routine> {
  const { data: found, error } = await db().rpc('markos_resume_routine', { p_id: id })
  if (error) throw routineDbError(error)
  if (!found) throw new RoutineError('That repeat doesn’t exist any more.')
  const { data, error: e2 } = await db().from('routines').select(COLS).eq('id', id).single()
  if (e2) throw new RoutineError(e2.message)
  // A task left queued from an earlier period is cancelled, so the repeat can't run twice once it
  // runs again (round 2 of review 4a); this period's own task stays.
  const r = data as Routine
  await cancelQueuedRuns(id, { except: periodOf(r.cadence, nightDateOf(now())), why: 'A newer run of its repeat replaces it.' }).catch(() => 0)
  return r
}

/**
 * Deleting a repeat also cancels its task still queued (one a cap stopped), so it no longer holds
 * the seat's place or counts in tonight's plan. A paused repeat's task stays queued and waits for
 * Resume (runnableQueued keeps it out of the night meanwhile).
 */
export async function deleteRoutine(id: string): Promise<Routine> {
  const gone = await change(id, { deleted_at: nowIso() })
  await cancelQueuedRuns(id).catch(() => 0)
  return gone
}

/** Cancels this repeat's tasks still queued (all, or all but one period's); returns how many. */
export async function cancelQueuedRuns(routineId: string, opts: { except?: string; why?: string } = {}): Promise<number> {
  const supabase = db()
  const { data: runs } = await supabase.from('routine_runs').select('directive_id, period').eq('routine_id', routineId).not('directive_id', 'is', null)
  const asks = (runs ?? []).filter(r => r.period !== opts.except).map(r => r.directive_id as string)
  if (!asks.length) return 0
  const { data: tasks } = await supabase.from('tasks').select('id').eq('origin', 'routine').eq('status', 'queued').in('directive_id', asks)
  const { setStatus } = await import('./work')
  let n = 0
  for (const t of tasks ?? []) {
    if (await setStatus(t.id as string, 'queued', 'cancelled', { by: 'cancel', patch: { error_message: opts.why ?? 'Its repeat was deleted.', finished_at: nowIso() } })) n++
  }
  return n
}

// ── the night ──────────────────────────────────────────────────────────────────────────────

/** Every routine that isn't deleted, oldest first, with the runs of the periods that matter. */
export async function listRoutines(): Promise<{ routines: Routine[]; runs: Array<{ routine_id: string; period: string; at: string }> }> {
  const supabase = db()
  const { data: rows } = await supabase.from('routines').select(COLS).is('deleted_at', null).order('created_at')
  const routines = (rows ?? []) as Routine[]
  if (!routines.length) return { routines, runs: [] }
  const { data: runs } = await supabase.from('routine_runs').select('routine_id, period, at').in('routine_id', routines.map(r => r.id)).order('at', { ascending: false })
  return { routines, runs: (runs ?? []) as Array<{ routine_id: string; period: string; at: string }> }
}

/** The routines due on the night dated `nightDate` (nightDateOf; code only, no AI call). */
export async function dueTonight(nightDate: Date = nightDateOf(now())): Promise<Routine[]> {
  const { routines, runs } = await listRoutines()
  return dueRoutines(routines, runs, nightDate)
}

/**
 * Of these queued tasks, the ones the night may run (review 4a, S2): every task that isn't a
 * repeat's, and a repeat's only while its repeat is active (not paused, held after a restore, or
 * deleted). A repeat's task whose repeat can't be found is not run.
 */
export async function runnableQueued<T extends { id: string; origin?: string | null; directive_id?: string | null }>(tasks: T[]): Promise<T[]> {
  const theirs = tasks.filter(t => t.origin === 'routine')
  if (!theirs.length) return tasks
  const asks = [...new Set(theirs.map(t => t.directive_id).filter((x): x is string => !!x))]
  const { data: runs } = asks.length ? await db().from('routine_runs').select('routine_id, directive_id').in('directive_id', asks) : { data: [] }
  const ids = [...new Set((runs ?? []).map(r => r.routine_id as string))]
  const { data: rows } = ids.length ? await db().from('routines').select('id, paused_at, held_reason, deleted_at').in('id', ids) : { data: [] }
  const live = new Set((rows ?? []).filter(r => active(r as Routine)).map(r => r.id as string))
  const ok = new Set((runs ?? []).filter(r => live.has(r.routine_id as string)).map(r => r.directive_id as string))
  return tasks.filter(t => t.origin !== 'routine' || (!!t.directive_id && ok.has(t.directive_id)))
}

export interface QueuedTask {
  id: string; exec: string; task: string; priority: string; origin: string | null; directive_id: string | null; product_id: string | null
  root_id: string | null
  /** Where the work began: its root task's origin (a hand-off made from your ask is 'founder'), else its own. */
  root_origin: string | null
  /** Its root couldn't be read (a read error, not a deleted root): it waits rather than being cancelled (round 5). */
  root_unread?: boolean
}

/**
 * The queued work a night runs, oldest first: any seat but yours, at most `limit` (20), counted
 * after a paused, held or deleted repeat's leftover task is left out (round 2 of review 4a), so
 * such tasks can't take the places of your asks. Read a page at a time until there are enough.
 */
export async function queuedForNight(onlyProducts?: string[], limit = 20, waits?: (t: QueuedTask) => boolean): Promise<QueuedTask[]> {
  const out: QueuedTask[] = []
  const page = 50
  for (let from = 0; out.length < limit; from += page) {
    let q = db().from('tasks').select('id, exec, task, priority, origin, directive_id, product_id, root_id').eq('status', 'queued').neq('exec', 'founder')
    if (onlyProducts) q = q.in('product_id', onlyProducts.length ? onlyProducts : ['00000000-0000-0000-0000-000000000000'])
    const { data, error } = await q.order('created_at').order('id').range(from, from + page - 1)
    // A queue that can't be read is an empty one tonight, as before (round 3): logged, not thrown.
    if (error) { console.error('[markos] could not read the queue:', error.message); break }
    const rows = (data ?? []) as QueuedTask[]
    const roots = [...new Set(rows.map(r => r.root_id).filter((x): x is string => !!x))]
    const { data: rootRows, error: rootError } = roots.length ? await db().from('tasks').select('id, origin').in('id', roots) : { data: [], error: null }
    const originOf = new Map((rootRows ?? []).map(r => [r.id as string, r.origin as string | null]))
    for (const r of rows) {
      r.root_origin = r.root_id && originOf.has(r.root_id) ? originOf.get(r.root_id)! : r.origin
      if (r.root_id && rootError) r.root_unread = true
    }
    // `waits`: work that stays queued tonight (a seat on a paid key at $0) and takes no place.
    out.push(...(await runnableQueued(rows)).filter(t => !waits?.(t)))
    if (rows.length < page) break
  }
  return out.slice(0, limit)
}

/**
 * At $0 billed (round 4 of review 4a): queued work on a seat with a paid key that isn't part of one
 * of your own asks is cancelled with the reason, so it can't wait night after night. A repeat's
 * leftover task also gives back its period's claim. Returns how many were cancelled.
 */
export async function cancelRefusedQueued(tasks: QueuedTask[], why: string): Promise<number> {
  if (!tasks.length) return 0
  const { setStatus } = await import('./work')
  const { settleAsk } = await import('@/lib/engine/execs/tasks')
  let n = 0
  for (const t of tasks) {
    if (!(await setStatus(t.id, 'queued', 'cancelled', { by: 'cancel', patch: { error_message: why, finished_at: nowIso() } }))) continue
    n++
    if (t.origin === 'routine' && t.directive_id) await releaseRunOf(t.directive_id)
    await settleAsk(t).catch(e => console.error('[markos] could not write the ask outcome:', (e as Error).message))
  }
  return n
}

/** Takes back the claim of the repeat run that wrote this ask (its task was cancelled at $0; round 4). */
export async function releaseRunOf(directiveId: string): Promise<void> {
  await db().from('routine_runs').delete().eq('directive_id', directiveId)
}

/** Takes back a repeat's claim on this night's period (its work was refused at $0; round 3). */
export async function releaseRun(routineId: string, nightDate: Date, cadence: Cadence): Promise<void> {
  await db().from('routine_runs').delete().eq('routine_id', routineId).eq('period', periodOf(cadence, nightDate))
}

/**
 * Claims this night's period for the run (the primary key: a second night in the same period gets
 * nothing), writes its ask and its one task, and returns the task's id, or null when it already
 * ran. `nightDate` is the night's date (nightDateOf), worked out once when the night started. If
 * writing the ask or the task fails, the claim is taken back, so the period isn't spent with no run.
 */
export async function runRoutine(r: Routine, nightId: string | null, nightDate: Date = nightDateOf(now())): Promise<string | null> {
  const supabase = db()
  const period = periodOf(r.cadence, nightDate)
  const { data: claimed, error } = await supabase.from('routine_runs')
    .upsert({ routine_id: r.id, period, night_id: nightId, at: nowIso() }, { onConflict: 'routine_id,period', ignoreDuplicates: true })
    .select('routine_id')
  if (error) throw new Error(`Couldn’t start the repeat: ${error.message}`)
  if (!claimed?.length) return null
  let directiveId: string | null = null
  try {
    return await writeRun(r, nightId, period, id => { directiveId = id })
  } catch (err) {
    // Take the claim back (and the ask, if it was written), so tomorrow night can run it.
    await supabase.from('routine_runs').delete().eq('routine_id', r.id).eq('period', period)
    if (directiveId) await supabase.from('directives').delete().eq('id', directiveId)
    throw err
  }
}

async function writeRun(r: Routine, nightId: string | null, period: string, wrote: (directiveId: string) => void): Promise<string> {
  const supabase = db()
  // The routine's thread; when the first one is gone, this run starts a new one.
  let thread = r.thread_id
  if (thread) {
    const { data: t } = await supabase.from('directives').select('id').eq('id', thread).maybeSingle()
    if (!t) thread = null
  }
  const { data: d, error: e2 } = await supabase.from('directives').insert({
    text: r.ask, target_exec: r.seat, status: 'routed', origin: 'routine', tainted: false, pasted: [], thread_id: thread,
  }).select('id').single()
  if (e2) throw new Error(`Couldn’t write the repeat’s ask: ${e2.message}`)
  wrote(d.id as string)
  if (!thread) await supabase.from('routines').update({ thread_id: d.id }).eq('id', r.id)
  await supabase.from('routine_runs').update({ directive_id: d.id }).eq('routine_id', r.id).eq('period', period)
  const { createTasks } = await import('@/lib/engine/execs/tasks')
  const [taskId] = await createTasks([{
    exec: r.seat as Parameters<typeof createTasks>[0][number]['exec'], origin: 'routine', directiveId: d.id as string,
    productId: r.product_id, nightId, task: r.ask,
  }])
  return taskId
}
