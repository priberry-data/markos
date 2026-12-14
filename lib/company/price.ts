// What an ask takes, shown in the Ask bar before you send (Slice 3a-5, gap B). Server only, no
// AI call: the call count is a bound from code until 5 asks have finished, then the middle half
// of what finished asks really took. The label says who pays, from every active seat's model
// and the AI that would do its web searches. From Slice 3b-3, once 5 finished asks have call
// events, the calls, the dollars and the minutes of AI time come from those events (one per
// guarded call, tries included; AI time leaves out the wait for a turn). The words: ./price-text.ts.
import { db } from '@/lib/db'
import { modelFor } from '@/lib/llm/models'
import type { ModelRef } from '@/lib/llm/types'
import { seatRuns } from '@/lib/engine/runs'
import { nowMs } from '@/lib/utils/clock'
import { activeSeats } from './seats'
import { onThisComputer } from './local'
// Keep everything on this computer turns searches off, so its label never counts a search AI.
import { searchModelFor } from './llm'
import { priceUnknown } from './spend'
import { MEASURE_AFTER, TYPICAL, middleHalf, type AskPrice } from './price-text'

export { priceText, type AskPrice } from './price-text'

/** The latest finished asks it reads, from the last 30 days. */
const SAMPLE = 50
const WINDOW_DAYS = 30

/** Who pays, from the models every active seat runs on and searches with. */
export function labelFor(refs: ModelRef[]): 'plan' | 'local' | null {
  if (!refs.length) return null
  if (refs.every(r => r.provider === 'claude-code')) return 'plan'
  if (refs.every(onThisComputer)) return 'local'
  return null
}

interface CallRow { run_id: string | null; provider: string; model: string; cost_usd: number | string | null; status: string }

interface Took { calls: number; usd: number; priced: boolean; ms: number }

/**
 * What each finished ask took. `events`: from its call events (stamped with the ask, or one of
 * its tasks and hand-offs), for asks that have them. `calls`: from successful llm_calls rows in
 * its seat runs (the 3a method), for the rest.
 */
async function finishedAsks(): Promise<{ events: Took[]; calls: Took[] }> {
  const supabase = db()
  const now = nowMs()
  const { data: asks } = await supabase.from('directives').select('id')
    .or('status.eq.answered,outcome.not.is.null')
    .gte('created_at', new Date(now - WINDOW_DAYS * 86400_000).toISOString()).lte('created_at', new Date(now).toISOString())
    .order('created_at', { ascending: false }).limit(SAMPLE)
  const ids = (asks ?? []).map(a => a.id as string)
  if (ids.length < MEASURE_AFTER) return { events: [], calls: [] }
  const { data: roots } = await supabase.from('tasks').select('id, directive_id').in('directive_id', ids)
  const rootIds = (roots ?? []).map(t => t.id as string)
  const { data: kids } = rootIds.length ? await supabase.from('tasks').select('id, root_id').in('root_id', rootIds) : { data: [] }
  const askOfTask = new Map<string, string>()
  for (const t of roots ?? []) askOfTask.set(t.id as string, t.directive_id as string)
  for (const t of kids ?? []) { const a = askOfTask.get(t.root_id as string); if (a) askOfTask.set(t.id as string, a) }
  const taskIds = [...askOfTask.keys()]
  const events = await eventTook(ids, askOfTask)
  const [{ data: byAsk }, { data: byTask }] = await Promise.all([
    seatRuns(supabase.from('agent_runs').select('id, directive_id').in('directive_id', ids)),
    taskIds.length ? seatRuns(supabase.from('agent_runs').select('id, task_id').in('task_id', taskIds)) : Promise.resolve({ data: [] as Array<{ id: string; task_id: string }> }),
  ])
  const askOfRun = new Map<string, string>()
  for (const r of byAsk ?? []) askOfRun.set(r.id as string, r.directive_id as string)
  for (const r of byTask ?? []) { const a = askOfTask.get(r.task_id as string); if (a) askOfRun.set(r.id as string, a) }
  const runIds = [...askOfRun.keys()]
  const { data: calls } = runIds.length
    ? await supabase.from('llm_calls').select('run_id, provider, model, cost_usd, status').in('run_id', runIds).eq('status', 'ok')
    : { data: [] as CallRow[] }
  const per = new Map<string, Took>()
  for (const c of (calls ?? []) as CallRow[]) {
    const a = c.run_id ? askOfRun.get(c.run_id) : undefined
    if (!a || events.has(a)) continue
    const p = per.get(a) ?? { calls: 0, usd: 0, priced: true, ms: 0 }
    p.calls++
    p.usd += Number(c.cost_usd ?? 0)
    if (priceUnknown(c)) p.priced = false
    per.set(a, p)
  }
  // An ask with no successful call (say, routing failed) took nothing to count.
  return { events: [...events.values()].filter(p => p.calls > 0), calls: [...per.values()].filter(p => p.calls > 0) }
}

