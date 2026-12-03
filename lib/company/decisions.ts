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
import { refFor, type SourceMap, type SourceRef } from './brief-sources'
import { db } from '@/lib/db'
import { ENGINEER_KEY, type MorningBrief } from '@/lib/engine/schemas'
import { localZone, nowIso, nowMs } from '@/lib/utils/clock'
import { assertNotPaused } from './controls'
import { PausedError } from '@/lib/utils/jobs'
import { latestSlot, tomorrowAt } from './night-health'
import { repeatsMarkedText } from './marked-text'
import { fixOptions, submitAsk } from './router'
import { draftForGap, founderTodoFor, gapFix, gapIdOf, gapMarked, gapOptions, getGap, moveGap, type GapAction } from './gaps'
import { addFounderTodo } from './work'
import { fixDecisionOptions, tightenDoor } from './actions'

export type DecisionKind = 'brief' | 'clarify' | 'question' | 'gap' | 'health' | 'hire' | 'trial'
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
  /** Slice 4b-5: when an unanswered clarify, question or gap card is withdrawn (null: never). */
  withdraw_at: string | null
  /** When a visit first showed its countdown chip; Keep it clears it. */
  countdown_shown_at: string | null
  /** When Keep it was clicked (it shows once). */
  kept_at: string | null
  /** Slice 5a-3 (A13): the input a brief decision follows from, or null. */
  source?: unknown
}

/** A decision from the clean decisions call (5a-3): its source is always a clean input. */
export interface CleanDecision {
  question: string
  recommendation: string
  exec: string | null
  product: string | null
  source: SourceRef
}

/** Brief decisions kept per local day (D17). Clarify and open questions are counted apart. */
export const BRIEF_PER_DAY = 3
/** Not now hides a decision until this local hour on the next day. */
export const NOT_NOW_HOUR = 6
export const MAX_OPTIONS = 4

