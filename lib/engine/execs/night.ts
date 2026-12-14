import { db } from '@/lib/db'
import { now, nowIso, nowMs } from '@/lib/utils/clock'
import { AGENT_KEYS, modelFor, teamDefault } from '@/lib/llm/models'
import { ProviderError } from '@/lib/llm/types'
import { cancelJob, startJob } from '@/lib/utils/jobs'
import { LEASE, LeaseLost, OPEN_STATUSES, leaseUntil, setStatus } from '@/lib/company/work'
import { holdState } from '@/lib/company/controls'
import { CapReached, ZERO_BILLED, billedRef, spendCapHit, spendScope, withNight, withSpend, type SpendScope } from '@/lib/company/call'
import { DEFAULT_BILLED_USD, billedCapFrom, billedUsd, isLocalModel, modelPriceUnknown, spendLabel, summariseSpend } from '@/lib/company/spend'
import { describeFailure, startAgentRun, startLaunch } from '../orchestrator'
import { notify } from '../store'
import { RETIRED_SEAT_KEYS, RETIRED_SEAT_TEXT, SUPPORT_KEY, isHireKey, type ExecKey, type MorningBrief, type Platform, type TeamKey } from '../schemas'
import { missingPlatforms } from '../agents/content'
import { writeBrief } from './chief-of-staff'
import { applyModelSettings, portfolio, type PortfolioProduct } from './context'
import { runIntake } from './intake'
import { writeReport } from './report'
import { shouldReport } from './news'
import { createTasks, executeTask, zeroBilled } from './tasks'
import { runChecks } from './qa'
import { draftOutreach } from './customers'
import { purgeOldEvents } from '@/lib/company/events'
import { NOTHING_USABLE, aiCauseOf, faultOf, hhmm, type Fault } from '@/lib/company/faults'
import { TRIPPED_TEXT, isWorking, limitable, listSeatsNow, retiredText, turnedOffText, type Seat as SeatRow } from '@/lib/company/seats'
import { SeatOff, agentsFor, hiredModelOf, isSeatOff, trackSeatWork } from '@/lib/company/seat-of'
import type { SeatKey } from './team-status'
import { seatName } from '@/lib/ui/seats'
import { MADE_HERE, NEEDS_WEB, NEEDS_WEB_OR_FILES, madeOnLine, nextMorning, readyFallback } from '@/lib/company/fallback'
import { MOVED, REPEAT_SKIPPED, atLimitText, isLimitText, limitCutText, limitHeldText, type PlanStep } from '@/lib/company/planner'
import { yoursQueued } from '@/lib/company/tonight'
import { seatModel, withFallback } from '@/lib/company/llm'
import type { QueuedTask } from '@/lib/company/routines'
import type { ModelRef } from '@/lib/llm/types'
import { refToString } from '@/lib/llm/models'
import { LocalOnlyRefused } from '@/lib/company/local'
import { MOVED_ASIDE, Preempted, priorityOf, withPlace } from '@/lib/company/wakes'
import { EXECS, profileFor } from './roster'
import { hiredRunsAs } from '@/lib/company/templates'
import { hrefFor } from '@/lib/ui/route-map'
import { sendMorningEmail } from '@/lib/company/brief-email'

const NOTHING_NEW = 'Nothing new since the last report'

// The night shift. While the founder sleeps, the team works through the
// portfolio and the Chief of Staff writes the morning brief.
//
// It is built to fit a Claude plan's usage limits rather than to do
// everything every night:
//   - every product gets its cheap reports every night;
//   - the expensive marketing work rotates: a couple of products per night,
//     longest-waiting first;
//   - a nightly cap (API-equivalent value, plus a cap on AI calls) is checked before
//     every AI call and stops the shift cleanly; each task and report has its own cap;
//   - if the plan's usage limit is hit, the shift waits for the reset when
//     that's before morning, and otherwise stops and says so in the brief.

const DAY = 86400_000
/** Stop waiting for a usage-limit reset after this local hour; the founder is up. */
const MORNING_HOUR = 7
/**
 * Why a seat that isn't working skips its steps: tripped by the breaker, retired (6a verifier, W4:
 * a retired role's repeats read "You retired <name>", not "You turned <name> off"), or off.
 */
export function offReason(s: Pick<SeatRow, 'key' | 'status'> & { tripped_at?: string | null }): string {
  const name = seatName(s.key) ?? s.key
  // A seat MarkOS retired (Quality checks and Platform, 7a-1), not you: the migration's own words.
  if (RETIRED_SEAT_KEYS.includes(s.key)) return RETIRED_SEAT_TEXT
  if (s.status === 'retired') return retiredText(name)
  return s.tripped_at ? TRIPPED_TEXT : turnedOffText(name)
}

/** A night is at most this many AI calls on a plan (FINAL.md section 5, Caps). */
export const NIGHT_ATTEMPTS = 40
/** On a model running on this computer, the night's limit is minutes. */
const NIGHT_LOCAL_MINUTES = 300
/** The same limit in hours, as Settings shows it. */
export const NIGHT_HOURS = NIGHT_LOCAL_MINUTES / 60

/**
 * One line of the night's log. `at` is when the step ended; `startedAt` when its last attempt
 * began, and `seat` who did it (What happened shows both). Nights before Slice 2 have neither.
 */
export type LogEntry = {
  at: string; startedAt?: string; seat?: string; step: string; status: 'done' | 'failed' | 'skipped'; detail?: string
  /** Whose fault a failed or skipped step was (Slice 4a-2, lib/company/faults.ts). */
  fault?: Fault
  /** For a provider fault: one plain line on what the AI did (the banner's reason). */
  cause?: string
  /** For a model fault: the model that answered (the model card counts it, Slice 4b-4). */
  model?: string
  /**
   * The AI calls this attempt made as its seat's own agents, for a step a seat's night limit
   * counts (Slice 5b-4). A night picked up after MarkOS closed counts these again.
   */
  calls?: number
  /**
   * On a resumed night's "Picked up" line only (5b review): each seat's calls in the night it picked
   * up that its copied steps don't carry (steps that stopped or failed, and what that night carried
   * itself), so a night picked up a second time still counts them.
   */
  carried?: Record<string, number>
}
/**
 * A step's seat: an exec key, 'chief_of_staff', Support, or the Checker ('gate', whose live page
 * checks are code: 7a-1). The breaker reads TEAM_KEYS only, so a Checker step never trips it.
 */
type Seat = TeamKey | 'chief_of_staff' | typeof SUPPORT_KEY | 'gate'

/**
 * How small tonight is (design §9, Pause and Away):
 *   'pause'  Pause is on: code checks and a brief written by code. No AI call at all.
 *   'away'   a scheduled night while Away (dated, or 3 days without a visit): code checks and
 *            the brief. No intake, tasks, marketing, outreach or reports. The founder's own
 *            "Run night now" is a click, so it runs the full night.
 */
export type SmallNight = 'pause' | 'away' | null

export type NightTrigger = 'schedule' | 'manual' | 'resume'

export function smallNightFor(hold: Awaited<ReturnType<typeof holdState>>, trigger: NightTrigger): SmallNight {
  if (hold.hold.kind === 'paused') return 'pause'
  // A resumed night picks up a scheduled one, so Away shrinks it the same way.
  if (trigger !== 'manual' && hold.holdsSends) return 'away'
  return null
}

/** Overrides for Settings' caps. Tests use them, because no test may write `profiles`. */
export interface NightBudgets {
  nightUsd?: number; runUsd?: number
  /** The cap on AI keys that bill per call (Slice 4a-7, F3). Settings' value, else $5. */
  billedUsd?: number
  /** The night's AI calls (tests). */
  attempts?: number
}
/** Decision 4 (F3): a night's billed AI stops at this, unless the founder changes it. */
export const NIGHT_BILLED_USD = DEFAULT_BILLED_USD

/**
 * onlyProducts: limit the shift to these products (used by tests; never touches the rest).
 * budgets: caps instead of Settings' (used by tests).
 * routines: run your repeats on a scoped night too (tests only; a full night always runs them).
 * breaker: run the seat breaker on a scoped night too (tests only; a full night always runs it).
 * countdowns: withdraw unanswered questions on a scoped night too (tests only; likewise).
 * resumedFrom: the interrupted night this one picks up (trigger 'resume', Slice 4b-1).
 */
export async function startNight(trigger: NightTrigger = 'manual', opts: { onlyProducts?: string[]; budgets?: NightBudgets; routines?: boolean; breaker?: boolean; countdowns?: boolean; trials?: boolean; scorecard?: boolean; memory?: boolean; resumedFrom?: string } = {}): Promise<string> {
  // Decided before the row is written, so a Paused night is a small night, never a refusal that
  // leaves a row stuck at "running" (which would block every later night).
  const small = smallNightFor(await holdState(), trigger)
  // The check for a running night and the insert are one locked step in the database, so two
  // starts at once (the schedule and Run now) make one night. A running night whose lease ran out
  // (MarkOS stopped) is marked interrupted there first; the new night holds a lease of its own.
  const { data, error } = await db().rpc('markos_start_night', { p_trigger: trigger, p_now: nowIso(), p_resumed_from: opts.resumedFrom ?? null })
  if (error) throw new Error(`Could not start the night shift: ${error.message}`)
  const { id, created, token } = data as { id: string; created: boolean; token?: string }
  if (!created) return id
  startJob(`night:${id}`, signal => runNight(id, signal, { ...opts, small, token }), { allowWhilePaused: small === 'pause' })
  return id
}

class StopNight extends Error {
  constructor(message: string, readonly fault?: Fault, readonly cause?: string) { super(message) }
}
/** Two steps in a row that fail through the provider end AI work for the night (D29). */
const PROVIDER_STOP_AFTER = 2
/** Ends the work part of a night early on purpose; not a failure. */
class ShortNight extends Error {}

/** A scheduled night that began at or after the morning hour, local time. */
async function startedLate(nightId: string): Promise<boolean> {
  const { data } = await db().from('nights').select('trigger, started_at').eq('id', nightId).single()
  if (data?.trigger !== 'schedule') return false
  const at = data.started_at ? new Date(data.started_at as string) : now()
  return isLateStart(at)
}

/** 07:00–19:59 local: the working day. (A night scheduled for the evening still runs in full.) */
export function isLateStart(at: Date): boolean {
  return at.getHours() >= MORNING_HOUR && at.getHours() < 20
}

