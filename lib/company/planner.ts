// The night planner (Slice 4a-7). planTonight is pure: no AI call, no database. It lists what
// tonight will try, in order, with about how many AI calls each step takes, and moves what
// doesn't fit to the next night. lib/company/tonight.ts reads its input; the night shift and the
// Today status line both use it.
//
// Order (review 4a, D4): the order the night runs, so what the plan says fits is what runs first
// if the estimates are off. Data and intake, then your queued asks (never held back), then
// whatever was held back last night (so nothing waits night after night), then your repeats, the
// marketing passes (the top goal's product and any product with no pass in 3 nights first),
// customer drafts and reports. The morning brief always has room.
//
// The cost of each kind is a fixed estimate (the code bound): the calls a standard step makes.
// Medians measured from 7 nights of call events are not used yet; on a model on this computer the
// minutes per call come from its full-size Test when there is one, else a fixed 5 minutes.
//
// Each step is priced by who pays for its own seat (round 2 of review 4a): a step on a paid key
// counts against the billed cap, one on this computer or your network against the minutes, and
// every step against the night's AI calls. At $0 billed a step on a paid key makes no call: it is
// refused before it starts and logged as skipped, so it takes no room. Your own asks then wait in
// the queue; other work is skipped (planned again the next night) or, if already queued, cancelled
// (rounds 3 and 4 of review 4a). A marketing pass skipped at $0 moves back in the order.
//
// A seat's night limit (Slice 5b-4, D54): each step of a seat with a limit is counted against it,
// in the night's order. A step that would start with the seat already at its limit is moved to
// tomorrow night with why; a step that starts with room left is planned at the calls left (the
// night stops it there). Your own asks are never limited and use none of a seat's room.

export type Payer = 'local' | 'network' | 'plan' | 'billed' | 'other'
export type StepKind = 'ask' | 'repeat' | 'marketing' | 'data' | 'intake' | 'report' | 'outreach' | 'brief'

/** About how many AI calls one step of each kind makes. */
export const CALLS: Record<StepKind, number> = { ask: 3, repeat: 3, marketing: 9, data: 3, intake: 4, report: 1, outreach: 2, brief: 1 }
/** The code bound for a model on this computer with no Test yet. */
export const LOCAL_MINUTES_PER_CALL = 5
/** At most this many marketing passes a night, however much room is left. */
export const MARKETING_MAX = 2
/** A product with no marketing pass in this many nights moves up. */
export const STALE_NIGHTS = 3
export const MOVED = 'Moved to tomorrow night'
/** A held-back repeat whose next night is a new period (a daily one, a weekly one on its week's last night): this run is skipped (D5). */
export const REPEAT_SKIPPED = 'No room tonight, so this run is skipped; it repeats as usual'
/** Moved because its seat is at its night limit (5b-4). */
export function atLimitText(name: string, calls: number): string {
  return `${MOVED}: ${name} is at its limit of ${calls} AI call${calls === 1 ? '' : 's'} a night`
}
/** A step stopped in the middle by its seat's night limit (5b-4). The night and the task say this. */
export function limitCutText(name: string, calls: number): string {
  return `${name} reached its limit of ${calls} AI call${calls === 1 ? '' : 's'} tonight, so this stopped before it finished. It runs again tomorrow night.`
}
/**
 * V1 (6a-1): a call refused because the limit's last place is held by another call still
 * finishing, with fewer calls counted than the limit. It never says "reached".
 */
export function limitHeldText(name: string, calls: number): string {
  return `${name} stopped at its limit of ${calls} AI call${calls === 1 ? '' : 's'} tonight. A call that was still finishing counts toward it.`
}
/** True for any line above's message, as a marketing run's error carries it back. */
export function isLimitText(message: string | null | undefined): boolean {
  return !!message && / (?:is at|reached|stopped at) its limit of \d+ AI calls? (?:a night|tonight)/.test(message)
}

