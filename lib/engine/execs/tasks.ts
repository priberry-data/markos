import { db } from '@/lib/db'
import { InvalidOutputError, canReadFiles, currentFallback, effectiveModel, generateObject, generateText, searchModelFor, unusableAi, type CallContext } from '@/lib/company/llm'
import { LocalOnlyRefused, onThisComputer } from '@/lib/company/local'
import { madeOnLine } from '@/lib/company/fallback'
import { ProviderError, type Source } from '@/lib/llm/types'
import { Preempted, wake } from '@/lib/company/wakes'
import { describeFailure } from '../orchestrator'
import { findPlaceholder, verifySources } from '../sources'
import { recordSources } from '../store'
import { ENGINEER_KEY, RETIRED_SEAT_KEYS, RETIRED_SEAT_TEXT, TaskResultSchema, TaskResultSmallSchema, isHireKey, type ExecKey, type HandoffKey, type TeamKey, type TaskResult } from '../schemas'
import { templateFor } from '@/lib/company/templates'
import { SIMPLE_ANSWERS, answersSimply, fromSmallTask, unusableTask } from '@/lib/company/ai-test'
import { applyModelSettings, publicContext, workContext } from './context'
import { execFacts } from './exec-facts'
import { notesFor } from './notes-digest'
import { repoDigestBlock } from './repo-digest'
import { analyse, renderAnalytics } from './analytics'
import { EXECS, profileFor, systemFor } from './roster'
import { readPathsSafe } from '@/lib/company/read-paths'
import { CapReached, spendScope, withItem, withSpend } from '@/lib/company/call'
import { tierAttempts, tierOf } from '@/lib/company/tiers'
import { now, nowIso, nowMs } from '@/lib/utils/clock'
import { hhmm } from '@/lib/company/faults'
import { LEASE, LeaseLost, OPEN_STATUSES, SupersededError, WIP_LIMIT, canDelegate, closeSeatRun, finishItem, heartbeat, openLoad, reviewItem, setStatus, startItem, type ItemStatus, type WaitReason } from '@/lib/company/work'
import { recordGap } from '@/lib/company/gaps'
import { strongerTaint, type TaintKind } from '@/lib/company/marks'
import { recordEvent, recordNote } from '@/lib/company/events'
import { appendFindings, memoryFor } from '@/lib/company/memory'
import { actionEventData, actionKey, ofSegment, segmentKey, toActions, type Action } from '@/lib/company/actions'
import { TRIPPED_TEXT, isWorking, listSeats, listSeatsNow, turnedOffText } from '@/lib/company/seats'
import { SeatOff, isSeatOff, trackSeatWork } from '@/lib/company/seat-of'

export { WIP_LIMIT, openLoad }

// A task is one piece of work for one exec — from the founder (via the Chief
// of Staff) or handed over by another exec. Internal work runs on its own;
// anything that would reach a person (a post, an email, a pitch) lands as a
// draft for the founder's one-tap approval.

export interface TaskRow {
  id: string
  /** An exec, or a hired seat (6a-2: its calls are made as its template's runs_as, profileFor). */
  exec: TeamKey
  product_id: string | null
  task: string
  why: string | null
  origin: string
  night_id: string | null
  /** Came from outside (a customer, or text the founder pasted): no files, no web, no private context. */
  tainted?: boolean
  taint_kind?: TaintKind | null
  directive_id?: string | null
  parent_id?: string | null
  root_id?: string | null
  /** A web search ran for this task or the one it was handed from: its hand-offs read no files. */
  web?: boolean
  /** In memory only: this run read your notes folder (6b-4), so the work it makes is marked 'notes'. */
  notes_used?: boolean
}

export type NewTask = {
  exec: TeamKey; productId: string | null; task: string; why?: string | null
  priority?: 'high' | 'normal' | 'low'; due?: string | null; origin?: string
  directiveId?: string | null; nightId?: string | null; tainted?: boolean; taintKind?: TaintKind | null
  parentId?: string | null; rootId?: string | null; checks?: string[]; tier?: 'quick' | 'standard' | 'deep' | null; web?: boolean
  /**
   * Exactly once (Slice 4b-1, D27): a key that names where this task came from (the task or ask
   * that made it, the kind, its place). A second insert with the same key adds nothing, so a
   * replay after a crash can't make the same work twice.
   */
  sourceKey?: string | null
}

/** Saves new tasks; returns the ids of the ones written (a keyed task that already exists isn't). */
export async function createTasks(rows: NewTask[]): Promise<string[]> {
  return (await createTasksAligned(rows)).filter((x): x is string => !!x)
}

/** createTasks, with each input row's new id in its place, or null when its key already existed. */
export async function createTasksAligned(rows: NewTask[]): Promise<Array<string | null>> {
  if (rows.length === 0) return []
  // The one place tasks are written: the AI Engineer's work never becomes an ordinary task (7b-1,
  // D93). Its items come only from your words or your click, through its own queue.
  if (rows.some(r => (r.exec as string) === ENGINEER_KEY)) throw new Error(ENGINEER_TAKES_NO_TASK)
  const keyed = rows.some(r => r.sourceKey)
  const values = rows.map(r => ({
    exec: r.exec,
    product_id: r.productId,
    task: r.task,
    why: r.why ?? null,
    priority: r.priority ?? 'normal',
    due: r.due && /^\d{4}-\d{2}-\d{2}$/.test(r.due) ? r.due : null,
    origin: originOf(r),
    directive_id: r.directiveId ?? null,
    night_id: r.nightId ?? null,
    // The Customer team works from pasted customer conversations: its tasks are always marked
    // (as markos_after_restore marks them after a restore), and always as a customer's words,
    // even when a run that made them also read your notes (review 6b round 3: 'customer' wins).
    tainted: markedRow(r),
    taint_kind: markedRow(r) ? (originOf(r) === 'cx' ? 'customer' : r.taintKind ?? 'customer') : null,
    parent_id: r.parentId ?? null,
    root_id: r.rootId ?? null,
    checks: (r.checks ?? []).slice(0, 5),
    tier: r.tier ?? null,
    web: r.web ?? false,
    source_key: r.sourceKey ?? null,
  }))
  const { data, error } = keyed
    ? await db().from('tasks').upsert(values, { onConflict: 'source_key', ignoreDuplicates: true }).select('id, source_key')
    : await db().from('tasks').insert(values).select('id, source_key')
  if (error) throw new Error(`Could not save tasks: ${error.message}`)
  const made = (data ?? []) as Array<{ id: string; source_key: string | null }>
  if (!keyed) return made.map(r => r.id)
  const byKey = new Map(made.filter(r => r.source_key).map(r => [r.source_key!, r.id]))
  let unkeyed = made.filter(r => !r.source_key)
  return rows.map(r => {
    if (r.sourceKey) return byKey.get(r.sourceKey) ?? null
    const [first, ...rest] = unkeyed
    unkeyed = rest
    return first?.id ?? null
  })
}