type NightOpts = { onlyProducts?: string[]; small?: SmallNight; budgets?: NightBudgets; routines?: boolean; breaker?: boolean; countdowns?: boolean; trials?: boolean; scorecard?: boolean; memory?: boolean; token?: string; resumedFrom?: string }

export async function runNight(nightId: string, signal: AbortSignal, opts: NightOpts = {}) {
  // The night's lease (Slice 4b-1): renewed every minute on a timer. A renewal that finds the claim
  // gone (the sweep marked the night interrupted while this process slept) stops the night, and
  // every write it would still make is fenced by the token, so it can't overwrite what came after.
  const beat = opts.token ? setInterval(() => {
    nightHeartbeat(nightId, opts.token!).then(held => { if (!held) cancelJob(`night:${nightId}`, new LeaseLost('This night lost its claim: MarkOS marked it interrupted while it was away.')) }, () => undefined)
  }, LEASE.heartbeatMs) : null
  beat?.unref?.()
  try {
    // Every AI call in here carries the night's id on its call event (What happened counts them).
    return await withNight(nightId, () => runNightSteps(nightId, signal, opts))
  } finally {
    if (beat) clearInterval(beat)
  }
}

/** Renews the night's lease while this token holds it. False: the claim is gone. */
export async function nightHeartbeat(nightId: string, token: string): Promise<boolean> {
  const { data, error } = await db().from('nights').update({ lease_until: leaseUntil(), heartbeat_at: nowIso() })
    .eq('id', nightId).eq('lease_token', token).eq('status', 'running').select('id')
  if (error) return true
  return (data ?? []).length > 0
}

/**
 * At the start of a night: work that waited for a night (a cap reached last night, a fallback
 * refusal, a $0 refusal, or a plan reset at an unknown time) goes back in the queue. A wait with a
 * time still ahead (a plan that resets at 14:00 tomorrow) keeps waiting.
 */
async function resumeWaitingForNight(): Promise<number> {
  const { data } = await db().from('tasks').select('id, resume_after').eq('status', 'waiting')
  let n = 0
  for (const t of data ?? []) {
    if (t.resume_after && Date.parse(t.resume_after as string) > nowMs()) continue
    if (await setStatus(t.id as string, 'waiting', 'queued', { by: 'resume' }).catch(() => false)) n++
  }
  return n
}

