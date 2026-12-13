// A seat's room (Slice 5a-6, gaps C and J): the live run, and the seat's week in AI calls and
// money. Read-only, no AI call. Events never hold pasted or customer text (lib/company/events.ts
// stores the placeholder), so the live lines show the placeholder too.
import { db } from '@/lib/db'
import { seatRunType } from '@/lib/company/work'
import { agentsFor } from '@/lib/company/seat-of'
import type { SeatKey } from '@/lib/engine/execs/team-status'
import { nowMs } from '@/lib/utils/clock'
import { eventText } from './ask-events'
import { callsLabel, costLabel, tagEventCalls, type CallRow } from './calls'
import { hrefFor } from './route-map'
import { SUPPORT_KEY } from '@/lib/engine/schemas'

/** Support's switch line while it waits for its first click (6b-1). */
export const SUPPORT_WAITING_LINE = 'Off until you connect an inbox or paste an email below. It makes no AI calls until then.'

const DAY = 24 * 60 * 60 * 1000
const PAGE = 1000

export interface LiveRun {
  runId: string
  startedAt: string | null
  /** The task's words, or the placeholder when it was built from a customer's words or pasted text. */
  task: string | null
  taskId: string | null
  directiveId: string | null
  /** The last 20 events, oldest first, in plain words. */
  lines: Array<{ at: string; text: string }>
}

/** Shown instead of a marked task's words. */
export const MARKED_TASK = 'Work built from a customer’s words or text you pasted'

/**
 * The Checker's off line (5a review, round 2), matched to what the queue does: once it is on, it
 * reads drafts it missed, up to 10 a day (lib/company/checker.ts UNCHECKED_PER_DAY); one it can't
 * read after 3 tries (MAX_TRIES) waits for Check again. A test pins both numbers to the constants.
 */
export const CHECKER_OFF_LINE = 'Off: it makes no AI calls. New drafts show “Not checked yet” and stay out of Approve all. When it’s back on, it reads them, up to 10 a day; one it can’t read after 3 tries waits for you to press Check again.'

/**
 * What "AI calls" counts on the seat page, today and this week alike (5a review): one try with the
 * AI, so a retry counts again, as the night's cap and Team's "today" count them.
 */
export const CALLS_UNIT = 'Each try with the AI counts as one AI call, so a retry counts again, as it does in the night’s cap.'

/** "this week: 4 AI calls · uses your Claude plan", or "this week: no AI calls". `n` counts tries; the cost comes from the calls. Pure. */
export function weekLine(n: number, calls: CallRow[]): string {
  if (!n) return 'this week: no AI calls'
  const cost = costLabel(calls)
  return `this week: ${callsLabel(n, true)}${cost ? ` · ${cost}` : ''}`
}

