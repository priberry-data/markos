// Decisions (Slice 3a-4): everything the founder decides in Needs you, in one table. The morning
// brief's decisions (at most 3 a day), the one question the Chief of Staff asks before routing
// (clarify), an open question a finished ask left (question), and from 3b-2 a card for work
// nobody on the team can do (gap). answer() is the only writer
// of a decision's state and answered_by (tests/company/decisions.test.ts scans for others).
//
// A decision never applies by itself (D7), and its options are text only: a click turns one into
// an ask (submitAsk with origin 'decision'), never into a send, post or payment. A gap card
// (Slice 3b-2, kind 'gap') has options fixed by code (gaps.ts gapOptions): a to-do of the
// founder's own, a draft saved on the gap, or the written fix to copy. A decision built
// from a customer's words or pasted text can't be answered with one click at all: the founder
// rewrites it in the Ask bar, where the whole text arrives marked as pasted.
import { db } from '@/lib/db'
import type { MorningBrief } from '@/lib/engine/schemas'
import { localZone, nowIso, nowMs } from '@/lib/utils/clock'
import { assertNotPaused } from './controls'
import { PausedError } from '@/lib/utils/jobs'
import { latestSlot, tomorrowAt } from './night-health'
import { repeatsMarkedText } from './marked-text'
import { fixOptions, submitAsk } from './router'
import { draftForGap, founderTodoFor, gapFix, gapIdOf, gapMarked, gapOptions, getGap, moveGap, type GapAction } from './gaps'
import { addFounderTodo } from './work'

export type DecisionKind = 'brief' | 'clarify' | 'question' | 'gap'
export type DecisionState = 'open' | 'approved' | 'edited' | 'not_now' | 'declined' | 'answered' | 'withdrawn'

export interface DecisionRow {
  id: string
  key: string
  kind: DecisionKind
  directive_id: string | null
  night_id: string | null
  seat: string | null
  question: string
  options: string[]
  recommendation: number | null
  door: 'two_way' | 'one_way'
  tainted: boolean
  state: DecisionState
  answer: string | null
  answer_directive_id: string | null
  until: string | null
  created_at: string
}

/** Brief decisions kept per local day (D17). Clarify and open questions are counted apart. */
export const BRIEF_PER_DAY = 3
/** Not now hides a decision until this local hour on the next day. */
export const NOT_NOW_HOUR = 6
export const MAX_OPTIONS = 4

const COLS = 'id, key, kind, directive_id, night_id, seat, question, options, recommendation, door, tainted, state, answer, answer_directive_id, until, created_at'

export class DecisionError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

/** The ask an Approve sends, built by code from the brief's own words. */
export function approvalAsk(d: { question: string; recommendation: string }): string {
  return `Go ahead: ${d.recommendation} (your question: ${d.question})`
}

/** What a clarify option sends as the follow-up: the question and the chosen answer. */
export function optionAsk(question: string, option: string): string {
  return `${question} → ${option}`
}

const notNowUntil = () => new Date(tomorrowAt(nowMs(), NOT_NOW_HOUR, localZone())).toISOString()

/**
 * The night's brief decisions, as rows. Every open brief decision from an earlier night is
 * withdrawn first (hidden, never applied: D14), unless the day's BRIEF_PER_DAY are already
 * recorded: then nothing new is kept and today's stay.
 * A decision is marked when the night's brief was fed by a customer's words or pasted text
 * (`tainted`), when the Customer team recommends it, or when it repeats marked text.
 */
export async function recordBriefDecisions(nightId: string, brief: MorningBrief | null, opts: { tainted: boolean }): Promise<number> {
  const supabase = db()
  const withdrawEarlier = () => supabase.from('decisions').update({ state: 'withdrawn' }).eq('kind', 'brief').in('state', ['open', 'not_now']).neq('night_id', nightId)
  // Keyed by their place in the brief (as the backfill keys them), skipping empty ones.
  const wanted = (brief?.top_decisions ?? []).map((d, i) => ({ d, i })).filter(({ d }) => typeof d?.question === 'string' && d.question.trim())
  if (!wanted.length) { await withdrawEarlier(); return 0 }
  const dayStart = new Date(latestSlot(nowMs(), 0, localZone())).toISOString()
  const dayEnd = new Date(tomorrowAt(nowMs(), 0, localZone())).toISOString()
  const { count } = await supabase.from('decisions').select('id', { count: 'exact', head: true }).eq('kind', 'brief')
    .gte('created_at', dayStart).lt('created_at', dayEnd)
  const room = Math.max(0, BRIEF_PER_DAY - (count ?? 0))
  // A second night the same day with no room left (Run now after the scheduled night) keeps
  // today's decisions where they are, rather than withdrawing them for nothing.
  if (room === 0) return 0
  await withdrawEarlier()
  let n = 0
  for (const { d, i } of wanted) {
    if (n >= room) break
    const tainted = opts.tainted || d.exec === 'cx' || await repeatsMarkedText([d.question, d.recommendation])
    // No recommendation: a question only, answered in your own words (never "Go ahead: ").
    const rec = String(d.recommendation ?? '').trim()
    const { data } = await supabase.from('decisions').upsert({
      key: `brief:${nightId}:${i}`, kind: 'brief', night_id: nightId, seat: d.exec ?? null,
      question: d.question.trim(), options: rec ? [rec] : [], recommendation: rec ? 0 : null, tainted, created_at: nowIso(),
    }, { onConflict: 'key', ignoreDuplicates: true }).select('id')
    if ((data ?? []).length) n++
  }
  return n
}

