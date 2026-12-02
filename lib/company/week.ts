// The Monday page (Slice 5b-5, D51–D52): the week, counted by code. No AI call reads or writes any
// of it: every number below is a count MarkOS makes from its own rows, and no customer's words
// appear on it (their notes are counted, never quoted). weekView and cutsFor are pure; readWeek
// reads the database.
//
// Myra's proposal of cuts (D52) shows only when the 7-day average of your minutes in MarkOS is
// above the 30-minute line (4b-6). Each cut is one of your existing clicks: pause a repeat, Turn
// off a team member (with its confirm), or stop nights for a product. Nothing applies by itself.
import { db } from '@/lib/db'
import { nowMs } from '@/lib/utils/clock'
import { ATTENTION_LINE, dayBefore } from './attention'
import { seatOfRow } from './seat-of'
import { draftSeat } from './checker'
import { fullNight, nightKey } from './breaker'
import { unownedText } from './gaps'
import type { LogEntry } from '@/lib/engine/execs/night'
import { costLabel, tagCalls, type CallRow } from '@/lib/ui/calls'
import { seatName } from '@/lib/ui/seats'
import { askHref, hrefFor } from '@/lib/ui/route-map'
import { scorecardExceptions, type ScorecardRow } from './scorecard'

const DAY = 86400_000
const PAGE = 1000
/** The week covers the 7 days ending now. */
export const WEEK_DAYS = 7
/** At most this many rows in To solve, and this many cuts. */
export const TO_SOLVE_MAX = 3
export const CUTS_MAX = 3
/** Said where an ask's words came from a customer or were pasted: never shown here. */
export const MARKED_ASK = 'An ask built from a customer’s words or text you pasted'
/** The page's own line about where its numbers come from. */
export const BY_CODE = 'Counted by MarkOS itself from what happened this week. No AI wrote any of it.'

/** run_seat (6a-2): the seat of the seat run the call was made in, if any (a hired seat's calls are its own). */
export interface WeekCall extends CallRow { agent: string; run_seat?: string | null }

export interface WeekInput {
  now: number
  /** When the first night that finished started; null: none yet. */
  firstNightAt: string | null
  /** Your asks' parts that finished this week (root tasks of your asks and decisions). */
  asks: { done: number; couldnt: number }
  drafts: { approved: number; rejected: number }
  calls: WeekCall[]
  /** Your minutes in MarkOS each day, oldest first (7 days, today last). */
  minutes: Array<{ day: string; minutes: number }>
  goals: Array<{ title: string; owner: string | null; current: number | null; target: number | null; unit: string | null; due: string | null }>
  nights: Array<{ id: string; started_at: string; log: LogEntry[] }>
  /** Seats the seat breaker turned off this week. */
  trips: string[]
  /** One per task that ended Couldn't do it this week, by its seat. */
  couldnt: string[]
  /** One per draft the Checker flagged this week, by its seat. */
  flags: string[]
  customers: { notes: number; pains: number; requests: number; bugs: number }
  toSolve: Array<{ text: string; href: string; at: string }>
  /** For the cuts: what each repeat, seat and product brought you this week. */
  repeats: Array<{ id: string; name: string; items: number }>
  seatDrafts: Array<{ seat: string; made: number; rejected: number; working: boolean }>
  /** `nights`: the days this week it had a full night (productNightDays). */
  products: Array<{ id: string; name: string; nightEnabled: boolean; nights: number; approved: number }>
  /** The approved scorecard rows with the night's last values (6a-5); none before you approve. */
  scorecard?: ScorecardRow[]
}

export interface SeatHealth { seat: string; name: string; line: string }

export type Cut =
  | { kind: 'repeat'; id: string; text: string; count: number }
  | { kind: 'seat'; seat: string; name: string; text: string; count: number }
  | { kind: 'product'; id: string; text: string; count: number }