/** Per ask, from its call events: calls that reached the AI, their cost, and AI time without queue wait. */
async function eventTook(ids: string[], askOfTask: Map<string, string>): Promise<Map<string, Took>> {
  const taskIds = [...askOfTask.keys()]
  const ors = [`directive_id.in.(${ids.join(',')})`, ...(taskIds.length ? [`task_id.in.(${taskIds.join(',')})`] : [])]
  const { data, error } = await db().from('run_events').select('directive_id, task_id, data').eq('kind', 'call').or(ors.join(',')).limit(5000)
  const per = new Map<string, Took>()
  if (error) return per
  for (const e of data ?? []) {
    const d = (e.data ?? {}) as { tries?: number; cost_usd?: number; priced?: boolean; run_ms?: number }
    if (!(Number(d.tries ?? 0) > 0)) continue
    const a = e.directive_id && ids.includes(e.directive_id as string) ? e.directive_id as string : e.task_id ? askOfTask.get(e.task_id as string) : undefined
    if (!a) continue
    const p = per.get(a) ?? { calls: 0, usd: 0, priced: true, ms: 0 }
    p.calls++
    p.usd += Number(d.cost_usd ?? 0)
    if (d.priced === false) p.priced = false
    p.ms += Math.max(0, Number(d.run_ms ?? 0))
    per.set(a, p)
  }
  return per
}

/** Server only; no AI call. Call applyModelSettings() first so seat models are current. */
export async function askPrice(): Promise<AskPrice> {
  const seats = await activeSeats()
  const refs = seats.flatMap(s => [modelFor(s.runs_as), searchModelFor(s.runs_as)].filter((r): r is ModelRef => !!r))
  const took = await finishedAsks().catch(() => ({ events: [] as Took[], calls: [] as Took[] }))
  // Call events once 5 finished asks have them (calls, dollars and minutes); else llm_calls rows.
  const fromEvents = took.events.length >= MEASURE_AFTER
  const asks = fromEvents ? took.events : [...took.events, ...took.calls]
  const measured = asks.length >= MEASURE_AFTER
  const calls = measured ? middleHalf(asks.map(a => a.calls)) : TYPICAL
  const minutes = fromEvents ? middleHalf(took.events.map(a => a.ms / 60_000)) : null
  const who = labelFor(refs)
  if (who) return { calls, minutes, label: who, measured }
  const priced = asks.filter(a => a.priced)
  if (priced.length >= MEASURE_AFTER) return { calls, minutes, label: 'priced', usd: middleHalf(priced.map(a => a.usd)), measured }
  return { calls, minutes, label: 'unknown', measured }
}

// ---- the price on a hire proposal (Slice 6a-3, D68) -------------------------------------------

/** A trial's nightly limit (D65): the cap the price line names. */
export const TRIAL_CALLS = 6

export interface TemplatePrice {
  /** Who pays, and what is known: "Free on your computer · unknown until the trial; capped at 6 AI calls a night". */
  line: string
  /** "≈ n AI calls · n min of computer time a night", from its own calls of the last 7 days; null with none. */
  measured: string | null
  /** What its work needs that this computer's settings don't give it, or null. */
  runtime: string | null
}

const capital = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`

/**
 * The price on a proposal, by code with no AI call: who pays, from the model of the AI key the
 * role runs as; its measured calls and computer time over 7 days (a role you add again has
 * some; a new one has none, so the line says the trial's cap); and what it would miss here.
 */
export async function priceForTemplate(key: string): Promise<TemplatePrice> {
  const [{ templateFor }, { keepEverythingLocal }, { estimateUsd, billedRef }] = await Promise.all([import('./templates'), import('./privacy'), import('./call')])
  const t = templateFor(key)
  if (!t || t.planned) return { line: 'Planned · in a later release', measured: null, runtime: null }
  const ref = modelFor(t.runsAs)
  const dollars = Math.max(0.01, TRIAL_CALLS * estimateUsd(ref)).toFixed(2)
  const who = ref.provider === 'claude-code' ? 'uses your Claude plan'
    : onThisComputer(ref) ? 'free on your computer'
    : billedRef(ref) ? `at most about $${dollars} a night`
    : 'on your AI key'
  const since = new Date(nowMs() - 7 * 86400_000).toISOString()
  const { data } = await db().from('run_events').select('data').eq('kind', 'call').eq('seat', key).gte('at', since).limit(1000)
  const calls = (data ?? []).map(r => r.data as { tries?: number; run_ms?: number } | null)
  const tries = Math.max(1, Math.round(calls.reduce((n, c) => n + Number(c?.tries ?? 1), 0) / 7))
  const minutes = Math.round(calls.reduce((n, c) => n + Number(c?.run_ms ?? 0), 0) / 7 / 60_000)
  const measured = calls.length ? `≈ ${tries} AI calls · ${minutes} min of computer time a night` : null
  const line = measured ? capital(who) : `${capital(who)} · unknown until the trial; capped at ${TRIAL_CALLS} AI calls a night`
  const runtime = key === 'designer' && ref.provider !== 'claude-code' ? 'Works better on Claude Code'
    : key === 'community' && keepEverythingLocal() ? 'Needs the web, which Keep everything on this computer blocks'
    : null
  return { line, measured, runtime }
}

/**
 * What one full-size Test costs, said before it runs (D65 "priced first", Slice 7c-2): one job, so
 * one AI call, and another if the answer needs a second try (fix round 1, review F8: "one or two").
 * The billed estimate is per call. Code only, no AI call.
 */
export async function testPriceWords(ref: ModelRef): Promise<string> {
  const { estimateUsd, billedRef } = await import('./call')
  if (ref.provider === 'claude-code') return 'one or two AI calls on your Claude plan'
  if (onThisComputer(ref)) return 'one or two AI calls, free on your computer'
  if (billedRef(ref)) return `one or two AI calls, about $${Math.max(0.01, estimateUsd(ref)).toFixed(2)} each`
  return 'one or two AI calls on your AI key'
}
