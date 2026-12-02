// Today (`/`): the status line, Needs you, what happened overnight and your latest asks.
// todayView() reads everything once; statusLine() is pure, so every state is tested.
import { db } from '@/lib/db'
import type { InboxItem } from '@/lib/engine/execs/inbox'
import type { LogEntry } from '@/lib/engine/execs/night'
import { readNightSchedule } from '@/lib/company/night-health'
import { localZone, now, nowMs } from '@/lib/utils/clock'
import { listAsks, type Ask } from './asks'
import { callsLabel, costLabel, type CallRow } from './calls'
import { needsYou, needsYouCount } from './needs-you'
import { lastFinishedNight, nightDetail, runningNight } from './nights'
import { overnightLines, stepCounts, type NightRow } from './what-happened'
import { tonightLine, type NightPlan } from '@/lib/company/planner'
import { minutesToday } from '@/lib/company/attention'
import { firstResults, type FirstResult } from '@/lib/company/onboarding'
import type { WeekView } from '@/lib/company/week'

export interface StatusInput {
  /** The shift running now, with the step it's on (already safe to show). */
  running: { step: string } | null
  /** The latest night that ended, with the calls made while it ran. */
  last: {
    status: string; log: LogEntry[] | null; paused_reason?: string | null; calls: CallRow[]
    /** The calls are its call events (exact), not llm_calls rows by time window (≈). */
    exact?: boolean
    /** schedule or manual (Run now); with started_at, picks "Last night", "Thursday’s shift"… */
    trigger?: string; started_at?: string | null
  } | null
  schedule: { hour: number } | null
  /** The clock and time zone the label is read in (lib/utils/clock). */
  now?: number
  tz?: string
}

export type StatusAction = 'run' | 'stop' | 'settings'
export interface StatusLine { parts: string[]; action: StatusAction | null }

const hh = (h: number) => `${String(h).padStart(2, '0')}:00`

/**
 * "Last night: 6 done · 1 couldn’t · ≈ 18 AI calls · uses your Claude plan · Next shift 02:00"
 * and Run now (shiftLabel names an older or manual shift instead of "Last night"); "Tonight’s shift is working: <step>" and Stop; "No night shift yet"; or "The
 * night shift isn’t scheduled" and Settings.
 */
const HOUR = 3600_000

/**
 * What to call the latest finished shift: "Last night" only for a scheduled night that started
 * in the last 24 hours. A Run now from today is "The shift you started at 15:10"; an older one
 * is "Thursday’s shift" within a week, else "The shift on 3 Nov".
 */
export function shiftLabel(last: { trigger?: string; started_at?: string | null }, now?: number, tz?: string): string {
  if (!last.started_at || now === undefined) return 'Last night'
  const at = Date.parse(last.started_at)
  if (Number.isNaN(at)) return 'Last night'
  const age = now - at
  const day = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms)
  // A night picked up after MarkOS closed (trigger 'resume') is the scheduled night, carried on.
  const scheduled = last.trigger === 'schedule' || last.trigger === 'resume'
  if (scheduled && age >= 0 && age < 24 * HOUR) return 'Last night'
  if (!scheduled && day(at) === day(now)) {
    return `The shift you started at ${new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)}`
  }
  if (age < 7 * 24 * HOUR) return `${new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'long' }).format(at)}’s shift`
  return `The shift on ${new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short' }).format(at)}`
}

export function statusLine(v: StatusInput): StatusLine {
  if (v.running) return { parts: [`Tonight’s shift is working: ${v.running.step}`], action: 'stop' }
  const next = v.schedule ? `Next shift ${hh(v.schedule.hour)}` : 'The night shift isn’t scheduled'
  const action: StatusAction = v.schedule ? 'run' : 'settings'
  if (!v.last) return { parts: ['No night shift yet', next], action }
  const { done, failed } = stepCounts(v.last.log)
  const parts = [`${shiftLabel(v.last, v.now, v.tz)}: ${done} done`, `${failed} couldn’t`]
  if (v.last.status === 'failed' || (v.last.status === 'partial' && v.last.paused_reason)) parts.push('stopped early')
  if (v.last.status === 'cancelled') parts.push('stopped before it finished')
  parts.push(callsLabel(v.last.calls.length, v.last.exact === true))
  const cost = costLabel(v.last.calls)
  if (cost) parts.push(cost)
  parts.push(next)
  return { parts, action }
}

export interface Overnight { nightId: string; headline: string | null; lines: NightRow[] }