/** The kinds the night can hold back by name (lib/engine/execs/night.ts). */
export const HELD: readonly StepKind[] = ['repeat', 'marketing', 'data', 'intake', 'outreach']

export interface PlanProduct {
  id: string; name: string
  /** The team hasn't read it yet. */
  intake: boolean
  lastDeepNight: string | null
  /**
   * When its marketing pass was last skipped at $0 billed (round 4 of review 4a). It counts for the
   * order only: a product whose pass keeps being refused doesn't stay first forever, and it is
   * never taken as a real run.
   */
  lastSkipped?: string | null
  /** Its reports tonight (each 1 call at most; 0 when nothing is new). */
  reports: number
  /** Each report's seat, in order (5b-4: a seat's limit counts its reports). */
  reportSeats?: string[]
  /** Each report's seat's cost, in order (round 3); missing ones use `costs.report`. */
  reportCosts?: StepCost[]
  customers: boolean
  data: boolean
}

/** Who pays for one step's calls, and about how much each costs on a paid key. */
export interface StepCost { payer: Payer; usdPerCall: number; priceUnknown?: boolean; minutesPerCall?: number }

/** A repeat due tonight. keeps: if held back, tomorrow night is still in its period (D5). cost: its seat's. */
export interface PlanRepeat { id: string; name: string; keeps: boolean; cost?: StepCost; seat?: string | null }

export interface PlanInput {
  /** Queued work tonight will run (at most 20, as the night runs it). */
  asks: number
  /** Each queued ask's seat's cost, in order; missing ones use `costs.ask`, then the team's. */
  askCosts?: StepCost[]
  /** Each queued task's seat, in order, and whether it is your own work (never limited, 5b-4). */
  askSeats?: Array<{ seat: string | null; mine: boolean }>
  /** The seats with a night limit (5b-4): at most `calls` AI calls a night; `name` for the line. */
  seatLimits?: Record<string, { calls: number; name: string }>
  /** Each kind's seat's cost; a kind not listed uses the team's (payer, usdPerCall, priceUnknown). */
  costs?: Partial<Record<StepKind, StepCost>>
  repeats: PlanRepeat[]
  /** Keys of the steps last night held back: they go ahead of tonight's others (D4). */
  promoted?: string[]
  products: PlanProduct[]
  /** Portfolio-wide reports (finance, MarkOS itself). */
  portfolioReports: number
  /** Each portfolio report's seat's cost, in order. */
  portfolioReportCosts?: StepCost[]
  /** Each portfolio report's seat, in order (5b-4). */
  portfolioReportSeats?: string[]
  topProductId: string | null
  payer: Payer
  /** The night's AI calls (NIGHT_ATTEMPTS); one is kept for the brief. */
  attemptCap: number
  /** Minutes from the start to the stop hour, at most 300. */
  minutesLeft: number
  /** From the model's full-size Test; null: none yet. */
  testMinutesPerCall?: number | null
  usdPerCall?: number
  /** A billed key MarkOS has no price for: the label says so, never "$0.00". */
  priceUnknown?: boolean
  billedCapUsd?: number
  stopsBy: string
  now: number
}

/**
 * key: what the night holds a step back by (D5 nit), never its name: `data:<product>`,
 * `repeat:<repeat id>` and so on. keeps: a repeat that keeps its period if held back.
 */
export interface PlanStep {
  name: string; kind: StepKind; key: string; productId?: string; keeps?: boolean
  /** Who pays for it; refused: on a paid key at $0 billed, so it makes no call tonight. */
  payer?: Payer; priceUnknown?: boolean; refused?: boolean
  /** Whose step it is (5b-4); mine: your own queued work, never limited. */
  seat?: string; mine?: boolean
  /** Why it was moved, when it wasn't for room (5b-4: its seat's limit). */
  why?: string
  est: { calls: number; minutes: number; usd: number }
}