async function runNightSteps(nightId: string, signal: AbortSignal, opts: NightOpts) {
  const scoped = Boolean(opts.onlyProducts?.length)
  const supabase = db()
  const started = now()
  const log: LogEntry[] = []
  // Fenced by the night's lease: a night that lost its claim writes nothing (Slice 4b-1).
  const nightRow = () => {
    const q = supabase.from('nights')
    return { update: (fields: Record<string, unknown>) => (opts.token ? q.update(fields).eq('id', nightId).eq('lease_token', opts.token) : q.update(fields).eq('id', nightId)) }
  }
  /**
   * A resumed night (Slice 4b-1, part 3) picks up an interrupted one: the steps it finished are
   * carried over and not run again (by step name, which names the product), so the brief covers both.
   */
  const doneBefore = new Set<string>()
  /** When the night this one picks up started: a picked-up night is the same calendar night (trials, 6a review). */
  let firstStartedAt = started.toISOString()
  /** Each seat's calls in the night this one picks up, done or not (5b-4: its limit counts them). */
  const carriedCalls = new Map<string, number>()
  if (opts.resumedFrom) {
    const { data: prev } = await supabase.from('nights').select('log, started_at').eq('id', opts.resumedFrom).maybeSingle()
    /** The calls this log won't carry on its copied steps: written on its "Picked up" line. */
    const notCopied = new Map<string, number>()
    const add = (m: Map<string, number>, seat: string, n: number) => m.set(seat, (m.get(seat) ?? 0) + n)
    for (const l of ((prev?.log ?? []) as LogEntry[])) {
      if (l.seat && l.calls) add(carriedCalls, l.seat, l.calls)
      for (const [seat, n] of Object.entries(l.carried ?? {})) {
        if (!(Number(n) > 0)) continue
        add(carriedCalls, seat, Number(n))
        add(notCopied, seat, Number(n))
      }
      if (l.status !== 'done') {
        if (l.seat && l.calls) add(notCopied, l.seat, l.calls)
        continue
      }
      doneBefore.add(l.step)
      // A copied line keeps its own calls but never a carried total (the new "Picked up" line has it).
      const { carried: _carried, ...copy } = l
      void _carried
      log.push({ ...copy, detail: `${l.detail ? `${l.detail} ` : ''}(before MarkOS closed)` })
    }
    if (prev?.started_at) firstStartedAt = prev.started_at as string
    const at = (prev?.log as LogEntry[] | undefined)?.at(-1)?.at ?? prev?.started_at
    log.push({
      at: nowIso(), step: 'Picked up', status: 'done', detail: `Last night stopped${at ? ` at ${hhmm(new Date(at as string))}` : ''} when MarkOS closed. Picking up where it stopped.`,
      ...(notCopied.size ? { carried: Object.fromEntries(notCopied) } : {}),
    })
  }
  if (!opts.small) await resumeWaitingForNight().catch(() => 0)
  // The seats on trial that are on as the night starts (6a review): only these can count it.
  const trialSeatsAtStart = (!scoped || opts.trials) && !opts.small
    ? await import('@/lib/company/seats').then(m => m.trialSeatsOn()).catch(() => [] as string[])
    : []
  const { data: profile } = await supabase.from('profiles').select('night_budget_usd, run_budget_usd, night_billed_usd').eq('id', 1).maybeSingle()
  const budget = opts.budgets?.nightUsd ?? Number(profile?.night_budget_usd ?? 20)
  /** Billed per call (API keys), apart from the API-equivalent cap above (F3). Null in Settings: $5. */
  // A blank field is $5; a value that isn't a finite number is $0 (billedCapFrom), never "no cap".
  const billedCap = billedCapFrom(opts.budgets?.billedUsd ?? profile?.night_billed_usd)
  const attemptCap = opts.budgets?.attempts ?? NIGHT_ATTEMPTS
  /** Each night task and report gets the same per-run cap as a marketing run. */
  const runBudget = opts.budgets?.runUsd ?? Number(profile?.run_budget_usd ?? 1)

  const save = (fields: Record<string, unknown> = {}) =>
    nightRow().update({ log, ...fields }).then(({ error }) => {
      if (error) console.error('[night] could not save progress:', error.message)
    })

  const attemptsTonight = async () => {
    const { count } = await supabase.from('llm_calls').select('id', { count: 'exact', head: true }).gte('created_at', started.toISOString())
    return count ?? 0
  }
  const spent = async () => {
    const { data } = await supabase.from('llm_calls').select('provider, model, cost_usd, status').gte('created_at', started.toISOString())
    return { ...summariseSpend(data), billed: billedUsd(data) }
  }

  // The night's caps, checked before every AI call (lib/company/call.ts), not only between
  // steps: dollars (API-equivalent; a call whose price is unknown adds nothing), AI calls
  // (each provider attempt counts; one is kept for the brief, which runs outside the scope but
  // under the billed cap),
  // and minutes for an AI on this computer or one MarkOS can't price.
  const local = () => isLocalModel(teamDefault())
  // Any AI MarkOS can't price, the team's or one agent's, puts the night on the time limit too.
  const unpriced = () => modelPriceUnknown(teamDefault()) || AGENT_KEYS.some(k => modelPriceUnknown(modelFor(k)))
  const night = spendScope({
    scope: 'night', capUsd: budget, maxAttempts: attemptCap - 1, capBilledUsd: billedCap,
    // Every night stops by the next 07:00, whoever pays (the planner's "stops by 07:00", 4a-7).
    deadlineAt: nextMorning(started, MORNING_HOUR).getTime(),
    messages: {
      minutes: `It’s ${String(MORNING_HOUR).padStart(2, '0')}:00, so the night stopped. The rest waits for tomorrow night.`,
      dollars: `Tonight's usage cap ($${budget} API-equivalent) was reached.`,
      attempts: `Tonight's cap of ${attemptCap} AI calls was reached. The rest waits for tomorrow night.`,
      billed: `Tonight's $${billedCap} cap on billed AI was reached.`,
    },
  })
  /** The 5-hour limit for an AI on this computer or an unpriced one, set once the team's AI is known. */
  let timeLimitSet = false
  /** Brings the scope up to date with what the database recorded (calls outside it count too). */
  const syncNight = async () => {
    const s = await spent()
    night.spentUsd = Math.max(night.spentUsd, s.usd)
    night.unknownCalls = Math.max(night.unknownCalls, s.unknownCalls)
    night.billedUsd = Math.max(night.billedUsd, s.billed)
    night.attempts = Math.max(night.attempts, await attemptsTonight())
    // The team's AI is known once a step has applied Settings; a time limit applies from the start.
    if (!timeLimitSet && (local() || unpriced())) {
      timeLimitSet = true
      const limit = started.getTime() + NIGHT_LOCAL_MINUTES * 60_000
      if (limit < (night.deadlineAt ?? Infinity)) night.deadlineAt = limit
      if (night.deadlineAt === limit) night.messages = {
        ...night.messages,
        minutes: local()
          ? `Tonight's ${NIGHT_HOURS}-hour limit for an AI on this computer was reached.`
          : `Tonight's ${NIGHT_HOURS}-hour limit was reached. This AI's price is unknown, so the dollar cap can't count it; the time limit and the ${NIGHT_ATTEMPTS}-call cap apply instead.`,
      }
    }
  }

  // Steps in a row that failed through the AI provider (D29). A refusal by this computer's own
  // settings (LocalOnlyRefused) is the setup, not an AI that stopped answering: it never counts.
  let providerRun = 0
  let firstCause: string | null = null
  // The night's fallback (Slice 4a-4, F1): set when the Claude plan ran out and the founder's
  // switch, the model and this computer all allow carrying on. Every later step runs inside it.
  let fallback: ModelRef | null = null
  let fallbackAt: Date | null = null
  /** A seat on a paid key while billed AI is at $0: its work is refused, so it isn't started (round 3). */
  // A hired seat (6a-2): its own model, else the model of the AI key it runs as.
  // The AI Engineer has no gateway profile (7b-1): its template's runs_as (cto) names its model.
  const seatRef = (seat: TeamKey) => isHireKey(seat) ? (hiredModelOf(seat) ?? seatModel(profileFor(seat)?.agent ?? hiredRunsAs(seat) ?? 'cto')) : seatModel(seat)
  /** Support's model (6b-1): its own pick, else the model Customers' AI key runs on. */
  const supportModelRef = () => hiredModelOf(SUPPORT_KEY) ?? seatModel('cx')
  const paidOff = (seat: TeamKey) => !(billedCap > 0) && !fallback && billedRef(seatRef(seat))
  const inScope = <T>(fn: () => Promise<T>) => (fallback ? withFallback(fallback, fn) : fn())
  /** Your asks refused at $0 tonight (a paid search or shape model): not tried again tonight (round 4). */
  const refusedTonight = new Set<string>()
  /**
   * The seats that aren't working: turned off by the seat breaker (4b-4) or by you (5a-5), with
   * the reason each step is skipped for. Read again before every step with a seat (never a cached
   * list), so a seat you turn off in the night does nothing from its next step on.
   */
  /** Each seat's night limit (5b-4), read in the same uncached read as the off seats. */
  let limits = new Map<string, number>()
  const readOffSeats = async () => {
    const rows = await listSeatsNow()
    limits = new Map(rows.filter(s => s.night_calls && limitable(s.key)).map(s => [s.key, s.night_calls!]))
    return new Map<string, string>(rows.filter(s => !isWorking(s))
      .map(s => [s.key, offReason(s)]))
  }
  let offSeats = await readOffSeats()
  /**
   * Each seat's calls tonight for its own night work (5b-4): one scope per seat for the whole night,
   * counting only calls that belong to it (seatOfCall, 6a-2: its own agents, and inside a hired
   * seat's run every call but the Checker's, so the Checker's read of its drafts isn't charged to
   * it and a hired Designer's calls as `creative` aren't Marketing's), with its limit, if any, as the scope's cap. Counted for every seat a limit can apply to,
   * so a limit set in the middle of the night counts what the seat already did tonight. Your own
   * asks never run inside it.
   */
  const seatScopes = new Map<string, SpendScope>()
  const seatScopeOf = (seat: string): SpendScope => {
    let sc = seatScopes.get(seat)
    if (!sc) {
      sc = spendScope({ scope: 'seat', seat, agents: agentsFor(seat as SeatKey) }, { attempts: carriedCalls.get(seat) ?? 0 })
      seatScopes.set(seat, sc)
    }
    // Read before every step: a limit changed or removed during the night applies from the next step.
    const limit = limits.get(seat)
    sc.maxAttempts = limit
    sc.messages = limit ? { attempts: limitCutText(seatName(seat) ?? seat, limit), held: limitHeldText(seatName(seat) ?? seat, limit) } : undefined
    return sc
  }
  /** Why this seat's step is skipped now that it is off. */
  const offText = (seat: string) => offSeats.get(seat) ?? turnedOffText(seatName(seat) ?? seat)

  /**
   * Run one step; usage limits wait for the reset when that's before morning. needsWeb: a step
   * the fallback skips (D24), checked on every attempt, so a plan that runs out in the middle of
   * the step doesn't re-run it on this computer's model. Resolves true when the step finished.
   */
  /**
   * Every step waits for its place in the scheduler (Slice 4b-2, lib/company/wakes.ts), with the
   * priority of its work (origin), so your ask typed at 03:00 waits only for the step in front of
   * it. preemptible: a step that runs one queued task, which Stop it can move aside. `fn` gets the
   * step's own signal: the night's Stop and Pause, or a pre-empt of this step only.
   */
  /**
   * noLimit: a step whose calls are made as no seat's agent (Intake, 5b review): it keeps its seat
   * for the log and Turn off, but its seat's night limit neither stops nor counts it.
   */
  const step = async (name: string, fn: (stepSignal: AbortSignal) => Promise<string | void>, seat?: Seat, opts: { needsWeb?: boolean; origin?: string | null; preemptible?: boolean; mine?: boolean; noLimit?: boolean } = {}): Promise<boolean> => {
    if (signal.aborted) throw new StopNight('Stopped by you.', 'stopped')
    // Finished before MarkOS closed (a resumed night): carried over, never run twice.
    if (doneBefore.has(name)) return true
    // A seat that is off (the breaker, 4b-4, or you, 5a-5) does nothing until it is turned back on;
    // a repeat on it claims no period, since runRoutine is inside fn, so it runs on a later night.
    if (seat) offSeats = await readOffSeats()
    if (seat && offSeats.has(seat)) {
      log.push({ at: nowIso(), seat, step: name, status: 'skipped', detail: offSeats.get(seat)! })
      await save()
      return false
    }
    // A seat's night limit (5b-4): never on your own work. At its limit before the step starts,
    // the step is skipped with why (its task, if any, stays queued for the next night).
    const seatScope = seat && !opts.mine && !opts.noLimit && limitable(seat) ? seatScopeOf(seat) : null
    if (seatScope?.maxAttempts !== undefined && seatScope.attempts >= seatScope.maxAttempts) {
      log.push({ at: nowIso(), seat, step: name, status: 'skipped', detail: atLimitText(seatName(seat) ?? seat!, seatScope.maxAttempts) })
      await save()
      return false
    }
    await syncNight()
    const hit = spendCapHit(night, nowMs())
    if (hit) throw new StopNight(hit.message)
    for (;;) {
      if (fallback && opts.needsWeb) {
        log.push({ at: nowIso(), ...(seat ? { seat } : {}), step: name, status: 'skipped', detail: NEEDS_WEB, fault: 'provider' })
        await save()
        return false
      }
      // Per attempt, so a wait for a usage-limit reset (or for the step's place) isn't counted inside the step.
      let startedAt = nowIso()
      const callsBefore = seatScope?.attempts ?? 0
      const callsMade = () => (seatScope ? seatScope.attempts - callsBefore : 0)
      const entry = (status: LogEntry['status'], detail?: string): LogEntry => ({ at: nowIso(), startedAt, ...(seat ? { seat } : {}), step: name, status, detail, ...(callsMade() > 0 ? { calls: callsMade() } : {}) })
      // The step's own signal: follows the night's, and Stop it aborts only this one (Preempted).
      const own = new AbortController()
      const follow = () => own.abort(signal.reason)
      signal.addEventListener('abort', follow, { once: true })
      // Turn off (5a-5) stops this step of the seat's now, not only its next one.
      const untrackSeat = trackSeatWork(seat, r => { if (!own.signal.aborted) own.abort(r) })
      const movedAside = () => own.signal.reason instanceof Preempted && !signal.aborted
      /** Turned off in the middle of this step: skipped with why, no fault, never Couldn't do it. */
      const turnedOff = async (err?: unknown) => {
        if (!isSeatOff(own.signal.reason) && !isSeatOff(err) && !(seat && (offSeats = await readOffSeats()).has(seat))) return false
        log.push(entry('skipped', seat ? offText(seat) : (err as Error).message))
        await save()
        return true
      }
      try {
        const detail = await inScope(() => withPlace(
          { name, seat: seat ?? null, origin: opts.origin ?? null, signal, preempt: opts.preemptible ? () => own.abort(new Preempted()) : undefined },
          // The seat's scope sits inside the night's, so the night's own caps are met first.
          () => { startedAt = nowIso(); return withSpend(night, () => (seatScope ? withSpend(seatScope, () => fn(own.signal)) : fn(own.signal))) },
        )).finally(() => { signal.removeEventListener('abort', follow); untrackSeat() })
        // Moved aside for your ask: the task is back in the queue (never failed) and runs again later.
        if (movedAside()) {
          log.push(entry('skipped', MOVED_ASIDE))
          await save()
          return false
        }
        // Turned off while it ran (a marketing pass whose runs were cancelled ends without throwing).
        if (isSeatOff(own.signal.reason) && await turnedOff()) return false
        const made = fallback ? MADE_HERE : ''
        log.push(entry('done', detail ? `${detail}${made ? ` ${made}` : ''}` : made || undefined))
        await save()
        providerRun = 0
        firstCause = null
        return true
      } catch (err) {
        if (movedAside()) {
          log.push(entry('skipped', MOVED_ASIDE))
          await save()
          return false
        }
        // Turned off in the middle of this step (5a-5): skipped, never failed, and it counts toward
        // no run of provider failures. A repeat's task gave its period back when it was cancelled.
        if (!signal.aborted && await turnedOff(err)) return false
        // Stopped by you in the middle of this step: logged as stopped, never as failed (round 5).
        if (signal.aborted) { log.push(entry('skipped', 'Stopped by you.')); await save(); throw new StopNight('Stopped by you.', 'stopped') }
        // The task didn't run (someone else moved it): skipped, no fault, the night goes on.
        if (err instanceof TaskNotRun) { log.push(entry('skipped', err.message)); await save(); return false }
        // Its seat reached its night limit in the middle (5b-4): the call under way finished, nothing
        // after it started. Skipped with the limit's line, no fault; a task waits for the next night.
        if (err instanceof CapReached && err.scope === 'seat') { log.push(entry('skipped', err.message)); await save(); return false }
        // A night cap reached in the middle of this step: the night stops here, cleanly.
        if (err instanceof CapReached && err.scope === 'night') throw new StopNight(err.message, 'cap')
        // A paid key refused by a $0 billed cap: skipped with the reason, never a failure, so a $0
        // night of refusals still ends done (round 3 of review 4a).
        if (zeroBilled(err)) {
          // A marketing pass partly refused carries its other parts' outcome after the reason (round 4).
          log.push(entry('skipped', (err as Error).message.startsWith(ZERO_BILLED) ? (err as Error).message : ZERO_BILLED))
          await save()
          return false
        }
        const fault = faultOf(err) ?? undefined
        const cause = aiCauseOf(err) ?? undefined
        // A model fault names the model that answered, for the model card (4b-4).
        // The Checker's live page checks make no AI call, so no model answered.
        const model = fault === 'model' && seat && seat !== 'gate' ? refToString(fallback ?? (seat === 'chief_of_staff' ? seatModel(seat) : seat === SUPPORT_KEY ? supportModelRef() : seatRef(seat))) : undefined
        const stamped = (status: LogEntry['status'], detail?: string): LogEntry => ({ ...entry(status, detail), ...(fault ? { fault } : {}), ...(cause ? { cause } : {}), ...(model ? { model } : {}) })
        if (fallback && err instanceof LocalOnlyRefused) {
          // The model is no longer on this computer (an OLLAMA_HOST changed in the night): the
          // night leaves the fallback and stops. Anything else refused (the web, your files)
          // waits for the plan: a task is back in the queue, and the night goes on.
          if (err.reason === 'cloud') throw new StopNight(`${err.message}, so the night stopped at ${hhmm(now())}. Work already saved is kept.`, 'provider', err.message)
          log.push({ ...entry('skipped', NEEDS_WEB_OR_FILES), fault: 'provider' })
          await save()
          return false
        }
        if (err instanceof ProviderError && err.kind === 'usage_limit') {
          // Only Claude Code has a plan limit. When the team runs on another AI, Claude Code was only
          // lent its web searches (or an agent set apart on it): the rest of the night needs neither,
          // so just this step is skipped (a queued task stays in the queue) and the night goes on.
          await applyModelSettings()
          const team = teamDefault()
          if (team && team.provider !== 'claude-code') {
            const when = err.resetAt ? ` (it resets at ${err.resetAt.toLocaleTimeString()})` : ''
            log.push(stamped('skipped', `Claude Code reached the Claude plan’s usage limit${when}. This team runs on another AI, so just this step is skipped (an instruction you queued waits for the next run); the rest of the night goes on.`))
            await save()
            return false
          }
          const reset = err.resetAt
          const morning = now(); morning.setHours(MORNING_HOUR, 0, 0, 0)
          if (reset && reset < morning && reset > now()) {
            log.push(stamped('skipped', `Usage limit — waiting until ${reset.toLocaleTimeString()}`))
            await save({ paused_reason: 'Waiting for the Claude plan’s usage limit to reset', resume_after: reset.toISOString() })
            await sleepUntil(reset.getTime() + 120_000, signal)
            await save({ paused_reason: null, resume_after: null })
            continue
          }
          // Gap D (F1): carry on with the founder's model on this computer until 07:00. Only at
          // night, only once, and only when the switch, the model and this computer allow it.
          const ready = fallback || isLateStart(now()) ? { why: null } : await readyFallback()
          if (ready.ref) {
            fallback = ready.ref
            fallbackAt = now()
            const stop = nextMorning(now(), MORNING_HOUR)
            night.deadlineAt = Math.min(night.deadlineAt ?? Infinity, stop.getTime())
            night.messages = { ...night.messages, minutes: `It’s ${String(MORNING_HOUR).padStart(2, '0')}:00, so the night stopped: your computer’s model carries on only until then.` }
            await save({ fallback: { at: nowIso(), model: refToString(ready.ref), reset_at: reset ? reset.toISOString() : null } })
            log.push(stamped('skipped', `Your Claude plan ran out${reset ? ` (it resets at ${hhmm(reset)})` : ''}. Carrying on with ${ready.ref.model} on this computer until ${String(MORNING_HOUR).padStart(2, '0')}:00.`))
            await save()
            continue
          }
          const base = `${cause ?? 'Your Claude plan’s usage limit is reached'}, so the night stopped. Work already saved is kept.`
          throw new StopNight(ready.why ? `${base} ${ready.why}` : base, 'provider', cause)
        }
        if (err instanceof ProviderError && (err.kind === 'auth' || err.kind === 'not_configured')) {
          throw new StopNight(err.message, 'provider', cause)
        }
        log.push(stamped('failed', describeFailure(err).message))
        await save()
        if (fault === 'provider' && !(err instanceof LocalOnlyRefused)) {
          providerRun++
          firstCause ??= cause ?? describeFailure(err).message
          if (providerRun >= PROVIDER_STOP_AFTER) throw new StopNight(`Your AI isn’t answering: ${firstCause}`, 'provider', firstCause)
        } else if (!(err instanceof LocalOnlyRefused)) {
          providerRun = 0
          firstCause = null
        }
        return false
      }
    }
  }

  let stopped: string | null = null
  let stopFault: Fault | undefined
  let stopCause: string | undefined
  try {
    const products = (await portfolio()).filter(p => (scoped ? opts.onlyProducts!.includes(p.id) : p.night_enabled))
    // The planner (Slice 4a-7): what tonight will try, about how many AI calls each step takes, and
    // what moves to tomorrow night. No AI call. The full plan is kept on the night.
    const { tonightPlan } = await import('@/lib/company/tonight')
    // The night's date, worked out once (review 4a, D2): the planner, the repeats due and the period
    // each run claims all use it, so a night that crosses midnight claims one period.
    const { nightDateOf } = await import('@/lib/company/routines')
    const nightDate = nightDateOf(started)
    const plan = await tonightPlan(products, {
      start: started, nightDate, attemptCap, billedCapUsd: billedCap, scoped,
      portfolioReports: scoped ? 0 : PORTFOLIO_REPORTS.length, repeats: !scoped || !!opts.routines,
    })
    await save({ plan })
    // What didn't fit tonight (4a-7): held back by its key (a product's or a repeat's id, never a
    // name two repeats could share), logged with no AI call. A held repeat claims no period: if
    // tomorrow night is in the same period it runs then, else this run is skipped and says so (D5).
    const moved = new Map(plan.overflow.map(s => [s.key, s]))
    const movedStep = async (key: string, name: string, seat: TeamKey) => {
      const held = moved.get(key)
      if (!held) return false
      log.push({ at: nowIso(), seat, step: name, status: 'skipped', detail: movedText(held) })
      await save()
      return true
    }
    // A step the plan marked refused (its seat is on a paid key, billed AI is at $0): logged as
    // skipped before any task is written, so nothing piles up in the queue (round 3 of review 4a).
    const refusedPlan = new Set(plan.steps.filter(s => s.refused).map(s => s.key))
    const refusedStep = async (key: string | null, name: string, seat: TeamKey, bySeat = true) => {
      // Once the night has moved to the fallback model on this computer, no paid key is used, so
      // the plan's refused marks no longer apply (round 4).
      if (!(key !== null && refusedPlan.has(key) && !fallback) && !(bySeat && paidOff(seat))) return false
      log.push({ at: nowIso(), seat, step: name, status: 'skipped', detail: ZERO_BILLED })
      await save()
      return true
    }

    // 0. Live page checks — code, no AI, so they run even when usage is tight, on small nights too.
    // The Checker's step since Quality checks retired (7a-1, D86): 0 AI calls, so no limit applies.
    for (const p of products.filter(p => p.url)) {
      await step(`Live page checks · ${p.name}`, async () => {
        const checks = await runChecks(p.id)
        const failing = checks.filter(c => !c.ok).length
        return `${checks.length} pages checked${failing ? `, ${failing} failing` : ', all up'}`
      }, 'gate', { noLimit: true })
    }

    // Paused or Away: the checks above, then the brief. Nothing else runs tonight.
    if (opts.small) {
      log.push({
        at: nowIso(), step: opts.small === 'pause' ? 'Paused' : 'Away', status: 'done',
        detail: opts.small === 'pause'
          ? 'MarkOS is paused, so only the code checks ran and no AI was used. Press Resume and the full night runs next time.'
          : 'You’re away, so only the checks and the brief ran. Nothing is sent while you’re away; the full night runs once you’re back.',
      })
      await save()
      throw new ShortNight()
    }

    // A night that only starts after 07:00 (the computer was off or asleep at 02:00, and the
    // schedule caught up) runs code checks and the brief only: the team doesn't work, and
    // spend the plan's usage, while the founder does.
    if (!scoped && await startedLate(nightId)) {
      log.push({ at: now().toISOString(), step: 'Late start', status: 'done', detail: `Started after ${String(MORNING_HOUR).padStart(2, '0')}:00, so only the checks and the brief ran. The full night runs tonight.` })
      await save()
      throw new ShortNight()
    }

    // The Data team's real numbers come first, so every report after uses them.
    const { dataConnections } = await import('./data-team')
    const connected = (await dataConnections()).filter(c => c.connected && products.some(p => p.id === c.id))
    for (const c of connected) {
      if (await movedStep(`data:${c.id}`, `Data · ${c.name}`, 'data')) continue
      if (await refusedStep(`data:${c.id}`, `Data · ${c.name}`, 'data')) continue
      // The task is written inside the step (4b): a resumed night skips a step it already
      // finished without writing anything, a stop arriving meanwhile leaves nothing queued, and a
      // re-run after a usage-limit wait uses the task it already made.
      let id: string | undefined
      await step(`Data · ${c.name}`, async () => {
        id ??= await ownNightTask(signal, {
          exec: 'data', productId: c.id, origin: 'night', nightId,
          task: 'Compute this week’s core numbers: total users, new sign-ups this week vs last, active users this week, the main key action, and paying users and revenue this month if those tables exist. Exclude test and internal accounts, and say how.',
        })
        await runTask(id, signal, { budgetUsd: runBudget })
        // The scorecard's draft (6a-5, D53): once per product, one AI call in this step's scope,
        // so Analytics' limit counts it. It waits in Needs you; nothing reruns before Approve.
        const { draftScorecard } = await import('@/lib/company/scorecard')
        const drafted = await draftScorecard(c.id, signal).catch(err => { if (signal.aborted) throw err; console.error('[markos] could not draft the scorecard:', (err as Error).message); return 0 })
        return drafted ? `Core numbers computed from the database; ${drafted} number${drafted === 1 ? '' : 's'} to watch wait for your Approve` : 'Core numbers computed from the database'
      }, 'data')
    }

    // 1. Learn any product the team hasn't read yet (a draft for the founder to confirm).
    for (const p of products.filter(p => p.intake_status === 'none')) {
      if (await movedStep(`intake:${p.id}`, `Intake · ${p.name}`, 'cpo')) continue
      // Intake's calls are made as no seat's agent: Product's limit neither stops nor counts it (the planner gives it no seat).
      await step(`Intake · ${p.name}`, async () => { await runIntake(p.id, signal); return 'Profile drafted — confirm it in Portfolio' }, 'cpo', { needsWeb: true, noLimit: true })
    }

    // Goals: if the company has none, the Chief of Staff drafts them for the founder.
    const { count: goalCount } = await supabase.from('goals').select('id', { count: 'exact', head: true }).in('status', ['active', 'proposed'])
    if (!goalCount && !scoped) {
      await step('Chief of Staff · drafting goals', async () => {
        const { proposeGoals } = await import('./goals')
        return `${await proposeGoals(signal)} goals drafted for you to confirm`
      }, 'chief_of_staff')
    }

    // 2. The founder's queued instructions come before anything the team chose.
    await runQueuedTasks(nightId, step, signal, runBudget, scoped ? opts.onlyProducts : undefined, paidOff, log, async () => { await save() }, refusedTonight)

    // Your repeats (Slice 4a-5): after your own queued work, on full nights only (Paused, Away and
    // late nights ended above), never on a scoped test night. The period is claimed inside step()
    // (review 4a), so a cap reached first claims nothing, and a failed claim fails only this step;
    // a re-run of the step (after a usage-limit wait) uses the task it already made.
    if (!scoped || opts.routines) {
      const { dueTonight, runRoutine, releaseRun } = await import('@/lib/company/routines')
      for (const r of await dueTonight(nightDate)) {
        // The repeat's seat, an exec or a hired seat (6a review), as runQueuedTasks reads it: its
        // scope, limit, off check, breaker and $0 check all need it.
        const seat = profileFor(r.seat)?.key
        if (await movedStep(`repeat:${r.id}`, `Repeat · ${r.name}`, (seat ?? 'chief_of_staff') as TeamKey)) continue
        // Refused at $0: no period is claimed, so it runs once the cap allows (round 3).
        if (await refusedStep(`repeat:${r.id}`, `Repeat · ${r.name}`, (seat ?? 'chief_of_staff') as TeamKey, !!seat)) continue
        let taskId: string | null | undefined
        await step(`Repeat · ${r.name}`, async () => {
          if (taskId === undefined) taskId = await runRoutine(r, nightId, nightDate)
          if (!taskId) return 'Already ran in this period'
          try {
            await runTask(taskId, signal, { budgetUsd: runBudget })
          } catch (err) {
            // A paid key refused mid-task at $0: the claim is taken back too.
            if (zeroBilled(err)) await releaseRun(r.id, nightDate, r.cadence).catch(() => undefined)
            throw err
          }
        }, seat)
      }
    }

    // 3. Marketing work, in the planner's order. A pass that didn't fit tonight is logged as moved,
    // and the product keeps its place at the front of the queue (its last_deep_night is unchanged).
    for (const o of plan.overflow.filter(o => o.kind === 'marketing')) await movedStep(o.key, o.name, 'cmo')
    const deep = plan.steps.filter(s => s.kind === 'marketing').map(s => products.find(p => p.id === s.productId)).filter((p): p is PortfolioProduct => !!p)
    for (const p of deep) {
      // Refused at $0 (every marketing seat on a paid key): skipped, and the product keeps its place.
      // A pass skipped at $0 is dated for the planner's order only (round 4), so it doesn't stay
      // first forever; last_deep_night, the real run, is unchanged.
      const skippedAtZero = () => supabase.from('products').update({ last_marketing_skip: nowIso() }).eq('id', p.id)
      if (await refusedStep(`marketing:${p.id}`, `Marketing · ${p.name}`, 'cmo', false)) { await skippedAtZero(); continue }
      // Needs the web (D24): skipped in the fallback, even when the plan ran out inside it, and
      // then the product keeps its place at the front of the queue for tomorrow night.
      if (await step(`Marketing · ${p.name}`, stepSignal => marketingPass(p, signal, stepSignal), 'cmo', { needsWeb: true })) {
        // A pass counts as done only when every platform due was written (6a-1). Otherwise the
        // product keeps its place and the next night writes only the missing platforms.
        const left = await missingPlatforms(p.id).catch(() => [] as Platform[])
        if (!left.length) await supabase.from('products').update({ last_deep_night: nowIso() }).eq('id', p.id)
      } else {
        const last = log.at(-1)
        if (last?.step === `Marketing · ${p.name}` && last.status === 'skipped' && last.detail?.startsWith(ZERO_BILLED)) await skippedAtZero()
      }
      if (fallback) {
        await step(`Prospecting · ${p.name}`, async () => {}, 'sales', { needsWeb: true })
        continue
      }
      if (await refusedStep(null, `Prospecting · ${p.name}`, 'sales')) continue
      // Stopped: no task is written, so a stopped night leaves nothing queued (round 5); written
      // inside the step, so no window is left between the check and the write (4b).
      let prospecting: string | undefined
      await step(`Prospecting · ${p.name}`, async () => {
        prospecting ??= await ownNightTask(signal, {
          exec: 'sales', productId: p.id, origin: 'night', nightId,
          task: `Find up to 8 new organisations worth approaching for ${p.name} — design partners, customers, colleges, partners or communities, whichever fits its goals. Skip anyone already in the pipeline. Draft a short pitch for each.`,
        })
        await runTask(prospecting, signal, { budgetUsd: runBudget })
        return 'Prospects added to the pipeline'
      }, 'sales', { needsWeb: true })
    }

    // 4. The Customer team drafts this week's conversations, where there are customers.
    for (const p of products) {
      const { count } = await db().from('customers').select('id', { count: 'exact', head: true }).eq('product_id', p.id)
      if (count && !(await movedStep(`outreach:${p.id}`, `Customer outreach · ${p.name}`, 'cx'))) await step(`Customer outreach · ${p.name}`, async () => `${await draftOutreach(p.id, signal)} drafts for you to approve`, 'cx')
    }

    // 4a. The Support inbox (Slice 6b-2): read before triage, code only (no AI call), so it uses
    // none of Support's limit. Skipped while Support is off, like every step of its.
    {
      const { hasOutsideKey } = await import('@/lib/company/outside-keys')
      if (products.some(p => hasOutsideKey(p.id, 'imap'))) {
        await step('Support inbox', async () => {
          const { pollInboxes } = await import('@/lib/company/support/poll')
          const polled = await pollInboxes()
          const kept = polled.reduce((n, r) => n + r.kept, 0)
          const failed = polled.filter(r => r.error).length
          return `${kept} new message${kept === 1 ? '' : 's'}${failed ? ` · couldn’t read ${failed} inbox${failed === 1 ? '' : 'es'}: ${polled.find(r => r.error)!.error}` : ''}`
        }, SUPPORT_KEY, { noLimit: true })
      }
    }

    // 4a. Support (Slice 6b-1): sorts the customer messages waiting for it, oldest first, within its
    // daily cap, three a sender a day, its own night limit and the night's caps. Support is off
    // until you connect an inbox or paste an email, so step() skips it until then. Small nights
    // (Paused, Away) end above, so they never reach it.
    for (const p of products) {
      const { count: waiting } = await db().from('support_messages').select('id', { count: 'exact', head: true }).eq('product_id', p.id).eq('state', 'new')
      if (!waiting) continue
      await step(`Support triage · ${p.name}`, async stepSignal => {
        const { nextToTriage, notTriagedLine } = await import('@/lib/company/support/messages')
        const { LeaseLost, triageMessage, wasCountedTry } = await import('@/lib/company/support/triage')
        let sorted = 0
        let failed = 0
        for (const id of await nextToTriage(p.id)) {
          if (stepSignal.aborted) break
          try {
            if ((await triageMessage(id, { signal: stepSignal, nightId })).state === 'triaged') sorted++
          } catch (err) {
            // Another pass took this message while its call ran (review 6b round 3): skipped, and
            // never the step's failure.
            if (err instanceof LeaseLost) continue
            // One message failing on its own (counted, set aside after 3) never stops the rest;
            // a refusal (Paused, off, a cap, the AI unreachable) ends the step as before.
            if (!wasCountedTry(err)) throw err
            failed++
          }
        }
        const left = await notTriagedLine(p.id)
        return `${sorted} message${sorted === 1 ? '' : 's'} sorted${failed ? ` · ${failed} couldn’t be sorted` : ''}${left ? ` · ${left}` : ''}`
      }, SUPPORT_KEY)
    }

    // 4b. Drafts from before the Checker (Slice 5a-2): up to 10 groups a day, inside this step so
    // its calls count in the night's caps. Whole nights only, and only when there are some.
    if (!scoped) {
      const { count: unchecked } = await db().from('content_items').select('id', { count: 'exact', head: true }).eq('status', 'draft').is('checked', null)
      if (unchecked) {
        await step('Checking drafts made before the Checker', async () => {
          const { queueUnchecked } = await import('@/lib/company/checker')
          const ids = await queueUnchecked({ night: true, signal })
          return ids.length ? `${ids.length} checked` : 'Nothing to check today'
        })
      }
    }

    // 4c. Read connections (Slice 6b-3, D82): GitHub, Stripe and (7c-3, D108) Plausible, by code, 0 AI calls, before the
    // reports so their facts are fresh. A broken connection never fails the step: it says what
    // went wrong in code's words, and the seats carry on.
    {
      // 7b-3 (D114): and each open pull request's state, with the AI Engineer's write access (GETs
      // only); merged or closed removes its copy. Code's own lines, never GitHub's words.
      const { hasOutsideKey } = await import('@/lib/company/outside-keys')
      const withConnections = products.filter(p => hasOutsideKey(p.id, 'github') || hasOutsideKey(p.id, 'stripe') || hasOutsideKey(p.id, 'plausible') || hasOutsideKey(p.id, 'github_write'))
      for (const p of withConnections) {
        await step(`Read connections · ${p.name}`, async () => {
          const { readConnections, SOURCE_NAMES } = await import('@/lib/company/connectors/snapshots')
          const snaps = await readConnections(p.id)
          const pulls = hasOutsideKey(p.id, 'github_write') ? await import('@/lib/engineer/open-pr').then(m => m.readPullStatuses(p.id)) : []
          return [...snaps.map(s => `${SOURCE_NAMES[s.source]}: ${s.error ? `couldn’t read · ${s.error}` : 'read'}`), ...pulls].join(' · ') || 'Nothing to read'
        })
      }
      // 7b-4 (D116): after the pull requests' states, the AI Engineer's copies with no open pull
      // request that are over 30 days old go, whether or not a product has a connection. A step
      // only on a night that has one to remove. Code's own line. Review 7b-4, S1: when the changes
      // can't be read in full the step still runs, and its line says no copy was removed tonight.
      if (!scoped) {
        const copies = await import('@/lib/engineer/copies')
        const old = await copies.oldCopies().catch(() => null)
        if (old === null || old.length) await step('Read connections · old copies', () => copies.removeOldCopies())
      }
    }

    // 5. Every exec reports.
    for (const p of products) {
      const { count: customers } = await db().from('customers').select('id', { count: 'exact', head: true }).eq('product_id', p.id)
      for (const exec of PRODUCT_REPORTS) {
        if (exec === 'cto' && p.repo_paths.length === 0) continue
        if (exec === 'cx' && !customers) continue
        if (exec === 'data' && !connected.some(c => c.id === p.id)) continue
        await step(`${EXECS[exec].title} report · ${p.name}`, async () => {
          // No news since the last report: no AI call, and nothing to read in the morning.
          if (!(await shouldReport(exec, p.id, p.repo_paths))) return NOTHING_NEW
          const { report } = await writeReport({ exec, productId: p.id, nightId, signal, budgetUsd: runBudget })
          return report.headline
        }, exec)
      }
    }
    for (const exec of scoped ? [] : PORTFOLIO_REPORTS) {
      await step(`${EXECS[exec].title} report · portfolio`, async () => {
        if (!(await shouldReport(exec, null, []))) return NOTHING_NEW
        const { report } = await writeReport({ exec, productId: null, nightId, signal, budgetUsd: runBudget })
        return report.headline
      }, exec)
    }

    // 6. Work the execs handed each other, and moves they decided to make.
    await runQueuedTasks(nightId, step, signal, runBudget, scoped ? opts.onlyProducts : undefined, paidOff, log, async () => { await save() }, refusedTonight)

    // What the team remembers (7c-4, D109): once a week, on a full night, one Myra call picks by id
    // which waiting findings each seat should keep; code makes the card, which waits for your Apply.
    // No call when no finding waits. The log says code's count only (the brief reads the log).
    if ((!scoped || opts.memory) && await import('@/lib/company/memory').then(m => m.proposalDue()).catch(() => false)) {
      await step('Chief of Staff · what the team remembers', async stepSignal => {
        const { proposeMemory } = await import('@/lib/company/memory')
        const made = await proposeMemory(stepSignal)
        return made.proposal ? `${made.changes} change${made.changes === 1 ? '' : 's'} wait for you in Needs you` : 'Nothing to change this week'
      }, 'chief_of_staff')
    }

    // 7. The AI Engineer (7b-2, D99): last, so the plan's usage window goes to every other seat
    // first. It takes only a change you started (queued by your click): never one of its own.
    // Skipped on Away and Pause nights (they end above), when it is off, and at its limit.
    if (!scoped && await import('@/lib/engineer/changes').then(async m => (await m.changesIn(['queued'], 1)).length > 0)) {
      // The log line is code's own words from the outcome (review 7b-2, B3): the night's log goes
      // into the brief's prompt, and a run's reasons can hold what the agent chose. They stay on the card.
      await step('AI Engineer', async stepSignal => (await import('@/lib/engineer/run')).runNextForNight({ nightId, signal: stepSignal }), 'ai_engineer')
    }
  } catch (err) {
    if (!(err instanceof ShortNight)) {
      stopped = err instanceof StopNight ? err.message : describeFailure(err).message
      stopFault = err instanceof StopNight ? err.fault : faultOf(err) ?? undefined
      stopCause = err instanceof StopNight ? err.cause : aiCauseOf(err) ?? undefined
      log.push({ at: nowIso(), step: 'Night shift', status: 'failed', detail: stopped, ...(stopFault ? { fault: stopFault } : {}), ...(stopCause ? { cause: stopCause } : {}) })
    }
  }

  // Calls MarkOS couldn't price are named, never shown as $0, so the brief can say so.
  if (opts.small !== 'pause') {
    await syncNight().catch(() => {})
    if (night.unknownCalls) {
      log.push({
        at: nowIso(), step: 'AI spend tonight', status: 'done',
        detail: `${spendLabel({ usd: night.spentUsd, unknownCalls: night.unknownCalls })}. The $${budget} cap counts only calls with a known price (API-equivalent); the ${NIGHT_ATTEMPTS}-call cap still limited the rest.`,
      })
      await save()
    }
  }

  // The seat breaker and the model card (Slice 4b-4): code only, at the end of a full night (it
  // checks the log itself for Paused, Away and a late start), before the brief, which carries its
  // lines. A test night scoped to some products runs it only when asked.
  let breakerLines: string[] = []
  if ((!scoped || opts.breaker) && !signal.aborted && !opts.small) {
    const { runBreaker } = await import('@/lib/company/breaker')
    breakerLines = (await runBreaker({ id: nightId, started_at: started.toISOString(), log }).catch(err => {
      console.error('[markos] the seat breaker could not run:', (err as Error).message)
      return { lines: [] as string[] }
    })).lines
  }

  // Countdowns (Slice 4b-5, D7): on a full night only (never Paused, Away or a late start), the
  // cap at 9 and the withdrawal of questions whose countdown you saw. Code only; nothing applied.
  if ((!scoped || opts.countdowns) && !signal.aborted && !opts.small) {
    const { fullNight } = await import('@/lib/company/breaker')
    if (fullNight(log)) {
      const { nightCountdowns } = await import('@/lib/company/decisions')
      await nightCountdowns().catch(err => console.error('[markos] could not check the countdowns:', (err as Error).message))
    }
  }

  // Trials (Slice 6a-3, D65, D66): a full night counts once toward each hired seat on trial that
  // was on from its start; a night stopped because the AI provider failed doesn't count. A trial
  // whose nights are up gets its day-14 card. Code only; nothing is answered.
  if ((!scoped || opts.trials) && !signal.aborted && !opts.small) {
    const { nightKey, trialNight } = await import('@/lib/company/breaker')
    try {
      // Counted by calendar night (the 07:00 it belongs to), never by night row.
      if (trialNight(log)) { const { countTrialNights } = await import('@/lib/company/seats'); await countTrialNights(nightKey(firstStartedAt), trialSeatsAtStart) }
      const { trialDueCards } = await import('@/lib/company/hiring')
      await trialDueCards()
      // The trials' last nights moved with tonight's count: the calendar file follows (7c-1). Never throws.
      await import('@/lib/company/calendar-file').then(c => c.refreshCalendarFile())
    } catch (err) { console.error('[markos] could not count the trials:', (err as Error).message) }
  }

  // The scorecard (Slice 6a-5, D53): on a full night, every approved number reruns, read only,
  // through data.ts at 0 AI calls. Never on a Paused or Away night.
  if ((!scoped || opts.scorecard) && !signal.aborted && !opts.small) {
    const { fullNight } = await import('@/lib/company/breaker')
    if (fullNight(log)) {
      const { rerunScorecards } = await import('@/lib/company/scorecard')
      await rerunScorecards().catch(err => console.error('[markos] could not rerun the scorecard:', (err as Error).message))
    }
  }

  // 6. The morning brief — written even after a short night, so the founder
  //    always wakes up to an honest account.
  let brief: MorningBrief | null = null
  /** A night that carried on with this computer's model says so in its brief (F1). */
  const madeOn = (b: MorningBrief): MorningBrief => fallback
    ? { ...b, overnight: [{ product: null, summary: `${madeOnLine(fallback)}${fallbackAt ? ` at ${hhmm(fallbackAt)}` : ''}.` }, ...b.overnight] }
    : b
  if (!signal.aborted && opts.small === 'pause') {
    // Paused: no model call, not even for the brief.
    brief = pausedBrief(log)
    await save({ brief })
  } else if (!signal.aborted && stopFault === 'provider') {
    // The AI isn't answering (D29, or the plan ran out): the brief is written by code.
    brief = madeOn(fallbackBrief(log, stopped ?? 'Your AI isn’t answering'))
    await save({ paused_reason: stopped, brief })
  } else if (!signal.aborted) {
    try {
      await save({ paused_reason: stopped })
      // In the fallback the brief is written by this computer's model too, under the same rules.
      // The brief runs outside the night's call and dollar caps (one call is kept for it), but
      // never past the billed cap: at $0, or with the cap reached, a billed brief is refused and
      // the brief below is written by code (review 4a, the $0 cap).
      await syncNight().catch(() => undefined)
      const briefScope = spendScope({ scope: 'night', capBilledUsd: billedCap, messages: { billed: `Tonight's $${billedCap} cap on billed AI was reached.` } })
      // The night's billed spend counts only when the brief itself would be billed: a brief on the
      // Claude plan or this computer is still written by its AI after other seats' paid keys
      // reached the cap. At $0 a billed brief is refused either way (reserveBilled).
      briefScope.billedUsd = billedRef(fallback ?? seatModel('chief_of_staff')) ? night.billedUsd : 0
      // V8 (6a-1): the brief, and the clean-decisions call inside it, wait for a place like every
      // night step, so on this computer an ask typed during the brief waits only for it and two
      // calls never run at once. Not one Stop it moves aside (no preempt); its spend scope and the
      // call kept for it are unchanged. It is a place of the night's own (lowest) priority.
      brief = await inScope(() => withPlace({ name: 'Morning brief', seat: 'chief_of_staff', origin: 'night', signal },
        () => withSpend(briefScope, () => writeBrief(nightId))))
      if (fallback) {
        brief = madeOn(brief)
        await nightRow().update({ brief })
      }
    } catch (err) {
      // Only the brief was refused by the billed cap: the night itself wasn't cut short.
      const onlyBrief = !stopped && err instanceof CapReached && err.cap === 'dollars'
      brief = madeOn(fallbackBrief(log, stopped ?? describeFailure(err).message, { onlyBrief }))
      await nightRow().update({ brief })
    }
  }

  // The breaker's lines ("Analytics failed two nights running") go first among the brief's risks,
  // written by code whoever wrote the rest.
  if (brief && breakerLines.length) {
    brief = { ...brief, risks: [...breakerLines, ...(brief.risks ?? []).filter(r => !breakerLines.includes(r))] }
    await nightRow().update({ brief })
  }

  const failed = log.filter(l => l.status === 'failed').length
  // A night that lost its claim (LeaseLost) writes nothing: the fenced save changes no row.
  await save({
    status: signal.aborted ? 'cancelled' : stopped ? 'partial' : failed ? 'partial' : 'completed',
    paused_reason: stopped,
    finished_at: nowIso(),
    lease_until: null,
  })
  // The event log keeps 30 days; never fails the night.
  await purgeOldEvents().catch(() => 0)
  if (brief) {
    await notify(null, { type: 'brief', title: 'Your morning brief is ready', message: brief.headline, actionUrl: hrefFor('today') })
    // The morning brief by email, if you turned it on (scheduled nights only). It catches
    // everything itself and records its outcome; it never fails or changes the night.
    await sendMorningEmail(nightId).catch(() => null)
  }
}

