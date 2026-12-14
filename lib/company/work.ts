// The work item (Slice 3a-2). A task row is the work item, and this file is the ONLY writer of
// tasks.status (tests/company/item-writers.test.ts): every move goes through setStatus, which
// checks the transition table and makes a conditional update, so two writers racing on the
// same move can never both win. Also here: the seat runs a task opens and closes, the one-hop
// rule, the work-in-progress limit and Not now on a founder's to-do.
import { randomUUID } from 'node:crypto'
import { db } from '@/lib/db'
import { seatRuns } from '@/lib/engine/runs'
import { nowIso, nowMs } from '@/lib/utils/clock'
import { OPEN_STATUSES, isOpen, type ItemStatus } from './words'
import type { TaintKind } from './marks'

export { OPEN_STATUSES, isOpen }
export type { ItemStatus }

/** Who makes a move. Each edge in the table names who may make it. */
export type Mover = 'start' | 'finish' | 'item' | 'cancel' | 'requeue' | 'recover' | 'retry' | 'reroute' | 'founder_done' | 'resume' | 'trip' | 'turn_off'

const ALL_BUT: (except: ItemStatus[]) => ItemStatus[] = except =>
  (['queued', 'running', 'waiting', 'in_review', 'done', 'cannot_do', 'rejected', 'cancelled', 'failed'] as ItemStatus[]).filter(s => !except.includes(s))

/**
 * The full transition table. Every edge in use before Slice 3 is kept. `rejected` (Slice 5's
 * Checker) has no edge at all. `waiting` (Slice 4b-1, D30): work paused for a plan reset, a night
 * cap, a fallback refusal or a $0 billed cap, with its reason and when it may run again. A night
 * that waited for the reset itself starts it again straight from waiting.
 */
export const EDGES: ReadonlyArray<{ from: readonly ItemStatus[]; to: ItemStatus; by: Mover }> = [
  { from: ['queued', 'waiting'], to: 'running', by: 'start' },
  { from: ['running'], to: 'in_review', by: 'finish' },
  { from: ['in_review'], to: 'done', by: 'finish' },
  { from: ['queued', 'running', 'in_review'], to: 'cannot_do', by: 'item' },
  { from: ['queued', 'running', 'in_review'], to: 'failed', by: 'item' },
  { from: ['queued', 'running', 'in_review', 'waiting'], to: 'cancelled', by: 'cancel' },
  { from: ['running', 'in_review'], to: 'queued', by: 'requeue' },
  { from: ['running'], to: 'waiting', by: 'requeue' },
  { from: ['waiting'], to: 'queued', by: 'resume' },
  { from: ['running', 'in_review'], to: 'queued', by: 'recover' },
  { from: ['failed', 'cancelled', 'cannot_do'], to: 'queued', by: 'retry' },
  { from: ALL_BUT(['done', 'rejected']), to: 'queued', by: 'reroute' },
  { from: ['queued'], to: 'done', by: 'founder_done' },
  // The seat breaker (Slice 4b-4): a tripped seat's queued and waiting work is Couldn't do it.
  { from: ['queued', 'waiting'], to: 'cannot_do', by: 'trip' },
  // Turn off (5a-5): you said no to that seat's open work, running work included.
  { from: ['queued', 'running', 'in_review', 'waiting'], to: 'cancelled', by: 'turn_off' },
]

export function edgeAllowed(from: ItemStatus, to: ItemStatus, by: Mover): boolean {
  return EDGES.some(e => e.by === by && e.to === to && e.from.includes(from))
}

/** Is there any edge from one status to another? */
export function canMove(from: ItemStatus, to: ItemStatus): boolean {
  return EDGES.some(e => e.to === to && e.from.includes(from))
}

export class TransitionError extends Error {}

/** The item left running before its review step (cancelled, or moved to another seat): its work is dropped. */
export class SupersededError extends Error {
  constructor() { super('The task was cancelled or moved before it finished.'); this.name = 'SupersededError' }
}