export interface NightPlan {
  steps: PlanStep[]
  /** Held back tonight and logged "Moved to tomorrow night" (repeats, Data, intake, outreach, marketing). */
  overflow: PlanStep[]
  /** Your asks and reports past the room: they aren't held back, the night's caps stop them (queued work waits). */
  pastRoom: PlanStep[]
  totals: { calls: number; minutes: number; usd: number }
  /** How many calls tonight has room for, and where that number came from. */
  room: number
  basis: 'test' | 'code' | 'calls'
  stopsBy: string
  label: string
  /** The old shape (a list of step names), kept for nights saved before 4a. */
  summary: string[]
  /** A Run now for some products: the next night doesn't take its held-back list from it. */
  scoped?: boolean
}

const DAY = 86400_000
const cents = (n: number) => `$${n.toFixed(2)}`

export function payerLabel(payer: Payer, usd: number, priceUnknown = false): string {
  if (payer === 'local') return 'free on your computer'
  if (payer === 'network') return 'free on a computer on your network'
  if (payer === 'plan') return 'uses your Claude plan'
  if (payer === 'billed') return priceUnknown ? 'billed · price unknown' : `about ${cents(usd)} billed`
  return 'cost unknown'
}

/** Said when billed AI is at $0 and some of tonight's work is on a paid key. */
export const PAID_KEYS_OFF = 'no paid key tonight'
const RANK: Payer[] = ['billed', 'other', 'plan', 'network', 'local']

/** Where each kind runs in the night (lib/engine/execs/night.ts), first to last. */
const NIGHT_ORDER: Record<StepKind, number> = { data: 0, intake: 1, ask: 2, repeat: 3, marketing: 4, outreach: 5, report: 6, brief: 7 }

