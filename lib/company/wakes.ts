// The priority scheduler (Slice 4b-2): one in-process scheduler over the database queue. Every
// ask's routing and every daytime task starts here (wake), and every night step waits here for its
// place (withPlace), so your ask typed at 03:00 waits only for the job in front of it.
//
//   Priority: routing your ask, then tasks from your asks or decisions (work handed on from your
//   ask counts as yours), then repeats, then the team's own work. Ties go first come, first served.
//   Admission: at most ONE job at a time whose seat's model runs on this computer or your network
//   (whereItRuns 'here' or 'network', matching lib/llm's one-at-a-time local limiter), and up to
//   three others (matching its AI limiter). Admission happens before a job starts. lib/llm's
//   limiters are untouched and never pre-empted.
//   Stop it: the job holding the place on this computer is aborted with a typed reason
//   (Preempted). A task goes back in the queue, never cancelled or failed, and runs again after
//   your ask. Only a job that runs one task can be moved aside; a report or a marketing pass
//   finishes first.
//
// Leases (4b-1) keep a second process safe; this file only orders work inside one process.
// State lives on globalThis: instrumentation and the routes can load separate copies of a module.
import { AsyncResource } from 'node:async_hooks'
import { db } from '@/lib/db'
import { nowMs } from '@/lib/utils/clock'
import { PausedError, cancelJob, pausedFlag, startJob } from '@/lib/utils/jobs'

/** A job moved aside for your ask (Stop it): it goes back in the queue, never cancelled or failed. */
export class Preempted extends Error {
  constructor(message = 'Moved aside so your ask could go first.') { super(message); this.name = 'Preempted' }
}

/** Said in the night's log for a step moved aside by Stop it. */
export const MOVED_ASIDE = 'Moved aside for your ask; it runs again after it.'

// 'check' (Slice 5a-2): the Checker reading a group of drafts by day, behind everything else.
export type WakeKind = 'route' | 'task' | 'check'

/** 0 routing your ask · 1 your asks' and decisions' tasks · 2 repeats · 3 the team's own work. */
export type Priority = 0 | 1 | 2 | 3
export const LOCAL_SLOTS = 1
export const CLOUD_SLOTS = 3

export function priorityOf(kind: WakeKind | 'step', origin?: string | null): Priority {
  if (kind === 'route') return 0
  if (kind === 'check') return 3
  if (origin === 'founder' || origin === 'decision') return 1
  if (origin === 'routine') return 2
  return 3
}

interface Holder {
  key: string
  kind: WakeKind | 'step'
  local: boolean
  priority: Priority
  since: number
  seat: string | null
  /** Moves this holder aside for Stop it, or null when it can't be moved. */
  preempt: (() => void) | null
  /** Set once Stop it moved it aside. */
  preempted?: boolean
}

interface Waiter {
  key: string
  kind: WakeKind | 'step'
  priority: Priority
  local: boolean
  seq: number
  seat: string | null
  admit: (h: Holder) => void
  drop: (err: Error) => void
}

/** `again`: work woken while its old run still held the place (the sweep requeued it under that run): woken once more when the place frees. */
interface State { seq: number; waiting: Waiter[]; holding: Map<string, Holder>; pending: Set<string>; again: Set<string> }
const shared = globalThis as { __markosWakes?: State }
const state = (): State => (shared.__markosWakes ??= { seq: 0, waiting: [], holding: new Map(), pending: new Set(), again: new Set() })

const used = (local: boolean) => [...state().holding.values()].filter(h => h.local === local).length
const fits = (local: boolean) => used(local) < (local ? LOCAL_SLOTS : CLOUD_SLOTS)

/** Admits the highest-priority waiters that fit, oldest first within a priority. */
function pump(): void {
  const s = state()
  s.waiting.sort((a, b) => a.priority - b.priority || a.seq - b.seq)
  const blocked = { local: false, cloud: false }
  for (let i = 0; i < s.waiting.length;) {
    const w = s.waiting[i]
    const pool = w.local ? 'local' : 'cloud'
    // Nothing jumps a waiter ahead of it for the same kind of place.
    if (!blocked[pool] && fits(w.local)) {
      s.waiting.splice(i, 1)
      const h: Holder = { key: w.key, kind: w.kind, local: w.local, priority: w.priority, since: nowMs(), seat: w.seat, preempt: null }
      s.holding.set(w.key, h)
      w.admit(h)
      continue
    }
    blocked[pool] = true
    i++
  }
}

function release(key: string): void {
  state().holding.delete(key)
  pump()
}

/** Where a seat's work runs: on this computer or your network takes the one local place. */
export async function isLocalSeat(seat: string | null): Promise<boolean> {
  try {
    const { applyModelSettings } = await import('@/lib/engine/execs/context')
    await applyModelSettings()
    const { effectiveModel } = await import('./llm')
    const { whereItRuns } = await import('./local')
    const where = whereItRuns(effectiveModel((seat ?? 'chief_of_staff') as Parameters<typeof effectiveModel>[0], {}))
    return where === 'here' || where === 'network'
  } catch {
    return false
  }
}