function markedRow(r: { tainted?: boolean; origin?: string; directiveId?: string | null }): boolean {
  return (r.tainted ?? false) || originOf(r) === 'cx'
}

/**
 * Founder authority comes only from the founder's own click: a directive they
 * typed (the directive row is the record of it). An agent can't stamp a task
 * 'founder', and there is no default. Without this, a model that says "the
 * founder agreed" would get the founder's powers: hand-offs and skipping the
 * work-in-progress limit.
 */
export function originOf(r: { origin?: string; directiveId?: string | null }): string {
  if (r.directiveId) return r.origin ?? 'founder'
  if (!r.origin) throw new Error('A task needs an origin: who asked for it.')
  if (r.origin === 'founder') throw new Error('Only a directive the founder typed can carry the founder\'s authority.')
  return r.origin
}

/** A hand-off that wasn't passed on, and why (R7): written to the parent's outcome. */
export interface RefusedHandoff { to: string; task: string; reason: string }

/**
 * A hand-off to a seat with no row on the team (7a-1, D87): dropped by code, with this reason. The
 * AI Engineer's hand-off is dropped the same way in 7a (it becomes a card in 7b, never a task).
 * Code's words, not the model's, and never counted toward a hire: refused notes are 'refused'
 * events, which nothing that proposes a role reads.
 */
export const NOT_ON_TEAM = 'not on the team'
/**
 * The AI Engineer on the team still takes no hand-off as a task (7b-1, D93): its work comes only
 * from your words or your click. Code's words; 7b-2 makes the hand-off a card with Start · No.
 */
export const ENGINEER_NO_HANDOFF = 'the AI Engineer works only from your words or your click, so this wasn’t passed on'
/** createTasks refuses a row for the AI Engineer (a bug if ever reached: every caller excludes it). */
export const ENGINEER_TAKES_NO_TASK = 'The AI Engineer’s work never becomes an ordinary task.'
/** The name a hand-off target goes by in code's lines. */
export function handoffName(to: string): string {
  return EXECS[to as ExecKey]?.title ?? templateFor(to)?.name ?? to
}

/** The task a hand-off comes from: its marks travel with the work. */
export interface HandoffParent { id: string; root_id?: string | null; tainted?: boolean | null; taint_kind?: TaintKind | null; web?: boolean | null; notes?: boolean }

/**
 * Work one exec hands another. Capped, de-duplicated against open tasks, and
 * never chained: a task that was itself a handoff can't hand off again, so
 * execs can't keep each other busy all night. Work built from outside text hands off nothing,
 * and every child carries its parent's marks (tainted, taint_kind, web) as a second layer.
 */
export async function queueHandoffs(
  // A stored action replayed after a crash may still name a retired executive, so the stored type.
  handoffs: Array<{ to: HandoffKey | ExecKey; task: string; why: string }>,
  from: { from: TeamKey; productId: string | null; nightId: string | null; parent?: HandoffParent | null; keyBase?: string; marked?: TaintKind | null },
): Promise<{ ids: string[]; refused: RefusedHandoff[] }> {
  if (handoffs.length === 0) return { ids: [], refused: [] }
  const refused: RefusedHandoff[] = []
  const parent = from.parent ?? null
  if (parent?.tainted) {
    const reason = parent.notes || parent.taint_kind === 'notes' ? FROM_NOTES : parent.taint_kind === 'pasted' ? 'from pasted text' : 'from a customer’s words'
    const all = handoffs.map(h => ({ to: h.to, task: h.task, reason }))
    await noteRefused(all, from, parent)
    return { ids: [], refused: all }
  }
  const { data: open } = await db().from('tasks').select('exec, task, product_id').in('status', [...OPEN_STATUSES])
  const key = (exec: string, product: string | null, task: string) => `${exec}|${product ?? ''}|${task.trim().toLowerCase()}`
  const existing = new Set((open ?? []).map(t => key(t.exec as string, t.product_id as string | null, t.task as string)))
  const load = await openLoad()
  const seatsNow = await listSeats()
  const tripped = new Set(seatsNow.filter(s => s.tripped_at).map(s => s.key))
  // Turned off by you (5a-5): no new work either.
  const off = new Set(seatsNow.filter(s => !s.tripped_at && !isWorking(s)).map(s => s.key))
  const fresh: Array<{ to: TeamKey; task: string; why: string }> = []
  for (const h of handoffs) {
    if (h.to === from.from) continue
    // A retired seat (Myra's calendar seat, 3b-4; Quality checks and Platform, 7a-1) takes no new work.
    if (RETIRED_SEAT_KEYS.includes(h.to)) { refused.push({ to: h.to, task: h.task, reason: 'that seat was retired' }); continue }
    // Code, not the model, decides (7a-1, D87): a role you haven't added (no row, or a retired one)
    // isn't on the team, so the work isn't passed on. The AI Engineer takes no hand-off as a task
    // (7b-1, D93): on the team or not, it is dropped (7b-2 turns it into a card with Start · No).
    const onTeam = seatsNow.some(s => s.key === h.to && s.status !== 'retired')
    if (isHireKey(h.to) && !onTeam) { refused.push({ to: h.to, task: h.task, reason: NOT_ON_TEAM }); continue }
    if (h.to === ENGINEER_KEY) {
      // Slice 7b-2 (D93): Engineering's hand-off becomes a card for you ("Engineering suggests a
      // code change", Start · No), never a task and never a run by itself. Anyone else's is dropped.
      // A report that read your notes (from.marked) hands on marked work: never a card for the AI
      // Engineer, whose evidence could end up in code and a pull request (review 7b-2, S9).
      if (from.marked) { refused.push({ to: h.to, task: h.task, reason: from.marked === 'notes' ? FROM_NOTES : from.marked === 'pasted' ? 'from pasted text' : 'from a customer’s words' }); continue }
      const card = from.from === 'cto'
        ? await import('@/lib/engineer/proposals').then(m => m.proposeSuggestion({ task: h.task, why: h.why, productId: from.productId, fromTaskId: parent?.id ?? null })).catch(() => null)
        : null
      if (!card) refused.push({ to: h.to, task: h.task, reason: ENGINEER_NO_HANDOFF })
      continue
    }
    // A seat the seat breaker turned off (4b-4) takes no new work until you turn it back on.
    if (tripped.has(h.to)) { refused.push({ to: h.to, task: h.task, reason: 'that seat is off after 3 failed nights' }); continue }
    if (off.has(h.to)) { refused.push({ to: h.to, task: h.task, reason: 'that seat is off' }); continue }
    if (existing.has(key(h.to, from.productId, h.task))) { refused.push({ to: h.to, task: h.task, reason: 'already open' }); continue }
    // A teammate already at the limit doesn't get more; finish before starting.
    const n = load.get(h.to) ?? 0
    if (n >= WIP_LIMIT) { refused.push({ to: h.to, task: h.task, reason: `at the limit of ${WIP_LIMIT}` }); continue }
    if (fresh.length >= 3) { refused.push({ to: h.to, task: h.task, reason: 'only 3 per task' }); continue }
    load.set(h.to, n + 1)
    fresh.push({ ...h, to: h.to })
  }
  const aligned = await createTasksAligned(fresh.map((h, i) => ({
    exec: h.to, productId: from.productId, task: h.task, why: h.why, origin: from.from, nightId: from.nightId,
    parentId: parent?.id ?? null, rootId: parent ? parent.root_id ?? parent.id : null,
    // A report that read your notes (6b-4) hands on marked work, as the Customer team's does.
    // The stronger mark wins (review 6b round 3): a customer's words stay a customer's words.
    tainted: (parent?.tainted ?? false) || !!from.marked, taintKind: strongerTaint(parent?.tainted ? parent.taint_kind ?? 'customer' : null, from.marked), web: parent?.web ?? false,
    // The hand-off's place among those passed on, as 4b keyed it (actions.ts segmentKey).
    sourceKey: from.keyBase ? segmentKey(from.keyBase, 'handoff', i) : null,
  })))
  // A keyed hand-off that already existed (a replay) is neither made nor noted again.
  await Promise.all(fresh.map((h, i) => aligned[i] ? recordNote({
    seat: from.from, about: 'handoff', seats: [h.to], text: `${h.task} — ${h.why}`, taskId: aligned[i], nightId: from.nightId,
  }) : null))
  await noteRefused(refused, from, parent)
  return { ids: aligned.filter((x): x is string => !!x), refused }
}