/** What an interrupted night's brief says when it can only be written by code. */
export const stoppedLine = (at: Date) => `Last night stopped at ${hhmm(at)} when MarkOS closed.`

/**
 * Slice 4b-1, part 3: after the lease sweep marked nights interrupted (MarkOS closed mid-night).
 * The latest one that ran on the schedule (or was itself a resumed night) is picked up:
 *   - before the next 07:00 after it started: a resumed night starts, carrying over every step it
 *     finished, so the brief covers both;
 *   - after that: no AI work, only a brief written by code that says when it stopped.
 * Never while Paused, Away or under a restore hold, and never in a server started only to post
 * (lib/company/leases.ts mayWake). A night a restore failed is never one the sweep marks, so a
 * restored row can't start a resumed night. Returns what it did.
 */
export async function pickUpInterruptedNight(
  interrupted: Array<{ id: string; trigger: string | null; started_at: string | null }>,
  at: Date = now(),
  start: (trigger: 'resume', opts: { resumedFrom: string }) => Promise<string> = startNight,
): Promise<'resumed' | 'brief' | null> {
  const { mayWake } = await import('@/lib/company/leases')
  const latest = interrupted.filter(n => n.trigger === 'schedule' || n.trigger === 'resume')
    .sort((a, b) => Date.parse(b.started_at ?? '') - Date.parse(a.started_at ?? ''))[0]
  if (!latest?.started_at) return null
  const startedAt = new Date(latest.started_at)
  // An interrupted night from days ago is history, not something to pick up.
  if (at.getTime() - startedAt.getTime() > DAY) return null
  const { restoredMarkerPath } = await import('@/lib/company/boot')
  const fs = await import('node:fs')
  if (fs.existsSync(restoredMarkerPath())) return null
  const hold = await holdState(at)
  if (hold.hold.kind !== 'none') return null
  const { data: row } = await db().from('nights').select('log, brief').eq('id', latest.id).maybeSingle()
  const log = (row?.log ?? []) as LogEntry[]
  const lastAt = log.at(-1)?.at ? new Date(log.at(-1)!.at) : startedAt
  if (at.getTime() < nextMorning(startedAt, MORNING_HOUR).getTime()) {
    // AI work starts only in a server that may start work by itself (not Paused, not the post check).
    if (!mayWake()) return null
    await start('resume', { resumedFrom: latest.id })
    return 'resumed'
  }
  if (row?.brief) return null
  const brief = fallbackBrief(log, stoppedLine(lastAt))
  await db().from('nights').update({ brief }).eq('id', latest.id).eq('status', 'failed')
  await notify(null, { type: 'brief', title: 'Your morning brief is ready', message: brief.headline, actionUrl: hrefFor('today') })
  return 'brief'
}