export interface WeekView {
  /** The first finished night is 7 or more days old. */
  ready: boolean
  numbers: string[]
  spend: Array<{ name: string; line: string }>
  minutes: { perDay: number | null; days: Array<{ day: string; minutes: number }> }
  goals: string[]
  health: SeatHealth[]
  /** Faults of your AI, never put under a seat. Null when there were none. */
  yourAi: string | null
  customers: string | null
  toSolve: Array<{ text: string; href: string }>
  cuts: Cut[]
  /** Scorecard numbers past their watch-out line (6a-5), from the night's rerun: numbers only. */
  exceptions: string[]
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const nameOf = (seat: string) => seatName(seat) ?? (seat === 'other' ? 'Setup and intake' : seat)

/** The first finished night is at least 7 days old. Pure. */
export function weekReady(firstNightAt: string | null, now: number): boolean {
  if (!firstNightAt) return false
  const t = Date.parse(firstNightAt)
  return Number.isFinite(t) && now - t >= WEEK_DAYS * DAY
}

/** On Mondays, once ready, the page shows inside Today's Overnight region. Local time. Pure. */
export function showsOnToday(firstNightAt: string | null, now: number): boolean {
  return new Date(now).getDay() === 1 && weekReady(firstNightAt, now)
}

/** The 7-day average, as attention.ts counts it (days since the first minute when it began this week). Pure. */
export function averageMinutes(days: Array<{ minutes: number }>): number | null {
  const first = days.findIndex(d => d.minutes > 0)
  if (first < 0) return null
  const total = days.reduce((n, d) => n + d.minutes, 0)
  return Math.round(total / (days.length - first))
}

/** The seat of the seat run an llm_calls row was made in (its embedded agent_runs row), or null. */
export function runSeatOf(row: unknown): string | null {
  const run = (row as { agent_runs?: { seat?: string | null; run_type?: string | null } | null }).agent_runs
  return run?.seat && String(run.run_type ?? '').startsWith('seat:') ? run.seat : null
}

export function weekView(input: WeekInput): WeekView {
  const ready = weekReady(input.firstNightAt, input.now)

  // ---- the week in numbers ----
  const numbers = [
    `Your asks: ${plural(input.asks.done, 'part')} done, ${input.asks.couldnt} couldn’t be done`,
    `Drafts: ${input.drafts.approved} approved, ${input.drafts.rejected} rejected`,
    `AI calls: ${input.calls.length}${input.calls.length ? ` · ${costLabel(input.calls)}` : ''}`,
  ]
  const bySeat = new Map<string, WeekCall[]>()
  for (const c of input.calls) {
    const s = seatOfRow(c.agent, c.run_seat) ?? 'other'
    bySeat.set(s, [...(bySeat.get(s) ?? []), c])
  }
  const spend = [...bySeat.entries()].sort((a, b) => b[1].length - a[1].length)
    .map(([s, calls]) => ({ name: nameOf(s), line: `${plural(calls.length, 'AI call')} · ${costLabel(calls) ?? 'no cost'}` }))
  const perDay = averageMinutes(input.minutes)

  // ---- goals ----
  const goals = input.goals.map(g => {
    const owner = g.owner ? (seatName(g.owner) ?? g.owner) : 'No owner yet'
    const number = g.current === null || g.current === undefined
      ? 'no number yet'
      : `${g.current}${g.target !== null && g.target !== undefined ? ` of ${g.target}` : ''}${g.unit ? ` ${g.unit}` : ''}`
    return `${g.title} · ${owner} · ${number}${g.due ? ` · due ${g.due}` : ''}`
  })

  // ---- team health, printed by code ----
  type Tally = { nights: Set<string>; kinds: Map<string, number>; trips: number; couldnt: number; flags: number }
  const tally = new Map<string, Tally>()
  const t = (seat: string): Tally => {
    let x = tally.get(seat)
    if (!x) { x = { nights: new Set(), kinds: new Map(), trips: 0, couldnt: 0, flags: 0 }; tally.set(seat, x) }
    return x
  }
  const aiNights = new Set<string>()
  let aiSteps = 0
  for (const n of input.nights) {
    for (const l of n.log ?? []) {
      if (!l.fault || l.fault === 'stopped' || l.fault === 'cap') continue
      // Your AI's faults are never a seat's (4a-2).
      if (l.fault === 'provider') { aiNights.add(n.id); aiSteps++; continue }
      if (!l.seat) continue
      const x = t(l.seat)
      x.nights.add(n.id)
      x.kinds.set(l.fault, (x.kinds.get(l.fault) ?? 0) + 1)
    }
  }
  for (const s of input.trips) t(s).trips++
  for (const s of input.couldnt) t(s).couldnt++
  for (const s of input.flags) t(s).flags++
  const KIND: Record<string, string> = { model: 'answers it couldn’t use', seat: 'nothing usable' }
  const health = [...tally.entries()].map(([seat, x]) => {
    const parts: string[] = []
    if (x.nights.size) parts.push(`${plural(x.nights.size, 'night')} with faults (${[...x.kinds.entries()].map(([k, n]) => `${n} ${KIND[k] ?? k}`).join(', ')})`)
    if (x.trips) parts.push(x.trips === 1 ? 'turned off by the seat breaker' : `turned off ${x.trips} times by the seat breaker`)
    if (x.couldnt) parts.push(`${x.couldnt} couldn’t be done`)
    if (x.flags) parts.push(`${plural(x.flags, 'draft')} flagged by the Checker`)
    return { seat, name: nameOf(seat), line: parts.join(' · ') }
  }).filter(h => h.line).sort((a, b) => a.name.localeCompare(b.name))
  const yourAi = aiSteps ? `Your AI: ${plural(aiSteps, 'step')} failed through it, on ${plural(aiNights.size, 'night')}. That counts against no team member.` : null

  // ---- customers' words, as counts only ----
  const c = input.customers
  const customers = c.notes ? `From ${plural(c.notes, 'customer note')}: ${plural(c.pains, 'pain')}, ${plural(c.requests, 'feature request')}, ${plural(c.bugs, 'bug')}` : null

  // ---- to solve, oldest first ----
  const toSolve = [...input.toSolve].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(0, TO_SOLVE_MAX).map(({ text, href }) => ({ text, href }))

  const view: WeekView = { ready, numbers, spend, minutes: { perDay, days: input.minutes }, goals, health, yourAi, customers, toSolve, cuts: [], exceptions: scorecardExceptions(input.scorecard ?? []) }
  view.cuts = cutsFor(input, perDay)
  return view
}

/**
 * Myra's proposal (D52): only when the week's average is above the 30-minute line. Ranks what
 * brought you work this week and returns at most 3, each one existing click. Pure.
 *   - a repeat that brought you drafts: Pause it;
 *   - a team member whose drafts you mostly rejected (2 or more, at least half): Turn it off;
 *   - a product with nights all week and nothing approved: Stop its nights.
 */
export function cutsFor(input: Pick<WeekInput, 'repeats' | 'seatDrafts' | 'products'>, perDay: number | null): Cut[] {
  if (perDay === null || perDay <= ATTENTION_LINE) return []
  const out: Cut[] = []
  for (const r of input.repeats) {
    if (r.items > 0) out.push({ kind: 'repeat', id: r.id, count: r.items, text: `Pause the repeat ‘${r.name}’: it brought you ${plural(r.items, 'item')} this week` })
  }
  for (const s of input.seatDrafts) {
    if (!s.working || s.seat === 'chief_of_staff' || s.seat === 'gate') continue
    if (s.rejected >= 2 && s.rejected * 2 >= s.made) {
      const name = nameOf(s.seat)
      out.push({ kind: 'seat', seat: s.seat, name, count: s.made, text: `Turn off ${name}: you rejected ${s.rejected} of its ${s.made} drafts` })
    }
  }
  for (const p of input.products) {
    if (p.nightEnabled && p.nights >= WEEK_DAYS && p.approved === 0) {
      out.push({ kind: 'product', id: p.id, count: p.nights, text: `Stop nights for ${p.name}: nothing approved in ${p.nights} nights` })
    }
  }
  return out.sort((a, b) => b.count - a.count).slice(0, CUTS_MAX)
}

/**
 * Each seat's drafts made this week, and how many of those you rejected (5b review): a draft made
 * before the week and rejected in it doesn't count, so a seat that made none this week has no row
 * and is never suggested for Turn off. Pure.
 */
export function seatDraftsOf(made: Array<{ source_key: string | null; status?: string | null }>): Array<{ seat: string; made: number; rejected: number }> {
  const out = new Map<string, { made: number; rejected: number }>()
  for (const m of made) {
    const seat = draftSeat(m.source_key)
    const x = out.get(seat) ?? { made: 0, rejected: 0 }
    x.made++
    if (m.status === 'rejected') x.rejected++
    out.set(seat, x)
  }
  return [...out.entries()].map(([seat, x]) => ({ seat, ...x }))
}

/**
 * The days this week a product had a full night (5b review): nights whose log names it, counted
 * once per night's date (the 07:00 it belongs to, as the seat breaker counts), so several Run-now
 * nights on one day are one day, and Away, Paused and late nights count for none. Pure.
 */
export function productNightDays(nights: Array<{ started_at: string; log: LogEntry[] | null }>, name: string): number {
  const named = nights.filter(n => fullNight(n.log ?? []) && (n.log ?? []).some(l => typeof l.step === 'string' && l.step.endsWith(` · ${name}`)))
  return new Set(named.map(n => nightKey(n.started_at))).size
}

// ---- reading the week -----------------------------------------------------------------------

async function pages<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await q(from, from + PAGE - 1)
    if (error) throw new Error(`Could not read the week: ${error.message}`)
    out.push(...(data ?? []))
    if ((data ?? []).length < PAGE) break
  }
  return out
}