/** Tonight's plan (Slice 4a-7): "Tonight: ≈ 12 AI calls · stops by 07:00 · free on your computer". */
export interface TonightView { line: string; steps: string[]; moved: string[]; skipped?: string[] }

/** The plan as Today shows it. Pure. A held repeat whose next night is a new period is skipped, not moved (D5). */
export function tonightView(plan: Pick<NightPlan, 'steps' | 'overflow' | 'totals' | 'stopsBy' | 'label'>): TonightView {
  const skips = (s: NightPlan['overflow'][number]) => s.kind === 'repeat' && s.keeps === false
  return {
    line: tonightLine(plan), steps: plan.steps.map(s => s.name),
    moved: plan.overflow.filter(s => !skips(s)).map(s => s.name),
    skipped: plan.overflow.filter(skips).map(s => s.name),
  }
}

/** The next time the shift starts at this hour. */
function nextShift(hour: number, at: Date): Date {
  const d = new Date(at)
  d.setHours(hour, 0, 0, 0)
  if (d.getTime() <= at.getTime()) d.setDate(d.getDate() + 1)
  return d
}

/** Tonight's plan for the next scheduled shift, or null (no schedule, a shift running, or a read failed). No AI call. */
async function readTonight(schedule: { hour: number } | null, running: boolean): Promise<TonightView | null> {
  if (!schedule || running) return null
  try {
    const [{ portfolio }, { tonightPlan }, { NIGHT_ATTEMPTS, PORTFOLIO_REPORTS }] = await Promise.all([
      import('@/lib/engine/execs/context'), import('@/lib/company/tonight'), import('@/lib/engine/execs/night'),
    ])
    const products = (await portfolio()).filter(p => p.night_enabled)
    return tonightView(await tonightPlan(products, { start: nextShift(schedule.hour, now()), attemptCap: NIGHT_ATTEMPTS, portfolioReports: PORTFOLIO_REPORTS.length }))
  } catch {
    return null
  }
}

export interface TodayView {
  greeting: string
  status: StatusLine
  running: boolean
  items: InboxItem[]
  count: number
  overnight: Overnight | null
  asks: Ask[]
  tonight?: TonightView | null
  /** The attention meter (Slice 4b-6): minutes here today, from this computer's minute pings. */
  minutesToday?: number
  /** Before any night (Slice 5b-3): the code results already in, shown as What happened's first lines. */
  firstResults?: FirstResult[]
  /** On Mondays, once the first finished night is 7 days old (Slice 5b-5): the week, by code. */
  week?: WeekView | null
}

export function greetingAt(hour: number, name: string | null): string {
  const g = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
  return name ? `${g}, ${name}` : g
}

export async function todayView(): Promise<TodayView> {
  const [running, last, items, asks, { data: profile }] = await Promise.all([
    runningNight(), lastFinishedNight(), needsYou(), listAsks(5),
    db().from('profiles').select('name').eq('id', 1).maybeSingle(),
  ])
  const [lastDetail, runDetail] = await Promise.all([
    last ? nightDetail(last) : null,
    running ? nightDetail(running) : null,
  ])
  const schedule = readNightSchedule()
  const tonight = await readTonight(schedule, Boolean(running))
  // The meter never stops Today from rendering.
  const minutes = await minutesToday().catch(() => 0)
  // Before the first night, the page checks Work while I sleep ran (no AI call) are the first lines.
  const first = last ? [] : await firstResults().catch(() => [])
  // The Monday page inside Overnight (5b-5): only on Mondays once ready; no new region.
  const { readWeek, weekIsReady } = await import('@/lib/company/week')
  const week = last && (await weekIsReady().catch(() => ({ today: false }))).today ? await readWeek().catch(() => null) : null
  const runningStep = runDetail ? (runDetail.rows.at(-1)?.step ?? 'starting') : null
  return {
    greeting: greetingAt(now().getHours(), (profile?.name as string | null)?.split(' ')[0] || null),
    status: statusLine({
      running: runningStep ? { step: runningStep } : null,
      last: last && lastDetail ? { status: last.status, log: last.log, paused_reason: last.paused_reason, calls: lastDetail.calls, exact: lastDetail.exact, trigger: last.trigger, started_at: last.started_at } : null,
      schedule,
      now: nowMs(),
      tz: localZone(),
    }),
    running: Boolean(running),
    items,
    count: needsYouCount(items),
    overnight: last && lastDetail ? { nightId: last.id, headline: last.brief?.headline ?? null, lines: overnightLines(lastDetail.rows) } : null,
    asks,
    tonight,
    minutesToday: minutes,
    firstResults: first,
    week,
  }
}