/** Each refused hand-off is a note on the event log; text from marked work is stored as a placeholder. */
async function noteRefused(refused: RefusedHandoff[], from: { from: TeamKey; nightId: string | null }, parent: HandoffParent | null): Promise<void> {
  await Promise.all(refused.map(r => recordNote({
    seat: from.from, about: 'refused', seats: [r.to], text: r.task, taskId: parent?.id ?? null, nightId: from.nightId,
    tainted: !!parent?.tainted, taintKind: parent?.taint_kind ?? null, extra: { reason: r.reason },
  })))
}

/** The refused hand-offs in plain words, for the parent's outcome. */
export function refusedText(refused: RefusedHandoff[]): string | null {
  if (!refused.length) return null
  return `Not passed on: ${refused.map(r => r.reason === NOT_ON_TEAM
    ? `“${r.task}” (${r.to === 'ai_engineer' ? 'the AI Engineer' : handoffName(r.to)} isn’t on the team, so this wasn’t passed on)`
    : r.reason === ENGINEER_NO_HANDOFF ? `“${r.task}” (${r.reason})`
    : `“${r.task}” to ${handoffName(r.to)} (${r.reason})`).join('; ')}`
}

/**
 * Moves an exec decided to do itself ("doing_it"): they become its own tasks,
 * so advice turns into work the same night. Internal work only — anything a
 * move produces that would reach a person still lands as a draft for approval.
 * Capped, de-duplicated, and like handoffs they can't spawn further work.
 */
export async function queueOwnMoves(
  exec: ExecKey,
  moves: Array<{ mode: string; task: string | null; why_now: string }>,
  ctx: { productId: string | null; nightId: string | null; marked?: TaintKind | null },
): Promise<string[]> {
  const room = WIP_LIMIT - ((await openLoad()).get(exec) ?? 0)
  const doing = moves.filter(m => m.mode === 'doing_it' && m.task?.trim()).slice(0, Math.max(0, Math.min(2, room)))
  if (doing.length === 0) return []
  const { data: open } = await db().from('tasks').select('task, product_id').eq('exec', exec).in('status', [...OPEN_STATUSES])
  const have = new Set((open ?? []).map(t => `${t.product_id ?? ''}|${String(t.task).trim().toLowerCase()}`))
  const fresh = doing.filter(m => !have.has(`${ctx.productId ?? ''}|${m.task!.trim().toLowerCase()}`))
  // Keyed by the night, seat, product and place (4b-1): a report re-run after a crash adds nothing twice.
  const aligned = await createTasksAligned(fresh.map((m, i) => ({
    exec, productId: ctx.productId, task: m.task!, why: m.why_now, origin: exec, nightId: ctx.nightId,
    // A report that read your notes (6b-4): its own moves are marked work too.
    tainted: !!ctx.marked, taintKind: ctx.marked ?? null,
    sourceKey: ctx.nightId ? `move:${ctx.nightId}:${exec}:${ctx.productId ?? 'portfolio'}:${i}` : null,
  })))
  await Promise.all(fresh.map((m, i) => aligned[i] ? recordNote({
    seat: exec, about: 'move', text: `Taking this on: ${m.task} (why now: ${m.why_now})`, taskId: aligned[i], nightId: ctx.nightId,
  }) : null))
  return aligned.filter((x): x is string => !!x)
}

/** Start a task in the background now (the app is open), through the scheduler (Slice 4b-2). */
export function dispatchTask(id: string) {
  wake('task', id)
}

/** Why the run's signal stopped it, when it did: the abort's reason (a typed error), else null. */
function abortReason(signal: AbortSignal | undefined): unknown {
  return signal?.aborted ? signal.reason : null
}

/**
 * budgetUsd: this task's own spend cap (the night gives every task one; see night.ts).
 *
 * Leases (Slice 4b-1): the claim carries a lease token, renewed every minute on a timer that runs
 * whatever the AI call is doing. A heartbeat that finds the claim gone aborts the run (LeaseLost):
 * nothing it made is kept, and it writes nothing more, because every write after the claim is
 * fenced by the token.
 */
/**
 * Runs one task. Returns where it ended when it ended by itself (done, cannot_do or failed), or
 * null when it didn't run or someone else moved it; a run that stopped with an error throws it.
 * The night turns `failed` (nothing usable came back) into a seat fault in its log (4b-4).
 */
