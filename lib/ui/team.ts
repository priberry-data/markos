// Team (`/team`): who is doing what right now. teamView() reads everything once; seatWord()
// and rosterFrom() are pure, so every state is tested without a database.
import { db } from '@/lib/db'
import { holdState } from '@/lib/company/controls'
import type { InboxItem } from '@/lib/engine/execs/inbox'
import { SEATS, teamStatus, type SeatKey, type SeatStatus } from '@/lib/engine/execs/team-status'
import { AGENT_KEYS } from '@/lib/llm/models'
import { now } from '@/lib/utils/clock'
import type { StatusWord } from '@/components/shell/status-word'
import { needsYou } from './needs-you'
import { listSeats } from '@/lib/company/seats'
import { SEAT_NAMES, isSeat } from './seats'
import { statusWord } from '@/lib/company/words'

// ── Whose work is it ──────────────────────────────────────────────────────────

/** The marketing specialists (and ARIA, who checks their drafts) work for the CMO. */
const MARKETING_AGENTS = ['research', 'strategy', 'content', 'search', 'distribution', 'creative', 'pr', 'ads', 'review', 'director']

/**
 * The seat an llm_calls row counts toward. Seats count their own calls; the marketing team
 * counts toward Marketing; fundraising (`investor`) toward Money, where its page lives
 * (/team/cfo/fundraising). Product intake and the assistant are nobody's seat: null.
 */
export function seatForAgent(agent: string): SeatKey | null {
  if (isSeat(agent)) return agent
  if (MARKETING_AGENTS.includes(agent)) return 'cmo'
  if (agent === 'investor') return 'cfo'
  return null
}

/** Every agent name whose calls count toward a seat. */
export function agentsFor(seat: SeatKey): string[] {
  return [seat, ...AGENT_KEYS.filter(a => a !== seat && seatForAgent(a) === seat)]
}

/**
 * Calls per seat (3b-3): a call made in a seat run counts toward that run's seat; one with no
 * seat run, toward its agent's seat (seatForAgent). Unattributed calls are left out.
 */
export function callsBySeat(rows: Array<{ seat: string | null; agent: string; n?: number }>): Partial<Record<SeatKey, number>> {
  const out: Partial<Record<SeatKey, number>> = {}
  for (const r of rows) {
    const s = isSeat(r.seat) ? r.seat : seatForAgent(r.agent)
    if (s) out[s] = (out[s] ?? 0) + (r.n ?? 1)
  }
  return out
}

const KIND_SEAT: Partial<Record<InboxItem['kind'], SeatKey>> = {
  posts: 'cmo', outreach: 'cmo', strategy: 'cmo', pitches: 'sales', customer_emails: 'cx', bug: 'qa',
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

export interface RosterInput {
  paused: boolean
  status: Partial<Record<SeatKey, Pick<SeatStatus, 'state' | 'queued' | 'doneToday'>>>
  failed: Partial<Record<SeatKey, number>>
  callsToday: Partial<Record<SeatKey, number>>
  /** Seats with a task, a report or an AI call in the last 7 days. */
  activeThisWeek: SeatKey[]
  needs: Partial<Record<SeatKey, number>>
  /** Names and status from the seats table; lib/ui/seats.ts fills in anything missing. */
  seats?: Array<{ key: string; name: string; title: string; status: string }>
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
}

function seatStateOf(status: string | undefined): 'off' | 'retired' | null {
  return status === 'off' || status === 'retired' ? status : null
}

export function rosterFrom(input: RosterInput): TeamView {
  const bySeat = {} as Record<SeatKey, SeatTile>
  for (const seat of SEATS) {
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
    bySeat[seat] = { seat, ...names, ...seatWord(w), callsToday, href: `/team/${seat}`, active, running: w.running && !input.paused }
  }
  const all = SEATS.map(s => bySeat[s])
  const tiles = all.filter(t => t.seat === 'chief_of_staff' || t.active)
  return {
    tiles,
    activeCount: all.filter(t => t.active).length,
    resting: all.filter(t => !tiles.includes(t)),
    paused: input.paused,
    bySeat,
  }
}

// ── Reading it ────────────────────────────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000

/** Exact call counts per seat since `since`: grouped in the database (markos_calls_by_seat), so no row limit applies. */
async function countCalls(since: string, until: string): Promise<Partial<Record<SeatKey, number>>> {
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