/** Fields a move may set besides the status. Never `status` itself (that's `to`). */
export type ItemPatch = Partial<{
  exec: string
  result: unknown
  result_summary: string | null
  sources: unknown
  error_message: string | null
  started_at: string | null
  finished_at: string | null
  outcome: string | null
  cannot_do_reason: string | null
  web: boolean
  read_files: boolean
  wait_reason: WaitReason | null
  resume_after: string | null
}>

/** Why a task is waiting (D30): the plan's reset, the night's cap, the fallback, a $0 billed cap. */
export type WaitReason = 'plan_reset' | 'night_cap' | 'needs_plan' | 'budget'

// ── leases (Slice 4b-1) ───────────────────────────────────────────────────────────────────────

/** How long a claim lasts without a heartbeat, and how often the holder renews it (A20; tune). */
export const LEASE = { ms: 5 * 60_000, heartbeatMs: 60_000 }

/** Tests only: shorter leases, so a lost claim can be shown in seconds. */
export function setLeaseForTests(ms: number, heartbeatMs: number): void {
  if (!process.env.VITEST) throw new Error('setLeaseForTests is for tests only')
  LEASE.ms = ms
  LEASE.heartbeatMs = heartbeatMs
}

export const leaseUntil = (from = nowMs()) => new Date(from + LEASE.ms).toISOString()

/** Statuses that hold a lease: the run is going. Any move to another status gives the lease up. */
const LEASED: readonly ItemStatus[] = ['running', 'in_review']

/**
 * The run lost its claim: the lease ran out and the sweep gave the task back (or another worker
 * took it). It writes nothing more and keeps nothing it made (the fence).
 */
export class LeaseLost extends Error {
  constructor(message = 'This run lost its claim on the task: another run has it now.') { super(message); this.name = 'LeaseLost' }
}

/**
 * One move: a conditional update on the task's current status. Returns false when another
 * writer won (zero rows changed): the caller then does nothing more. Throws when no edge in the
 * table allows the move.
 *
 * `token` is the fence (4b-1): a write made by the run that claimed the task carries its lease
 * token, and changes nothing once that claim is lost. Moves made by someone who doesn't hold the
 * lease (cancel, reroute, the sweep) take no token. Any move out of running or in review clears
 * the lease, and a move out of waiting clears its reason.
 */
export async function setStatus(id: string, from: ItemStatus | readonly ItemStatus[], to: ItemStatus, opts: { by: Mover; patch?: ItemPatch; founderOnly?: boolean; token?: string }): Promise<boolean> {
  const froms = (Array.isArray(from) ? from : [from]) as ItemStatus[]
  if (!froms.length) throw new TransitionError('No status to move from.')
  for (const f of froms) {
    if (!edgeAllowed(f, to, opts.by)) throw new TransitionError(`A task can't go from ${f} to ${to} (${opts.by}).`)
  }
  if (opts.by === 'founder_done' && !opts.founderOnly) throw new TransitionError('Only the founder ticks off their own to-do.')
  const lease = LEASED.includes(to) ? {} : { lease_token: null, lease_until: null }
  const wait = to === 'waiting' ? {} : { wait_reason: null, resume_after: null }
  let q = db().from('tasks').update({ ...lease, ...wait, ...(opts.patch ?? {}), status: to }).eq('id', id).in('status', froms)
  if (opts.token) q = q.eq('lease_token', opts.token)
  if (opts.by === 'founder_done') q = q.eq('exec', 'founder')
  const { data, error } = await q.select('id, exec, directive_id, night_id')
  if (error) throw new Error(`Could not move the task: ${error.message}`)
  const row = (data ?? [])[0] as { exec: string; directive_id: string | null; night_id: string | null } | undefined
  if (!row) return false
  // What happened records every move (codes only: no task text).
  const { recordEvent } = await import('./events')
  await recordEvent({ kind: 'status', seat: row.exec, taskId: id, directiveId: row.directive_id, nightId: row.night_id, data: { to, by: opts.by, from: froms.length === 1 ? froms[0] : null } })
  return true
}