export function planTonight(input: PlanInput): NightPlan {
  const timedPayer = (p: Payer) => p === 'local' || p === 'network'
  const minutesPerCall = input.testMinutesPerCall && input.testMinutesPerCall > 0 ? input.testMinutesPerCall : LOCAL_MINUTES_PER_CALL
  const team: StepCost = { payer: input.payer, usdPerCall: input.payer === 'billed' ? input.usdPerCall ?? 0 : 0, priceUnknown: input.priceUnknown }
  const billedOff = input.billedCapUsd !== undefined && !(input.billedCapUsd > 0)
  const minuteBudget = Math.min(300, Math.max(0, input.minutesLeft))

  // How many calls tonight has room for on the team's own AI (shown on Today; the steps are
  // fitted by each one's own cost below): the night's call cap, the minutes on a model here, the
  // billed cap on a paid key.
  const teamTimed = timedPayer(team.payer)
  let room = Math.max(1, input.attemptCap)
  let basis: NightPlan['basis'] = 'calls'
  if (teamTimed) {
    room = Math.min(room, Math.floor(minuteBudget / minutesPerCall))
    basis = input.testMinutesPerCall ? 'test' : 'code'
  }
  if (team.payer === 'billed' && team.usdPerCall > 0 && input.billedCapUsd !== undefined && !billedOff) room = Math.min(room, Math.floor(input.billedCapUsd / team.usdPerCall))
  room = Math.max(1, room)

  const raw = new Map<PlanStep, number>()
  const step = (kind: StepKind, name: string, key: string, productId?: string, keeps?: boolean, cost?: StepCost, seat?: string | null, mine?: boolean): PlanStep => {
    const c = cost ?? input.costs?.[kind] ?? team
    const refused = c.payer === 'billed' && billedOff
    const calls = refused ? 0 : CALLS[kind]
    const usdRaw = c.payer === 'billed' ? calls * c.usdPerCall : 0
    const s: PlanStep = {
      name, kind, key, ...(productId ? { productId } : {}), ...(keeps !== undefined ? { keeps } : {}),
      payer: c.payer, ...(c.payer === 'billed' && c.priceUnknown ? { priceUnknown: true } : {}), ...(refused ? { refused: true } : {}),
      ...(seat ? { seat } : {}), ...(mine ? { mine: true } : {}),
      est: { calls, minutes: timedPayer(c.payer) ? calls * (c.minutesPerCall && c.minutesPerCall > 0 ? c.minutesPerCall : minutesPerCall) : 0, usd: Math.round(usdRaw * 100) / 100 },
    }
    raw.set(s, usdRaw)
    return s
  }
  // For the order, the later of its last pass and its last pass skipped at $0 (round 4).
  const tried = (p: PlanProduct) => Math.max(p.lastDeepNight ? Date.parse(p.lastDeepNight) : 0, p.lastSkipped ? Date.parse(p.lastSkipped) : 0)
  const stale = (p: PlanProduct) => !tried(p) || input.now - tried(p) >= STALE_NIGHTS * DAY
  const marketable = input.products.filter(p => !p.intake)
  const byWait = (a: PlanProduct, b: PlanProduct) => tried(a) - tried(b)
  const first = marketable.filter(p => p.id === input.topProductId || stale(p)).sort((a, b) => Number(b.id === input.topProductId) - Number(a.id === input.topProductId) || byWait(a, b))
  const later = marketable.filter(p => !first.includes(p)).sort(byWait)

  // Everything tonight could do, in the order the night runs it.
  const inOrder: PlanStep[] = [
    ...input.products.filter(p => p.data).map(p => step('data', `Data · ${p.name}`, `data:${p.id}`, p.id, undefined, undefined, 'data')),
    // Intake has no seat here (5b review): its agent is no seat's, so no seat's limit moves it.
    ...input.products.filter(p => p.intake).map(p => step('intake', `Intake · ${p.name}`, `intake:${p.id}`, p.id)),
    // A queued task whose seat isn't known counts as yours: it is never moved for a limit.
    ...Array.from({ length: input.asks }, (_, i) => step('ask', `Queued ask ${i + 1}`, `ask:${i + 1}`, undefined, undefined, input.askCosts?.[i], input.askSeats?.[i]?.seat, input.askSeats?.[i]?.mine ?? true)),
    ...input.repeats.map(r => step('repeat', `Repeat · ${r.name}`, `repeat:${r.id}`, undefined, r.keeps, r.cost, r.seat)),
    ...[...first, ...later].map(p => step('marketing', `Marketing · ${p.name}`, `marketing:${p.id}`, p.id, undefined, undefined, 'cmo')),
    ...input.products.filter(p => p.customers).map(p => step('outreach', `Customer outreach · ${p.name}`, `outreach:${p.id}`, p.id, undefined, undefined, 'cx')),
    ...input.products.flatMap(p => Array.from({ length: p.reports }, (_, i) => step('report', `Report ${i + 1} · ${p.name}`, `report:${p.id}:${i + 1}`, p.id, undefined, p.reportCosts?.[i], p.reportSeats?.[i]))),
    ...Array.from({ length: input.portfolioReports }, (_, i) => step('report', `Report ${i + 1} · portfolio`, `report:portfolio:${i + 1}`, undefined, undefined, input.portfolioReportCosts?.[i], input.portfolioReportSeats?.[i])),
  ]
  const brief = step('brief', 'Morning brief', 'brief')
  // Room is given in that order, except that what last night held back goes right after your asks.
  const promoted = new Set(input.promoted ?? [])
  const isPromoted = (s: PlanStep) => HELD.includes(s.kind) && promoted.has(s.key)
  const upToAsks = (s: PlanStep) => NIGHT_ORDER[s.kind] <= NIGHT_ORDER.ask
  const wanted: PlanStep[] = [
    ...inOrder.filter(upToAsks),
    ...inOrder.filter(s => !upToAsks(s) && isPromoted(s)),
    ...inOrder.filter(s => !upToAsks(s) && !isPromoted(s)),
  ]
  // What the steps may use: the brief's share is kept for it (it always runs).
  // One call is kept for the brief even when it is refused, as the night keeps it (night.ts maxAttempts).
  const callBudget = Math.max(1, input.attemptCap) - 1
  const minuteRoom = minuteBudget - brief.est.minutes
  const billedRoom = input.billedCapUsd !== undefined && !billedOff ? input.billedCapUsd - (raw.get(brief) ?? 0) : Infinity
  const steps: PlanStep[] = []
  const overflow: PlanStep[] = []
  const pastRoom: PlanStep[] = []
  let calls = 0
  let minutes = 0
  let usd = 0
  let marketing = 0
  /** Each limited seat's planned calls so far (5b-4). */
  const seatUsed = new Map<string, number>()
  for (const s of wanted) {
    const limit = s.seat && !s.mine ? input.seatLimits?.[s.seat] : undefined
    if (limit) {
      const left = limit.calls - (seatUsed.get(s.seat!) ?? 0)
      // At its limit before this step starts: moved, with why. Never your own work.
      if (left <= 0) { overflow.push({ ...s, why: atLimitText(limit.name, limit.calls) }); continue }
      // Room for part of it: planned at the calls left, since the night stops it there.
      if (s.est.calls > left) {
        const k = left / s.est.calls
        raw.set(s, (raw.get(s) ?? 0) * k)
        s.est = { calls: left, minutes: s.est.minutes * k, usd: Math.round(s.est.usd * k * 100) / 100 }
      }
    }
    const u = raw.get(s) ?? 0
    const fits = calls + s.est.calls <= callBudget
      && (s.est.minutes === 0 || minutes + s.est.minutes <= minuteRoom)
      && (u === 0 || usd + u <= billedRoom + 1e-9)
      && (s.kind !== 'marketing' || marketing < MARKETING_MAX)
    if (!fits) { (HELD.includes(s.kind) ? overflow : pastRoom).push(s); continue }
    steps.push(s)
    if (limit) seatUsed.set(s.seat!, (seatUsed.get(s.seat!) ?? 0) + s.est.calls)
    calls += s.est.calls
    minutes += s.est.minutes
    usd += u
    if (s.kind === 'marketing') marketing++
  }
  // Listed in the order the night runs them; the brief always runs, with its share kept for it.
  steps.sort((a, b) => inOrder.indexOf(a) - inOrder.indexOf(b))
  steps.push(brief)
  const totals = steps.reduce((t, s) => ({ calls: t.calls + s.est.calls, minutes: t.minutes + s.est.minutes, usd: Math.round((t.usd + s.est.usd) * 100) / 100 }), { calls: 0, minutes: 0, usd: 0 })
  return {
    steps, overflow, pastRoom, totals, room, basis, stopsBy: input.stopsBy,
    label: planLabel(steps, totals.usd),
    summary: steps.map(s => s.name),
  }
}