/** The Chief of Staff's one question before routing: 2 or 3 options, else Yes, go ahead / No. */
export async function recordClarify(directiveId: string, q: { question: string; options: string[]; seat?: string | null; tainted: boolean }): Promise<string | null> {
  const { data, error } = await db().from('decisions').upsert({
    key: `clarify:${directiveId}`, kind: 'clarify', directive_id: directiveId, seat: q.seat ?? null,
    question: q.question.trim(), options: fixOptions(q.options).slice(0, MAX_OPTIONS), tainted: q.tainted, created_at: nowIso(),
  }, { onConflict: 'key', ignoreDuplicates: true }).select('id')
  if (error) throw new Error(`Could not save the question: ${error.message}`)
  return (data?.[0]?.id as string | undefined) ?? null
}

/**
 * The first open question a finished ask left (D18): at most one per ask, no option buttons.
 * Only for an untainted ask the founder typed; the caller passes only lines the model wrote.
 */
export async function recordQuestion(directiveId: string, text: string, seat: string | null): Promise<string | null> {
  const question = text.replace(/\s+/g, ' ').trim()
  if (!question) return null
  const { data } = await db().from('decisions').upsert({
    key: `question:${directiveId}`, kind: 'question', directive_id: directiveId, seat, question: question.slice(0, 500), options: [], created_at: nowIso(),
  }, { onConflict: 'key', ignoreDuplicates: true }).select('id')
  return (data?.[0]?.id as string | undefined) ?? null
}

/** Decisions waiting on the founder now: open, or a Not now whose time has passed. Oldest first. */
export async function openDecisions(): Promise<DecisionRow[]> {
  const { data, error } = await db().from('decisions').select(COLS).in('state', ['open', 'not_now']).order('created_at').order('key')
  if (error) throw new Error(`Could not read your decisions: ${error.message}`)
  const now = nowMs()
  return ((data ?? []) as DecisionRow[])
    .filter(d => d.state === 'open' || (d.until !== null && Date.parse(d.until) <= now))
    .map(d => ({ ...d, options: Array.isArray(d.options) ? d.options.map(String) : [] }))
}

export async function getDecision(id: string): Promise<DecisionRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data } = await db().from('decisions').select(COLS).eq('id', id).maybeSingle()
  return data ? { ...(data as DecisionRow), options: Array.isArray(data.options) ? (data.options as unknown[]).map(String) : [] } : null
}

/**
 * Claims a decision for one answer: a conditional update from open (or an earlier Not now), so
 * two clicks can never both go through. Returns the state it had, or null if another answer won.
 */
async function claim(id: string, to: DecisionState, extra: Record<string, unknown> = {}): Promise<DecisionState | null> {
  const { data: before } = await db().from('decisions').select('state').eq('id', id).maybeSingle()
  if (!before || !['open', 'not_now'].includes(before.state as string)) return null
  const { data, error } = await db().from('decisions')
    .update({ state: to, answered_by: to === 'not_now' ? null : 'founder', answered_at: to === 'not_now' ? null : nowIso(), ...extra })
    .eq('id', id).eq('state', before.state as string).select('id, kind, directive_id, night_id, seat')
  if (error) throw new Error(`Could not save your answer: ${error.message}`)
  const row = (data ?? [])[0] as { kind: string; directive_id: string | null; night_id: string | null; seat: string | null } | undefined
  if (!row) return null
  // What happened records your click (the decision's kind and your answer's kind, no text).
  const { recordEvent } = await import('./events')
  await recordEvent({ kind: 'founder', seat: row.seat, directiveId: row.directive_id, nightId: row.night_id, data: { decision: row.kind, answer: to } })
  return before.state as DecisionState
}

