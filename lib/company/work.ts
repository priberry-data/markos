// The work item (Slice 3a-2). A task row is the work item, and this file is the ONLY writer of
// tasks.status (tests/company/item-writers.test.ts): every move goes through setStatus, which
// checks the transition table and makes a conditional update, so two writers racing on the
// same move can never both win. Also here: the seat runs a task opens and closes, the one-hop
// rule, the work-in-progress limit and Not now on a founder's to-do.
import { db } from '@/lib/db'
import { nowIso } from '@/lib/utils/clock'
import { OPEN_STATUSES, isOpen, type ItemStatus } from './words'
import type { TaintKind } from './marks'

export { OPEN_STATUSES, isOpen }
export type { ItemStatus }

/** Who makes a move. Each edge in the table names who may make it. */
export type Mover = 'start' | 'finish' | 'item' | 'cancel' | 'requeue' | 'recover' | 'retry' | 'reroute' | 'founder_done'

const ALL_BUT: (except: ItemStatus[]) => ItemStatus[] = except =>
  (['queued', 'running', 'waiting', 'in_review', 'done', 'cannot_do', 'rejected', 'cancelled', 'failed'] as ItemStatus[]).filter(s => !except.includes(s))

/**
 * The full transition table. Every edge in use before Slice 3 is kept. `rejected` (Slice 5's
 * Checker) and `waiting` (Slice 4) have no Slice 3 writer; rejected has no edge at all.
 */
export const EDGES: ReadonlyArray<{ from: readonly ItemStatus[]; to: ItemStatus; by: Mover }> = [
  { from: ['queued'], to: 'running', by: 'start' },
  { from: ['running'], to: 'in_review', by: 'finish' },
  { from: ['in_review'], to: 'done', by: 'finish' },
  { from: ['queued', 'running', 'in_review'], to: 'cannot_do', by: 'item' },
  { from: ['queued', 'running', 'in_review'], to: 'failed', by: 'item' },
  { from: ['queued', 'running', 'in_review', 'waiting'], to: 'cancelled', by: 'cancel' },
  { from: ['running'], to: 'queued', by: 'requeue' },
  { from: ['running', 'in_review'], to: 'queued', by: 'recover' },
  { from: ['failed', 'cancelled', 'cannot_do'], to: 'queued', by: 'retry' },
  { from: ALL_BUT(['done', 'rejected']), to: 'queued', by: 'reroute' },
  { from: ['queued'], to: 'done', by: 'founder_done' },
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
}>

/**
 * One move: a conditional update on the task's current status. Returns false when another
 * writer won (zero rows changed): the caller then does nothing more. Throws when no edge in the
 * table allows the move.
 */
export async function setStatus(id: string, from: ItemStatus | readonly ItemStatus[], to: ItemStatus, opts: { by: Mover; patch?: ItemPatch; founderOnly?: boolean }): Promise<boolean> {
  const froms = (Array.isArray(from) ? from : [from]) as ItemStatus[]
  if (!froms.length) throw new TransitionError('No status to move from.')
  for (const f of froms) {
    if (!edgeAllowed(f, to, opts.by)) throw new TransitionError(`A task can't go from ${f} to ${to} (${opts.by}).`)
  }
  if (opts.by === 'founder_done' && !opts.founderOnly) throw new TransitionError('Only the founder ticks off their own to-do.')
  let q = db().from('tasks').update({ ...(opts.patch ?? {}), status: to }).eq('id', id).in('status', froms)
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
 * Starts a queued task: running, with a seat run opened for it. Null when it wasn't queued any
 * more (another writer took it, or it was cancelled).
 */
export async function startItem(id: string): Promise<{ task: ItemRow; runId: string } | null> {
  const { data: task } = await db().from('tasks').select('*').eq('id', id).maybeSingle()
  if (!task || task.status !== 'queued' || task.exec === 'founder') return null
  if (!(await setStatus(id, 'queued', 'running', { by: 'start', patch: { started_at: nowIso() } }))) return null
  const runId = await openSeatRun({ seat: task.exec as string, taskId: id, nightId: task.night_id as string | null, productId: task.product_id as string | null })
  return { task: { ...(task as ItemRow), status: 'running' }, runId }
}

/** running -> in_review: the deliver call came back and the clean-up begins. */
export async function reviewItem(id: string): Promise<boolean> {
  return setStatus(id, 'running', 'in_review', { by: 'finish' })
}

export interface FinishInput {
  result: { summary: string; deliverable: string } & Record<string, unknown>
  sources: unknown
  /** The item said it can't: honoured or not by honouredCannotDo. */
  cannotDo?: { reason: CannotDoReason; detail: string } | null
  outcome?: string | null
  web?: boolean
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
export async function finishItem(id: string, runId: string | null, f: FinishInput): Promise<ItemStatus | null> {
  const summary = (f.result.summary ?? '').trim()
  const deliverable = (f.result.deliverable ?? '').trim()
  const at = nowIso()
  const base = { result: f.result, result_summary: f.result.summary, sources: f.sources, finished_at: at, outcome: f.outcome ?? null, ...(f.web ? { web: true } : {}) }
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
  const ok = await setStatus(id, 'in_review', to, { by: to === 'done' ? 'finish' : 'item', patch })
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
 * At boot: a task left mid-way when MarkOS stopped (running, or in its clean-up step) goes back
 * in the queue so it runs next time, and its seat run is marked failed.
 */
export async function recoverItems(): Promise<number> {
  const { data, error } = await db().from('tasks').select('id, status').in('status', ['running', 'in_review'])
  if (error) throw new Error(`Could not read interrupted tasks: ${error.message}`)
  let n = 0
  for (const t of data ?? []) {
    if (await setStatus(t.id as string, t.status as ItemStatus, 'queued', { by: 'recover', patch: { started_at: null } })) n++
  }
  return n
}
