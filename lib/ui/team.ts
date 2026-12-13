// Team (`/team`): who is doing what right now. teamView() reads everything once; seatWord()
// and rosterFrom() are pure, so every state is tested without a database.
import { db } from '@/lib/db'
import { holdState } from '@/lib/company/controls'
import type { InboxItem } from '@/lib/engine/execs/inbox'
import { SEATS, teamStatus, type SeatKey, type SeatStatus } from '@/lib/engine/execs/team-status'
import { now } from '@/lib/utils/clock'
import type { StatusWord } from '@/components/shell/status-word'
import { needsYou } from './needs-you'
import { listSeats } from '@/lib/company/seats'
import { SEAT_NAMES, isSeat } from './seats'
import { statusWord } from '@/lib/company/words'

// ── Whose work is it ──────────────────────────────────────────────────────────

// seatForAgent and agentsFor live in lib/company/seat-of.ts since Slice 5a-5 (the gateway reads them).
export { agentsFor, seatForAgent } from '@/lib/company/seat-of'
import { seatForAgent, seatOfRow } from '@/lib/company/seat-of'
import { HIRE_KEYS, SUPPORT_KEY, isHireKey, ownsItsRuns } from '@/lib/engine/schemas'
import { trialLine } from '@/lib/company/hiring'

/**
 * Calls per seat (3b-3): a call made in a seat run counts toward that run's seat; one with no
 * seat run, toward its agent's seat (seatForAgent). Unattributed calls are left out. In a hired
 * seat's run (6a-2) the Checker's and Myra's calls stay theirs (seatOfRow, as seatOfCall).
 */
export function callsBySeat(rows: Array<{ seat: string | null; agent: string; n?: number }>): Partial<Record<SeatKey, number>> {
  const out: Partial<Record<SeatKey, number>> = {}
  for (const r of rows) {
    const s = ownsItsRuns(r.seat) ? seatOfRow(r.agent, r.seat) : isSeat(r.seat) ? r.seat : seatForAgent(r.agent)
    if (s) out[s] = (out[s] ?? 0) + (r.n ?? 1)
  }
  return out
}

const KIND_SEAT: Partial<Record<InboxItem['kind'], SeatKey>> = {
  posts: 'cmo', outreach: 'cmo', strategy: 'cmo', pitches: 'sales', customer_emails: 'cx', bug: 'cto',
}

/** The seat a Needs-you item belongs to: a decision to the seat that recommends it. Setup, goals and your to-dos belong to nobody. */
export function seatForItem(i: Pick<InboxItem, 'kind' | 'exec'>): SeatKey | null {
  if (i.kind === 'decision') return isSeat(i.exec) ? i.exec : null
  return KIND_SEAT[i.kind] ?? null
}

// ── The word on each tile ─────────────────────────────────────────────────────

export interface SeatWordInput {
  /** The company is Paused. */
  paused: boolean
  /** Needs-you items that belong to this seat (by count). */
  needs: number
  running: boolean
  queued: number
  /** Tasks that failed in the last 24 hours. */
  failed: number
  doneToday: number
  /** The seat's own state in the seats table, when it isn't taking work. */
  seatState?: 'off' | 'retired' | null
}

export interface SeatWord {
  /** One of the five status words, or null when the seat has nothing to do. */
  word: StatusWord | null
  detail: string | null
}

/** Off (Paused) > Needs you > Working > Couldn't do it > Done (today) > nothing to do. */
export function seatWord(s: SeatWordInput): SeatWord {
  if (s.paused) { const w = statusWord({ status: 'paused' }); return { word: w.word, detail: w.reason } }
  if (s.seatState) { const w = statusWord({ status: s.seatState }); return { word: w.word, detail: w.reason } }
  if (s.needs > 0) return { word: 'Needs you', detail: `${s.needs} waiting` }
  if (s.running || s.queued > 0) return { word: 'Working', detail: s.queued > 0 ? `${s.queued} queued` : null }
  if (s.failed > 0) return { word: "Couldn't do it", detail: s.failed === 1 ? 'once in the last day' : `${s.failed} times in the last day` }
  if (s.doneToday > 0) return { word: 'Done', detail: `${s.doneToday} today` }
  return { word: null, detail: 'Nothing to do yet' }
}

/** "today: 4 AI calls". Exact: each call names its agent. */
export function todayCallsLabel(n: number): string {
  return `today: ${n} AI call${n === 1 ? '' : 's'}`
}

// ── The roster ────────────────────────────────────────────────────────────────

/** Support's tile line before your first Connect or Paste click (6b-1, D72). */
export const SUPPORT_WAITING = 'Not connected · paste an email'