// ── seat runs ─────────────────────────────────────────────────────────────────────────────────

export interface ItemRow {
  id: string
  exec: string
  product_id: string | null
  task: string
  why: string | null
  origin: string
  status: ItemStatus
  night_id: string | null
  directive_id: string | null
  root_id: string | null
  parent_id: string | null
  tainted: boolean
  taint_kind: TaintKind | null
  web: boolean
}

/** The seat runs' run types, one per seat (agent_runs.run_type 'seat:<key>'). */
export const seatRunType = (seat: string) => `seat:${seat}`

/** Opens a seat run: an agent_runs row for this seat, task, night and product. */
export async function openSeatRun(r: { seat: string; taskId?: string | null; nightId?: string | null; productId?: string | null; directiveId?: string | null }): Promise<string> {
  const { data, error } = await db().from('agent_runs').insert({
    run_type: seatRunType(r.seat), seat: r.seat, task_id: r.taskId ?? null, night_id: r.nightId ?? null,
    product_id: r.productId ?? null, directive_id: r.directiveId ?? null, status: 'running', started_at: nowIso(), updated_at: nowIso(),
  }).select('id').single()
  if (error) throw new Error(`Could not open the seat's run: ${error.message}`)
  return data.id as string
}

export async function closeSeatRun(runId: string, status: 'completed' | 'failed' | 'cancelled', message?: string | null): Promise<void> {
  const { error } = await db().from('agent_runs').update({ status, completed_at: nowIso(), updated_at: nowIso(), error_message: message ?? null }).eq('id', runId)
  if (error) console.error('[markos] could not close a seat run:', error.message)
}

/**
 * Starts a queued (or waiting) task: running, with a fresh lease and a seat run opened for it, in
 * one conditional update, so two workers racing can't both win. Null when it wasn't startable any
 * more (another writer took it, or it was cancelled). The token fences every later write.
 */
export async function startItem(id: string): Promise<{ task: ItemRow; runId: string; token: string } | null> {
  const { data: task } = await db().from('tasks').select('*').eq('id', id).maybeSingle()
  if (!task || !['queued', 'waiting'].includes(task.status as string) || task.exec === 'founder') return null
  const token = randomUUID()
  const at = nowIso()
  const claim = { started_at: at, lease_token: token, lease_until: leaseUntil(), heartbeat_at: at } as ItemPatch
  if (!(await setStatus(id, task.status as ItemStatus, 'running', { by: 'start', patch: claim }))) return null
  const runId = await openSeatRun({ seat: task.exec as string, taskId: id, nightId: task.night_id as string | null, productId: task.product_id as string | null })
  return { task: { ...(task as ItemRow), status: 'running' }, runId, token }
}

/**
 * Renews the claim: the lease runs on only while this token still holds it. False means the
 * claim was lost (the sweep gave the task back, or it was cancelled or moved): stop and keep nothing.
 */
export async function heartbeat(id: string, token: string): Promise<boolean> {
  const at = nowIso()
  const { data, error } = await db().from('tasks').update({ lease_until: leaseUntil(), heartbeat_at: at })
    .eq('id', id).eq('lease_token', token).in('status', [...LEASED]).select('id')
  // A read that fails isn't a lost claim: the next beat tries again (the lease has minutes left).
  if (error) return true
  return (data ?? []).length > 0
}

/** running -> in_review: the deliver call came back and the clean-up begins. Fenced by the token. */
export async function reviewItem(id: string, token?: string): Promise<boolean> {
  return setStatus(id, 'running', 'in_review', { by: 'finish', token })
}

export interface FinishInput {
  result: { summary: string; deliverable: string } & Record<string, unknown>
  sources: unknown
  /** The item said it can't: honoured or not by honouredCannotDo. */
  cannotDo?: { reason: CannotDoReason; detail: string } | null
  outcome?: string | null
  web?: boolean
  /** It read the product's repo (fix round 1, review S1). */
  readFiles?: boolean
}