/**
 * A task the night writes for itself (Data, Prospecting), inside its step. Checked for Stop just
 * before and just after the write: a Stop that lands while it is written cancels the new task, so
 * a stopped night leaves nothing queued (closes review 4a's last Stop window).
 */
/**
 * One task inside a night step. A task that came back with nothing usable (D13) fails the step
 * with NOTHING_USABLE, so the night's log says `fault: 'seat'`: what the seat breaker counts
 * (Slice 4b-4). executeTask itself doesn't throw for it (a daytime task just ends failed).
 */
export async function runTask(id: string, signal: AbortSignal, opts: { budgetUsd?: number } = {}): Promise<void> {
  const end = await executeTask(id, signal, opts)
  if (end === 'failed') throw new Error(NOTHING_USABLE)
  // Not run, or someone else moved it (cancelled, re-claimed, moved aside): never logged as done.
  if (end === null && !signal.aborted) throw new TaskNotRun()
}

/**
 * What the night logs for a step the plan held back: moved for room, moved because its seat is at
 * its night limit (5b-4), or, for a repeat whose period ends tonight, skipped for this period.
 */
export function movedText(held: Pick<PlanStep, 'kind' | 'keeps' | 'why'>): string {
  const ends = held.kind === 'repeat' && held.keeps === false
  if (held.why) return ends ? `${held.why.replace(`${MOVED}: `, '')}, so this run is skipped; it repeats as usual` : held.why
  return ends ? REPEAT_SKIPPED : MOVED
}

