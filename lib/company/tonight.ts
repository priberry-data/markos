// What the planner (lib/company/planner.ts) reads to plan tonight. No AI call: queued work,
// repeats due, products, the top goal, which AI the team runs on, what last night held back and
// the night's caps.
import { db } from '@/lib/db'
import { AGENT_KEYS, modelFor, type AgentKey } from '@/lib/llm/models'
import type { ModelRef } from '@/lib/llm/types'
import { billsPerCall, billedCapFrom, modelPriceUnknown } from '@/lib/company/spend'
import { estimateUsd } from '@/lib/company/call'
import { whereItRuns } from '@/lib/company/local'
import { currentFallback, seatModel } from '@/lib/company/llm'
import { workingAgents } from '@/lib/company/privacy'
import { testOf } from '@/lib/company/ai-test'
import { planTonight, type NightPlan, type Payer, type PlanProduct, type StepCost } from '@/lib/company/planner'
import type { PortfolioProduct } from '@/lib/engine/execs/context'

const STOP_HOUR = 7
const LOCAL_MINUTES = 300
/** The seats that may report on each product (lib/engine/execs/night.ts). */
/** The night runs at most this many queued tasks (night.ts runQueuedTasks). */
const QUEUED_PER_NIGHT = 20

/** Minutes from `start` to the next 07:00, at most 300. */
export function minutesToStop(start: Date): number {
  const stop = new Date(start)
  stop.setHours(STOP_HOUR, 0, 0, 0)
  if (stop.getTime() <= start.getTime()) stop.setDate(stop.getDate() + 1)
  return Math.min(LOCAL_MINUTES, Math.floor((stop.getTime() - start.getTime()) / 60_000))
}

/** Who pays for one model's calls. */
function payerOf(ref: ModelRef): Payer {
  const where = whereItRuns(ref)
  if (where === 'here') return 'local'
  if (where === 'network') return 'network'
  if (ref.provider === 'claude-code') return 'plan'
  return billsPerCall(ref) ? 'billed' : 'other'
}

/**
 * Who pays for a group of seats (a step that uses several, or the whole team): a billed key on any
 * of them makes it billed (priced at its dearest seat), then one MarkOS can't see the cost of, then
 * the plan, then a computer on your network, then this computer. billedOff ($0 billed a night):
 * paid keys are left out, since their calls are refused, not spent (round 2 of review 4a); when
 * every seat is on a paid key the group stays billed, and the planner marks its steps refused.
 */
export function teamPayer(refs: ModelRef[], billedOff = false): { payer: Payer; ref: ModelRef; priceUnknown: boolean } {
  const rank: Payer[] = ['billed', 'other', 'plan', 'network', 'local']
  const all = refs.length ? refs : [modelFor('cmo')]
  const every = all.map(r => ({ ref: r, payer: payerOf(r) }))
  const unbilled = every.filter(x => x.payer !== 'billed')
  const payers = billedOff && unbilled.length ? unbilled : every
  const payer = rank.find(p => payers.some(x => x.payer === p)) ?? 'other'
  const mine = payers.filter(x => x.payer === payer).map(x => x.ref)
  const ref = payer === 'billed' ? mine.reduce((a, b) => (estimateUsd(b) > estimateUsd(a) ? b : a)) : mine[0]
  return { payer, ref, priceUnknown: payer === 'billed' && mine.some(r => modelPriceUnknown(r)) }
}

/** The seats each kind of step uses (lib/engine/execs/night.ts). */
/** A marketing pass: the five marketing seats, and Sales' prospecting after it (round 3). */
const MARKETING_SEATS: AgentKey[] = ['research', 'strategy', 'content', 'search', 'distribution', 'sales']
/** Each product's reports, in the night's order, and the portfolio's (night.ts PORTFOLIO_REPORTS). */
// 7a-1: Quality checks and Platform retired, so neither reports (night.ts PRODUCT_REPORTS).
const PRODUCT_REPORTS: AgentKey[] = ['data', 'cpo', 'cto', 'cmo', 'sales', 'cx']
const PORTFOLIO_REPORT_SEATS: AgentKey[] = ['cfo']