export type CannotDoReason = 'needs_access' | 'write_code' | 'policy' | 'no_data' | 'other'

/** A deliverable this long is real work: a spurious other/no_data/policy can't erase it (tune). */
export const CANNOT_DO_FLOOR = 200

/**
 * Whether to honour an item's "I can't". write_code and needs_access always are (the
 * deliverable is kept: it may hold the written fix). other, no_data and policy only when the
 * deliverable is empty or short, so a small model that fills them in by mistake can't erase work.
 */
export function honouredCannotDo(c: FinishInput['cannotDo'], deliverable: string): boolean {
  if (!c) return false
  if (c.reason === 'write_code' || c.reason === 'needs_access') return true
  return deliverable.trim().length < CANNOT_DO_FLOOR
}

/**
 * in_review -> done, cannot_do or failed, and the seat run closed. Done when anything usable is
 * left after the clean-up; failed ("nothing usable came back") only when the summary and the
 * deliverable are both empty (D13). Returns the final status, or null if another writer won.
 */
export async function finishItem(id: string, runId: string | null, f: FinishInput, token?: string): Promise<ItemStatus | null> {
  const summary = (f.result.summary ?? '').trim()
  const deliverable = (f.result.deliverable ?? '').trim()
  const at = nowIso()
  const base = { result: f.result, result_summary: f.result.summary, sources: f.sources, finished_at: at, outcome: f.outcome ?? null, ...(f.web ? { web: true } : {}), ...(f.readFiles ? { read_files: true } : {}) }
  let to: ItemStatus
  let patch: ItemPatch
  if (honouredCannotDo(f.cannotDo, deliverable)) {
    to = 'cannot_do'
    patch = { ...base, cannot_do_reason: f.cannotDo!.reason, error_message: f.cannotDo!.detail.trim() || cannotDoText(f.cannotDo!.reason) }
  } else if (!summary && !deliverable) {
    to = 'failed'
    patch = { ...base, error_message: 'Nothing usable came back.' }
  } else {
    to = 'done'
    patch = base
  }
  // Fenced (4b-1): a run that lost its lease applies nothing.
  const ok = await setStatus(id, 'in_review', to, { by: to === 'done' ? 'finish' : 'item', patch, token })
  // Not in review any more (cancelled, or moved to another seat meanwhile): the run was cut short.
  if (runId) {
    if (!ok) await closeSeatRun(runId, 'cancelled', 'The task was cancelled or moved before it finished.')
    else await closeSeatRun(runId, to === 'done' ? 'completed' : 'failed', to === 'done' ? null : patch.error_message ?? null)
  }
  return ok ? to : null
}

/** A plain reason for each "can't", when the item gave none. */
export function cannotDoText(reason: CannotDoReason | 'unowned'): string {
  switch (reason) {
    case 'write_code': return 'This needs code written and run, which no one on the team can do yet.'
    case 'needs_access': return 'This needs access the team doesn’t have.'
    case 'policy': return 'The team won’t do this.'
    case 'no_data': return 'The data this needs isn’t there.'
    case 'unowned': return 'No one on the team can do this yet.'
    default: return 'The team couldn’t do this.'
  }
}

// ── the rules that live with the item ─────────────────────────────────────────────────────────

/** No exec carries more than this many open tasks it gave itself or got from a teammate. */
export const WIP_LIMIT = 3

/** Open tasks per exec right now (the founder's own typed instructions never count against this). */
export async function openLoad(): Promise<Map<string, number>> {
  const { data } = await db().from('tasks').select('exec, origin, directive_id').in('status', [...OPEN_STATUSES])
    .or('origin.neq.founder,directive_id.is.null')
  const load = new Map<string, number>()
  for (const t of data ?? []) load.set(t.exec as string, (load.get(t.exec as string) ?? 0) + 1)
  return load
}

