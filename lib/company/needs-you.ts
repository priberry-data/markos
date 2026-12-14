// The founder's answers to items in Needs you (Today): Approve · Edit · Not now · No. Called only
// from POST /api/needs-you, which the local guard and its nonce cover. Nothing here trusts text
// from the browser: a decision is read back from the decisions table by id, a clarify answer is
// an index into its stored options, and the item key is checked against its shapes. Also: Got it
// on a warning, Not now on a founder's to-do and on a setup card.
//
// From Slice 3a-4 nothing here reads or writes needs_you_marks (D19): decisions keep their own
// state (lib/company/decisions.ts), a to-do its snoozed_until, the setup card a profile field.
import { db } from '@/lib/db'
import { WARNING_TYPES } from '@/lib/engine/execs/inbox'
import { answer as answerDecision, DecisionError, NOT_NOW_HOUR, type AnswerResult, type DecisionVerb } from '@/lib/company/decisions'
import { snooze } from '@/lib/company/work'
import { tomorrowAt } from '@/lib/company/night-health'
import { localZone, nowMs } from '@/lib/utils/clock'

export { approvalAsk, NOT_NOW_HOUR } from '@/lib/company/decisions'

export type NeedsYouVerb = 'approve' | 'edit' | 'not_now' | 'no' | 'seen' | 'keep'
export const NEEDS_YOU_VERBS: readonly NeedsYouVerb[] = ['approve', 'edit', 'not_now', 'no', 'seen', 'keep']

export class NeedsYouError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const DECISION = new RegExp(`^decision:(${UUID})$`, 'i')
const TODO = new RegExp(`^todo-(${UUID})$`, 'i')
const WARNING = new RegExp(`^warning-(${UUID})$`, 'i')
const SETUP = /^setup-(data)$/
const SCORECARD = new RegExp(`^scorecard-(${UUID})$`, 'i')
const MEMORY = new RegExp(`^memory:(${UUID})$`, 'i')

export type ItemKey =
  | { kind: 'decision'; decisionId: string }
  | { kind: 'todo'; taskId: string }
  | { kind: 'warning'; noticeId: string }
  | { kind: 'setup'; name: 'data' }
  | { kind: 'scorecard'; productId: string }
  | { kind: 'memory'; proposalId: string }

/** The kinds of item a verb can answer, or null for anything else. */
export function parseItemKey(key: unknown): ItemKey | null {
  if (typeof key !== 'string' || key.length > 100) return null
  const d = DECISION.exec(key)
  if (d) return { kind: 'decision', decisionId: d[1].toLowerCase() }
  const t = TODO.exec(key)
  if (t) return { kind: 'todo', taskId: t[1].toLowerCase() }
  const w = WARNING.exec(key)
  if (w) return { kind: 'warning', noticeId: w[1].toLowerCase() }
  if (SETUP.test(key)) return { kind: 'setup', name: 'data' }
  const s = SCORECARD.exec(key)
  if (s) return { kind: 'scorecard', productId: s[1].toLowerCase() }
  const m = MEMORY.exec(key)
  if (m) return { kind: 'memory', proposalId: m[1].toLowerCase() }
  return null
}

/**
 * Which verbs each kind takes. A decision: Approve · Edit · Not now · No (lib/company/decisions.ts
 * narrows that per decision kind). A to-do has its own Done (POST /api/tasks/[id]) and Not now. A
 * warning: Got it. A setup card: Not now.
 */
export function verbAllowed(kind: ItemKey['kind'], verb: NeedsYouVerb): boolean {
  if (kind === 'decision') return verb !== 'seen'
  if (kind === 'warning') return verb === 'seen'
  // The scorecard's draft (6a-5): Approve or No.
  if (kind === 'scorecard') return verb === 'approve' || verb === 'no'
  // What the team remembers (7c-4, D109): Apply (approve, with the card's version) · Not now.
  if (kind === 'memory') return verb === 'approve' || verb === 'not_now'
  // Keep it (Slice 4b-5) is a decision's countdown only.
  return verb === 'not_now'
}

export type VerbResult = AnswerResult

const notNowUntil = () => new Date(tomorrowAt(nowMs(), NOT_NOW_HOUR, localZone())).toISOString()

/**
 * One answer. `option`: the index of a clarify answer (never its text). `directiveId`: only for
 * Edit, the ask the founder sent from the Ask bar (it must exist). Any other field is ignored.
 */
export async function answerNeedsYou(input: { key: unknown; verb: unknown; option?: unknown; directiveId?: unknown }): Promise<VerbResult> {
  const item = parseItemKey(input.key)
  if (!item) throw new NeedsYouError('That isn’t something waiting for you')
  const verb = input.verb as NeedsYouVerb
  if (!NEEDS_YOU_VERBS.includes(verb)) throw new NeedsYouError('Unknown answer')
  if (!verbAllowed(item.kind, verb)) throw new NeedsYouError('This item can’t take that answer')

  if (item.kind === 'todo') {
    const until = notNowUntil()
    if (!(await snooze(item.taskId, until))) throw new NeedsYouError('That to-do is gone', 404)
    return { ok: true, until }
  }

  if (item.kind === 'setup') {
    const until = notNowUntil()
    const { error } = await db().from('profiles').update({ setup_data_until: until }).eq('id', 1)
    if (error) throw new Error(`Could not save your answer: ${error.message}`)
    return { ok: true, until }
  }

  if (item.kind === 'scorecard') {
    const { approveScorecard, declineScorecard, scorecardAnswered } = await import('@/lib/company/scorecard')
    const n = verb === 'approve' ? await approveScorecard(item.productId) : await declineScorecard(item.productId)
    // A second click (a double-click, another tab) is already answered, as other cards say.
    if (!n && (await scorecardAnswered(item.productId))) return { ok: true, already: true }
    if (!n) throw new NeedsYouError('Those numbers are gone', 404)
    return { ok: true }
  }

  if (item.kind === 'memory') {
    // Apply sends the card's version as `option`: only the changes it showed are applied, and a card
    // from before any change answers 409 (lib/company/memory.ts applyMemory).
    const { MemoryError, applyMemory, notNowMemory } = await import('@/lib/company/memory')
    try {
      return verb === 'approve' ? await applyMemory(item.proposalId, input.option) : await notNowMemory(item.proposalId)
    } catch (err) {
      if (err instanceof MemoryError) throw new NeedsYouError(err.message, err.status)
      throw err
    }
  }

  if (item.kind === 'warning') {
    // Got it: the warning is read, so it leaves Needs you. Nothing else changes.
    const { data, error } = await db().from('notifications').update({ read: true })
      .eq('id', item.noticeId).in('type', [...WARNING_TYPES]).select('id, read')
    if (error) throw new Error(`Could not save your answer: ${error.message}`)
    if (!data?.length) throw new NeedsYouError('That warning is gone', 404)
    return { ok: true }
  }

  try {
    return await answerDecision(item.decisionId, verb as DecisionVerb, { option: input.option, directiveId: input.directiveId })
  } catch (err) {
    if (err instanceof DecisionError) throw new NeedsYouError(err.message, err.status)
    throw err
  }
}