/**
 * Tonight's plan, from what's in the database now. `start`: when the night starts (now for a
 * running night; the next scheduled hour for Today). `nightDate`: the night's date (routines.ts
 * nightDateOf), worked out once by the night. `products`: the night's products.
 */
export async function tonightPlan(products: PortfolioProduct[], opts: {
  start: Date; nightDate?: Date; attemptCap: number; billedCapUsd?: number; portfolioReports: number; scoped?: boolean; repeats?: boolean
}): Promise<NightPlan> {
  // The founder's models, in a fresh server too (D6): never the built-in defaults.
  const { applyModelSettings } = await import('@/lib/engine/execs/context')
  await applyModelSettings()
  const { nightDateOf, dueTonight, keepsPeriod, queuedForNight } = await import('@/lib/company/routines')
  const nightDate = opts.nightDate ?? nightDateOf(opts.start)
  const ids = products.map(p => p.id)
  const supabase = db()
  const [{ data: goal }, { data: profile }, { data: recent }, seatLimits] = await Promise.all([
    supabase.from('goals').select('product_id').eq('status', 'active').not('product_id', 'is', null).order('created_at').limit(1).maybeSingle(),
    supabase.from('profiles').select('night_billed_usd').eq('id', 1).maybeSingle(),
    // What the last planned night held back goes first tonight (D4).
    // From the last full night's plan: a Run now for some products holds back nothing for the rest.
    supabase.from('nights').select('plan').not('plan', 'is', null).order('started_at', { ascending: false }).limit(10),
    readSeatLimits(),
  ])
  // One count per product, never a row per customer (D8: the 1,000-row cap).
  const withCustomers = new Set<string>()
  await Promise.all(products.map(async p => {
    const { count } = await supabase.from('customers').select('id', { count: 'exact', head: true }).eq('product_id', p.id)
    if (count) withCustomers.add(p.id)
  }))
  const { dataConnections } = await import('@/lib/engine/execs/data-team')
  const connected = new Set((await dataConnections().catch(() => [])).filter(c => c.connected).map(c => c.id))
  const repeats = opts.repeats === false ? [] : (await dueTonight(nightDate).catch(() => [])).map(r => ({ id: r.id, name: r.name, keeps: keepsPeriod(r, nightDate), seat: r.seat }))
  const fallback = currentFallback()
  const billedCapUsd = billedCapFrom(opts.billedCapUsd ?? profile?.night_billed_usd)
  const billedOff = !(billedCapUsd > 0)
  const refOf = (k: AgentKey) => fallback ?? seatModel(k)
  const { payer, ref, priceUnknown } = teamPayer(fallback ? [fallback] : workingAgents().map(k => seatModel(k)), billedOff)
  // Each step priced by its own seats (round 2 of review 4a), so one seat on a paid key prices
  // that seat's steps, not the whole night.
  const costOf = (seats: AgentKey[]): StepCost => {
    const t = teamPayer(seats.map(refOf), billedOff)
    // A seat here or on your network: that model's own full-size Test sets its minutes (round 3).
    const tested = t.payer === 'local' || t.payer === 'network' ? testOf(t.ref) : null
    return {
      payer: t.payer, usdPerCall: t.payer === 'billed' ? estimateUsd(t.ref) : 0, priceUnknown: t.priceUnknown,
      ...(tested?.ok && tested.seconds ? { minutesPerCall: tested.seconds / 60 } : {}),
    }
  }
  const seatCost = (seat: string | null | undefined): StepCost => costOf([(seat && (AGENT_SET.has(seat)) ? seat : 'chief_of_staff') as AgentKey])
  // What runQueuedTasks will run (D7): the same list (queuedForNight), so the plan counts what runs;
  // work for a seat on a paid key at $0 waits and takes no place (round 3).
  const queued = await queuedForNight(opts.scoped ? ids : undefined, QUEUED_PER_NIGHT, t => AGENT_SET.has(t.exec) && billedOff && !fallback && seatCost(t.exec).payer === 'billed')
  const plan: PlanProduct[] = products.map(p => {
    const data = connected.has(p.id)
    // The seats that report on it tonight, as night.ts picks them; each report priced by its own seat.
    const seats = PRODUCT_REPORTS.filter(k => !(k === 'cto' && !p.repo_paths.length) && !(k === 'cx' && !withCustomers.has(p.id)) && !(k === 'data' && !data))
    return { id: p.id, name: p.name, intake: p.intake_status === 'none', lastDeepNight: p.last_deep_night, lastSkipped: p.last_marketing_skip ?? null, reports: seats.length, reportCosts: seats.map(k => costOf([k])), reportSeats: seats, customers: withCustomers.has(p.id), data }
  })
  const test = payer === 'local' || payer === 'network' ? testOf(ref) : null
  const planned = planTonight({
    asks: queued.length,
    askCosts: queued.map(t => seatCost(t.exec)),
    // Your own work (an ask, a decision's work, and what was handed on from them) is never limited (5b-4).
    askSeats: queued.map(t => ({ seat: t.exec, mine: yoursQueued(t) })),
    seatLimits,
    costs: {
      data: costOf(['data']), intake: costOf(['intake']), marketing: costOf(MARKETING_SEATS),
      outreach: costOf(['cx']), brief: costOf(['chief_of_staff']),
    },
    repeats: repeats.map(r => ({ ...r, cost: seatCost(r.seat) })),
    promoted: heldLastNight((recent ?? []).map(n => n.plan)),
    products: plan,
    portfolioReports: opts.portfolioReports,
    portfolioReportCosts: PORTFOLIO_REPORT_SEATS.slice(0, opts.portfolioReports).map(k => costOf([k])),
    portfolioReportSeats: PORTFOLIO_REPORT_SEATS.slice(0, opts.portfolioReports),
    topProductId: (goal?.product_id as string | null) ?? null,
    payer,
    attemptCap: opts.attemptCap,
    minutesLeft: minutesToStop(opts.start),
    testMinutesPerCall: test?.ok && test.seconds ? test.seconds / 60 : null,
    usdPerCall: payer === 'billed' ? estimateUsd(ref) : 0,
    priceUnknown,
    billedCapUsd,
    stopsBy: `${String(STOP_HOUR).padStart(2, '0')}:00`,
    now: opts.start.getTime(),
  })
  return opts.scoped ? { ...planned, scoped: true } : planned
}