export async function executeTask(id: string, signal?: AbortSignal, opts: { budgetUsd?: number } = {}): Promise<ItemStatus | null> {
  // queued -> running, with a lease and a seat run opened for it (lib/company/work.ts). Null: not startable any more.
  const started = await startItem(id)
  if (!started) return null
  const task = started.task as unknown as TaskRow & { exec: ExecKey }
  const { runId, token } = started

  // The run's own signal: the caller's (Stop, Pause, cancel, a pre-empt) or a lost lease.
  const own = new AbortController()
  const follow = () => own.abort(signal?.reason)
  if (signal?.aborted) follow()
  else signal?.addEventListener('abort', follow, { once: true })
  const beat = setInterval(() => {
    heartbeat(id, token).then(held => { if (!held && !own.signal.aborted) own.abort(new LeaseLost()) }, () => undefined)
  }, LEASE.heartbeatMs)
  beat.unref?.()
  const runSignal = own.signal
  // Turn off (5a-5) stops this run now, wherever it runs (its own job, or a night's step).
  const untrackSeat = trackSeatWork(task.exec, r => { if (!own.signal.aborted) own.abort(r) })

  try {
    // Every call in here, nested ones included, carries the seat run's id (the item scope). No
    // budget goes on the context: the task's dollar cap stays in its spend scope.
    // The review step: running -> in_review. A task cancelled or moved meanwhile stops here, before
    // anything it made (drafts, pipeline rows, hand-offs) is kept.
    const review = async () => { if (!(await reviewItem(id, token))) throw new SupersededError() }
    // Just before anything is kept: the claim must still be ours (a lost lease keeps nothing).
    const stillOurs = async () => { if (runSignal.aborted || !(await heartbeat(id, token))) throw new SupersededError() }
    const item = { taskId: id, seat: task.exec, runId }
    const run = () => withItem(item, () => doTask(task, runSignal, { review, stillOurs }))
    // Effort tiers (Slice 4a-7): the part's own cap on AI calls, from the tier the router wrote,
    // lower on a model on this computer. The night's caps still hold around it. Read inside the
    // item scope, so a hired seat's own model is the one asked about (6a-2).
    const agent = profileFor(task.exec)?.agent ?? (task.exec as ExecKey)
    const maxAttempts = tierAttempts(tierOf(task), onThisComputer(await withItem(item, async () => effectiveModel(agent, {}))))
    // A role you added proves itself on its own model before its first task (7c-2, D107): the Test
    // runs here, in the task's seat run, outside the task's own attempt cap; a failed Test names
    // itself and the task fails with it. Not for the seed seats or the AI Engineer.
    const { takesFirstTest, testBeforeFirstTask } = await import('@/lib/company/hiring')
    if (takesFirstTest(task.exec)) await withItem(item, () => testBeforeFirstTask(task.exec, { taskId: id, runId, origin: task.origin, signal: runSignal }))
    const out = await withSpend(spendScope({ scope: 'run', capUsd: opts.budgetUsd, maxAttempts }), run)
    const final = await finishItem(id, runId, {
      result: out.result, sources: out.sources, cannotDo: out.result.cannot_do ?? null, outcome: out.outcome, web: out.web, readFiles: out.readFiles,
    }, token)
    // Read your notes (6b-4): notes inform but must not steer (review 6b round 2, the founder's
    // decision). The task itself stays unmarked, with its words, hand-offs and open questions; it
    // carries the light "informed by your notes folder" label, and only the work it made is marked.
    if (out.notesUsed && final) {
      const { error: labelError } = await db().from('tasks').update({ used_notes: true }).eq('id', id)
      if (labelError) throw new Error(`Could not label the task: ${labelError.message}`)
    }
    if (final === 'cannot_do') {
      const c = out.result.cannot_do!
      if (c.reason === 'write_code' || c.reason === 'needs_access') {
        await recordGap({ directiveId: await directiveOf(task), taskId: id, capability: c.reason === 'write_code' ? 'write_code' : 'other_access', why: c.detail, tainted: !!task.tainted })
      }
      await recordNote({ seat: task.exec, about: 'failed', taskId: id, tainted: !!task.tainted, text: `Couldn’t do “${task.task}”: ${c.detail}` })
      return final
    }
    if (final !== 'done') return final
    // The Checker reads what this task kept for you (5a-2): at night inside this step, by day as a
    // wake behind your asks. Never fails the task.
    if (out.result.content_drafts.length || out.result.pipeline_adds.some(p => p.pitch_body)) {
      const { requestCheck } = await import('@/lib/company/checker')
      await requestCheck(`task:${id}`, { signal })
    }
    // Up to 3 findings wait for your Apply (7c-4, D109); marked work and the closed seats add none.
    // Never fails the task.
    await appendFindings({ kind: 'task', id }).catch(e => console.error('[markos] could not keep the findings:', (e as Error).message))
    await recordNote({
      seat: task.exec, about: 'done', taskId: id, tainted: !!task.tainted,
      seats: task.origin && task.origin !== 'founder' && task.origin !== task.exec && EXECS[task.origin as ExecKey] ? [task.origin] : [],
      text: out.result.summary,
    })
    // D18: the first question a root you asked for left open, or the decision its seat brought
    // (5a-1, D35), waits for you in Needs you (at most one per ask). Never from a hand-off or a
    // code-written line. Marked work brings only its seat's own decision, stored marked (no
    // one-click answer); its open questions stay out, as before.
    const decision = out.decision
    if (decision && task.origin === 'founder' && !task.parent_id && task.directive_id) {
      const { recordQuestion } = await import('@/lib/company/decisions')
      const made = await recordQuestion(task.directive_id, decision.question, task.exec, {
        options: decision.options, recommendation: decision.recommendation, door: decision.door, tainted: !!task.tainted,
      }).catch(e => { console.error('[markos] could not record the open question:', (e as Error).message); return null })
      // Applied after the task finished (a question waits only on finished work): its event here.
      if (made) await recordEvent({ kind: 'action', seat: task.exec, taskId: id, data: { action: 'requestDecision', options: decision.options.length }, tainted: !!task.tainted, taintKind: task.taint_kind ?? null })
    }
    return final
  } catch (err) {
    const why = abortReason(runSignal)
    if (why instanceof LeaseLost || err instanceof LeaseLost) {
      // Another run holds the claim now: only this run is closed.
      await closeSeatRun(runId, 'cancelled', (why instanceof LeaseLost ? why : err as Error).message)
      return null
    }
    // Moved aside for your ask (Stop it, Slice 4b-2): back in the queue, never cancelled or failed,
    // and never counted against the seat or the AI. Checked before SupersededError: the review and
    // keep checks throw that once the run's signal is aborted, and a pre-empt must still give the
    // task back (never leave it in review holding its lease).
    if (why instanceof Preempted) {
      await setStatus(id, ['running', 'in_review'], 'queued', { by: 'requeue', token, patch: { error_message: null, started_at: null, finished_at: null } })
      await closeSeatRun(runId, 'cancelled', why.message)
      return null
    }
    // Turned off (5a-5): cancelled, never failed, and no "Couldn't finish" note, however the off
    // reached it (Turn off aborting the run, or the gateway refusing a call that landed between
    // the click and the abort). A repeat's task gives back its period, so it runs on a later night.
    const off = [err, why].find(isSeatOff)
    if (off) {
      const { seatName } = await import('@/lib/ui/seats')
      const text = turnedOffText(seatName(task.exec) ?? task.exec)
      const cancelled = await setStatus(id, ['running', 'in_review'], 'cancelled', { by: 'turn_off', token, patch: { error_message: text, finished_at: nowIso() } })
      if (cancelled && task.origin === 'routine' && task.directive_id) {
        const { releaseRunOf } = await import('@/lib/company/routines')
        await releaseRunOf(task.directive_id)
      }
      await closeSeatRun(runId, 'cancelled', text)
      throw off
    }
    if (err instanceof SupersededError && !runSignal.aborted) {
      // Whoever cancelled or moved it owns the row now: only the run is closed.
      await closeSeatRun(runId, 'cancelled', err.message)
      return null
    }
    // Stopped (Stop, Pause, your cancel) while a check ran: handled as the stop it is, below, so
    // the task is cancelled (fenced by the token) and never left in review.
    if (err instanceof SupersededError && why instanceof Error) err = why
    const message = describeFailure(err).message
    // Stopped by the plan's usage limit, or by the night's cap: waiting (4b-1, D30), to run after
    // the reset or on the next night. Neither is the task's fault.
    // In the night's fallback (Slice 4a-4), work that needs the web or your files waits for the plan.
    // A paid key refused by a $0 billed cap: your own ask waits; work the team or a
    // repeat made is cancelled with the reason, so it can't pile up night after night (round 3).
    const refused = zeroBilled(err)
    // Work handed on from your own ask waits with it (round 4): the origin that counts is the root's.
    // A root that can't be read waits too, never cancelled (round 5); a deleted root counts as none.
    let origin = task.origin
    if (refused && task.root_id) {
      const { data: root, error: rootError } = await db().from('tasks').select('origin').eq('id', task.root_id).maybeSingle()
      origin = rootError ? 'founder' : (root?.origin as string | null | undefined) ?? task.origin
    }
    const paused = waitsInQueue(err, origin)
    const live = ['running', 'in_review'] as const
    // Every write here is fenced by the token: a run that lost its claim changes nothing.
    let cancelled = false
    if (runSignal.aborted) {
      cancelled = await setStatus(id, live, 'cancelled', { by: 'cancel', token, patch: { error_message: message, finished_at: nowIso() } })
    } else if (paused && await setStatus(id, 'running', 'waiting', { by: 'requeue', token, patch: { ...waitFor(err), started_at: null, finished_at: null } })) {
      // waiting, with its reason and when it may run again
    } else if (refused) {
      cancelled = await setStatus(id, live, 'cancelled', { by: 'cancel', token, patch: { error_message: message, finished_at: nowIso() } })
      // A repeat's leftover cancelled at $0 gives back its claim (round 5), only when this cancel won.
      if (cancelled && task.origin === 'routine' && task.directive_id) {
        const { releaseRunOf } = await import('@/lib/company/routines')
        await releaseRunOf(task.directive_id)
      }
    } else {
      await setStatus(id, live, 'failed', { by: 'item', token, patch: { error_message: message, finished_at: nowIso() } })
    }
    void cancelled
    await closeSeatRun(runId, runSignal.aborted || refused ? 'cancelled' : 'failed', message)
    if (!paused && !refused && !runSignal.aborted) {
      await recordNote({ seat: task.exec, about: 'failed', taskId: id, tainted: !!task.tainted, text: `Couldn’t finish “${task.task}”: ${message}` })
    }
    // Let the night shift see a usage-limit stop and pause, rather than burn through the queue.
    throw err
  } finally {
    clearInterval(beat)
    untrackSeat()
    signal?.removeEventListener('abort', follow)
    // The ask this belongs to gets its outcome once every part of it has finished.
    await settleAsk(task).catch(e => console.error('[markos] could not write the ask outcome:', (e as Error).message))
  }
}