/** The night's step for a task that didn't run (it was cancelled, moved or claimed elsewhere). */
export const NOT_RUN = 'Not run: the task was cancelled or moved before it finished.'
class TaskNotRun extends Error { constructor(message = NOT_RUN) { super(message); this.name = 'TaskNotRun' } }
/** The night's step when an earlier night's task for it is still open and not in the queue (waiting for a reset, or running). */
export const STILL_OPEN = 'Not run: an earlier night’s task for this is still open, so no second one was written.'

/**
 * The night's own task for a step that writes one (Data, Prospecting), 5b review: an earlier
 * night's task for the same seat and product that is still open is used again, never a second
 * one. Without this, a seat limit below one task left one more queued task per product every
 * night (each night's new task used the limit, so the older one was skipped and stayed queued),
 * until they filled the night's 20 places ahead of your stopped asks. A queued one runs tonight
 * (stamped with tonight's night); one waiting for a time still ahead, or running, is left alone
 * and the step is skipped. A queue that can't be read writes a new task, as before.
 */
export async function ownNightTask(signal: AbortSignal, row: Parameters<typeof createTasks>[0][number] & { productId: string; nightId: string }): Promise<string> {
  if (signal.aborted) throw new StopNight('Stopped by you.', 'stopped')
  const { data: open, error } = await db().from('tasks').select('id, status, lease_until').eq('origin', 'night').eq('exec', row.exec).eq('product_id', row.productId)
    .is('parent_id', null).in('status', [...OPEN_STATUSES]).order('created_at').order('id').limit(1)
  if (error) console.error('[night] could not read the open tasks:', error.message)
  const earlier = open?.[0] as { id: string; status: string; lease_until: string | null } | undefined
  if (!earlier) return nightTask(signal, row)
  // V4 (6a-1): a task of its own still marked running whose lease ran out was cut off (MarkOS
  // stopped mid-step). It goes back in the queue through the existing lease sweep, as boot would
  // do, and is used again here. A live running task, or one waiting (perhaps for a weekly plan
  // reset days away), is left alone and the step is skipped.
  if (earlier.status === 'running' && (!earlier.lease_until || Date.parse(earlier.lease_until) < nowMs())) {
    const { recoverItems } = await import('@/lib/company/work')
    const back = await recoverItems(nowMs()).catch(err => { console.error('[night] could not requeue an interrupted task:', (err as Error).message); return [] })
    if (back.some(t => t.id === earlier.id)) earlier.status = 'queued'
  }
  if (earlier.status !== 'queued') throw new TaskNotRun(STILL_OPEN)
  await db().from('tasks').update({ night_id: row.nightId }).eq('id', earlier.id).eq('status', 'queued')
  return earlier.id as string
}