const AGENT_SET: ReadonlySet<string> = new Set(AGENT_KEYS)

/**
 * Queued work that is yours (5b-4): its root began with your ask or your answer to a decision, or
 * its root couldn't be read. Never limited by a seat's night limit, and it uses none of its room.
 */
export function yoursQueued(t: { origin: string | null; root_origin: string | null; root_unread?: boolean }): boolean {
  if (t.root_unread) return true
  const o = t.root_origin ?? t.origin
  return o === 'founder' || o === 'decision'
}

/** The seats with a night limit, read now (5b-4). A read that fails plans with no limits; the night still enforces them. */
export async function readSeatLimits(): Promise<Record<string, { calls: number; name: string }>> {
  const [{ limitable }, { seatName }] = await Promise.all([import('@/lib/company/seats'), import('@/lib/ui/seats')])
  const { data, error } = await db().from('seats').select('key, night_calls').not('night_calls', 'is', null)
  if (error) return {}
  const out: Record<string, { calls: number; name: string }> = {}
  for (const r of (data ?? []) as Array<{ key: string; night_calls: number | null }>) {
    if (r.night_calls && limitable(r.key)) out[r.key] = { calls: r.night_calls, name: seatName(r.key) ?? r.key }
  }
  return out
}

/**
 * The keys last night held back, from the newest saved plan of a full night (newest first): a Run
 * now for some products is skipped, so it can't drop what the last full night held back (round 2).
 */
export function heldLastNight(plans: unknown[]): string[] {
  const full = plans.find(p => p && typeof p === 'object' && !Array.isArray(p) && !(p as { scoped?: unknown }).scoped) as { overflow?: Array<{ key?: unknown }> } | undefined
  const overflow = full?.overflow
  return Array.isArray(overflow) ? overflow.map(s => s?.key).filter((k): k is string => typeof k === 'string') : []
}