export async function wipFull(exec: string): Promise<boolean> {
  return ((await openLoad()).get(exec) ?? 0) >= WIP_LIMIT
}

/**
 * The one-hop rule: only an untainted root the founder asked for may hand work on. A hand-off
 * can't hand off again, and work built from outside text hands off nothing.
 */
export function canDelegate(task: { origin: string; tainted?: boolean | null; parent_id?: string | null }): boolean {
  return task.origin === 'founder' && !task.tainted && !task.parent_id
}

/**
 * A to-do of the founder's own (exec 'founder': never run by an agent), from a gap card the
 * founder answered "I'll own it" or "I'll do it myself". It carries the founder's authority only
 * through the gap's ask; with the ask gone it is origin 'gap' (tasks_founder_needs_directive
 * refuses 'founder' with no directive). Queued, so it shows in Needs you until Done.
 */
export async function addFounderTodo(t: { directiveId: string | null; productId: string | null; task: string; why: string }): Promise<string> {
  const { data, error } = await db().from('tasks').insert({
    exec: 'founder', product_id: t.productId, task: t.task.slice(0, 500), why: t.why.slice(0, 500),
    directive_id: t.directiveId, origin: t.directiveId ? 'founder' : 'gap',
  }).select('id').single()
  if (error) throw new Error(`Could not add your to-do: ${error.message}`)
  return data.id as string
}

/** Not now on a founder's to-do: hidden from Needs you until `until`. */
export async function snooze(id: string, until: string): Promise<boolean> {
  const { data, error } = await db().from('tasks').update({ snoozed_until: until }).eq('id', id).eq('exec', 'founder').select('id')
  if (error) throw new Error(`Could not save your answer: ${error.message}`)
  return (data ?? []).length > 0
}

/**
 * A task left mid-way whose lease ran out (MarkOS stopped, or the computer froze) goes back in the
 * queue, and its seat run is marked failed. A task from before 4b has no lease and counts as run
 * out. A live lease (this process, or a second server) is left alone. The move is conditional on
 * the lease it saw, so a task renewed or finished meanwhile is never touched. Returns the tasks
 * it gave back.
 */
export async function recoverItems(at: number = nowMs()): Promise<Array<{ id: string; night_id: string | null; directive_id: string | null }>> {
  const iso = new Date(at).toISOString()
  const { data, error } = await db().from('tasks').select('id, exec, status, lease_token, night_id, directive_id')
    .in('status', [...LEASED]).or(`lease_until.is.null,lease_until.lt.${iso}`)
  if (error) throw new Error(`Could not read interrupted tasks: ${error.message}`)
  const back: Array<{ id: string; night_id: string | null; directive_id: string | null }> = []
  for (const t of data ?? []) {
    if (!edgeAllowed(t.status as ItemStatus, 'queued', 'recover')) continue
    // Conditional on the lease seen (or its absence), so a run that renewed meanwhile keeps it.
    let q = db().from('tasks').update({ status: 'queued', started_at: null, lease_token: null, lease_until: null })
      .eq('id', t.id as string).eq('status', t.status as string)
    q = t.lease_token ? q.eq('lease_token', t.lease_token as string).lt('lease_until', iso) : q.is('lease_token', null)
    const { data: moved } = await q.select('id')
    if (!moved?.length) continue
    // Recorded on What happened like any other move.
    const { recordEvent } = await import('./events')
    await recordEvent({ kind: 'status', seat: t.exec as string, taskId: t.id as string, directiveId: t.directive_id as string | null, nightId: t.night_id as string | null, data: { to: 'queued', by: 'recover', from: t.status } })
    await seatRuns(db().from('agent_runs').update({ status: 'failed', error_message: 'Interrupted — MarkOS stopped while this ran.', completed_at: iso, updated_at: iso })
      .eq('task_id', t.id as string).eq('status', 'running'))
    back.push({ id: t.id as string, night_id: t.night_id as string | null, directive_id: t.directive_id as string | null })
  }
  return back
}