export async function nightTask(signal: AbortSignal, row: Parameters<typeof createTasks>[0][number]): Promise<string> {
  if (signal.aborted) throw new StopNight('Stopped by you.', 'stopped')
  const [id] = await createTasks([row])
  if (signal.aborted) {
    await setStatus(id, 'queued', 'cancelled', { by: 'cancel', patch: { error_message: 'Stopped by you.', finished_at: nowIso() } }).catch(() => false)
    throw new StopNight('Stopped by you.', 'stopped')
  }
  return id
}

/** The night log's one line for queued work whose seat's paid key is off at $0 (round 3). */
export const WAITING_STEP = 'Queued work on a paid key'

/** The seats that report on the whole portfolio each full night (3b-5: the COO's report is gone). */
export const PORTFOLIO_REPORTS: readonly ExecKey[] = ['cfo']
/** Each product's reports, in the night's order (7a-1: Quality checks retired, so no QA report). */
export const PRODUCT_REPORTS: readonly ExecKey[] = ['data', 'cpo', 'cto', 'cmo', 'sales', 'cx']

/**
 * What the CMO's team does for one product tonight. Waits for each run to finish. `stepSignal` is
 * the step's own (Turn off of Marketing aborts it, in this process): the waits follow it.
 */
async function marketingPass(p: PortfolioProduct, signal: AbortSignal, stepSignal: AbortSignal = signal): Promise<string> {
  const supabase = db()
  const { data: brain } = await supabase.from('product_brains').select('strategy_status').eq('product_id', p.id).maybeSingle()
  const status = brain?.strategy_status ?? 'none'

  if (status === 'none') {
    const runId = await startLaunch(p.id, { signal })
    const run = await waitForRun(runId, stepSignal)
    return run === 'awaiting_approval' ? 'Research and a strategy draft are ready for your approval' : `Planning ${run}`
  }
  if (status === 'draft') return 'Waiting for you to approve the strategy — nothing else runs until then'

  const done: string[] = []
  // A run that fails or is refused doesn't count as done (round 3 of review 4a): the others still
  // run, then the step fails (or, when every one was refused at $0, is skipped), so the product's
  // last_deep_night is left alone and it keeps its place.
  const failed: Array<{ agent: string; err: unknown }> = []
  const run = async (agent: 'content' | 'search' | 'distribution', opts: { platforms?: Platform[] } = {}) => {
    try {
      // Nothing new starts once you pressed Stop (round 5).
      if (signal.aborted) throw new StopNight('Stopped by you.', 'stopped')
      done.push(`${agent} ${await waitForRun(await startAgentRun(p.id, agent, opts), stepSignal)}`)
    } catch (err) {
      // Stop (round 4): no further run starts once you pressed Stop, and the pass isn't waited on.
      // Marketing turned off (5a review, round 2): the same, and the step reads skipped.
      if (signal.aborted || err instanceof StopNight || isSeatOff(err)) throw err
      if (err instanceof ProviderError && err.kind === 'usage_limit') throw err
      // Marketing reached its night limit (5b-4): the rest of the pass waits for tomorrow night.
      if (err instanceof CapReached && err.scope === 'seat') throw err
      failed.push({ agent, err })
    }
  }
  const { count: upcoming } = await supabase.from('content_items').select('id', { count: 'exact', head: true })
    .eq('product_id', p.id).in('status', ['draft', 'approved']).gte('scheduled_at', nowIso())
  // Partly written content (6a-1): the platforms the last calendar left unwritten are written
  // first, and only they, however many posts are ahead; the written calendars stay.
  const missing = await missingPlatforms(p.id)
  if (missing.length) await run('content', { platforms: missing })
  else if ((upcoming ?? 0) < 5) await run('content')
  for (const agent of ['search', 'distribution'] as const) {
    const { data: last } = await supabase.from('agent_outputs').select('created_at')
      .eq('product_id', p.id).eq('agent_name', agent).order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (!last || nowMs() - Date.parse(last.created_at as string) > 7 * DAY) await run(agent)
  }
  if (failed.length) {
    // Any part refused at $0: the pass is skipped with the reason (never failed), and still not
    // done, so it is planned again; a mixed pass (content on a paid key, search on the Claude plan)
    // keeps what the other parts did or why they failed after the reason (round 4 of review 4a).
    if (failed.some(f => zeroBilled(f.err))) {
      const rest = [...done, ...failed.filter(f => !zeroBilled(f.err)).map(f => `${f.agent} ${(f.err as Error).message}`)]
      throw new CapReached('dollars', rest.length ? `${ZERO_BILLED} The rest of the pass: ${rest.join(', ')}.` : ZERO_BILLED, 'call')
    }
    throw new Error([...done, ...failed.map(f => `${f.agent} ${(f.err as Error).message}`)].join(', '))
  }
  return done.length ? done.join(', ') : 'Calendar is full and research is fresh — nothing to redo'
}