/** The wait's reason, when it may run again, and its plain line (shown as the task's reason). */
export function waitFor(err: unknown, at: Date = now()): { wait_reason: WaitReason; resume_after: string | null; error_message: string } {
  if (err instanceof ProviderError && err.kind === 'usage_limit') {
    const reset = err.resetAt && err.resetAt.getTime() > at.getTime() ? err.resetAt : null
    return {
      wait_reason: 'plan_reset', resume_after: reset ? reset.toISOString() : null,
      error_message: reset ? `Waiting for your plan to reset at ${hhmm(reset)}` : 'Waiting for your plan to reset: it runs in the next night shift',
    }
  }
  if (err instanceof LocalOnlyRefused) return { wait_reason: 'needs_plan', resume_after: null, error_message: 'Needs the web or your files: waits for your plan, in the next night shift' }
  if (zeroBilled(err)) return { wait_reason: 'budget', resume_after: null, error_message: 'Waits for a paid key: billed AI is at $0' }
  // Its seat's night limit (5b-4): the limit's own line says who and how many.
  if (err instanceof CapReached && err.scope === 'seat') return { wait_reason: 'night_cap', resume_after: null, error_message: err.message }
  return { wait_reason: 'night_cap', resume_after: null, error_message: 'Waiting for the next night shift: tonight’s cap was reached' }
}

/** A paid key refused by a $0 billed cap: the only call-scope dollar refusal (lib/company/call.ts). */
export function zeroBilled(err: unknown): boolean {
  return err instanceof CapReached && err.scope === 'call' && err.cap === 'dollars'
}

/**
 * A task stopped by something that isn't its fault goes back in the queue instead of failing: the
 * plan's usage limit, the night's cap or its seat's night limit (5b-4), or, in the night's fallback, work that needs the web or your
 * files. A paid key refused by a $0 billed cap re-queues only your own ask (origin founder); other
 * refused work is cancelled (round 3 of review 4a).
 */
export function waitsInQueue(err: unknown, origin?: string | null): boolean {
  return (err instanceof ProviderError && err.kind === 'usage_limit') || (err instanceof CapReached && (err.scope === 'night' || err.scope === 'seat'))
    || (zeroBilled(err) && origin === 'founder')
    || (err instanceof LocalOnlyRefused && currentFallback() !== null)
}