const taskOf = (sourceKey: string | null | undefined) => /^task:([0-9a-f-]{36}):/i.exec(sourceKey ?? '')?.[1] ?? null

/** The week, read from the database. 0 AI calls, no writes. */
/** A part of your ask that ended this week: done, or couldn't be done (a finished list, not an open one). */
const FINISHED_PARTS = ['done', 'cannot_do', 'failed']

/**
 * `from`: only nights started at or after it can be the first night (tests, which share their
 * database with other tests' nights; a test may not write `profiles` or remove other rows).
 */
export async function readWeek(now: number = nowMs(), opts: { from?: string } = {}): Promise<WeekView> {
  const supabase = db()
  const since = new Date(now - WEEK_DAYS * DAY).toISOString()
  const until = new Date(now).toISOString()
  const days = Array.from({ length: WEEK_DAYS }, (_, i) => dayBefore(now, WEEK_DAYS - 1 - i))
  const [first, roots, approved, rejected, calls, minutes, goals, nights, trips, couldnt, flagged, notes, gaps, health, routines, seats, products] = await Promise.all([
    firstNight(opts.from),
    pages(( a, b) => supabase.from('tasks').select('status, origin').is('parent_id', null).in('origin', ['founder', 'decision']).in('status', FINISHED_PARTS).gte('finished_at', since).lte('finished_at', until).order('id').range(a, b)),
    pages((a, b) => supabase.from('content_items').select('source_key, product_id').gte('approved_at', since).lte('approved_at', until).order('id').range(a, b)),
    // Rejected drafts carry no time of their own: the reject is their last change.
    pages((a, b) => supabase.from('content_items').select('source_key').eq('status', 'rejected').gte('updated_at', since).lte('updated_at', until).order('id').range(a, b)),
    pages((a, b) => supabase.from('llm_calls').select('agent, provider, model, cost_usd, status, created_at, agent_runs(seat, run_type)').gte('created_at', since).lte('created_at', until).order('id').range(a, b)),
    Promise.all(days.map(async day => {
      const { count } = await supabase.from('attention_minutes').select('minute', { count: 'exact', head: true }).eq('day', day)
      return { day, minutes: count ?? 0 }
    })),
    supabase.from('goals').select('title, owner, current, target, unit, due').eq('status', 'active').order('sort').order('created_at'),
    supabase.from('nights').select('id, started_at, log').gte('started_at', since).lte('started_at', until).order('started_at'),
    supabase.from('seats').select('key').gte('tripped_at', since).lte('tripped_at', until),
    pages((a, b) => supabase.from('tasks').select('exec').eq('status', 'cannot_do').gte('finished_at', since).lte('finished_at', until).order('id').range(a, b)),
    pages((a, b) => supabase.from('content_items').select('source_key').in('checked->>state', ['flagged', 'code_failed']).gte('checked->>at', since).order('id').range(a, b)),
    pages((a, b) => supabase.from('customer_notes').select('synthesis').gte('created_at', since).lte('created_at', until).order('id').range(a, b)),
    supabase.from('gaps').select('capability, created_at').eq('state', 'open').order('created_at').limit(TO_SOLVE_MAX),
    supabase.from('decisions').select('question, created_at').eq('kind', 'health').eq('state', 'open').order('created_at').limit(TO_SOLVE_MAX),
    // Repeats you could pause: not paused, held or deleted. Each run's ask (routine_runs) owns its tasks.
    supabase.from('routines').select('id, name').is('paused_at', null).is('deleted_at', null).is('held_reason', null),
    supabase.from('seats').select('key, status, tripped_at'),
    supabase.from('products').select('id, name, night_enabled'),
  ])
  for (const r of [first, goals, nights, trips, gaps, health, routines, seats, products]) if (r.error) throw new Error(`Could not read the week: ${r.error.message}`)
  // The oldest asks of yours that couldn't be done this week (their words only when they are yours alone).
  const { data: cannot } = await supabase.from('tasks').select('directive_id, task, tainted, finished_at').is('parent_id', null).in('origin', ['founder', 'decision'])
    .eq('status', 'cannot_do').gte('finished_at', since).lte('finished_at', until).order('finished_at').limit(TO_SOLVE_MAX)

  // Drafts each repeat's and each seat's tasks made this week, from the task ids in their source keys.
  const made = await pages<{ source_key: string | null; product_id: string | null; status: string | null }>((a, b) => supabase.from('content_items').select('source_key, product_id, status').gte('created_at', since).lte('created_at', until).order('id').range(a, b))
  const taskIds = [...new Set(made.map(m => taskOf(m.source_key)).filter((x): x is string => !!x))]
  const { data: runs } = await supabase.from('routine_runs').select('routine_id, directive_id').gte('at', since)
  const routineOf = new Map(((runs ?? []) as Array<{ routine_id: string; directive_id: string | null }>).filter(r => r.directive_id).map(r => [r.directive_id!, r.routine_id]))
  const taskDirective = new Map<string, string | null>()
  for (let i = 0; i < taskIds.length; i += 200) {
    const { data } = await supabase.from('tasks').select('id, directive_id, origin').in('id', taskIds.slice(i, i + 200))
    for (const r of data ?? []) if (r.origin === 'routine') taskDirective.set(r.id as string, r.directive_id as string | null)
  }
  const repeats = (routines.data ?? []).map(r => ({
    id: r.id as string, name: r.name as string,
    items: made.filter(m => { const id = taskOf(m.source_key); const d = id ? taskDirective.get(id) : null; return !!d && routineOf.get(d) === r.id }).length,
  }))
  const working = new Map((seats.data ?? []).map(s => [s.key as string, s.status === 'active' && !s.tripped_at]))
  const nightRows = (nights.data ?? []) as Array<{ id: string; started_at: string; log: LogEntry[] | null }>

  const count = (rows: Array<{ synthesis: unknown }>, key: 'pains' | 'feature_requests' | 'bugs') =>
    rows.reduce((n, r) => n + (Array.isArray((r.synthesis as Record<string, unknown> | null)?.[key]) ? ((r.synthesis as Record<string, unknown[]>)[key]).length : 0), 0)

  const toSolve = [
    ...(gaps.data ?? []).map(g => ({ text: unownedText(g.capability as string), href: hrefFor('today'), at: g.created_at as string })),
    ...(health.data ?? []).map(h => ({ text: h.question as string, href: hrefFor('today'), at: h.created_at as string })),
    ...(cannot ?? []).map(t => ({
      text: `Couldn’t be done: ${t.tainted ? MARKED_ASK : String(t.task).slice(0, 120)}`,
      href: t.directive_id ? askHref(t.directive_id as string) : hrefFor('asks'), at: t.finished_at as string,
    })),
  ]

  return weekView({
    now,
    firstNightAt: (first.data?.started_at as string | undefined) ?? null,
    asks: { done: roots.filter(r => r.status === 'done').length, couldnt: roots.filter(r => r.status !== 'done').length },
    drafts: { approved: approved.length, rejected: rejected.length },
    calls: tagCalls(calls as never).map((c, i) => ({ ...c, agent: (calls[i] as { agent: string }).agent, run_seat: runSeatOf(calls[i]) })),
    minutes,
    goals: (goals.data ?? []) as WeekInput['goals'],
    nights: nightRows.map(n => ({ ...n, log: n.log ?? [] })),
    trips: (trips.data ?? []).map(s => s.key as string),
    couldnt: couldnt.map(t => t.exec as string),
    flags: flagged.map(f => draftSeat(f.source_key as string | null)),
    customers: { notes: notes.length, pains: count(notes, 'pains'), requests: count(notes, 'feature_requests'), bugs: count(notes, 'bugs') },
    toSolve,
    repeats,
    seatDrafts: seatDraftsOf(made).map(x => ({ ...x, working: working.get(x.seat) ?? false })),
    products: (products.data ?? []).map(p => ({
      id: p.id as string, name: p.name as string, nightEnabled: !!p.night_enabled, nights: productNightDays(nightRows, p.name as string),
      approved: approved.filter(a => a.product_id === p.id).length,
    })),
    // Only numbers the night read this week (6a review), each with the day it was read.
    scorecard: await import('./scorecard').then(s => s.scorecardRows({ since, until })),
  })
}

/** The first finished night (one row), or the first started at or after `from` (tests: see readWeek). */
function firstNight(from?: string) {
  const q = db().from('nights').select('started_at').not('finished_at', 'is', null)
  return (from ? q.gte('started_at', from) : q).order('started_at').limit(1).maybeSingle()
}

/** Whether the week page is ready, from the first finished night only (cheap: one row). `from`: as readWeek's. */
export async function weekIsReady(now: number = nowMs(), opts: { from?: string } = {}): Promise<{ ready: boolean; today: boolean }> {
  const { data } = await firstNight(opts.from)
  const at = (data?.started_at as string | undefined) ?? null
  return { ready: weekReady(at, now), today: showsOnToday(at, now) }
}
