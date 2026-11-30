import { db } from '@/lib/db'
import { now, nowIso, nowMs } from '@/lib/utils/clock'
import { AGENT_KEYS, modelFor, teamDefault } from '@/lib/llm/models'
import { ProviderError } from '@/lib/llm/types'
import { startJob } from '@/lib/utils/jobs'
import { holdState } from '@/lib/company/controls'
import { CapReached, spendCapHit, spendScope, withNight, withSpend } from '@/lib/company/call'
import { isLocalModel, modelPriceUnknown, spendLabel, summariseSpend } from '@/lib/company/spend'
import { describeFailure, startAgentRun, startLaunch } from '../orchestrator'
import { notify } from '../store'
import type { ExecKey, MorningBrief } from '../schemas'
import { writeBrief } from './chief-of-staff'
import { applyModelSettings, portfolio, type PortfolioProduct } from './context'
import { runIntake } from './intake'
import { writeReport } from './report'
import { shouldReport } from './news'
import { createTasks, executeTask } from './tasks'
import { runChecks } from './qa'
import { draftOutreach } from './customers'
import { purgeOldEvents } from '@/lib/company/events'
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
const DEEP_PER_NIGHT = 2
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
export type LogEntry = { at: string; startedAt?: string; seat?: string; step: string; status: 'done' | 'failed' | 'skipped'; detail?: string }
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
export interface NightBudgets { nightUsd?: number; runUsd?: number }

/**
 * onlyProducts: limit the shift to these products (used by tests; never touches the rest).
 * budgets: caps instead of Settings' (used by tests).
 */