const COLS = 'id, key, kind, directive_id, night_id, seat, question, options, recommendation, door, tainted, state, answer, answer_directive_id, until, created_at, withdraw_at, countdown_shown_at, kept_at, source'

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
export async function recordBriefDecisions(
  nightId: string, brief: MorningBrief | null,
  opts: { tainted: boolean; sources?: SourceMap; clean?: CleanDecision[] },
): Promise<number> {
  const supabase = db()
  const withdrawEarlier = () => supabase.from('decisions').update({ state: 'withdrawn' }).eq('kind', 'brief').in('state', ['open', 'not_now']).neq('night_id', nightId)
  // Keyed by their place in the brief (as the backfill keys them), skipping empty ones.
  const wanted = (brief?.top_decisions ?? []).map((d, i) => ({ d, i })).filter(({ d }) => typeof d?.question === 'string' && d.question.trim())
  // The clean call's decisions (5a-3) go first, unmarked; keyed apart so a brief's own keys stay put.
  const clean = (opts.clean ?? []).map((d, i) => ({ d, i })).filter(({ d }) => typeof d?.question === 'string' && d.question.trim() && d.source)
  if (!wanted.length && !clean.length) { await withdrawEarlier(); return 0 }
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
  const keep = async (key: string, d: { question: string; recommendation: string | null; exec?: string | null }, tainted: boolean, source: SourceRef | null) => {
    // No recommendation: a question only, answered in your own words (never "Go ahead: ").
    const rec = String(d.recommendation ?? '').trim()
    const { data } = await supabase.from('decisions').upsert({
      key, kind: 'brief', night_id: nightId, seat: d.exec ?? null,
      question: d.question.trim(), options: rec ? [rec] : [], recommendation: rec ? 0 : null, tainted, source, created_at: nowIso(),
    }, { onConflict: 'key', ignoreDuplicates: true }).select('id')
    if ((data ?? []).length) n++
  }
  for (const { d, i } of clean) {
    if (n >= room) break
    // Clean by construction; a line that repeats marked text, or the Customer team's, is still marked.
    await keep(`brief:${nightId}:clean:${i}`, d, d.exec === 'cx' || await repeatsMarkedText([d.question, d.recommendation]), d.source)
  }
  for (const { d, i } of wanted) {
    if (n >= room) break
    const tainted = opts.tainted || d.exec === 'cx' || await repeatsMarkedText([d.question, d.recommendation])
    await keep(`brief:${nightId}:${i}`, d, tainted, opts.sources ? refFor(opts.sources, d.source ?? null) : null)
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

/** A decision a seat brings with its question (Slice 5a-1, D35): options, a recommendation, a door. */
export interface SeatDecision {
  options?: string[]
  recommendation?: number | null
  door?: 'two_way' | 'one_way'
  /** Built from a customer's words or pasted text: shown, never answered with one click. */
  tainted?: boolean
}

/**
 * The first open question a finished ask left (D18), or the decision its seat brought (5a-1,
 * D35): at most one per ask (the key is the ask's), so a second is dropped. Options are trimmed
 * to 2-4 (fewer gives none: answered in your own words), the recommendation must point at one,
 * and the door can only tighten (one_way stays one_way). A marked one is stored marked and never
 * answered with one click. Nothing applies by itself: Approve on an option is your click, through
 * answer(). The caller passes only lines the model wrote.
 */
export async function recordQuestion(directiveId: string, text: string, seat: string | null, d: SeatDecision = {}): Promise<string | null> {
  const question = text.replace(/\s+/g, ' ').trim()
  if (!question) return null
  const options = fixDecisionOptions(d.options ?? [])
  const rec = options.length && typeof d.recommendation === 'number' && Number.isInteger(d.recommendation) && d.recommendation >= 0 && d.recommendation < options.length ? d.recommendation : null
  const { data } = await db().from('decisions').upsert({
    key: `question:${directiveId}`, kind: 'question', directive_id: directiveId, seat, question: question.slice(0, 500),
    options, recommendation: rec, door: tightenDoor('two_way', d.door ?? 'two_way'), tainted: !!d.tainted, created_at: nowIso(),
  }, { onConflict: 'key', ignoreDuplicates: true }).select('id')
  return (data?.[0]?.id as string | undefined) ?? null
}

/**
 * A health card (Slice 4b-4, F8), from the seat breaker (lib/company/breaker.ts):
 *   'health:seat:<seat>:<tripped_at>'  a seat turned off after 3 failed nights: Turn it back on
 *                                      (the Test first), Use another AI, Not now.
 *   'health:model:<model>:<night>'     a model whose answers weren't usable: Open Your AI, Not now.
 * Its buttons are fixed by code; none applies anything without a click. One per key, so the same
 * trip or night never makes two.
 */
export async function recordHealth(h: { key: string; seat: string | null; nightId: string | null; question: string }): Promise<string | null> {
  const { data, error } = await db().from('decisions').upsert({
    key: h.key, kind: 'health', seat: h.seat, night_id: h.nightId, question: h.question.slice(0, 500), options: [], created_at: nowIso(),
  }, { onConflict: 'key', ignoreDuplicates: true }).select('id')
  if (error) throw new Error(`Could not save the health card: ${error.message}`)
  return (data?.[0]?.id as string | undefined) ?? null
}

/** Whether a model card for this model is still waiting (open, or hidden by Not now). */
export async function modelCardWaiting(model: string): Promise<boolean> {
  const { data } = await db().from('decisions').select('key').eq('kind', 'health').in('state', ['open', 'not_now']).like('key', 'health:model:%')
  return (data ?? []).some(d => String(d.key).startsWith(`health:model:${model}:`))
}

/**
 * Turn it back on went through (the founder's click in Settings or on the card, after the Test
 * passed: app/api/settings/models/route.ts): that seat's health cards are answered.
 */
export async function answerSeatHealth(seat: string): Promise<number> {
  const { data, error } = await db().from('decisions').update({ state: 'answered', answered_by: 'founder', answered_at: nowIso(), until: null })
    .eq('kind', 'health').eq('seat', seat).like('key', 'health:seat:%').in('state', ['open', 'not_now']).select('id')
  if (error) throw new Error(`Could not close the health card: ${error.message}`)
  return (data ?? []).length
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

export type DecisionVerb = 'approve' | 'edit' | 'not_now' | 'no' | 'keep'

export interface AnswerResult {
  ok: true; already?: boolean; directiveId?: string; until?: string; /** A gap card: what the option did. */ did?: GapAction
  /** A hire card (6a-3): the seat that joined, or that it waits for a trial place (its Start card). */
  seat?: string; queued?: boolean
  /** A hire card's Not now (6a-3): how many days it is hidden. */
  days?: number
  /** A day-14 card that outlived its trial (6a review): cleared, nothing changed. */
  gone?: boolean
}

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
  // Hire and trial cards (6a-3) have their own buttons and no default: answerHiring.
  if (d.kind === 'hire' || d.kind === 'trial') return answerHiring(d, verb, opts.option)

  if (verb === 'keep') return keepIt(d)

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
    if (d.kind === 'health') throw new DecisionError('Use the buttons on the card')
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
  // A question with no options (an open question an ask left) is answered in your own words. One
  // a seat brought with options (5a-1) is approved on an option, as a clarify is below.
  if (d.kind === 'question' && !d.options.length) throw new DecisionError('Answer this one in your own words')
  // A health card's buttons are their own: Turn it back on goes through Settings (the Test first).
  if (d.kind === 'health') throw new DecisionError('Use the buttons on the card')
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

  // A clarify, or a seat's decision (5a-1): the option is an index into the stored options; text
  // from the browser is never used. The chosen option goes out as an ask in the same thread
  // (optionAsk), the path a brief decision's Approve takes.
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

// ── Countdowns you can see (Slice 4b-5, D7, F4) ─────────────────────────────────────────────
//
// An open clarify, question or gap card is withdrawn 7 days after it was made (the database sets
// withdraw_at when it is written: 20261228200300_countdowns.sql). From day 4 its card carries a
// chip, "Withdraws Fri 18 Dec · Keep it". The visit that shows the chip stamps countdown_shown_at
// (POST /api/presence, never a render), and the night withdraws it only when the date has passed,
// the chip was shown, a later visit came and the night is a full one. Nothing is applied: a
// withdrawal answers nothing and makes no ask; the question just goes, and a clarify's ask ends
// Couldn't do it. Brief decisions keep D14 (withdrawn each night); health cards have no countdown.

const DAY = 86400_000
export const COUNTDOWN_KINDS: readonly DecisionKind[] = ['clarify', 'question', 'gap']
/** The chip shows this many days before the date (from day 4 of 7). */
export const CHIP_DAYS = 3
export const COUNTDOWN_DAYS = 7
/** Past this many open decisions, the lowest-ranked that aren't gap cards get CAP_DAYS (FINAL A6). */
export const CAP_OPEN = 9
export const CAP_DAYS = 3
/** What a withdrawn question's ask says. */
export const WITHDRAWN_TEXT = 'You didn’t answer in 7 days'

/** Needs you's order: one-way doors first, then the oldest (lib/engine/execs/inbox.ts shows it). */
export function rankDecisions<T extends Pick<DecisionRow, 'door' | 'created_at'>>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (a.door === b.door ? Date.parse(a.created_at) - Date.parse(b.created_at) : a.door === 'one_way' ? -1 : 1))
}

/** Whether a decision's chip shows now. */
export function chipDue(d: Pick<DecisionRow, 'kind' | 'withdraw_at' | 'state'>, at = nowMs()): boolean {
  return COUNTDOWN_KINDS.includes(d.kind) && !!d.withdraw_at && ['open', 'not_now'].includes(d.state) && at >= Date.parse(d.withdraw_at) - CHIP_DAYS * DAY
}

/** "Withdraws Fri 18 Dec", in this computer's time zone. */
export function withdrawLabel(withdrawAt: string): string {
  const d = new Date(withdrawAt)
  const day = d.toLocaleDateString('en-GB', { weekday: 'short' })
  const month = d.toLocaleDateString('en-GB', { month: 'short' })
  return `Withdraws ${day} ${d.getDate()} ${month}`
}

/**
 * The visit that showed these chips (POST /api/presence, after the visit is recorded): each one
 * whose chip is due and not yet stamped gets countdown_shown_at. Anything else in `ids` is ignored.
 */
export async function stampCountdowns(ids: unknown, at = nowIso()): Promise<number> {
  const clean = (Array.isArray(ids) ? ids : []).filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)).slice(0, 50)
  if (!clean.length) return 0
  const due = new Date(Date.parse(at) + CHIP_DAYS * DAY).toISOString()
  const { data, error } = await db().from('decisions').update({ countdown_shown_at: at })
    .in('id', clean).in('kind', [...COUNTDOWN_KINDS]).in('state', ['open', 'not_now'])
    .is('countdown_shown_at', null).lte('withdraw_at', due).select('id')
  if (error) throw new Error(`Could not save what you saw: ${error.message}`)
  return (data ?? []).length
}