/**
 * Who pays tonight, from the steps that make calls: each kind of payer once, the dearest first
 * ("about $0.90 billed · uses your Claude plan"). At $0 billed, work on a paid key adds
 * "no paid key tonight".
 */
function planLabel(steps: PlanStep[], usd: number): string {
  const calling = steps.filter(s => !s.refused)
  const payers = RANK.filter(p => calling.some(s => (s.payer ?? 'other') === p))
  const parts = payers.map(p => payerLabel(p, usd, p === 'billed' && calling.some(s => s.payer === 'billed' && s.priceUnknown)))
  if (steps.some(s => s.refused)) parts.push(PAID_KEYS_OFF)
  return parts.length ? parts.join(' · ') : 'cost unknown'
}

/** "Tonight: ≈ 12 AI calls · stops by 07:00 · free on your computer". */
export function tonightLine(plan: Pick<NightPlan, 'totals' | 'stopsBy' | 'label'>): string {
  return `Tonight: ≈ ${plan.totals.calls} AI calls · stops by ${plan.stopsBy} · ${plan.label}`
}

/** The step names of a saved plan, in either shape (a list before 4a, the full plan after). */
export function planNames(plan: unknown): string[] {
  if (Array.isArray(plan)) return plan.filter((s): s is string => typeof s === 'string')
  const steps = (plan as { steps?: Array<{ name?: unknown }> } | null)?.steps
  return Array.isArray(steps) ? steps.map(s => String(s?.name ?? '')) : []
}