/** Writes the ask's outcome when this was the last open part of it (lib/company/router.ts). */
export async function settleAsk(task: Pick<TaskRow, 'directive_id' | 'root_id'>): Promise<void> {
  const directiveId = await directiveOf(task as TaskRow)
  if (!directiveId) return
  const { synthesis } = await import('@/lib/company/router')
  await synthesis(directiveId)
}

/** The ask a task belongs to: its own directive, else its root's (a hand-off has none of its own). */
async function directiveOf(task: TaskRow): Promise<string | null> {
  if (task.directive_id) return task.directive_id
  if (!task.root_id) return null
  const { data } = await db().from('tasks').select('directive_id').eq('id', task.root_id).maybeSingle()
  return (data?.directive_id as string | null) ?? null
}

/**
 * `decision`: the one decision the model itself brought (5a-1): its `decision`, else its first
 * open question (never code-written lines, never a Data task's caveats; none from marked work
 * but the seat's own decision).
 */
interface DoneWork {
  result: TaskResult; sources: Source[]; web?: boolean; readFiles?: boolean; outcome?: string | null; decision?: Extract<Action, { kind: 'requestDecision' }> | null
  /** Your notes went into the call (6b-4): the work it made is marked 'notes'; the task itself is labelled only (review 6b round 2). */
  notesUsed?: boolean
}

/** The kind work made from a run that read your notes is marked with (review 6b round 2: its own kind, never 'pasted'). */
export const NOTES_TAINT: TaintKind = 'notes'
/** Why a hand-off from work that read your notes was refused. */
export const FROM_NOTES = 'from your notes folder'

/** Said on a marked Data task, which runs without the product's database. */
export const TAINTED_DATA_NOTE = 'This came from pasted or customer text, so it ran without your database. Rewrite it in your words to run the queries.'

async function doTask(task: TaskRow, signal: AbortSignal | undefined, hooks: { review: () => Promise<void>; stillOurs?: () => Promise<void> }): Promise<DoneWork> {
  // A retired seat (Myra's calendar seat, 3b-4), or one the seat breaker turned off (4b-4), can't
  // do work: no AI call, Couldn't do it.
  const seat = !RETIRED_SEAT_KEYS.includes(task.exec) && !!profileFor(task.exec) ? (await listSeatsNow()).find(s => s.key === task.exec) ?? null : null
  const tripped = !!seat?.tripped_at
  // Turned off by you (5a-5): no AI call. Turn off cancels the seat's open work, so this is a task
  // that slipped in between: cancelled like the rest (executeTask's catch), never Couldn't do it.
  if (seat && !tripped && !isWorking(seat)) throw new SeatOff(task.exec, 'This team member is off.')
  if (RETIRED_SEAT_KEYS.includes(task.exec) || !profileFor(task.exec) || tripped) {
    await hooks.review()
    return {
      result: { summary: '', deliverable: '', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [], cannot_do: { reason: 'other', detail: tripped ? TRIPPED_TEXT : RETIRED_SEAT_TEXT }, decision: null },
      sources: [],
    }
  }
  await applyModelSettings()
  // A task built from outside text (a customer's words, text the founder pasted) gets no files,
  // no web search, no private context and no database: decided first, before any branch below.
  const tainted = !!task.tainted
  // The Data team answers with real queries against the product's own database.
  if (task.exec === 'data' && task.product_id && !tainted) {
    const { analyseWithData } = await import('./data-team')
    const a = await analyseWithData(task.product_id, task.task, signal)
    const deliverable = [
      a.answer,
      a.findings.length ? `\n${a.findings.map(f => `- ${f}`).join('\n')}` : '',
      a.data_quality.length ? `\nData quality:\n${a.data_quality.map(f => `- ${f}`).join('\n')}` : '',
      a.queries.length ? `\nQueries run (read-only):\n${a.queries.map(q => `- ${q.purpose}${q.error ? ` — failed: ${q.error}` : ''}`).join('\n')}` : '',
    ].join('\n').trim()
    await hooks.review()
    return {
      result: { summary: a.answer, deliverable, findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: a.caveats, cannot_do: null, decision: null },
      sources: [],
    }
  }

  // An exec, or a hired seat (6a-2): `agent` is the AI key its calls are made as.
  const profile = profileFor(task.exec)!
  const agent = profile.agent
  // Marked work: one call with public product facts. The founder can rewrite it in their own
  // words to give it the full team.
  const ctx = tainted ? await publicContext(task.product_id) : await workContext(task.product_id)
  // Work handed on from a task that searched the web reads no files: text written off a web
  // search never reaches a file run (FINAL "Changes after review" #3).
  const readPaths = !tainted && !task.web && profile.repo ? (task.exec === 'platform' ? [process.cwd()] : ctx.readPaths) : []
  const call: CallContext = { agent, productId: task.product_id, signal }

  // 1. Gather: search the web and/or read the repo, when the role allows.
  let notes = ''
  let evidence = ''
  let sources: Source[] = []
  // Web and files go in separate calls, never one: see buildArgs in claude-code.ts.
  // A web search sees public product facts only; a file read sees no web-sourced sections.
  const [webCtx, filesCtx] = tainted ? [ctx, ctx] : await Promise.all([publicContext(task.product_id), workContext(task.product_id, { brief: 'files' })])
  const gather = async (web: boolean, paths: string[]) => {
    if (!web && !paths.length) return null
    return generateText(call, {
      system: systemFor(task.exec),
      prompt: `${web ? webCtx.text : filesCtx.text}

## YOUR TASK
${task.task}
${task.why ? `(Why: ${task.why})` : ''}

${web ? 'Search the web for what this task needs. ' : ''}${paths.length ? `You may read files under: ${paths.join(', ')}. ` : ''}Write detailed working notes: what you found, where (URL or file path), and what you could not find. Do not write the final deliverable yet.`,
      grounded: web,
      readPaths: paths,
      maxOutputTokens: 6000,
      purpose: 'task research',
    })
  }
  // A quick part (Slice 4a-7) is one deliver call: no web search and no file reading first.
  const quick = tierOf(task) === 'quick'
  // Only search when some AI that's set up can really search; never let one guess.
  let web = !quick && !tainted && profile.web && searchModelFor(agent) !== null
  // Why the search didn't run, when every AI that could do it turned out unusable (signed
  // out, no billing): the task goes on without the web and says so, instead of failing or
  // stopping the night. A plan's usage limit isn't this: it pauses the task until the reset.
  let searchFailed = ''
  const searched = web
    ? await gather(true, []).catch((err: unknown) => {
      if (!unusableAi(err)) throw err
      web = false
      searchFailed = err.message
      return null
    })
    : null
  // Claude Code opens the files itself; any other AI gets a digest MarkOS reads.
  // Claude Code opens files itself only where no secret file would slip past its deny rules.
  const readFiles = !quick && canReadFiles(agent) && (await readPathsSafe(readPaths)) === 'paths'
  for (const g of [searched, readFiles ? await gather(false, readPaths) : null]) {
    if (!g) continue
    notes = notes ? `${notes}\n\n${g.text}` : g.text
    evidence = evidence ? `${evidence}\n\n${g.evidence}` : g.evidence
    sources = [...sources, ...g.sources.filter(s => !sources.some(k => k.url === s.url))]
  }
  // Kept apart from the notes: the notes are the agent's own work; these are not.
  const codeBlock = !readFiles && readPaths.length ? await repoDigestBlock(readPaths) : ''
  const noSearch = profile.web && !web && !tainted && !quick

  // The same facts and analytics a report gets, counted by code.
  const since = new Date(nowMs() - 14 * 86400_000)
  const [facts, analytics, yourNotes] = tainted ? ['', null, ''] : await Promise.all([
    execFacts(task.exec, task.product_id, since, readPaths),
    analyse(task.product_id),
    // Your notes folder (6b-4): never on a marked task; this deliver call opens no files and searches nothing.
    notesFor(task.exec, task.product_id),
  ])
  const notesUsed = !!yourNotes
  // What this seat remembers (7c-4, D109): its own applied lines, never on a marked task. Only this
  // deliver call carries them: it opens no files and searches nothing (the gateway checks).
  const yourMemory = tainted ? undefined : await memoryFor(task.exec)
  const factsBlock = analytics
    ? `## ANALYTICS (counted by code)\n${renderAnalytics(analytics)}\n\n## FACTS (gathered by code — the only numbers you may state)\n${facts}`
    : '## FACTS\nThis task came from a customer’s words, so it runs without the company’s private numbers. State no numbers; say what the founder should check.'

  // 2. Deliver in the fixed shape.
  const known = [...sources, ...ctx.known]
  const sourceList = sources.length ? sources.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}`).join('\n') : '(none)'
  const tier = notes ? 'shape' as const : 'main' as const
  // Small-model mode (Slice 4a-3, D25): one artifact or one "can't do", no hand-offs.
  const small = answersSimply(agent, { tier })
  const prompt = `${ctx.text}