/** Keep it (a founder click, through answer()): 7 more days, once per decision. */
async function keepIt(d: DecisionRow): Promise<AnswerResult> {
  if (!COUNTDOWN_KINDS.includes(d.kind) || !d.withdraw_at) throw new DecisionError('This one has no countdown')
  if (d.kept_at) throw new DecisionError('Keep it works once. Answer it, or say No')
  const at = nowIso()
  const withdrawAt = new Date(nowMs() + COUNTDOWN_DAYS * DAY).toISOString()
  const { data, error } = await db().from('decisions').update({ withdraw_at: withdrawAt, kept_at: at, countdown_shown_at: null })
    .eq('id', d.id).in('state', ['open', 'not_now']).is('kept_at', null).select('id')
  if (error) throw new Error(`Could not keep it: ${error.message}`)
  if (!data?.length) return { ok: true, already: true }
  const { recordEvent } = await import('./events')
  await recordEvent({ kind: 'founder', seat: d.seat, directiveId: d.directive_id, nightId: d.night_id, data: { decision: d.kind, answer: 'keep' } })
  return { ok: true, until: withdrawAt }
}

/**
 * The night's pass (a full night only: lib/engine/execs/night.ts). Code only, no AI call.
 * 1. The cap: past CAP_OPEN open decisions, the lowest-ranked clarify and question cards you
 *    haven't pressed Keep it on get CAP_DAYS (never a later date than they had), so their chip
 *    shows at once.
 * 2. Withdraws each countdown whose date has passed, whose chip a visit showed, and after which a
 *    later visit came. It sets no answer and makes no ask.
 */