export interface RosterInput {
  paused: boolean
  status: Partial<Record<SeatKey, Pick<SeatStatus, 'state' | 'queued' | 'doneToday'>>>
  failed: Partial<Record<SeatKey, number>>
  callsToday: Partial<Record<SeatKey, number>>
  /** Seats with a task, a report or an AI call in the last 7 days. */
  activeThisWeek: SeatKey[]
  needs: Partial<Record<SeatKey, number>>
  /** Names and status from the seats table; lib/ui/seats.ts fills in anything missing. */
  seats?: Array<{ key: string; name: string; title: string; status: string; reports_to?: string | null; origin?: string; trial_started_at?: string | null; trial_nights?: string[] | null; trial_extended?: boolean | null; trial_kept_at?: string | null; waiting_for?: string | null; preflight_state?: string | null; preflight_reason?: string | null }>
}

export interface SeatTile extends SeatWord {
  seat: SeatKey
  name: string
  role: string
  callsToday: number
  href: string
  /** Did anything this week, or has something on the desk now. */
  active: boolean
  /** A task is running this minute (the desk refreshes only then). */
  running: boolean
  /** A hired seat on trial (6a-3): "Trial · 3 of 14 full nights"; null otherwise. */
  trial: string | null
  /** Support waiting for its first click (6b-1): "Not connected · paste an email"; null otherwise. */
  waiting?: string | null
}

export interface TeamView {
  /** The Chief of Staff (always), then every seat active this week, in SEATS order. */
  tiles: SeatTile[]
  /** How many seats are active this week (the Chief of Staff counts only when it is). */
  activeCount: number
  /** The seats not shown: "(n) more join when there's work". */
  resting: SeatTile[]
  paused: boolean
  bySeat: Record<SeatKey, SeatTile>
  /** Who works for whom (5a-6), from seats.reports_to. */
  chart: ChartRow[]
  /** How many of the five roles you could still add (6a-3): not on the team now. */
  addable: number
}

function seatStateOf(status: string | undefined): 'off' | 'retired' | null {
  return status === 'off' || status === 'retired' ? status : null
}

export function rosterFrom(input: RosterInput): TeamView {
  const bySeat = {} as Record<SeatKey, SeatTile>
  // Hired seats (6a-2) that aren't retired join the roster after the seed seats, in hiring order.
  const hired = (input.seats ?? []).filter(r => isHireKey(r.key) && r.status !== 'retired').map(r => r.key as SeatKey)
  // Support (6b-1) joins after them once its seed row exists (markos_ensure_seats adds it, off).
  const support = (input.seats ?? []).some(r => r.key === SUPPORT_KEY) ? [SUPPORT_KEY as SeatKey] : []
  const keys: SeatKey[] = [...SEATS, ...support, ...hired]
  for (const seat of keys) {
    const st = input.status[seat]
    const w = {
      paused: input.paused,
      needs: input.needs[seat] ?? 0,
      running: st?.state === 'working',
      queued: st?.queued ?? 0,
      failed: input.failed[seat] ?? 0,
      doneToday: st?.doneToday ?? 0,
      seatState: seatStateOf(input.seats?.find(r => r.key === seat)?.status),
    }
    const row = input.seats?.find(r => r.key === seat)
    const names = { ...SEAT_NAMES[seat], ...(row ? { name: row.name || SEAT_NAMES[seat].name, role: row.title || SEAT_NAMES[seat].role } : {}) }
    const callsToday = input.callsToday[seat] ?? 0
    const active = input.activeThisWeek.includes(seat) || w.needs > 0 || w.running || w.queued > 0 || w.failed > 0 || w.doneToday > 0 || callsToday > 0
    const trial = row ? trialLine(row) : null
    const waiting = row?.waiting_for === 'connection' ? SUPPORT_WAITING : null
    bySeat[seat] = { seat, ...names, ...seatWord(w), callsToday, href: `/team/${seat}`, active, running: w.running && !input.paused, trial, waiting }
  }
  const all = keys.map(s => bySeat[s])
  // A seat on trial is always a tile, so you can watch it while you decide (6a-3).
  // Support waiting for its first click is a tile too, so you can find Connect and Paste (6b-1).
  const tiles = all.filter(t => t.seat === 'chief_of_staff' || t.active || t.trial !== null || !!t.waiting)
  return {
    tiles,
    activeCount: all.filter(t => t.active).length,
    resting: all.filter(t => !tiles.includes(t)),
    paused: input.paused,
    bySeat,
    chart: chartFrom(input.seats ?? []),
    addable: HIRE_KEYS.filter(k => !hired.includes(k)).length,
  }
}

// ── The org chart (Slice 5a-6, D47) ───────────────────────────────────────────

/** One box: a seat (or You), and whom it reports to. */
export interface ChartNode { key: string; under: string | null }
/** One row of boxes, top to bottom. */
export interface ChartRow { nodes: ChartNode[] }

