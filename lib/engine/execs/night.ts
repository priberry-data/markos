import { db } from '@/lib/db'
import { now, nowIso, nowMs } from '@/lib/utils/clock'
import { AGENT_KEYS, modelFor, teamDefault } from '@/lib/llm/models'
import { ProviderError } from '@/lib/llm/types'
import { startJob } from '@/lib/utils/jobs'
import { holdState } from '@/lib/company/controls'
import { CapReached, ZERO_BILLED, billedRef, spendCapHit, spendScope, withNight, withSpend } from '@/lib/company/call'
import { DEFAULT_BILLED_USD, billedCapFrom, billedUsd, isLocalModel, modelPriceUnknown, spendLabel, summariseSpend } from '@/lib/company/spend'
import { describeFailure, startAgentRun, startLaunch } from '../orchestrator'
import { notify } from '../store'
import type { ExecKey, MorningBrief } from '../schemas'
import { writeBrief } from './chief-of-staff'
import { applyModelSettings, portfolio, type PortfolioProduct } from './context'
import { runIntake } from './intake'
import { writeReport } from './report'
import { shouldReport } from './news'
import { createTasks, executeTask, zeroBilled } from './tasks'
import { runChecks } from './qa'
import { draftOutreach } from './customers'
import { purgeOldEvents } from '@/lib/company/events'
import { aiCauseOf, faultOf, hhmm, type Fault } from '@/lib/company/faults'
import { MADE_HERE, NEEDS_WEB, NEEDS_WEB_OR_FILES, madeOnLine, nextMorning, readyFallback } from '@/lib/company/fallback'
import { MOVED, REPEAT_SKIPPED } from '@/lib/company/planner'
import { seatModel, withFallback } from '@/lib/company/llm'
import type { QueuedTask } from '@/lib/company/routines'
import type { ModelRef } from '@/lib/llm/types'
import { refToString } from '@/lib/llm/models'
import { LocalOnlyRefused } from '@/lib/company/local'
import { EXECS } from './roster'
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
}
/** A step's seat: an exec key, or 'chief_of_staff'. */
type Seat = ExecKey | 'chief_of_staff'

/**
 * How small tonight is (design §9, Pause and Away):
 *   'pause'  Pause is on: code checks and a brief written by code. No AI call at all.
 *   'away'   a scheduled night while Away (dated, or 3 days without a visit): code checks and
 *            the brief. No intake, tasks, marketing, outreach or reports. The founder's own
 *            "Run night now" is a click, so it runs the full night.
 */
export type SmallNight = 'pause' | 'away' | null