${factsBlock}

## YOUR TASK
${task.task}
${task.why ? `(Why: ${task.why})` : ''}

${notes ? `## YOUR WORKING NOTES — your own research for this task, done a moment ago (you searched the web${readFiles ? ' and/or read the files' : ''} yourself)\n${notes}\n\n## SOURCES (cite only these URLs, copied exactly)\n${sourceList}` : codeBlock || noSearch ? '' : 'You have no web or repo access for this task: work from the context above and say what you would need.'}
${codeBlock ? `\n${codeBlock}\n` : ''}${noSearch ? `\nNO WEB SEARCH: ${searchFailed ? `the web search couldn’t run (${searchFailed})` : 'the AI this team runs on can’t search the web, and no AI that can is set up'}. Nothing here comes from the web: don’t state web facts or give URLs; list what needs checking in open_questions.\n` : ''}
Deliver the result, writing as yourself${notes ? ': the notes are your own work, so never say you lack a tool or that "someone else" did the research' : ''}. If something genuinely needs access nobody on the team has (running code, production data, third-party dashboards), say so once and put it in open_questions for the founder.
cannot_do: null unless you could not do the task at all. Then give the reason: write_code (it needs code written or run), needs_access (access the team lacks), no_data (the data isn't there), policy (the team should not do it) or other, and one plain line why. Still put any useful work in deliverable, such as the written fix.
decision: null unless a choice only the founder can make changes what the team does next. Then one decision, with two to four short options, the index of the one you recommend, and one_way true if it is hard to undo. At most one; never for something you can decide yourself.
content_drafts only if the task asks for posts or emails; pipeline_adds only for sales, partner or recruiting work.${task.origin !== 'founder' ? '\nThis task was handed to you by another exec: do not hand it on again (handoffs must be empty).' : ''}`
  let data: TaskResult
  if (small) {
    try {
      const r = await generateObject(call, { system: systemFor(task.exec), prompt: `${prompt}\n\nAnswer with summary, deliverable and cannot_do only.`, schema: TaskResultSmallSchema, memory: yourMemory, purpose: 'task', tier, notes: yourNotes })
      data = fromSmallTask(r.data)
    } catch (err) {
      // Two unusable answers (the first and its repair): Couldn't do it, the model's fault, never
      // the seat's (FINAL §5). The call event already says fault 'model'.
      // A quick part's cap (1 call, 4a-7) refusing the repair counts the same.
      if (!(err instanceof InvalidOutputError) && !(err instanceof CapReached && err.scope === 'run' && err.cap === 'attempts')) throw err
      data = unusableTask()
    }
  } else {
    data = (await generateObject(call, { system: systemFor(task.exec), prompt, schema: TaskResultSchema, memory: yourMemory, purpose: 'task', tier, notes: yourNotes })).data
  }
  // The deliver call is back: the clean-up below is the item's review step (in_review).
  await hooks.review()

  // 3. Code decides what's real.
  const verified = verifySources(data, known).data
  const result: TaskResult = {
    ...verified,
    content_drafts: verified.content_drafts.filter(d => !findPlaceholder(d.body) && !findPlaceholder(d.title)),
    pipeline_adds: verified.pipeline_adds.map(p => ({
      ...p,
      contact: p.contact && evidence.toLowerCase().includes(p.contact.toLowerCase().trim()) ? p.contact : null,
      pitch_body: p.pitch_body && findPlaceholder(p.pitch_body) ? null : p.pitch_body,
    })),
    // The one-hop rule: only an untainted root the founder asked for hands work on. One that read
    // your notes still does, and what it hands on is marked 'notes' (review 6b round 2).
    handoffs: canDelegate(task) ? verified.handoffs.slice(0, 3) : [],
    // Nothing silent: a search that was meant to run and couldn't is said where the founder reads
    // (the task, What happened and the morning brief all show the summary), and kept on the record.
    summary: searchFailed ? `${verified.summary} (Done without a web search, which couldn’t run: ${searchFailed})` : verified.summary,
    open_questions: searchFailed
      ? [...verified.open_questions, `Done without a web search, which couldn’t run: ${searchFailed}`]
      : verified.open_questions,
  }
  // Work built from outside text hands nothing on, and says so: what it asked to pass on is
  // written to its outcome as refused (queueHandoffs gives the reason for a marked parent).
  const asked = tainted ? verified.handoffs.slice(0, 3) : []
  // A call that read your notes: the task stays the founder's (unmarked); the children it makes
  // are marked 'notes' (applyActions), so they run on public facts only and hand nothing on.
  const outTask: TaskRow = notesUsed && !tainted ? { ...task, notes_used: true } : task
  const refused = await applyActions(outTask, toActions(result), { sources, web: searched !== null, stillOurs: hooks.stillOurs, markedAsks: asked })
  const fallback = currentFallback()
  const outcome = [tainted && task.exec === 'data' ? TAINTED_DATA_NOTE : null, refusedText(refused), small ? SIMPLE_ANSWERS : null, fallback ? madeOnLine(fallback) : null].filter(Boolean).join('\n') || null
  // The web mark is what really happened: a grounded gather ran.
  const decision = toActions({ ...verified, open_questions: tainted ? [] : verified.open_questions })
    .find((a): a is Extract<Action, { kind: 'requestDecision' }> => a.kind === 'requestDecision') ?? null
  // Read the product's repo (Claude Code opened its files, or MarkOS's digest of them): outside text,
  // so what it finds is marked for what the team remembers (fix round 1, review S1).
  const readRepo = (readFiles && readPaths.length > 0) || !!codeBlock
  return { result, sources, web: searched !== null, readFiles: readRepo, outcome, decision, notesUsed }
}

/**
 * What a task keeps (drafts, pipeline rows, hand-offs), each row keyed by the task, its seat, the
 * kind and its place (Slice 4b-1, D27). A run that comes after a crash (MarkOS stopped between
 * keeping these and finishing the task) adds nothing of a kind the task already kept, so the task
 * finishes once. The key names the seat too: work moved to another seat keeps its own.
 */
export const keepKey = (task: Pick<TaskRow, 'id' | 'exec'>) => `task:${task.id}:${task.exec}`

async function alreadyKept(table: 'content_items' | 'pipeline' | 'tasks', prefix: string): Promise<boolean> {
  const { count } = await db().from(table).select('id', { count: 'exact', head: true }).like('source_key', `${prefix}%`)
  return (count ?? 0) > 0
}

/**
 * The one applier (Slice 5a-1, D34): applies a task's actions (lib/company/actions.ts) in order.
 * Drafts go to Review, pipeline rows to the pipeline, hand-offs become child tasks; the summary,
 * findings, deliverable and can't-do are kept by finishItem with the result. Each kept row has
 * today's exactly-once key (actionKey), and 4b's "already kept this kind" check still holds, so a
 * replay applies nothing twice. Every write starts only after `stillOurs` says the claim is still
 * this run's: a lost lease applies nothing. Each applied action records one event (kind
 * 'action': its kind and place, never its text), carrying the task's mark.
 * `markedAsks`: what a marked task asked to pass on, written as refused (never queued).
 */
export async function applyActions(
  task: TaskRow,
  actions: Action[],
  opts: { sources: Source[]; web: boolean; stillOurs?: () => Promise<void>; markedAsks?: TaskResult['handoffs'] },
): Promise<RefusedHandoff[]> {
  const supabase = db()
  const base = keepKey(task)
  await opts.stillOurs?.()
  const applied: Action[] = []
  const drafts = ofSegment(actions, 'draft')
  const rows = ofSegment(actions, 'pipeline')
  if (task.product_id) {
    await recordSources(task.product_id, profileFor(task.exec)?.agent ?? (task.exec as ExecKey), null, opts.sources)
    if (drafts.length && !(await alreadyKept('content_items', `${base}:draft:`))) {
      const { error } = await supabase.from('content_items').upsert(drafts.map((a, i) => {
        const d = (a as Extract<Action, { artifact: 'draft' }>).draft
        return {
          source_key: actionKey(base, a, i),
          product_id: task.product_id,
          platform: d.platform,
          content_type: 'post',
          title: d.title,
          body: d.body,
          goal: `For: ${task.task}`.slice(0, 300),
          status: 'draft',
        }
      }), { onConflict: 'source_key', ignoreDuplicates: true })
      if (error) throw new Error(`Could not save drafts: ${error.message}`)
      applied.push(...drafts)
    }
    if (rows.length && !(await alreadyKept('pipeline', `${base}:pipeline:`))) {
      const { error } = await supabase.from('pipeline').upsert(rows.map((a, i) => {
        const p = (a as Extract<Action, { artifact: 'pipeline' }>).row
        return {
          source_key: actionKey(base, a, i),
          product_id: task.product_id,
          kind: p.kind,
          name: p.name,
          website: p.website,
          why_fit: p.why_fit,
          source: p.source,
          verified: Boolean(p.source),
          contact: p.contact,
          pitch_subject: p.pitch_subject,
          pitch_body: p.pitch_body,
        }
      }), { onConflict: 'product_id,name', ignoreDuplicates: true })
      if (error) throw new Error(`Could not save the pipeline: ${error.message}`)
      applied.push(...rows)
    }
  }
  const children = ofSegment(actions, 'handoff') as Array<Extract<Action, { kind: 'createChild' }>>
  const asks = task.tainted ? (opts.markedAsks ?? []) : children.map(c => ({ to: c.to, task: c.task, why: c.why }))
  const replay = asks.length > 0 && await alreadyKept('tasks', `${base}:handoff:`)
  const { ids, refused } = replay ? { ids: [] as string[], refused: [] as RefusedHandoff[] } : await queueHandoffs(asks, {
    from: task.exec, productId: task.product_id, nightId: task.night_id, keyBase: base,
    // Children of a run that read your notes are marked 'notes' (review 6b round 2).
    marked: task.notes_used && !task.tainted ? NOTES_TAINT : null,
    parent: { id: task.id, root_id: task.root_id ?? null, tainted: !!task.tainted, taint_kind: task.taint_kind ?? null, web: opts.web || !!task.web, notes: !!task.notes_used },
  })
  if (!task.tainted && !replay) applied.push(...children.filter(c => !refused.some(r => r.to === c.to && r.task === c.task)))
  // The result's own parts (finishItem keeps them with the task): one event each, like the rows.
  applied.push(...actions.filter(a => a.kind === 'postFinding' || a.kind === 'submit' || a.kind === 'cannotDo' || (a.kind === 'attachArtifact' && a.artifact === 'deliverable')))
  await Promise.all(applied.map(a => recordEvent({
    kind: 'action', seat: task.exec, taskId: task.id, nightId: task.night_id,
    data: actionEventData(a, actions.indexOf(a)), tainted: !!task.tainted, taintKind: task.taint_kind ?? null,
  })))
  // A hand-off from daytime work starts now, so the ask it belongs to can finish today. One
  // from the night shift waits for the night's own queue, inside its budget.
  // Paused in the meantime: the hand-off stays queued.
  if (!task.night_id) for (const id of ids) { try { dispatchTask(id) } catch { /* paused */ } }
  return refused
}