const OFFICE = ['chief_of_staff', 'gate']

/**
 * Rows from seats.reports_to: You; then Myra and the Checker; then the seats that report to you
 * or to Myra; then their teams (seats that report to one of those). Retired seats are left out;
 * a seat that is off stays (it is still on the team). Order within a row follows SEATS. Pure.
 */
export function chartFrom(seats: Array<{ key: string; status: string; reports_to?: string | null }>): ChartRow[] {
  const order = (k: string) => { const i = (SEATS as readonly string[]).indexOf(k); return i === -1 ? 999 : i }
  const live = seats.filter(s => s.status !== 'retired' && isSeat(s.key)).sort((a, b) => order(a.key) - order(b.key))
  const up = (s: { reports_to?: string | null }) => s.reports_to ?? 'founder'
  const office = live.filter(s => OFFICE.includes(s.key))
  const leads = live.filter(s => !OFFICE.includes(s.key) && (up(s) === 'founder' || up(s) === 'chief_of_staff'))
  const leadKeys = new Set(leads.map(s => s.key))
  const teams = live.filter(s => !OFFICE.includes(s.key) && leadKeys.has(up(s)))
  const node = (s: { key: string; reports_to?: string | null }): ChartNode => ({ key: s.key, under: up(s) })
  return [
    { nodes: [{ key: 'founder', under: null }] },
    { nodes: office.map(node) },
    { nodes: leads.map(node) },
    { nodes: teams.map(node) },
  ].filter(r => r.nodes.length > 0)
}

/** The chart as an indented list (below 1024px): each box, then the boxes under it. */
export function chartList(rows: ChartRow[]): Array<{ key: string; depth: number }> {
  const all = rows.flatMap(r => r.nodes)
  const out: Array<{ key: string; depth: number }> = []
  const walk = (key: string, depth: number) => {
    out.push({ key, depth })
    for (const n of all.filter(x => x.under === key)) walk(n.key, depth + 1)
  }
  walk('founder', 0)
  return out
}

// ── Reading it ────────────────────────────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000

/**
 * Exact call counts per seat since `since`: grouped in the database (markos_calls_by_seat), so no
 * row limit applies. The unit is one try with the AI (an llm_calls row), as the night's cap counts.
 */
export async function countCalls(since: string, until: string): Promise<Partial<Record<SeatKey, number>>> {
  const { data, error } = await db().rpc('markos_calls_by_seat', { p_since: since, p_until: until })
  if (error) throw new Error(`Could not count AI calls: ${error.message}`)
  return callsBySeat(((data ?? []) as Array<{ seat: string | null; agent: string; n: number | string }>).map(r => ({ ...r, n: Number(r.n) })))
}

export async function teamView(): Promise<TeamView> {
  const supabase = db()
  const t = now()
  const midnight = new Date(t); midnight.setHours(0, 0, 0, 0)
  const nowIso = t.toISOString()
  const dayAgo = new Date(t.getTime() - DAY).toISOString()
  const weekAgo = new Date(t.getTime() - 7 * DAY).toISOString()
  const [status, hold, items, failed, tasks, reports, callsToday, callsWeek, seats] = await Promise.all([
    teamStatus(),
    holdState(t),
    needsYou(),
    supabase.from('tasks').select('exec').eq('status', 'failed').gte('finished_at', dayAgo).lte('finished_at', nowIso),
    supabase.from('tasks').select('exec').gte('created_at', weekAgo).lte('created_at', nowIso),
    supabase.from('exec_reports').select('exec').gte('created_at', weekAgo).lte('created_at', nowIso),
    countCalls(midnight.toISOString(), nowIso),
    countCalls(weekAgo, nowIso),
    listSeats(),
  ])
  for (const r of [failed, tasks, reports]) if (r.error) throw new Error(`Could not read the team: ${r.error.message}`)

  const tally = (rows: Array<{ exec: unknown }> | null) => {
    const out: Partial<Record<SeatKey, number>> = {}
    for (const r of rows ?? []) if (isSeat(r.exec as string)) out[r.exec as SeatKey] = (out[r.exec as SeatKey] ?? 0) + 1
    return out
  }
  const needs: Partial<Record<SeatKey, number>> = {}
  for (const i of items) {
    const s = seatForItem(i)
    if (s) needs[s] = (needs[s] ?? 0) + i.count
  }
  const week = new Set<SeatKey>([
    ...Object.keys(tally(tasks.data)), ...Object.keys(tally(reports.data)), ...Object.keys(callsWeek),
  ] as SeatKey[])

  return rosterFrom({
    paused: hold.hold.kind === 'paused',
    status,
    failed: tally(failed.data),
    callsToday,
    activeThisWeek: [...week],
    needs,
    seats,
  })
}