/** Waits for a place. Rejects with PausedError while Paused, or when Pause drains the queue. */
function enqueue(w: Omit<Waiter, 'seq' | 'admit' | 'drop'>, signal?: AbortSignal): Promise<Holder> {
  return new Promise<Holder>((admit, drop) => {
    if (pausedFlag() && !signal) return drop(new PausedError())
    if (signal?.aborted) return drop(signal.reason ?? new Error('Stopped'))
    const s = state()
    const stop = () => {
      const at = state().waiting.indexOf(waiter)
      if (at >= 0) { state().waiting.splice(at, 1); drop(signal?.reason ?? new Error('Stopped')) }
    }
    const waiter: Waiter = {
      ...w, seq: s.seq++,
      admit: h => { signal?.removeEventListener('abort', stop); admit(h) },
      drop: err => { signal?.removeEventListener('abort', stop); drop(err) },
    }
    signal?.addEventListener('abort', stop, { once: true })
    s.waiting.push(waiter)
    pump()
  })
}

/**
 * Starts work in the background, through the queue. Returns at once. Throws PausedError while
 * Paused, as startJob does, before anything is queued. The same work woken twice runs once.
 * The job runs in the async context of the caller of wake(), never in whatever job happened to
 * free its place (so a night's scopes never leak into daytime work, nor the other way round).
 */
export function wake(kind: WakeKind, id: string): void {
  if (pausedFlag()) throw new PausedError()
  const key = kind === 'task' ? `task:${id}` : kind === 'check' ? `check:${id}` : `directive:${id}`
  const s = state()
  s.again ??= new Set()
  // Already waiting for its place: that wake will read the task as it is now.
  if (s.pending.has(key)) return
  // Its old run still holds the place (the sweep put the task back in the queue under it, or a
  // second wake came while it ran): wake it once more when that run lets go, never drop it.
  if (s.holding.has(key)) { s.again.add(key); return }
  s.pending.add(key)
  const scope = new AsyncResource('markos-wake')
  void (async () => {
    let holder: Holder | null = null
    try {
      const meta = await metaOf(kind, id)
      holder = await enqueue({ key, kind, priority: meta.priority, local: meta.local, seat: meta.seat })
    } catch (err) {
      s.pending.delete(key)
      scope.emitDestroy()
      if (!(err instanceof PausedError)) console.error('[markos] could not queue work:', (err as Error).message)
      return
    }
    s.pending.delete(key)
    const h = holder
    let job: Promise<unknown>
    try {
      job = scope.runInAsyncScope(() => startJob(key, async signal => {
        if (kind === 'task') { const { executeTask } = await import('@/lib/engine/execs/tasks'); return executeTask(id, signal) }
        if (kind === 'check') { const { runCheck } = await import('./checker'); return runCheck(id, signal) }
        const { routeAsk } = await import('./router'); return routeAsk(id, signal)
      }))
    } catch (err) {
      // Paused between the wake and its turn: the work stays queued (or routing) for later.
      release(key)
      scope.emitDestroy()
      if (!(err instanceof PausedError)) console.error('[markos] could not start work:', (err as Error).message)
      return
    }
    h.preempt = kind === 'task' ? () => { h.preempted = true; cancelJob(key, new Preempted()) } : null
    void job.finally(() => {
      release(key)
      scope.emitDestroy()
      // Moved aside for your ask: back in the queue, it runs again after it (behind it by priority).
      // Woken again while it ran: the same. The new run reads the row, so a task already finished
      // does nothing.
      const again = s.again.delete(key)
      if ((h.preempted || again) && !pausedFlag()) { try { wake(kind, id) } catch { /* paused meanwhile: it stays queued */ } }
    })
  })()
}

/** A check that is waiting for its place or running now (lib/company/checker.ts re-queue skips it). */
export function checkInHand(groupId: string): boolean {
  const key = `check:${groupId}`
  const s = state()
  return s.pending.has(key) || s.holding.has(key) || s.waiting.some(w => w.key === key)
}

async function metaOf(kind: WakeKind, id: string): Promise<{ priority: Priority; local: boolean; seat: string | null }> {
  if (kind === 'route') return { priority: 0, local: await isLocalSeat('chief_of_staff'), seat: 'chief_of_staff' }
  if (kind === 'check') return { priority: 3, local: await isLocalSeat('director'), seat: 'gate' }
  const { data } = await db().from('tasks').select('exec, origin, root_id').eq('id', id).maybeSingle()
  let origin = (data?.origin as string | null) ?? null
  // Work handed on from your ask carries your ask's place in the queue.
  if (data?.root_id && data.root_id !== id) {
    const { data: root } = await db().from('tasks').select('origin').eq('id', data.root_id as string).maybeSingle()
    origin = (root?.origin as string | null) ?? origin
  }
  const seat = (data?.exec as string | null) ?? null
  return { priority: priorityOf('task', origin), local: await isLocalSeat(seat), seat }
}

