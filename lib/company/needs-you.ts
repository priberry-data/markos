// The founder's answers to items in Needs you (Today): Approve · Edit · Not now · No.
// Called only from POST /api/needs-you, which the local guard and its nonce cover. Nothing
// here trusts text from the browser: a decision's words are read back from the night's brief
// by night id and position, and the item key is checked against its shapes. Also: Got it on a
// warning (a post that couldn't go out, a run that failed) and Not now on an ask that needs
// your answer.
import { db } from '@/lib/db'
import { submitDirective } from '@/lib/engine/execs/chief-of-staff'
import { EXEC_KEYS, type ExecKey, type MorningBrief } from '@/lib/engine/schemas'
import { WARNING_TYPES } from '@/lib/engine/execs/inbox'
import { assertNotPaused } from '@/lib/company/controls'
import { tomorrowAt } from '@/lib/company/night-health'
import { localZone, nowIso, nowMs } from '@/lib/utils/clock'
import type { MarkState } from '@/lib/ui/needs-you'

export type NeedsYouVerb = 'approve' | 'edit' | 'not_now' | 'no' | 'seen'
export const NEEDS_YOU_VERBS: readonly NeedsYouVerb[] = ['approve', 'edit', 'not_now', 'no', 'seen']

/** Not now hides an item until this local hour on the next day. */
export const NOT_NOW_HOUR = 6

export class NeedsYouError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const DECISION = new RegExp(`^decision:(${UUID}):(\\d{1,2})$`, 'i')
const TODO = new RegExp(`^todo-(${UUID})$`, 'i')
const WARNING = new RegExp(`^warning-(${UUID})$`, 'i')
const CLARIFY = new RegExp(`^clarify-(${UUID})$`, 'i')
const SETUP = /^setup-(data)$/

export type ItemKey =
  | { kind: 'decision'; nightId: string; index: number }
  | { kind: 'todo'; taskId: string }
  | { kind: 'warning'; noticeId: string }
  | { kind: 'clarify'; directiveId: string }
  | { kind: 'setup'; name: 'data' }

/** The two kinds of item a verb can answer, or null for anything else. */
export function parseItemKey(key: unknown): ItemKey | null {
  if (typeof key !== 'string' || key.length > 100) return null
  const d = DECISION.exec(key)
  if (d) return { kind: 'decision', nightId: d[1].toLowerCase(), index: Number(d[2]) }
  const t = TODO.exec(key)
  if (t) return { kind: 'todo', taskId: t[1].toLowerCase() }
  const w = WARNING.exec(key)
  if (w) return { kind: 'warning', noticeId: w[1].toLowerCase() }
  const c = CLARIFY.exec(key)
  if (c) return { kind: 'clarify', directiveId: c[1].toLowerCase() }
  if (SETUP.test(key)) return { kind: 'setup', name: 'data' }
  return null
}

/**
 * Which verbs each kind takes. A decision: Approve · Edit · Not now · No. A to-do has its own
 * Done (POST /api/tasks/[id]) and Not now. A warning: Got it. An ask waiting for your answer:
 * Not now (the answer itself goes through the Ask bar). A setup card: Not now.
 */
export function verbAllowed(kind: ItemKey['kind'], verb: NeedsYouVerb): boolean {
  if (kind === 'decision') return verb !== 'seen'
  if (kind === 'warning') return verb === 'seen'
  return verb === 'not_now'
}

export interface Decision { question: string; recommendation: string; exec: ExecKey | null }

/**
 * A decision still on offer: from the latest night with a brief, by position. A decision from
 * an older brief is no longer shown in Needs you, so it can't be answered either.
 */
export async function currentDecision(nightId: string, index: number): Promise<Decision | null> {
  const { data: night } = await db().from('nights').select('id, brief').not('brief', 'is', null)
    .order('started_at', { ascending: false }).limit(1).maybeSingle()
  if (!night || String(night.id).toLowerCase() !== nightId) return null
  const d = (night.brief as MorningBrief | null)?.top_decisions?.[index]
  if (!d || typeof d.question !== 'string' || typeof d.recommendation !== 'string') return null
  const exec = (EXEC_KEYS as readonly string[]).includes(d.exec) ? (d.exec as ExecKey) : null
  return { question: d.question, recommendation: d.recommendation, exec }
}

/** The ask an Approve sends, built by code from the brief's own words. */
export function approvalAsk(d: Decision): string {
  return `Go ahead: ${d.recommendation} (your question: ${d.question})`
}

/**
 * Records an answer once. A first answer inserts; a later one goes through only over an
 * earlier Not now, so two Approve clicks (or Approve after No) can never both go on.
 */