async function unclaim(id: string, back: DecisionState, from: DecisionState) {
  await db().from('decisions').update({ state: back, answered_by: null, answered_at: null, answer: null }).eq('id', id).eq('state', from)
}

export type DecisionVerb = 'approve' | 'edit' | 'not_now' | 'no'

export interface AnswerResult { ok: true; already?: boolean; directiveId?: string; until?: string; /** A gap card: what the option did. */ did?: GapAction }

/** Thrown for a one-click answer on a decision built from outside text: rewrite it instead. */
export const TAINTED_DECISION = 'This came from a customer’s words or text you pasted. Write it in your own words in the Ask bar to send it.'

/**
 * The one writer of a decision's state. `option` (an index, never text) picks a clarify answer,
 * and a gap card's option key (answerGap);
 * `directiveId` is the ask sent from the Ask bar for Edit (it must exist).
 *   approve  a brief decision: its recommendation goes out as an ask (origin 'decision').
 *            a clarify: the chosen option goes out as a follow-up in the same thread, and the
 *            first ask is settled as clarified.
 *   edit     your own version, already sent from the Ask bar.
 *   not_now  hidden until 06:00 tomorrow.
 *   no       declined; a declined clarify settles its ask as declined.
 */
export async function answer(id: string, verb: DecisionVerb, opts: { option?: unknown; directiveId?: unknown } = {}): Promise<AnswerResult> {
  const d = await getDecision(id)
  if (!d) throw new DecisionError('That isn’t something waiting for you', 404)

  if (verb === 'not_now') {
    const until = notNowUntil()
    return { ok: true, already: !(await claim(id, 'not_now', { until })), until }
  }

  if (verb === 'no') {
    const was = await claim(id, 'declined')
    if (was && d.kind === 'clarify' && d.directive_id) {
      await db().from('directives').update({ status: 'declined' }).eq('id', d.directive_id).eq('status', 'needs_clarity')
    }
    // No on a gap card: nobody does that part, and the ask stops waiting on it.
    const gapId = d.kind === 'gap' ? gapIdOf(d.key) : null
    if (was && gapId) await moveGap(gapId, 'open', 'declined')
    return { ok: true, already: !was }
  }

  if (verb === 'edit') {
    const sent = typeof opts.directiveId === 'string' && /^[0-9a-f-]{36}$/i.test(opts.directiveId) ? opts.directiveId : null
    if (!sent) throw new DecisionError('Send your version from the Ask bar first')
    const { data: ask } = await db().from('directives').select('id').eq('id', sent).maybeSingle()
    if (!ask) throw new DecisionError('That ask doesn’t exist', 404)
    const was = await claim(id, d.kind === 'brief' ? 'edited' : 'answered', { answer_directive_id: sent })
    if (was && d.kind === 'clarify' && d.directive_id) {
      await db().from('directives').update({ status: 'clarified' }).eq('id', d.directive_id).eq('status', 'needs_clarity')
    }
    // Your own words for a gap card: the new ask carries that part now.
    const gapId = d.kind === 'gap' ? gapIdOf(d.key) : null
    if (was && gapId) await moveGap(gapId, 'open', 'owned_by_founder')
    return { ok: true, already: !was, directiveId: sent }
  }

  if (verb !== 'approve') throw new DecisionError('Unknown answer')
  if (d.kind === 'question') throw new DecisionError('Answer this one in your own words')
  // Before anything is written: a Paused click leaves the decision open and makes no ask.
  await assertNotPaused()
  if (d.tainted) throw new DecisionError(TAINTED_DECISION, 409)
  if (d.kind === 'gap') return answerGap(d, opts.option)
  if (!['open', 'not_now'].includes(d.state)) return { ok: true, already: true }

  if (d.kind === 'brief') {
    const recommendation = (d.recommendation === null ? '' : d.options[d.recommendation] ?? '').trim()
    // Nothing recommended: nothing to approve, only your own words.
    if (!recommendation) throw new DecisionError('Answer this one in your own words')
    const was = await claim(id, 'approved', { answer: recommendation })
    if (!was) return { ok: true, already: true }
    let directiveId: string
    try {
      directiveId = await submitAsk({ text: approvalAsk({ question: d.question, recommendation }), origin: 'decision', exec: d.seat, decisionId: id })
    } catch (err) {
      await unclaim(id, was, 'approved')
      throw err
    }
    await db().from('decisions').update({ answer_directive_id: directiveId }).eq('id', id)
    return { ok: true, directiveId }
  }

  // A clarify: the option is an index into the stored options; text from the browser is never used.
  const i = typeof opts.option === 'number' && Number.isInteger(opts.option) ? opts.option : -1
  if (i < 0 || i >= d.options.length) throw new DecisionError('Pick one of the answers shown')
  const option = d.options[i]
  const was = await claim(id, 'answered', { answer: option })
  if (!was) return { ok: true, already: true }
  let directiveId: string
  try {
    directiveId = await submitAsk({ text: optionAsk(d.question, option), origin: 'decision', exec: d.seat, threadId: d.directive_id, decisionId: id })
  } catch (err) {
    await unclaim(id, was, 'answered')
    throw err
  }
  await db().from('decisions').update({ answer_directive_id: directiveId }).eq('id', id)
  if (d.directive_id) await db().from('directives').update({ status: 'clarified' }).eq('id', d.directive_id).eq('status', 'needs_clarity')
  return { ok: true, directiveId }
}