/**
 * A run cancelled because Marketing is off (turned off here, or in another process) is never a
 * done step (5a review, round 2): SeatOff is thrown, so the step reads skipped and the product's
 * last_deep_night is left alone, and it keeps its place.
 */
async function throwIfMarketingOff(signal: AbortSignal): Promise<void> {
  if (isSeatOff(signal.reason)) throw signal.reason
  const cmo = (await listSeatsNow()).find(s => s.key === 'cmo')
  if (cmo && !isWorking(cmo)) throw new SeatOff('cmo', cmo.tripped_at ? TRIPPED_TEXT : turnedOffText(seatName('cmo') ?? 'Marketing'), !!cmo.tripped_at)
}

async function waitForRun(runId: string, signal: AbortSignal): Promise<string> {
  for (;;) {
    if (isSeatOff(signal.reason)) throw signal.reason
    const { data } = await db().from('agent_runs').select('status, error_message').eq('id', runId).single()
    const status = data?.status as string
    if (status === 'cancelled') { await throwIfMarketingOff(signal); return status }
    if (['completed', 'completed_with_warnings', 'awaiting_approval'].includes(status)) return status
    if (status === 'failed') {
      const message = (data?.error_message as string | null) ?? 'unknown'
      // Surface a usage-limit stop so the shift can pause instead of moving on.
      if (/usage limit/i.test(message)) throw new ProviderError(message, 'usage_limit')
      // A failed run is never reported as done (round 3): refused at $0, or failed.
      if (message.includes(ZERO_BILLED)) throw new CapReached('dollars', ZERO_BILLED, 'call')
      // Stopped by Marketing's night limit (5b-4): the step reads skipped with the limit's line.
      if (isLimitText(message)) throw new CapReached('attempts', message, 'seat')
      throw new Error(`failed (${message})`)
    }
    try { await sleepUntil(nowMs() + 5000, signal) } catch (err) { if (isSeatOff(signal.reason)) throw signal.reason; throw err }
  }
}

async function runQueuedTasks(
  nightId: string,
  step: (name: string, fn: (stepSignal: AbortSignal) => Promise<string | void>, seat?: TeamKey, opts?: { origin?: string | null; preemptible?: boolean; mine?: boolean }) => Promise<unknown>,
  signal: AbortSignal,
  runBudget: number,
  onlyProducts: string[] | undefined,
  paidOff: (seat: TeamKey) => boolean,
  log: LogEntry[],
  save: () => Promise<void>,
  refusedTonight: Set<string>,
) {
  // The founder's own to-dos are tracked, never executed by an agent. A repeat's task left queued
  // (a cap stopped its step) runs only while its repeat is active: never after you paused or
  // deleted it, or a restore held it (review 4a, S2), and it never takes the place of other work.
  // Work for a seat on a paid key while billed AI is at $0 takes none of tonight's 20 places
  // (round 3). Your own asks, and the work handed on from them, wait in the queue; anything else
  // (hand-offs from the team, customer conversations, a repeat's leftover) is cancelled with the
  // reason, and a repeat gives back its claim (round 4). An ask of yours refused tonight by a paid
  // search or shape model isn't tried again tonight.
  const { cancelRefusedQueued, queuedForNight } = await import('@/lib/company/routines')
  let waiting = 0
  const toCancel: QueuedTask[] = []
  const runnable = await queuedForNight(onlyProducts, 20, t => {
    if (refusedTonight.has(t.id)) return true
    const work = profileFor(t.exec as string)
    const off = !!work && paidOff(work.key)
    if (off && (t.root_origin === 'founder' || t.root_unread)) waiting++
    else if (off) toCancel.push(t)
    return off
  })
  const cancelled = await cancelRefusedQueued(toCancel, ZERO_BILLED)
  if (waiting || cancelled) {
    const parts = [
      ...(waiting ? [waiting === 1 ? 'One of your asks waits for a paid key' : `${waiting} of your asks wait for a paid key`] : []),
      ...(cancelled ? [cancelled === 1 ? 'one other queued task was cancelled' : `${cancelled} other queued tasks were cancelled`] : []),
    ]
    const detail = `${parts.join('; ')}: ${ZERO_BILLED}`
    const at = log.findIndex(l => l.step === WAITING_STEP)
    if (at < 0) log.push({ at: nowIso(), step: WAITING_STEP, status: 'skipped', detail })
    else if (cancelled) log[at] = { ...log[at], detail }
    await save()
  }
  // Your asks' and decisions' work first, then repeats, then the team's own (Slice 4b-2, the same
  // order as the scheduler's); then by each task's priority; then oldest first.
  const order = { high: 0, normal: 1, low: 2 } as const
  const rank = (t: QueuedTask) => priorityOf('task', t.root_origin ?? t.origin)
  const sorted = runnable.sort((a, b) => rank(a) - rank(b) || order[a.priority as keyof typeof order] - order[b.priority as keyof typeof order])
  const run = async (t: QueuedTask) => {
    const work = profileFor(t.exec as string)
    const name = `${work?.title ?? t.exec} · ${String(t.task).slice(0, 60)}`
    await step(name, async stepSignal => {
      await db().from('tasks').update({ night_id: nightId }).eq('id', t.id)
      try {
        await runTask(t.id as string, stepSignal, { budgetUsd: runBudget })
      } catch (err) {
        if (zeroBilled(err)) refusedTonight.add(t.id)
        throw err
      }
    }, work?.key, { origin: t.root_origin ?? t.origin, preemptible: true, mine: yoursQueued(t) })
    const last = log[log.length - 1]
    return last?.step === name && last.detail === MOVED_ASIDE
  }
  const movedAside: QueuedTask[] = []
  for (const t of sorted) if (await run(t)) movedAside.push(t)
  // Work moved aside for your ask (Stop it) runs again once, after the rest of tonight's queue. If
  // it is moved aside again it stays queued for the next run.
  for (const t of movedAside) await run(t)
}

function sleepUntil(at: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new StopNight('Stopped by you.', 'stopped'))
    const t = setTimeout(resolve, Math.max(0, at - nowMs()))
    signal.addEventListener('abort', () => { clearTimeout(t); reject(new StopNight('Stopped by you.', 'stopped')) }, { once: true })
  })
}

/** When even the brief can't be written (e.g. the usage limit), the founder still gets the facts. */
/** The brief of a Paused night, written by code. */
export function pausedBrief(log: LogEntry[]): MorningBrief {
  const done = log.filter(l => l.status === 'done' && l.step !== 'Paused')
  return {
    headline: 'Paused: the team didn’t work tonight',
    the_one_thing: { product: null, focus: 'Press Resume when you want the team working again', why: 'While Paused no AI runs and nothing is sent.' },
    moves: [],
    top_decisions: [],
    overnight: done.slice(-12).map(l => ({ product: null, summary: `${l.step}${l.detail ? ` — ${l.detail}` : ''}` })),
    per_product: [],
    risks: log.filter(l => l.status === 'failed').map(l => `${l.step}: ${l.detail ?? 'failed'}`),
    today_focus: ['Resume when you are ready; the full night runs next time.'],
  }
}

/** onlyBrief: the night ran; only the brief's AI call was refused (the billed cap), so it isn't called cut short. */
export function fallbackBrief(log: LogEntry[], reason: string, opts: { onlyBrief?: boolean } = {}): MorningBrief {
  const done = log.filter(l => l.status === 'done')
  // A step whose last entry is 'skipped' never ran (a wait that ended in a re-run has a later entry).
  const skipped = [...new Map(log.map(l => [l.step, l])).values()].filter(l => l.status === 'skipped')
  return {
    headline: opts.onlyBrief ? `This brief was written by MarkOS itself, without an AI: ${reason}` : `The night shift was cut short: ${reason}`,
    the_one_thing: opts.onlyBrief
      ? { product: null, focus: 'Read what the night did below', why: reason }
      : { product: null, focus: 'Fix what stopped the night shift', why: reason },
    moves: [],
    top_decisions: [],
    overnight: done.slice(-12).map(l => ({ product: null, summary: `${l.step}${l.detail ? ` — ${l.detail}` : ''}` })),
    per_product: [],
    risks: [
      ...log.filter(l => l.status === 'failed').map(l => `${l.step}: ${l.detail ?? 'failed'}`),
      ...skipped.map(l => `${l.step}: ${l.detail ?? 'skipped'}`),
    ],
    today_focus: ['Open the exec reports below for what did finish.'],
  }
}