async function claim(key: string, state: MarkState, extra: { until?: string | null; directive_id?: string | null } = {}): Promise<boolean> {
  const row = { state, until: extra.until ?? null, directive_id: extra.directive_id ?? null, at: nowIso() }
  const { error } = await db().from('needs_you_marks').insert({ key, ...row })
  if (!error) return true
  if (error.code !== '23505') throw new Error(`Could not save your answer: ${error.message}`)
  const { data, error: e2 } = await db().from('needs_you_marks').update(row).eq('key', key).eq('state', 'not_now').select('key')
  if (e2) throw new Error(`Could not save your answer: ${e2.message}`)
  return (data ?? []).length > 0
}

export interface VerbResult { ok: true; already?: boolean; directiveId?: string; until?: string }

/**
 * One answer. `directiveId` is only for Edit: the ask the founder sent from the Ask bar after
 * changing the recommendation (it must exist). Any other field from the browser is ignored.
 */
export async function answerNeedsYou(input: { key: unknown; verb: unknown; directiveId?: unknown }): Promise<VerbResult> {
  const item = parseItemKey(input.key)
  if (!item) throw new NeedsYouError('That isn’t something waiting for you')
  const verb = input.verb as NeedsYouVerb
  if (!NEEDS_YOU_VERBS.includes(verb)) throw new NeedsYouError('Unknown answer')
  if (!verbAllowed(item.kind, verb)) throw new NeedsYouError('This item can’t take that answer')
  const key = input.key as string

  if (item.kind === 'todo') {
    const { data: task } = await db().from('tasks').select('id').eq('id', item.taskId).eq('exec', 'founder').maybeSingle()
    if (!task) throw new NeedsYouError('That to-do is gone', 404)
    const until = new Date(tomorrowAt(nowMs(), NOT_NOW_HOUR, localZone())).toISOString()
    return { ok: true, already: !(await claim(key, 'not_now', { until })), until }
  }

  if (item.kind === 'clarify') {
    const { data: ask } = await db().from('directives').select('id').eq('id', item.directiveId).eq('status', 'needs_clarity').maybeSingle()
    if (!ask) throw new NeedsYouError('That ask isn’t waiting for your answer any more', 404)
    const until = new Date(tomorrowAt(nowMs(), NOT_NOW_HOUR, localZone())).toISOString()
    return { ok: true, already: !(await claim(key, 'not_now', { until })), until }
  }

  if (item.kind === 'setup') {
    const until = new Date(tomorrowAt(nowMs(), NOT_NOW_HOUR, localZone())).toISOString()
    return { ok: true, already: !(await claim(key, 'not_now', { until })), until }
  }

  if (item.kind === 'warning') {
    // Got it: the warning is read, so it leaves Needs you. Nothing else changes.
    const { data, error } = await db().from('notifications').update({ read: true })
      .eq('id', item.noticeId).in('type', [...WARNING_TYPES]).select('id, read')
    if (error) throw new Error(`Could not save your answer: ${error.message}`)
    if (!data?.length) throw new NeedsYouError('That warning is gone', 404)
    return { ok: true }
  }

  if (verb === 'approve') {
    // Before anything is written: a Paused click leaves no mark and no ask.
    await assertNotPaused()
    const d = await currentDecision(item.nightId, item.index)
    if (!d) throw new NeedsYouError('This decision is no longer waiting for you', 404)
    if (!(await claim(key, 'approved'))) return { ok: true, already: true }
    let id: string
    try {
      // A decision the Customer team recommends is built from customers' words: its work is
      // marked (no files, web or private context). submitDirective also marks any ask that
      // repeats marked text word for word.
      id = await submitDirective(approvalAsk(d), d.exec, { tainted: d.exec === 'cx' })
    } catch (err) {
      await db().from('needs_you_marks').delete().eq('key', key).eq('state', 'approved')
      throw err
    }
    await db().from('needs_you_marks').update({ directive_id: id }).eq('key', key)
    return { ok: true, directiveId: id }
  }

  const d = await currentDecision(item.nightId, item.index)
  if (!d) throw new NeedsYouError('This decision is no longer waiting for you', 404)

  if (verb === 'edit') {
    const id = typeof input.directiveId === 'string' && new RegExp(`^${UUID}$`, 'i').test(input.directiveId) ? input.directiveId : null
    if (!id) throw new NeedsYouError('Send your version from the Ask bar first')
    const { data: ask } = await db().from('directives').select('id').eq('id', id).maybeSingle()
    if (!ask) throw new NeedsYouError('That ask doesn’t exist', 404)
    return { ok: true, already: !(await claim(key, 'edited', { directive_id: id })), directiveId: id }
  }
  if (verb === 'not_now') {
    const until = new Date(tomorrowAt(nowMs(), NOT_NOW_HOUR, localZone())).toISOString()
    return { ok: true, already: !(await claim(key, 'not_now', { until })), until }
  }
  return { ok: true, already: !(await claim(key, 'declined')) }
}
