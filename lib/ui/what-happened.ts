// What happened: one night's steps as rows (time, seat, step, result, calls, cost, output).
// Pure, so it can be tested without a database; the page reads the rows and passes them in.
// A night with call events (Slice 3b) counts each step's calls, cost and AI time from them,
// exactly; an older night counts llm_calls rows by time window, shown with "≈".
import type { LogEntry } from '@/lib/engine/execs/night'
import { FROM_CUSTOMER } from '@/lib/company/marks'
import { hideSecrets } from '@/lib/company/secret-scan'
import { seatName } from './seats'
import { askHref, hrefFor } from './route-map'
import { callsIn, costLabel, type CallRow, type EventCall } from './calls'

export interface NightInfo {
  id: string
  status: string
  trigger: string
  started_at: string
  finished_at: string | null
  log: LogEntry[] | null
  paused_reason?: string | null
  error_message?: string | null
}
export interface NightTask { id: string; exec: string; directive_id: string | null; task: string; tainted: boolean | null; taint_kind?: string | null; origin?: string | null; started_at: string | null }
export interface NightReport { exec: string; created_at: string }
export interface NightRun { run_type: string; started_at: string }

export type RowWord = 'Done' | "Couldn't do it" | 'Skipped'

export interface NightRow {
  /** When the step began (ISO). */
  at: string
  seat: string | null
  seatLabel: string | null
  step: string
  word: RowWord
  detail: string | null
  calls: number
  cost: string | null
  href: string | null
  /** Counted from call events (exact), rather than by time window (≈). */
  exact: boolean
  /** AI time without the wait for a turn, from call events; 0 for an older night. */
  runMs: number
}

/** Log lines about the night itself, not a step someone did. */
const META = new Set(['AI spend tonight', 'Paused', 'Away', 'Late start', 'Night shift'])
export const isMeta = (e: Pick<LogEntry, 'step' | 'seat'>) => !e.seat && META.has(e.step)

const WORD: Record<LogEntry['status'], RowWord> = { done: 'Done', failed: "Couldn't do it", skipped: 'Skipped' }

export function seatLabel(seat: string | null | undefined): string | null {
  return seatName(seat)
}

/** A queued task's step is named after its text (`<seat> · <first 60 characters>`). */
const echoes = (step: string, t: NightTask) => {
  const head = t.task.slice(0, 60).trim()
  return head.length >= 12 && step.includes(head)
}

/**
 * The night's steps in order. Each step's window runs from its `startedAt` (or, for nights
 * before Slice 2, the previous line's end) to its end; calls are counted in that window.
 * A step that came from text marked as a customer's shows the placeholder, and anything
 * key-shaped in a detail is hidden.
 */
export function nightRows(night: NightInfo, calls: CallRow[], tasks: NightTask[], reports: NightReport[], runs: NightRun[], events: EventCall[] | null = null, complete = true): NightRow[] {
  const log = night.log ?? []
  const exact = !!events && events.length > 0
  const rows: NightRow[] = []
  let prevEnd = Date.parse(night.started_at)
  for (const e of log) {
    const end = Date.parse(e.at)
    const start = e.startedAt ? Date.parse(e.startedAt) : Math.min(prevEnd, end)
    prevEnd = end
    const inWin = (iso: string | null) => { if (!iso) return false; const t = Date.parse(iso); return t >= start && t <= end }
    const task = tasks.find(t => inWin(t.started_at) && (!e.seat || t.exec === e.seat)) ?? tasks.find(t => echoes(e.step, t))
    // Work marked only because a run that read your notes made it shows its words to you (review 6b
    // round 2), never the Customer team's work, whatever its kind says (review 6b round 3: rows
    // written before 'customer' won over 'notes').
    const fromCustomer = tasks.some(t => t.tainted && (t.taint_kind !== 'notes' || t.origin === 'cx') && (echoes(e.step, t) || (t === task)))
    const seat = e.seat ?? null
    // From events: this step's window and, when both name one, its seat (steps can overlap).
    const win: Array<CallRow & { runMs?: number }> = exact
      ? (callsIn(events!, start, end + 1) as EventCall[]).filter(c => !seat || !c.seat || c.seat === seat)
      : callsIn(calls, start, end + 1)
    let href: string | null = null
    if (task) href = task.directive_id ? askHref(task.directive_id) : `/team/${task.exec}`
    else if (seat && reports.some(r => r.exec === seat && inWin(r.created_at))) href = `/team/${seat}`
    else if (runs.some(r => inWin(r.started_at))) href = hrefFor('content')
    rows.push({
      at: new Date(start).toISOString(),
      seat,
      seatLabel: seatLabel(seat),
      step: fromCustomer ? `${seatLabel(seat ?? task?.exec) ?? 'A task'} · ${FROM_CUSTOMER}` : hideSecrets(e.step),
      word: WORD[e.status] ?? 'Done',
      detail: e.detail ? (fromCustomer ? FROM_CUSTOMER : hideSecrets(e.detail)) : null,
      calls: win.length,
      cost: costLabel(win),
      href,
      // Every call event read: exact; a night with more than could be read carries "≈".
      exact: exact && complete,
      runMs: win.reduce((n, c) => n + (c.runMs ?? 0), 0),
    })
  }
  return rows
}

/**
 * The count Today's status line shows: each step once (its last line: a wait that ended in a
 * re-run has a later one), notes about the night itself left out.
 */
export function stepCounts(log: LogEntry[] | null): { done: number; failed: number } {
  const last = [...new Map((log ?? []).filter(e => !isMeta(e) || e.step === 'Night shift').map(e => [e.step, e])).values()]
  return { done: last.filter(e => e.status === 'done').length, failed: last.filter(e => e.status === 'failed').length }
}

/** Up to `n` lines for Today's Overnight: steps that produced something, newest last. */
export function overnightLines(rows: NightRow[], n = 5): NightRow[] {
  // Nights logged before Slice 2 have no seats, so notes about the night are left out by name.
  const useful = rows.filter(r => !(r.seat === null && META.has(r.step)) && r.word !== 'Skipped' && !/^Nothing new since/.test(r.detail ?? ''))
  const failed = useful.filter(r => r.word === "Couldn't do it")
  const done = useful.filter(r => r.word === 'Done')
  // Failures always make the list; the rest is the latest work.
  const room = n - Math.min(failed.length, n)
  const keep = new Set([...failed.slice(0, n), ...(room > 0 ? done.slice(-room) : [])])
  return useful.filter(r => keep.has(r))
}