/** The seat's running seat run, its task and its last 20 events; null when nothing runs. */
export async function liveRun(seat: string): Promise<LiveRun | null> {
  const supabase = db()
  const { data: run, error } = await supabase.from('agent_runs').select('id, started_at, task_id, directive_id')
    .eq('run_type', seatRunType(seat)).eq('seat', seat).eq('status', 'running').order('started_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(`Could not read the live run: ${error.message}`)
  if (!run) return null
  const [{ data: task }, { data: events }] = await Promise.all([
    run.task_id ? supabase.from('tasks').select('task, tainted').eq('id', run.task_id).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from('run_events').select('at, kind, seat, data').eq('run_id', run.id).order('at', { ascending: false }).limit(20),
  ])
  const lines = (events ?? []).reverse().map(e => {
    const cost = e.kind === 'call' ? costLabel(tagEventCalls([{ at: e.at as string, seat: e.seat as string | null, data: e.data as Record<string, unknown> | null }])) : null
    return { at: e.at as string, text: eventText(e as never, cost) }
  })
  const t = task as { task?: string; tainted?: boolean } | null
  return {
    runId: run.id as string, startedAt: (run.started_at as string) ?? null,
    task: t ? (t.tainted ? MARKED_TASK : t.task ?? null) : null,
    taskId: (run.task_id as string) ?? null, directiveId: (run.directive_id as string) ?? null, lines,
  }
}

/**
 * The seat's week line. The count is tries over the last 7 days (llm_calls, grouped in the
 * database the way Team counts "today", so the two read in one unit); the cost comes from call
 * events (one per guarded call, its tries' cost summed). A call event's seat is the seat run's
 * seat, else its agent, so every agent of the seat counts.
 */
export async function seatWeek(seat: SeatKey): Promise<string> {
  const since = new Date(nowMs() - 7 * DAY).toISOString()
  const { countCalls } = await import('./team')
  const n = (await countCalls(since, new Date(nowMs()).toISOString()))[seat] ?? 0
  // Read in pages: the Docker database answers at most 1000 rows a request.
  const rows: unknown[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db().from('run_events').select('at, seat, data').eq('kind', 'call').in('seat', agentsFor(seat)).gte('at', since)
      .order('id').range(from, from + PAGE - 1)
    if (error) throw new Error(`Could not count AI calls: ${error.message}`)
    rows.push(...(data ?? []))
    if ((data ?? []).length < PAGE) break
  }
  return weekLine(n, tagEventCalls(rows as never))
}

/** What the seat room's switch says and offers. Pure. */
export function switchFor(seat: string, row: { status: string; tripped_at?: string | null; waiting_for?: string | null; preflight_state?: string | null; preflight_reason?: string | null; preflight_ok_at?: string | null } | null | undefined, o: { preflightLive?: boolean } = {}): { line: string; button: 'off' | 'on' | 'try_again' | null; href?: string } {
  if (seat === 'chief_of_staff') return { line: 'Myra passes every ask on, so she can’t be turned off. Use Pause to stop everything.', button: null }
  if (!row || row.status === 'retired') return { line: 'This seat is retired.', button: null }
  if (row.tripped_at) return { line: 'The seat breaker turned it off after 3 failed nights. Turn it back on in Settings runs the Test first.', button: null, href: hrefFor('settings') }
  // The Checker (5a review): what really happens to drafts while it is off.
  if (seat === 'gate') {
    if (row.status === 'off') return { line: CHECKER_OFF_LINE, button: 'on' }
    return { line: 'Turn off stops the check it is reading now. New drafts then show “Not checked yet” and stay out of Approve all until you turn it back on.', button: 'off' }
  }
  // The AI Engineer's preflight (7b-1, D90): a failure turns it off, and only Try again brings it back.
  if (seat === 'ai_engineer' && row.preflight_state === 'failed') return { line: `Off · preflight failed: ${row.preflight_reason ?? 'no reason was saved'}. Try again runs the practice repo once more.`, button: 'try_again' }
  if (seat === 'ai_engineer' && row.status !== 'retired' && !row.preflight_state && !row.preflight_ok_at) return { line: 'Waiting · its practice run hasn’t run yet. Try again runs it: a failing test in a small practice repo, before its first change.', button: 'try_again' }
  // "Running" with no run in this process behind it (its verdict couldn't be saved): Try again (fix round 1).
  if (seat === 'ai_engineer' && row.preflight_state === 'running' && o.preflightLive === false) return { line: 'Off · its practice run stopped without an answer. Try again runs it once more.', button: 'try_again' }
  if (seat === 'ai_engineer' && row.preflight_state === 'running') return { line: 'Trial · preflight running: it is fixing a failing test in a small practice repo before its first change. Turn off stops it.', button: 'off' }
  // Support waiting for its first click (6b-1, D72): only Connect inbox or Paste an email turns it on.
  if (seat === SUPPORT_KEY && row.status === 'off' && row.waiting_for) return { line: SUPPORT_WAITING_LINE, button: null }
  if (row.status === 'off') return { line: 'Off: it makes no AI calls, and its work goes to Myra as a draft card, until you turn it back on.', button: 'on' }
  return { line: 'Turn off stops what it is doing now and cancels its open work. It makes no AI calls until you turn it back on.', button: 'off' }
}

/** Under the night limit (5b-4): what it counts, and what it never touches. */
export const LIMIT_HELP = 'It counts this team member’s own night work. Your asks to it always run and don’t count. Most jobs take about 3 AI calls, so a low limit can stop one before it finishes; it then runs again the next night.'

/**
 * The night limit's place in the seat room (5b-4, D54), or null for a seat that can't have one
 * (Myra, the Checker, a retired seat). `calls`: the limit now, null for none. Pure.
 */
export function limitFor(seat: string, row: { status: string; night_calls?: number | null } | null | undefined): { calls: number | null; line: string } | null {
  if (!row || row.status === 'retired' || seat === 'chief_of_staff' || seat === 'gate') return null
  const calls = row.night_calls ?? null
  return { calls, line: calls ? `At most ${calls} AI call${calls === 1 ? '' : 's'} a night` : 'No nightly limit of its own: the night’s caps still hold' }
}