/** Thrown when "Prepare it as a draft" didn't work: the card is back in Needs you. */
export const DRAFT_FAILED = 'Couldn’t prepare the draft. It’s back in Needs you, so you can try again.'

/**
 * A gap card's option. The click sends the option's key (own, self, fix or draft), checked
 * against gapOptions worked out again here from the gap row (never text from the browser), so a
 * tab showing older options can't pick one the card no longer has. Every mark is read again
 * from the gap, its ask and its task. Each option ends with the gap moved on (open -> owned_by_founder), or with nothing
 * changed:
 *   own / self  a to-do of the founder's own (addFounderTodo);
 *   fix         nothing else: the card showed the written fix to copy;
 *   draft       one guarded call (draftForGap): a draft on the gap; nothing is filed or sent.
 */
async function answerGap(d: DecisionRow, option: unknown): Promise<AnswerResult> {
  const gapId = gapIdOf(d.key)
  const g = gapId ? await getGap(gapId) : null
  if (!g) throw new DecisionError('That isn’t something waiting for you', 404)
  if (await gapMarked(g)) throw new DecisionError(TAINTED_DECISION, 409)
  if (!['open', 'not_now'].includes(d.state) || g.state !== 'open') return { ok: true, already: true }
  const options = gapOptions(g.capability, (await gapFix(g)) !== null)
  const o = typeof option === 'string' ? options.find(x => x.action === option) : undefined
  if (!o) throw new DecisionError('Pick one of the answers shown')
  const was = await claim(d.id, 'answered', { answer: o.label })
  if (!was) return { ok: true, already: true }
  let moved = false
  try {
    if (o.action === 'draft') {
      try {
        await draftForGap(g.id)
      } catch (err) {
        if (err instanceof PausedError) throw err
        console.error('[markos] gap draft:', (err as Error).message)
        throw new DecisionError(DRAFT_FAILED, 502)
      }
    } else {
      moved = await moveGap(g.id, 'open', 'owned_by_founder')
      if (!moved) throw new DecisionError('That one is already being handled', 409)
      if (o.action === 'own' || o.action === 'self') await addFounderTodo(await founderTodoFor(g))
    }
  } catch (err) {
    if (moved) await moveGap(g.id, 'owned_by_founder', 'open').catch(() => false)
    await unclaim(d.id, was, 'answered')
    throw err
  }
  return { ok: true, did: o.action }
}

/**
 * At boot: a draft that was being written when MarkOS stopped can't finish, so its gap goes back
 * to open and its card back to Needs you (markos_restore_backfills does the same after a restore).
 */
export async function reopenStuckDrafts(): Promise<number> {
  const { data, error } = await db().from('gaps').select('id').eq('state', 'drafting')
  if (error) throw new Error(`Could not read the gaps: ${error.message}`)
  const { isDraftLive } = await import('./gaps')
  let n = 0
  for (const g of data ?? []) {
    // A draft this process is writing right now is left to finish.
    if (isDraftLive(g.id as string)) continue
    if (!(await moveGap(g.id as string, 'drafting', 'open'))) continue
    await db().from('decisions').update({ state: 'open', answered_by: null, answered_at: null, answer: null })
      .eq('key', `gap:${g.id}`).eq('state', 'answered')
    n++
  }
  return n
}

/** The open clarify decision for an ask, if it has one. */
export async function clarifyFor(directiveId: string): Promise<DecisionRow | null> {
  const { data } = await db().from('decisions').select('id').eq('key', `clarify:${directiveId}`).maybeSingle()
  return data ? getDecision(data.id as string) : null
}