export async function startNight(trigger: 'schedule' | 'manual' = 'manual', opts: { onlyProducts?: string[]; budgets?: NightBudgets } = {}): Promise<string> {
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

class StopNight extends Error {}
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

export async function runNight(nightId: string, signal: AbortSignal, opts: { onlyProducts?: string[]; small?: SmallNight; budgets?: NightBudgets } = {}) {
  // Every AI call in here carries the night's id on its call event (What happened counts them).
  return withNight(nightId, () => runNightSteps(nightId, signal, opts))
}

async function runNightSteps(nightId: string, signal: AbortSignal, opts: { onlyProducts?: string[]; small?: SmallNight; budgets?: NightBudgets }) {
  const scoped = Boolean(opts.onlyProducts?.length)
  const supabase = db()
  const started = now()
  const log: LogEntry[] = []
  const { data: profile } = await supabase.from('profiles').select('night_budget_usd, run_budget_usd').eq('id', 1).maybeSingle()
  const budget = opts.budgets?.nightUsd ?? Number(profile?.night_budget_usd ?? 20)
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
    return summariseSpend(data)
  }

  // The night's caps, checked before every AI call (lib/company/call.ts), not only between
  // steps: dollars (API-equivalent; a call whose price is unknown adds nothing), AI calls
  // (each provider attempt counts; one is kept for the brief, which runs outside the scope),
  // and minutes for an AI on this computer or one MarkOS can't price.
  const local = () => isLocalModel(teamDefault())
  // Any AI MarkOS can't price, the team's or one agent's, puts the night on the time limit too.
  const unpriced = () => modelPriceUnknown(teamDefault()) || AGENT_KEYS.some(k => modelPriceUnknown(modelFor(k)))
  const night = spendScope({
    scope: 'night', capUsd: budget, maxAttempts: NIGHT_ATTEMPTS - 1,
    messages: {
      dollars: `Tonight's usage cap ($${budget} API-equivalent) was reached.`,
      attempts: `Tonight's cap of ${NIGHT_ATTEMPTS} AI calls was reached. The rest waits for tomorrow night.`,
    },
  })
  /** Brings the scope up to date with what the database recorded (calls outside it count too). */
  const syncNight = async () => {
    const s = await spent()
    night.spentUsd = Math.max(night.spentUsd, s.usd)
    night.unknownCalls = Math.max(night.unknownCalls, s.unknownCalls)
    night.attempts = Math.max(night.attempts, await attemptsTonight())
    // The team's AI is known once a step has applied Settings; a time limit applies from the start.
    if (night.deadlineAt === undefined && (local() || unpriced())) {
      night.deadlineAt = started.getTime() + NIGHT_LOCAL_MINUTES * 60_000
      night.messages = {
        ...night.messages,
        minutes: local()
          ? `Tonight's ${NIGHT_HOURS}-hour limit for an AI on this computer was reached.`
          : `Tonight's ${NIGHT_HOURS}-hour limit was reached. This AI's price is unknown, so the dollar cap can't count it; the time limit and the ${NIGHT_ATTEMPTS}-call cap apply instead.`,
      }
    }
  }

  /** Run one step; usage limits wait for the reset when that's before morning. */
  const step = async (name: string, fn: () => Promise<string | void>, seat?: Seat) => {
    if (signal.aborted) throw new StopNight('Stopped by you.')
    await syncNight()
    const hit = spendCapHit(night, nowMs())
    if (hit) throw new StopNight(hit.message)
    for (;;) {
      // Per attempt, so a wait for a usage-limit reset isn't counted inside the step.
      const startedAt = nowIso()
      const entry = (status: LogEntry['status'], detail?: string): LogEntry => ({ at: nowIso(), startedAt, ...(seat ? { seat } : {}), step: name, status, detail })
      try {
        const detail = await withSpend(night, fn)
        log.push(entry('done', detail || undefined))
        await save()
        return
      } catch (err) {
        // A night cap reached in the middle of this step: the night stops here, cleanly.
        if (err instanceof CapReached && err.scope === 'night') throw new StopNight(err.message)
        if (err instanceof ProviderError && err.kind === 'usage_limit') {
          // Only Claude Code has a plan limit. When the team runs on another AI, Claude Code was only
          // lent its web searches (or an agent set apart on it): the rest of the night needs neither,
          // so just this step is skipped (a queued task stays in the queue) and the night goes on.
          await applyModelSettings()
          const team = teamDefault()
          if (team && team.provider !== 'claude-code') {
            const when = err.resetAt ? ` (it resets at ${err.resetAt.toLocaleTimeString()})` : ''
            log.push(entry('skipped', `Claude Code reached the Claude plan’s usage limit${when}. This team runs on another AI, so just this step is skipped (an instruction you queued stays queued for the next run); the rest of the night goes on.`))
            await save()
            return
          }
          const reset = err.resetAt
          const morning = now(); morning.setHours(MORNING_HOUR, 0, 0, 0)
          if (reset && reset < morning && reset > now()) {
            log.push(entry('skipped', `Usage limit — waiting until ${reset.toLocaleTimeString()}`))
            await save({ paused_reason: 'Waiting for the Claude plan’s usage limit to reset', resume_after: reset.toISOString() })
            await sleepUntil(reset.getTime() + 120_000, signal)
            await save({ paused_reason: null, resume_after: null })
            continue
          }
          throw new StopNight(describeFailure(err).message)
        }
        if (err instanceof ProviderError && (err.kind === 'auth' || err.kind === 'not_configured')) {
          throw new StopNight(err.message)
        }
        log.push(entry('failed', describeFailure(err).message))
        await save()
        return
      }
    }
  }

  let stopped: string | null = null
  try {
    const products = (await portfolio()).filter(p => (scoped ? opts.onlyProducts!.includes(p.id) : p.night_enabled))
    const plan = planNight(products)
    await save({ plan: plan.summary })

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
      const [id] = await createTasks([{
        exec: 'data', productId: c.id, origin: 'night', nightId,
        task: 'Compute this week’s core numbers: total users, new sign-ups this week vs last, active users this week, the main key action, and paying users and revenue this month if those tables exist. Exclude test and internal accounts, and say how.',
      }])
      await step(`Data · ${c.name}`, async () => { await executeTask(id, signal, { budgetUsd: runBudget }); return 'Core numbers computed from the database' }, 'data')
    }

    // 1. Learn any product the team hasn't read yet (a draft for the founder to confirm).
    for (const p of products.filter(p => p.intake_status === 'none')) {
      await step(`Intake · ${p.name}`, async () => { await runIntake(p.id, signal); return 'Profile drafted — confirm it in Portfolio' }, 'cpo')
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
    await runQueuedTasks(nightId, step, signal, runBudget, scoped ? opts.onlyProducts : undefined)

    // 3. Marketing work, rotating through the portfolio.
    for (const p of plan.deep) {
      await step(`Marketing · ${p.name}`, () => marketingPass(p, signal), 'cmo')
      await supabase.from('products').update({ last_deep_night: nowIso() }).eq('id', p.id)
      const [prospecting] = await createTasks([{
        exec: 'sales', productId: p.id, origin: 'night', nightId,
        task: `Find up to 8 new organisations worth approaching for ${p.name} — design partners, customers, colleges, partners or communities, whichever fits its goals. Skip anyone already in the pipeline. Draft a short pitch for each.`,
      }])
      await step(`Prospecting · ${p.name}`, async () => {
        await executeTask(prospecting, signal, { budgetUsd: runBudget })
        return 'Prospects added to the pipeline'
      }, 'sales')
    }

    // 4. The Customer team drafts this week's conversations, where there are customers.
    for (const p of products) {
      const { count } = await db().from('customers').select('id', { count: 'exact', head: true }).eq('product_id', p.id)
      if (count) await step(`Customer outreach · ${p.name}`, async () => `${await draftOutreach(p.id, signal)} drafts for you to approve`, 'cx')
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
    await runQueuedTasks(nightId, step, signal, runBudget, scoped ? opts.onlyProducts : undefined)
  } catch (err) {
    if (!(err instanceof ShortNight)) {
      stopped = err instanceof StopNight ? err.message : describeFailure(err).message
      log.push({ at: nowIso(), step: 'Night shift', status: 'failed', detail: stopped })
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
  if (!signal.aborted && opts.small === 'pause') {
    // Paused: no model call, not even for the brief.
    brief = pausedBrief(log)
    await save({ brief })
  } else if (!signal.aborted) {
    try {
      await save({ paused_reason: stopped })
      brief = await writeBrief(nightId)
    } catch (err) {
      brief = fallbackBrief(log, stopped ?? describeFailure(err).message)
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

/** The seats that report on the whole portfolio each full night (3b-5: the COO's report is gone). */
export const PORTFOLIO_REPORTS: readonly ExecKey[] = ['cfo', 'platform']

/** Which products get the expensive marketing pass tonight: longest-waiting first. */
export function planNight(products: PortfolioProduct[]) {
  const deep = [...products]
    .filter(p => p.intake_status !== 'none')
    .sort((a, b) => (a.last_deep_night ? Date.parse(a.last_deep_night) : 0) - (b.last_deep_night ? Date.parse(b.last_deep_night) : 0))
    .slice(0, DEEP_PER_NIGHT)
  return {
    deep,
    summary: [
      'QA live checks',
      ...products.filter(p => p.intake_status === 'none').map(p => `Intake: ${p.name}`),
      'Your queued instructions',
      ...deep.map(p => `Marketing + prospecting: ${p.name}`),
      `Reports: ${products.length} products + finance and MarkOS itself`,
      'Morning brief',
    ],
  }
}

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
  const { count: upcoming } = await supabase.from('content_items').select('id', { count: 'exact', head: true })
    .eq('product_id', p.id).in('status', ['draft', 'approved']).gte('scheduled_at', nowIso())
  if ((upcoming ?? 0) < 5) {
    done.push(`content ${await waitForRun(await startAgentRun(p.id, 'content'), signal)}`)
  }
  for (const agent of ['search', 'distribution'] as const) {
    const { data: last } = await supabase.from('agent_outputs').select('created_at')
      .eq('product_id', p.id).eq('agent_name', agent).order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (!last || nowMs() - Date.parse(last.created_at as string) > 7 * DAY) {
      done.push(`${agent} ${await waitForRun(await startAgentRun(p.id, agent), signal)}`)
    }
  }
  return done.length ? done.join(', ') : 'Calendar is full and research is fresh — nothing to redo'
}

async function waitForRun(runId: string, signal: AbortSignal): Promise<string> {
  for (;;) {
    const { data } = await db().from('agent_runs').select('status, error_message').eq('id', runId).single()
    const status = data?.status as string
    if (['completed', 'completed_with_warnings', 'awaiting_approval', 'cancelled'].includes(status)) return status
    if (status === 'failed') {
      // Surface a usage-limit stop so the shift can pause instead of moving on.
      if (/usage limit/i.test(data?.error_message ?? '')) throw new ProviderError(data!.error_message, 'usage_limit')
      return `failed (${data?.error_message ?? 'unknown'})`
    }
    await sleepUntil(nowMs() + 5000, signal)
  }
}

async function runQueuedTasks(
  nightId: string,
  step: (name: string, fn: () => Promise<string | void>, seat?: ExecKey) => Promise<void>,
  signal: AbortSignal,
  runBudget: number,
  onlyProducts?: string[],
) {
  // The founder's own to-dos are tracked, never executed by an agent.
  let q = db().from('tasks').select('id, exec, task, priority').eq('status', 'queued').neq('exec', 'founder')
  if (onlyProducts) q = q.in('product_id', onlyProducts)
  const { data: queued } = await q.order('created_at').limit(20)
  const order = { high: 0, normal: 1, low: 2 } as const
  for (const t of (queued ?? []).sort((a, b) => order[a.priority as keyof typeof order] - order[b.priority as keyof typeof order])) {
    await step(`${EXECS[t.exec as ExecKey]?.title ?? t.exec} · ${String(t.task).slice(0, 60)}`, async () => {
      await db().from('tasks').update({ night_id: nightId }).eq('id', t.id)
      await executeTask(t.id as string, signal, { budgetUsd: runBudget })
    }, (EXECS[t.exec as ExecKey] ? t.exec : undefined) as ExecKey | undefined)
  }
}

function sleepUntil(at: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, Math.max(0, at - nowMs()))
    signal.addEventListener('abort', () => { clearTimeout(t); reject(new StopNight('Stopped by you.')) }, { once: true })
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

export function fallbackBrief(log: LogEntry[], reason: string): MorningBrief {
  const done = log.filter(l => l.status === 'done')
  // A step whose last entry is 'skipped' never ran (a wait that ended in a re-run has a later entry).
  const skipped = [...new Map(log.map(l => [l.step, l])).values()].filter(l => l.status === 'skipped')
  return {
    headline: `The night shift was cut short: ${reason}`,
    the_one_thing: { product: null, focus: 'Fix what stopped the night shift', why: reason },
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