/**
 * A night step's place: waits its turn (by priority), then runs `fn` holding it. `preempt` is how
 * Stop it moves the step aside: only a step that runs one task passes it, and it aborts that
 * step's own signal, never the night's. The place is held only while `fn` runs. The night's Stop
 * and Pause (its `signal`) take it out of the queue while it waits.
 */
export async function withPlace<T>(
  p: { name: string; seat: string | null; origin?: string | null; signal?: AbortSignal; preempt?: () => void },
  fn: () => Promise<T>,
): Promise<T> {
  const key = `step:${state().seq}:${p.name}`
  const local = await isLocalSeat(p.seat)
  const holder = await enqueue({ key, kind: 'step', priority: priorityOf('step', p.origin ?? null), local, seat: p.seat }, p.signal ?? new AbortController().signal)
  holder.preempt = p.preempt ? () => { holder.preempted = true; p.preempt!() } : null
  try {
    return await fn()
  } finally {
    release(key)
  }
}

/** Pause: work not yet started is dropped from the queue (it stays queued or routing in the database). */
export function drainWaiting(reason = 'Paused by you'): number {
  const s = state()
  s.again?.clear()
  const dropped = s.waiting.splice(0, s.waiting.length)
  for (const w of dropped) w.drop(new PausedError(reason))
  return dropped.length
}

/**
 * Stop it: the job holding the place on this computer is moved aside so the work waiting for it
 * goes next. Returns what it moved, or null when nothing could be: no job holds that place,
 * nothing waits for it, or the job can't be moved aside (routing an ask, a report, a marketing
 * pass: they finish first).
 */
export function stopCurrent(reason: 'preempt' = 'preempt'): { key: string; seat: string | null } | null {
  void reason
  const s = state()
  if (!s.waiting.some(w => w.local)) return null
  const h = [...s.holding.values()].find(x => x.local && x.preempt && !x.preempted)
  if (!h) return null
  h.preempt!()
  return { key: h.key, seat: h.seat }
}

/** Whether this work (`task:<id>` or `directive:<id>`) is queued, waiting for its place or holding it. */
export function isWaking(key: string): boolean {
  const s = state()
  return s.pending.has(key) || s.holding.has(key) || s.waiting.some(w => w.key === key)
}

/** What the scheduler holds and what waits. */
export function wakeState(): { holding: Array<Omit<Holder, 'preempt'> & { stoppable: boolean }>; waiting: Array<{ key: string; priority: Priority; local: boolean }> } {
  const s = state()
  return {
    holding: [...s.holding.values()].map(({ preempt, ...h }) => ({ ...h, stoppable: !!preempt && !h.preempted })),
    waiting: s.waiting.map(w => ({ key: w.key, priority: w.priority, local: w.local })),
  }
}

export interface WaitLine { minutes: number; stoppable: boolean; text: string }

/**
 * The Ask thread's line while your ask (or a part of it) waits for the place on this computer:
 * "Waiting for the current job, about 6 min". The minutes come from the planner's measure (4a-7):
 * the seat model's Test time per call when it has one, else LOCAL_MINUTES_PER_CALL, times the
 * planner's calls for that kind of job, less the time it has already run. Null when nothing of
 * the ask waits for that place.
 */
export async function waitLine(keys: string[]): Promise<WaitLine | null> {
  const s = state()
  const mine = new Set(keys)
  if (!s.waiting.some(w => w.local && mine.has(w.key))) return null
  const h = [...s.holding.values()].find(x => x.local && !mine.has(x.key))
  if (!h) return null
  const { CALLS, LOCAL_MINUTES_PER_CALL } = await import('./planner')
  let perCall = LOCAL_MINUTES_PER_CALL
  try {
    const { effectiveModel } = await import('./llm')
    const { testOf } = await import('./ai-test')
    const test = testOf(effectiveModel((h.seat ?? 'chief_of_staff') as Parameters<typeof effectiveModel>[0], {}))
    if (test?.ok && test.seconds) perCall = test.seconds / 60
  } catch { /* the code bound */ }
  const calls = h.kind === 'route' ? 1 : CALLS.ask
  const left = calls * perCall - (nowMs() - h.since) / 60_000
  const minutes = Math.max(1, Math.round(left))
  const stoppable = !!h.preempt && !h.preempted
  return { minutes, stoppable, text: `Waiting for the current job, about ${minutes} min` }
}

/** Tests only: an empty scheduler. */
export function resetWakesForTests(): void {
  if (!process.env.VITEST) throw new Error('resetWakesForTests is for tests only')
  shared.__markosWakes = { seq: 0, waiting: [], holding: new Map(), pending: new Set(), again: new Set() }
}