export async function nightCountdowns(): Promise<{ capped: number; withdrawn: number }> {
  const supabase = db()
  const now = nowMs()
  let capped = 0
  const { data: open, error } = await supabase.from('decisions').select(COLS).in('state', ['open', 'not_now'])
  if (error) throw new Error(`Could not read your decisions: ${error.message}`)
  const rows = (open ?? []) as DecisionRow[]
  // A hire or trial card (6a-3) is never cut short and isn't counted: only your click answers it.
  const counted = rows.filter(d => d.kind !== 'hire' && d.kind !== 'trial')
  if (counted.length > CAP_OPEN) {
    const capAt = new Date(now + CAP_DAYS * DAY).toISOString()
    // One you pressed Keep it on is never cut short: its 7 more days stand (review 4b).
    const lowest = rankDecisions(counted).reverse().filter(d => (d.kind === 'clarify' || d.kind === 'question') && !d.kept_at).slice(0, counted.length - CAP_OPEN)
    for (const d of lowest) {
      if (d.withdraw_at && Date.parse(d.withdraw_at) <= Date.parse(capAt)) continue
      const { data } = await supabase.from('decisions').update({ withdraw_at: capAt }).eq('id', d.id).in('state', ['open', 'not_now']).is('kept_at', null).select('id')
      capped += (data ?? []).length
    }
  }

  const { data: visit } = await supabase.from('founder_events').select('at').eq('kind', 'visit').order('at', { ascending: false }).limit(1).maybeSingle()
  const lastVisit = visit?.at ? Date.parse(visit.at as string) : null
  let withdrawn = 0
  for (const d of rows) {
    if (!COUNTDOWN_KINDS.includes(d.kind) || !d.withdraw_at || !d.countdown_shown_at) continue
    if (Date.parse(d.withdraw_at) > now) continue
    if (lastVisit === null || lastVisit <= Date.parse(d.countdown_shown_at)) continue
    // Conditional on the row as read: an answer or Keep it that landed meanwhile wins.
    const { data } = await supabase.from('decisions').update({ state: 'withdrawn' })
      .eq('id', d.id).eq('state', d.state).eq('withdraw_at', d.withdraw_at).not('countdown_shown_at', 'is', null).select('id')
    if (!data?.length) continue
    withdrawn++
    if (d.kind === 'clarify' && d.directive_id) {
      await supabase.from('directives').update({ status: 'failed', error_message: WITHDRAWN_TEXT }).eq('id', d.directive_id).eq('status', 'needs_clarity')
    }
    const gapId = d.kind === 'gap' ? gapIdOf(d.key) : null
    if (gapId) await moveGap(gapId, 'open', 'declined')
  }
  return { capped, withdrawn }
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

// ── Hire and trial cards (Slice 6a-3, D62, D66, D67) ────────────────────────────────────────
//
// Every answer is your click, behind the same claim as the rest: no default answers either card.
//   hire   approve  the seat joins (seats.ts hireFromDecision: the database checks the click
//                   again). With two roles already on trial it waits: a Start card, a new hire
//                   decision linked to this one, comes instead (D67).
//          not_now  hidden for 14 days.     no  not proposed again for 3 months.
//          A planned role (the AI Engineer) has no Approve.
//   trial  approve with option keep, extend or retire (Keep · Extend · Retire). Nothing else.
// Neither takes Edit: the templates are fixed (custom roles are planned).

export const USE_THE_BUTTONS = 'Use the buttons on the card'

/** The trial a day-14 card names: the trial_started_at in its key, `trial:<seat>:<started>:<first|extended>`. */
export function trialStartOf(key: string, seat: string): string | null {
  const prefix = `trial:${seat}:`
  const end = /:(first|extended)$/.exec(key)
  if (!key.startsWith(prefix) || !end) return null
  return key.slice(prefix.length, key.length - end[0].length) || null
}
export const TRIAL_OPTIONS = ['keep', 'extend', 'retire'] as const

async function answerHiring(d: DecisionRow, verb: DecisionVerb, option: unknown): Promise<AnswerResult> {
  const { HireError } = await import('./seats')
  if (d.kind === 'trial') {
    if (verb !== 'approve' || !TRIAL_OPTIONS.includes(option as typeof TRIAL_OPTIONS[number])) throw new DecisionError(USE_THE_BUTTONS)
    if (!d.seat) throw new DecisionError('That trial has no seat', 404)
    await assertNotPaused()
    if (!['open', 'not_now'].includes(d.state)) return { ok: true, already: true }
    // The card answers the trial named in its key, never the seat's current one (6a review). A
    // card that outlived its trial (a restore, a role retired and added again, a trial already
    // kept) is cleared, with nothing changed.
    const { keepTrial, extendTrial, retireSeat, sameInstant } = await import('./seats')
    const startedAt = trialStartOf(d.key, d.seat)
    const { data: seat, error: se } = await db().from('seats').select('origin, status, trial_started_at, trial_kept_at').eq('key', d.seat).maybeSingle()
    if (se) throw new Error(`Could not read the seat: ${se.message}`)
    const live = !!seat && seat.origin === 'founder' && seat.status !== 'retired' && !seat.trial_kept_at && sameInstant(seat.trial_started_at as string | null, startedAt)
    if (!startedAt || !live) {
      await db().from('decisions').update({ state: 'withdrawn' }).eq('id', d.id).in('state', ['open', 'not_now'])
      return { ok: true, already: true, gone: true }
    }
    const was = await claim(d.id, 'answered', { answer: option })
    if (!was) return { ok: true, already: true }
    // The column's own text, so the update's filter matches it exactly.
    const trial = seat.trial_started_at as string
    try {
      if (option === 'keep') await keepTrial(d.seat, trial)
      else if (option === 'extend') await extendTrial(d.seat, trial)
      else await retireSeat(d.seat, trial)
    } catch (err) {
      await unclaim(d.id, was, 'answered')
      if (err instanceof HireError) throw new DecisionError(err.message, 409)
      throw err
    }
    return { ok: true, seat: d.seat }
  }

  // A hire card.
  const template = d.key.split(':')[1] ?? ''
  if (verb === 'edit' || verb === 'keep') throw new DecisionError(USE_THE_BUTTONS)
  if (verb === 'not_now') {
    const until = new Date(nowMs() + 14 * 86400_000).toISOString()
    return { ok: true, already: !(await claim(d.id, 'not_now', { until })), until, days: 14 }
  }
  if (verb === 'no') return { ok: true, already: !(await claim(d.id, 'declined')) }
  if (verb !== 'approve') throw new DecisionError('Unknown answer')
  const { templateFor } = await import('./templates')
  const t = templateFor(template)
  if (!t || t.planned) throw new DecisionError('This role is planned for a later release')
  await assertNotPaused()
  if (!['open', 'not_now'].includes(d.state)) return { ok: true, already: true }
  // The AI Engineer (7b-1, D89): its check runs again here, on the server, at the click, so a card
  // shown before something changed can't hire. Every failing line is named.
  if (t.key === ENGINEER_KEY) {
    const { runtimeCheck, failingText } = await import('@/lib/engineer/runtime-check')
    const check = await runtimeCheck(null, { fresh: true })
    if (!check.ok) throw new DecisionError(`The AI Engineer can’t join yet. ${failingText(check)}`, 409)
  }
  const was = await claim(d.id, 'approved', { answer: d.key.includes(':start:') ? 'start' : 'approve' })
  if (!was) return { ok: true, already: true }
  const { hireFromDecision } = await import('./seats')
  try {
    const seat = await hireFromDecision(d.id)
    // Its preflight starts now, in the background (D90): no real item runs before it passes.
    if (seat === ENGINEER_KEY) {
      const { startPreflight } = await import('@/lib/engineer/preflight')
      // If it can't start (a check failed since the click), the room shows Try again.
      const started = await startPreflight('first').catch(err => ({ ok: false as const, reason: (err as Error).message }))
      if (!started.ok) console.error('[markos] the AI Engineer’s practice run didn’t start:', started.reason)
    }
    return { ok: true, seat }
  } catch (err) {
    if (err instanceof HireError && err.code === 'TRIAL_FULL' && !d.key.includes(':start:')) {
      // Approved, and waiting for a place: the Start card is a new decision linked to this one.
      // Should the Start card fail to save, the approval is taken back (6a review): never an
      // approved card with no Start card, so your Approve can be clicked again.
      try {
        const { propose } = await import('./hiring')
        await propose(t.key, `You approved ${t.name}. Two roles are on trial, so it starts when you click Start.`, { after: d.id })
      } catch (e) {
        await unclaim(d.id, was, 'approved')
        throw e
      }
      return { ok: true, queued: true }
    }
    await unclaim(d.id, was, 'approved')
    if (err instanceof HireError) throw new DecisionError(err.code === 'TRIAL_FULL' ? 'No trial place is free yet. Try again when a trial ends.' : err.message, 409)
    throw err
  }
}