export function smallNightFor(hold: Awaited<ReturnType<typeof holdState>>, trigger: 'schedule' | 'manual'): SmallNight {
  if (hold.hold.kind === 'paused') return 'pause'
  if (trigger === 'schedule' && hold.holdsSends) return 'away'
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
 */
export async function startNight(trigger: 'schedule' | 'manual' = 'manual', opts: { onlyProducts?: string[]; budgets?: NightBudgets; routines?: boolean } = {}): Promise<string> {
  // Decided before the row is written, so a Paused night is a small night, never a refusal that
  // leaves a row stuck at "running" (which would block every later night).
  const small = smallNightFor(await holdState(), trigger)
  // The check for a running night and the insert are one locked step in the database, so two
  // starts at once (the schedule and Run now) make one night.
  const { data, error } = await db().rpc('markos_start_night', { p_trigger: trigger })
  if (error) throw new Error(`Could not start the night shift: ${error.message}`)
  const { id, created } = data as { id: string; created: boolean }
  if (!created) return id
  startJob(`night:${id}`, signal => runNight(id, signal, { ...opts, small }), { allowWhilePaused: small === 'pause' })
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

export async function runNight(nightId: string, signal: AbortSignal, opts: { onlyProducts?: string[]; small?: SmallNight; budgets?: NightBudgets; routines?: boolean } = {}) {
  // Every AI call in here carries the night's id on its call event (What happened counts them).
  return withNight(nightId, () => runNightSteps(nightId, signal, opts))
}

async function runNightSteps(nightId: string, signal: AbortSignal, opts: { onlyProducts?: string[]; small?: SmallNight; budgets?: NightBudgets; routines?: boolean }) {
  const scoped = Boolean(opts.onlyProducts?.length)
  const supabase = db()
  const started = now()
  const log: LogEntry[] = []
  const { data: profile } = await supabase.from('profiles').select('night_budget_usd, run_budget_usd, night_billed_usd').eq('id', 1).maybeSingle()
  const budget = opts.budgets?.nightUsd ?? Number(profile?.night_budget_usd ?? 20)
  /** Billed per call (API keys), apart from the API-equivalent cap above (F3). Null in Settings: $5. */
  // A blank field is $5; a value that isn't a finite number is $0 (billedCapFrom), never "no cap".
  const billedCap = billedCapFrom(opts.budgets?.billedUsd ?? profile?.night_billed_usd)
  const attemptCap = opts.budgets?.attempts ?? NIGHT_ATTEMPTS
  /** Each night task and report gets the same per-run cap as a marketing run. */
  const runBudget = opts.budgets?.runUsd ?? Number(profile?.run_budget_usd ?? 1)

  const save = (fields: Record<string, unknown> = {}) =>
    supabase.from('nights').update({ log, ...fields }).eq('id', nightId).then(({ error }) => {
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
  const paidOff = (seat: ExecKey) => !(billedCap > 0) && !fallback && billedRef(seatModel(seat))
  const inScope = <T>(fn: () => Promise<T>) => (fallback ? withFallback(fallback, fn) : fn())
  /** Your asks refused at $0 tonight (a paid search or shape model): not tried again tonight (round 4). */
  const refusedTonight = new Set<string>()

  /**
   * Run one step; usage limits wait for the reset when that's before morning. needsWeb: a step
   * the fallback skips (D24), checked on every attempt, so a plan that runs out in the middle of
   * the step doesn't re-run it on this computer's model. Resolves true when the step finished.
   */
  const step = async (name: string, fn: () => Promise<string | void>, seat?: Seat, opts: { needsWeb?: boolean } = {}): Promise<boolean> => {
    if (signal.aborted) throw new StopNight('Stopped by you.', 'stopped')
    await syncNight()
    const hit = spendCapHit(night, nowMs())
    if (hit) throw new StopNight(hit.message)
    for (;;) {
      if (fallback && opts.needsWeb) {
        log.push({ at: nowIso(), ...(seat ? { seat } : {}), step: name, status: 'skipped', detail: NEEDS_WEB, fault: 'provider' })
        await save()
        return false
      }
      // Per attempt, so a wait for a usage-limit reset isn't counted inside the step.
      const startedAt = nowIso()
      const entry = (status: LogEntry['status'], detail?: string): LogEntry => ({ at: nowIso(), startedAt, ...(seat ? { seat } : {}), step: name, status, detail })
      try {
        const detail = await inScope(() => withSpend(night, fn))
        const made = fallback ? MADE_HERE : ''
        log.push(entry('done', detail ? `${detail}${made ? ` ${made}` : ''}` : made || undefined))
        await save()
        providerRun = 0
        firstCause = null
        return true
      } catch (err) {
        // Stopped by you in the middle of this step: logged as stopped, never as failed (round 5).
        if (signal.aborted) { log.push(entry('skipped', 'Stopped by you.')); await save(); throw new StopNight('Stopped by you.', 'stopped') }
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
        const stamped = (status: LogEntry['status'], detail?: string): LogEntry => ({ ...entry(status, detail), ...(fault ? { fault } : {}), ...(cause ? { cause } : {}) })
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
            log.push(stamped('skipped', `Claude Code reached the Claude plan’s usage limit${when}. This team runs on another AI, so just this step is skipped (an instruction you queued stays queued for the next run); the rest of the night goes on.`))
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
    const movedStep = async (key: string, name: string, seat: ExecKey) => {
      const held = moved.get(key)
      if (!held) return false
      log.push({ at: nowIso(), seat, step: name, status: 'skipped', detail: held.kind === 'repeat' && held.keeps === false ? REPEAT_SKIPPED : MOVED })
      await save()
      return true
    }
    // A step the plan marked refused (its seat is on a paid key, billed AI is at $0): logged as
    // skipped before any task is written, so nothing piles up in the queue (round 3 of review 4a).
    const refusedPlan = new Set(plan.steps.filter(s => s.refused).map(s => s.key))
    const refusedStep = async (key: string | null, name: string, seat: ExecKey, bySeat = true) => {
      // Once the night has moved to the fallback model on this computer, no paid key is used, so
      // the plan's refused marks no longer apply (round 4).
      if (!(key !== null && refusedPlan.has(key) && !fallback) && !(bySeat && paidOff(seat))) return false
      log.push({ at: nowIso(), seat, step: name, status: 'skipped', detail: ZERO_BILLED })
      await save()
      return true
    }

    // 0. QA's live checks — code, no AI, so they run even when usage is tight.
    for (const p of products.filter(p => p.url)) {
      await step(`QA checks · ${p.name}`, async () => {
        const checks = await runChecks(p.id)
        const failing = checks.filter(c => !c.ok).length
        return `${checks.length} pages checked${failing ? `, ${failing} failing` : ', all up'}`
      }, 'qa')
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
      if (signal.aborted) throw new StopNight('Stopped by you.', 'stopped')
      const [id] = await createTasks([{
        exec: 'data', productId: c.id, origin: 'night', nightId,
        task: 'Compute this week’s core numbers: total users, new sign-ups this week vs last, active users this week, the main key action, and paying users and revenue this month if those tables exist. Exclude test and internal accounts, and say how.',
      }])
      await step(`Data · ${c.name}`, async () => { await executeTask(id, signal, { budgetUsd: runBudget }); return 'Core numbers computed from the database' }, 'data')
    }

    // 1. Learn any product the team hasn't read yet (a draft for the founder to confirm).
    for (const p of products.filter(p => p.intake_status === 'none')) {
      if (await movedStep(`intake:${p.id}`, `Intake · ${p.name}`, 'cpo')) continue
      await step(`Intake · ${p.name}`, async () => { await runIntake(p.id, signal); return 'Profile drafted — confirm it in Portfolio' }, 'cpo', { needsWeb: true })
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
        const seat = (EXECS[r.seat as ExecKey] ? r.seat : undefined) as ExecKey | undefined
        if (await movedStep(`repeat:${r.id}`, `Repeat · ${r.name}`, (seat ?? 'chief_of_staff') as ExecKey)) continue
        // Refused at $0: no period is claimed, so it runs once the cap allows (round 3).
        if (await refusedStep(`repeat:${r.id}`, `Repeat · ${r.name}`, (seat ?? 'chief_of_staff') as ExecKey, !!seat)) continue
        let taskId: string | null | undefined
        await step(`Repeat · ${r.name}`, async () => {
          if (taskId === undefined) taskId = await runRoutine(r, nightId, nightDate)
          if (!taskId) return 'Already ran in this period'
          try {
            await executeTask(taskId, signal, { budgetUsd: runBudget })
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
      if (await step(`Marketing · ${p.name}`, () => marketingPass(p, signal), 'cmo', { needsWeb: true })) {
        await supabase.from('products').update({ last_deep_night: nowIso() }).eq('id', p.id)
      } else {
        const last = log.at(-1)
        if (last?.step === `Marketing · ${p.name}` && last.status === 'skipped' && last.detail?.startsWith(ZERO_BILLED)) await skippedAtZero()
      }
      if (fallback) {
        await step(`Prospecting · ${p.name}`, async () => {}, 'sales', { needsWeb: true })
        continue
      }
      if (await refusedStep(null, `Prospecting · ${p.name}`, 'sales')) continue
      // Stopped: no task is written, so a stopped night leaves nothing queued (round 5).
      if (signal.aborted) throw new StopNight('Stopped by you.', 'stopped')
      const [prospecting] = await createTasks([{
        exec: 'sales', productId: p.id, origin: 'night', nightId,
        task: `Find up to 8 new organisations worth approaching for ${p.name} — design partners, customers, colleges, partners or communities, whichever fits its goals. Skip anyone already in the pipeline. Draft a short pitch for each.`,
      }])
      await step(`Prospecting · ${p.name}`, async () => {
        await executeTask(prospecting, signal, { budgetUsd: runBudget })
        return 'Prospects added to the pipeline'
      }, 'sales', { needsWeb: true })
    }

    // 4. The Customer team drafts this week's conversations, where there are customers.
    for (const p of products) {
      const { count } = await db().from('customers').select('id', { count: 'exact', head: true }).eq('product_id', p.id)
      if (count && !(await movedStep(`outreach:${p.id}`, `Customer outreach · ${p.name}`, 'cx'))) await step(`Customer outreach · ${p.name}`, async () => `${await draftOutreach(p.id, signal)} drafts for you to approve`, 'cx')
    }

    // 5. Every exec reports.
    for (const p of products) {
      const { count: customers } = await db().from('customers').select('id', { count: 'exact', head: true }).eq('product_id', p.id)
      for (const exec of ['data', 'qa', 'cpo', 'cto', 'cmo', 'sales', 'cx'] as ExecKey[]) {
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
        if (!(await shouldReport(exec, null, exec === 'platform' ? [process.cwd()] : []))) return NOTHING_NEW
        const { report } = await writeReport({ exec, productId: null, nightId, signal, budgetUsd: runBudget })
        return report.headline
      }, exec)
    }

    // 6. Work the execs handed each other, and moves they decided to make.
    await runQueuedTasks(nightId, step, signal, runBudget, scoped ? opts.onlyProducts : undefined, paidOff, log, async () => { await save() }, refusedTonight)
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
      brief = await inScope(() => withSpend(briefScope, () => writeBrief(nightId)))
      if (fallback) {
        brief = madeOn(brief)
        await supabase.from('nights').update({ brief }).eq('id', nightId)
      }
    } catch (err) {
      // Only the brief was refused by the billed cap: the night itself wasn't cut short.
      const onlyBrief = !stopped && err instanceof CapReached && err.cap === 'dollars'
      brief = madeOn(fallbackBrief(log, stopped ?? describeFailure(err).message, { onlyBrief }))
      await supabase.from('nights').update({ brief }).eq('id', nightId)
    }
  }

  const failed = log.filter(l => l.status === 'failed').length
  await save({
    status: signal.aborted ? 'cancelled' : stopped ? 'partial' : failed ? 'partial' : 'completed',
    paused_reason: stopped,
    finished_at: nowIso(),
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

/** The night log's one line for queued work whose seat's paid key is off at $0 (round 3). */
export const WAITING_STEP = 'Queued work on a paid key'

/** The seats that report on the whole portfolio each full night (3b-5: the COO's report is gone). */
export const PORTFOLIO_REPORTS: readonly ExecKey[] = ['cfo', 'platform']

/** What the CMO's team does for one product tonight. Waits for each run to finish. */
async function marketingPass(p: PortfolioProduct, signal: AbortSignal): Promise<string> {
  const supabase = db()
  const { data: brain } = await supabase.from('product_brains').select('strategy_status').eq('product_id', p.id).maybeSingle()
  const status = brain?.strategy_status ?? 'none'

  if (status === 'none') {
    const runId = await startLaunch(p.id)
    const run = await waitForRun(runId, signal)
    return run === 'awaiting_approval' ? 'Research and a strategy draft are ready for your approval' : `Planning ${run}`
  }
  if (status === 'draft') return 'Waiting for you to approve the strategy — nothing else runs until then'

  const done: string[] = []
  // A run that fails or is refused doesn't count as done (round 3 of review 4a): the others still
  // run, then the step fails (or, when every one was refused at $0, is skipped), so the product's
  // last_deep_night is left alone and it keeps its place.
  const failed: Array<{ agent: string; err: unknown }> = []
  const run = async (agent: 'content' | 'search' | 'distribution') => {
    try {
      // Nothing new starts once you pressed Stop (round 5).
      if (signal.aborted) throw new StopNight('Stopped by you.', 'stopped')
      done.push(`${agent} ${await waitForRun(await startAgentRun(p.id, agent), signal)}`)
    } catch (err) {
      // Stop (round 4): no further run starts once you pressed Stop, and the pass isn't waited on.
      if (signal.aborted || err instanceof StopNight) throw err
      if (err instanceof ProviderError && err.kind === 'usage_limit') throw err
      failed.push({ agent, err })
    }
  }
  const { count: upcoming } = await supabase.from('content_items').select('id', { count: 'exact', head: true })
    .eq('product_id', p.id).in('status', ['draft', 'approved']).gte('scheduled_at', nowIso())
  if ((upcoming ?? 0) < 5) await run('content')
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

async function waitForRun(runId: string, signal: AbortSignal): Promise<string> {
  for (;;) {
    const { data } = await db().from('agent_runs').select('status, error_message').eq('id', runId).single()
    const status = data?.status as string
    if (['completed', 'completed_with_warnings', 'awaiting_approval', 'cancelled'].includes(status)) return status
    if (status === 'failed') {
      const message = (data?.error_message as string | null) ?? 'unknown'
      // Surface a usage-limit stop so the shift can pause instead of moving on.
      if (/usage limit/i.test(message)) throw new ProviderError(message, 'usage_limit')
      // A failed run is never reported as done (round 3): refused at $0, or failed.
      if (message.includes(ZERO_BILLED)) throw new CapReached('dollars', ZERO_BILLED, 'call')
      throw new Error(`failed (${message})`)
    }
    await sleepUntil(nowMs() + 5000, signal)
  }
}

async function runQueuedTasks(
  nightId: string,
  step: (name: string, fn: () => Promise<string | void>, seat?: ExecKey) => Promise<unknown>,
  signal: AbortSignal,
  runBudget: number,
  onlyProducts: string[] | undefined,
  paidOff: (seat: ExecKey) => boolean,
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
    const off = !!EXECS[t.exec as ExecKey] && paidOff(t.exec as ExecKey)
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
  const order = { high: 0, normal: 1, low: 2 } as const
  for (const t of runnable.sort((a, b) => order[a.priority as keyof typeof order] - order[b.priority as keyof typeof order])) {
    await step(`${EXECS[t.exec as ExecKey]?.title ?? t.exec} · ${String(t.task).slice(0, 60)}`, async () => {
      await db().from('tasks').update({ night_id: nightId }).eq('id', t.id)
      try {
        await executeTask(t.id as string, signal, { budgetUsd: runBudget })
      } catch (err) {
        if (zeroBilled(err)) refusedTonight.add(t.id)
        throw err
      }
    }, (EXECS[t.exec as ExecKey] ? t.exec : undefined) as ExecKey | undefined)
  }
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
