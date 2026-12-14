// The seats table (Slice 3a): who is on the team, which AI each seat runs as, what it owns and
// what it can use. Server-only. Not to be confused with lib/ui/seats.ts, which keeps the screen
// words (plain names and roles) and stays the import for UI code.
//
// The only app writers to `seats` are setSeatModel, setSeatStatus, clearSeatModels, tripSeat,
// clearTrip and setSeatLimit, and, since Slice 6a-3, the hiring handlers: hireFromDecision (the
// only insert, through markos_hire_seat; a Start card is its own hire decision, D67), keepTrial,
// extendTrial, retireSeat and countTrialNights; since 6b-1, connectSupport and disconnectSupport (Support's first
// click and Disconnect inbox, both founder clicks). The seed comes from markos_ensure_seats() in the migration. Every hiring
// handler is a founder click from the Needs-you route (lib/company/decisions.ts answer), except
// countTrialNights, which the night runs and which only counts
// (tests/company/seat-writers.test.ts).
import { randomUUID } from 'node:crypto'
import { cache } from 'react'
import { db } from '@/lib/db'
import { ENGINEER_KEY, RETIRED_SEAT_KEYS, SUPPORT_KEY, TEAM_KEYS, isHireKey, ownsItsRuns, takesTasks, type TeamKey } from '@/lib/engine/schemas'
import { noteHiredOnTeam } from '@/lib/engine/execs/roster'
import { AGENT_KEYS, DEFAULT_KEY, allowedRef, modelFor, parseRef, setModelOverrides, type AgentKey } from '@/lib/llm/models'
import { nowIso } from '@/lib/utils/clock'
import { marketingRuns } from '@/lib/engine/runs'
import { OPEN_STATUSES } from './words'
import { overlaps } from './registry'
import { noteModelsLoaded } from './privacy'

export type SeatStatusValue = 'active' | 'off' | 'retired'
export const SEAT_CAPABILITIES = ['web', 'files', 'sql', 'records'] as const
export type SeatCapability = (typeof SEAT_CAPABILITIES)[number]

export interface Seat {
  key: string
  name: string
  title: string
  runs_as: AgentKey
  model: string | null
  reports_to: string
  owns: string[]
  capabilities: SeatCapability[]
  level: 'L0' | 'L1' | 'L2' | 'L3'
  status: SeatStatusValue
  origin: 'seed' | 'founder'
  created_at: string
  /** Turned off by the seat breaker (Slice 4b-4, F8); null when it isn't. Apart from `status`. */
  tripped_at: string | null
  tripped_reason: string | null
  /** When the founder last turned it back on: nights before this don't count again. */
  trip_cleared_at: string | null
  /** At most this many AI calls a night for its own night work (Slice 5b-4); null: no limit of its own. */
  night_calls?: number | null
  /** A hired seat's trial (Slice 6a-3, D65): when it started, the full nights counted, Extend, Keep. */
  trial_started_at?: string | null
  trial_nights?: string[]
  trial_extended?: boolean
  trial_kept_at?: string | null
  /** Each word it took and the seat it came from: Retire gives them back. */
  words_from?: Record<string, string> | null
  /** Support (6b-1): 'connection' until your first Connect or Paste click; null after. */
  waiting_for?: string | null
  /** The AI Engineer's preflight (7b-1, D90): when it last passed on this computer (cleared on restore). */
  preflight_ok_at?: string | null
  /** 'running' while it runs, 'failed' after a failure (with the reason); null otherwise. */
  preflight_state?: 'running' | 'failed' | null
  preflight_reason?: string | null
  /** The token of the run a 'running' preflight belongs to (fix round 1). */
  preflight_run?: string | null
}

const COLS = 'key, name, title, runs_as, model, reports_to, owns, capabilities, level, status, origin, created_at, tripped_at, tripped_reason, trip_cleared_at, night_calls, trial_started_at, trial_nights, trial_extended, trial_kept_at, words_from, waiting_for, preflight_ok_at, preflight_state, preflight_reason, preflight_run'

/** On trial: a hired seat whose trial started and wasn't kept, not retired (D65). */
export function onTrial(s: Pick<Seat, 'origin' | 'status'> & { trial_started_at?: string | null; trial_kept_at?: string | null }): boolean {
  return s.origin === 'founder' && s.status !== 'retired' && !!s.trial_started_at && !s.trial_kept_at
}

/** Taking work: active, and not turned off by the seat breaker. */
export function isWorking(s: Pick<Seat, 'status'> & { tripped_at?: string | null }): boolean {
  return s.status === 'active' && !s.tripped_at
}

async function readSeats(): Promise<Seat[]> {
  const { data, error } = await db().from('seats').select(COLS).order('created_at').order('key')
  if (error) throw new Error(`Could not read the team: ${error.message}`)
  const rows = (data ?? []) as Seat[]
  // The roles you added that are at work, for the teammates line in every seat's instructions (7a-1, D87).
  noteHiredOnTeam(rows.filter(r => isHireKey(r.key) && isWorking(r)).map(r => r.key))
  return rows
}

/** Every seat, once per request (React's cache only holds within one server render). */
export const listSeats = cache(readSeats)

/** Every seat, read now: for work that must see a Turn off made a moment ago (a night's steps, a task's start). */
export const listSeatsNow = readSeats

/** The seats taking work: active and not tripped (a tripped seat's words are nobody's). */
export async function activeSeats(): Promise<Seat[]> {
  return (await listSeats()).filter(isWorking)
}

/** The only seats a task may name: active, and an exec MarkOS can run (not the Chief of Staff). */
export async function taskSeats(): Promise<Seat[]> {
  return (await activeSeats()).filter(s => takesTasks(s.key))
}

/** A seat that takes ordinary tasks and is at work. Never the AI Engineer (7b-1, D93: takesTasks). */
export function isTaskSeat(seats: Array<Pick<Seat, 'key' | 'status'> & { tripped_at?: string | null }>, key: string | null | undefined): key is TeamKey {
  return takesTasks(key) && seats.some(s => s.key === key && isWorking(s))
}

export async function seatFor(key: string): Promise<Seat | null> {
  return (await listSeats()).find(s => s.key === key) ?? null
}

/**
 * The merged per-agent models: profiles.agent_models first, then each seat's own model wins.
 * A hired seat's model is never merged (Slice 6a-2): it shares its AI key with another seat or
 * with the marketing team (the Recruiter runs as `ea`, the Designer as `creative`), so its pick is
 * applied per call, inside its own runs only (hiredModels below, read by ./llm.ts).
 */
export function mergeModels(profileModels: Record<string, string> | null | undefined, seats: Array<Pick<Seat, 'runs_as' | 'model'> & { key?: string }>): Partial<Record<AgentKey | typeof DEFAULT_KEY, string>> {
  const out: Record<string, string> = { ...(profileModels ?? {}) }
  for (const s of seats) if (s.model && !ownsItsRuns(s.key)) out[s.runs_as] = s.model
  return out as Partial<Record<AgentKey | typeof DEFAULT_KEY, string>>
}

/** Each hired seat's own model (6a-2): retired seats and seats on the team's AI are left out. */
export function hiredModels(seats: Array<Pick<Seat, 'key' | 'model' | 'status'>>): Record<string, string> {
  return Object.fromEntries(seats.filter(s => ownsItsRuns(s.key) && s.model && s.status !== 'retired').map(s => [s.key, s.model!]))
}

/**
 * The founder's model choices, applied for the whole process: the team default and the
 * marketing agents from profiles.agent_models, and each seat's own pick from seats.model. Every
 * place that used to call setModelOverrides with profiles alone calls this, so no caller can
 * wipe the seat models mid-night (tests/company/seats.test.ts checks the source).
 */
export async function loadModelOverrides(): Promise<void> {
  const [{ data }, seats] = await Promise.all([
    db().from('profiles').select('agent_models').eq('id', 1).single(),
    readSeats(),
  ])
  setModelOverrides(mergeModels((data?.agent_models ?? {}) as Record<string, string>, seats))
  const { setHiredModels } = await import('./seat-of')
  setHiredModels(hiredModels(seats))
  // Each Ollama model on this computer is asked where it really runs (review 4a, S3), so a cloud
  // model under another name reads as remote everywhere, the gateway included. Cached; never fails.
  await probeSeatModels()
  // Keep everything on this computer follows the models when it is unset (lib/company/privacy.ts).
  noteModelsLoaded()
}

async function probeSeatModels(): Promise<void> {
  const { onThisComputer, probeOllama } = await import('./local')
  const { hiredModelRefs } = await import('./seat-of')
  const models = new Set([...AGENT_KEYS.map(k => modelFor(k)), ...hiredModelRefs()].filter(r => r.provider === 'ollama' && onThisComputer(r)).map(r => r.model))
  await Promise.all([...models].map(m => probeOllama(m).catch(() => null)))
}

/** At boot: any seed seat a restore or an old database lacks is put back. */
export async function ensureSeats(): Promise<number> {
  const { data, error } = await db().rpc('markos_ensure_seats')
  if (error) throw new Error(`Could not set up the team: ${error.message}`)
  return Number(data ?? 0)
}

/** The AI Engineer's model when it has no pick of its own. The one source: lib/engineer's engineerModel reads it. */
export const ENGINEER_DEFAULT_MODEL = 'claude-code:sonnet'
/** Said when a model that isn't Claude Code's is saved for the AI Engineer (7c-2, D107). */
export const ENGINEER_CLAUDE_ONLY = 'The AI Engineer works only with Claude Code, so pick a Claude Code model for it.'
/** A model refused for this seat (400 from the route). */
export class SeatModelRefused extends Error {}

/** Settings > Advanced: one seat's model (null puts it back on the team's AI). A founder click. */
export async function setSeatModel(key: string, ref: string | null): Promise<void> {
  if (ref !== null && !allowedRef(ref)) throw new SeatModelRefused('That model can’t be used here.')
  // The AI Engineer runs Claude Code itself (7c-2, D107): any other model is refused here, not only hidden on the screen.
  if (key === ENGINEER_KEY && ref !== null && !ref.startsWith('claude-code:')) throw new SeatModelRefused(ENGINEER_CLAUDE_ONLY)
  const { data, error } = await db().from('seats').update({ model: ref }).eq('key', key).select('key')
  if (error) throw new Error(`Could not save the model: ${error.message}`)
  if (!data?.length) throw new Error('There is no such seat.')
}

/**
 * Settings > Advanced's form, split: each seat's pick goes to `seats` (null = the team's AI), and
 * only the agents that aren't seats (the marketing team, intake) stay in profiles.agent_models.
 * Seat keys are dropped from profiles, so a seat set back to the team's AI can't fall through
 * to an old pick left there. A pick that matches the team-wide choice (or the agent's own
 * default when there is none) isn't stored, so switching the team's AI later moves it too.
 *
 * A hired seat (6a-2) never takes another agent's pick: the Designer runs as `creative`, and the
 * marketing team's `creative` pick stays the marketing team's. Its own pick comes from the field
 * named after it; with no such field in the form it is left out of `seats` (left as it is).
 */
export function splitModelChoices(
  body: Record<string, unknown>,
  profileModels: Record<string, string> | null | undefined,
  seatKeys: string[],
  agents: Array<{ key: string; defaultRef: string }>,
  /** Seat key -> the agent it runs as, where they differ (the Checker runs as `director`, 5a-2). */
  runsAs: Record<string, string> = {},
): { profile: Record<string, string>; seats: Record<string, string | null> } {
  const team = (profileModels ?? {})[DEFAULT_KEY]
  const profile: Record<string, string> = team ? { [DEFAULT_KEY]: team } : {}
  const seats: Record<string, string | null> = {}
  const own = seatKeys.filter(k => !ownsItsRuns(k))
  for (const k of own) seats[k] = null
  const pickOf = (v: unknown, defaultRef: string | undefined) => typeof v === 'string' && allowedRef(v) && v !== (team ?? defaultRef) ? v : null
  // Each agent's pick goes to the seat that runs as it: its own key, or one whose runs_as names it.
  const seatOf = (agent: string) => own.find(k => (runsAs[k] ?? k) === agent) ?? null
  for (const { key, defaultRef } of agents) {
    const pick = pickOf(body[key], defaultRef)
    const seat = seatOf(key)
    if (seat) seats[seat] = pick
    else if (pick) profile[key] = pick
  }
  for (const k of seatKeys.filter(k => ownsItsRuns(k) && Object.hasOwn(body, k))) {
    // The AI Engineer's own default is Claude Code's Sonnet, whatever the team's AI (7c-2): only that
    // is stored as null; any other pick is kept as sent, so setSeatModel can refuse one that isn't Claude Code's.
    if (k === ENGINEER_KEY) { const v = body[k]; seats[k] = typeof v === 'string' && v !== ENGINEER_DEFAULT_MODEL ? v : null; continue }
    seats[k] = pickOf(body[k], agents.find(a => a.key === runsAs[k])?.defaultRef)
  }
  return { profile, seats }
}

/** The team-wide switch: every seat goes back to the team's AI. */
export async function clearSeatModels(): Promise<void> {
  const { error } = await db().from('seats').update({ model: null }).not('model', 'is', null)
  if (error) throw new Error(`Could not reset the seats' models: ${error.message}`)
}

/**
 * Turn a seat on, off or retire it. Turning one on re-checks its words against every other
 * active seat and refuses a clash: two seats never own the same phrase.
 */
export async function setSeatStatus(key: string, status: SeatStatusValue): Promise<void> {
  if (!['active', 'off', 'retired'].includes(status)) throw new Error('Unknown seat status.')
  const seats = await readSeats()
  const seat = seats.find(s => s.key === key)
  if (!seat) throw new Error('There is no such seat.')
  // A seat MarkOS retired stays retired: markos_ensure_seats() would retire it again at boot.
  // A retired row stays retired too (6a review): Approve on a new hire card
  // (markos_hire_seat) is the only way back, never Turn on, Turn off or a limit.
  if (status !== 'retired' && (RETIRED_SEAT_KEYS.includes(key) || seat.status === 'retired')) throw new SeatRetired()
  if (status === 'active') {
    const clash = overlaps([seat, ...seats.filter(s => s.key !== key && s.status === 'active')])
    if (clash.length) throw new Error(`Another seat already owns: ${clash.join(', ')}`)
  }
  // Conditional on the row as read: a retirement that landed meanwhile wins.
  const q = db().from('seats').update({ status }).eq('key', key)
  const { data, error } = await (status === 'retired' ? q : q.neq('status', 'retired')).select('key')
  if (error) throw new Error(`Could not save the seat: ${error.message}`)
  if (!data?.length) throw new SeatRetired()
}

/** The words a retired seat's Turn on, Turn off or limit is refused with (409 from the route). */
export const SEAT_RETIRED_TEXT = 'That role was retired. To bring it back, add it again from “+ Add a role”.'
/** Turn on, Turn off or a limit on a retired seat (6a review): refused, nothing changes. */
export class SeatRetired extends Error {
  constructor() { super(SEAT_RETIRED_TEXT); this.name = 'SeatRetired' }
}

/** Turning Myra off is refused: every ask passes through her (D43). */
export const MYRA_STAYS_ON = 'Myra passes every ask on. Use Pause to stop everything.'
/** The text a task cancelled by Turn off carries. */
export const turnedOffText = (name: string) => `You turned ${name} off`

/**
 * Turn off (a founder click, only from app/api/team/[seat]/route.ts; Slice 5a-5, D43): the seat
 * makes no AI calls until you turn it back on (lib/company/seat-of.ts refuses them at the
 * gateway, and every try of a call already in flight reads the seat again). In this order:
 *   1. this process refuses the seat's calls at once, before anything is written;
 *   2. what it is doing now stops: every AI call in flight for it, a task it runs (in its own
 *      job or inside a night), a night step of its, a check the Checker is reading, a marketing
 *      run, each with the SeatOff as the reason, so each ends cancelled, never failed;
 *   3. the switch is written;
 *   4. its queued, waiting and running tasks are marked cancelled ("You turned <name> off"), a
 *      repeat's task gives back its period, and the asks they belonged to settle.
 * Returns how many tasks ended cancelled.
 */
export async function turnSeatOff(key: string): Promise<number> {
  if (key === 'chief_of_staff') throw new Error(MYRA_STAYS_ON)
  if (!(TEAM_KEYS as readonly string[]).includes(key) && key !== 'gate' && key !== SUPPORT_KEY) throw new Error('That seat can’t be turned off here.')
  // setSeatStatus's own refusals, checked before anything is stopped.
  const row = (await readSeats()).find(s => s.key === key)
  if (!row) throw new Error('There is no such seat.')
  // Before anything is stopped: a retired seat has nothing running and stays retired.
  if (RETIRED_SEAT_KEYS.includes(key) || row.status === 'retired') throw new SeatRetired()
  const { seatName } = await import('@/lib/ui/seats')
  return stopSeat(key, turnedOffText(seatName(key) ?? key), () => setSeatStatus(key, 'off'))
}

/**
 * Turn off's steps 1–4, shared with Retire (6a-3): refuse the seat's calls in this process, stop
 * what it is doing now, run `write` (the switch, or the retirement), then cancel its open work
 * with `text`. Returns how many tasks ended cancelled.
 */
async function stopSeat(key: string, text: string, write: () => Promise<unknown>): Promise<number> {
  const [{ SeatOff, forgetSeatStates, holdSeatOff, stopSeatWork }, { cancelJob, runningJobIds }, { setStatus }, { settleAsk }] = await Promise.all([
    import('./seat-of'), import('@/lib/utils/jobs'), import('./work'), import('@/lib/engine/execs/tasks'),
  ])
  const reason = new SeatOff(key, text)
  // 1 and 2: refuse, then stop.
  holdSeatOff(key)
  stopSeatWork(key, reason)
  const { data: open } = await db().from('tasks').select('id, status, origin, directive_id, root_id').eq('exec', key).in('status', [...OPEN_STATUSES])
  for (const t of open ?? []) cancelJob(`task:${t.id}`, reason)
  if (key === 'gate') for (const id of runningJobIds().filter(j => j.startsWith('check:'))) cancelJob(id, reason)
  if (key === 'cmo') {
    // The marketing runs (lib/engine/orchestrator.ts): a launch, a strategy revision, one agent's run, the weekly review.
    const { data: runs } = await marketingRuns(db().from('agent_runs').select('id, run_type')).eq('status', 'running')
    for (const r of runs ?? []) {
      const type = String(r.run_type ?? '')
      if (['launch', 'strategy_revision', 'weekly_review'].includes(type) || type.startsWith('agent:')) cancelJob(String(r.id), reason)
    }
  }
  // 3: the switch. Should the write fail, this process lets the seat's calls start again.
  try { await write() } catch (err) { forgetSeatStates(key); throw err }
  forgetSeatStates(key)
  // 4: the work, cancelled. A running task may have cancelled itself first (its own catch): counted too.
  let n = 0
  for (const t of open ?? []) {
    const mine = await setStatus(String(t.id), [...OPEN_STATUSES], 'cancelled', { by: 'turn_off', patch: { error_message: text, finished_at: nowIso() } })
    if (mine) {
      if (t.origin === 'routine' && t.directive_id) {
        const { releaseRunOf } = await import('./routines')
        await releaseRunOf(String(t.directive_id)).catch(() => {})
      }
      await settleAsk(t as { directive_id: string | null; root_id: string | null }).catch(() => {})
    }
    const { data: now } = mine ? { data: null } : await db().from('tasks').select('status').eq('id', t.id).maybeSingle()
    if (mine || now?.status === 'cancelled') n++
  }
  return n
}

/** Turn on (a founder click): word clashes are checked again; a seat the breaker turned off is refused. */
export async function turnSeatOn(key: string): Promise<void> {
  const seat = (await readSeats()).find(s => s.key === key)
  if (!seat) throw new Error('There is no such seat.')
  if (seat.tripped_at) throw new Error('This seat was turned off after failed nights. Use Turn it back on, which runs the Test first.')
  // Support waiting for its first click (6b-1, D72): only Connect inbox or Paste an email turns it on.
  if (seat.waiting_for) throw new Error(SUPPORT_NEEDS_CLICK)
  // The AI Engineer after a failed preflight (7b-1, D90): only Try again turns it back on, after a pass.
  if (seat.preflight_state === 'failed') throw new Error(PREFLIGHT_NEEDS_TRY_AGAIN)
  await setSeatStatus(key, 'active')
  const { forgetSeatStates } = await import('./seat-of')
  forgetSeatStates(key)
  // The Checker back on: drafts it couldn't read while off go back to it (never throws).
  if (key === 'gate') { const { requeueChecks } = await import('./checker'); await requeueChecks() }
}

/** The night limit's bounds (the column's check, 20261230100000_seat_limits.sql). */
export const SEAT_LIMIT_MIN = 1
export const SEAT_LIMIT_MAX = 40

/** The seats that can have a night limit: the execs and hired seats (6a-2). Myra writes the brief and passes every ask on; the Checker's reads keep drafts out of Approve all. */
export function limitable(key: string): boolean {
  return ((TEAM_KEYS as readonly string[]).includes(key) || key === SUPPORT_KEY) && !RETIRED_SEAT_KEYS.includes(key)
}

/** A limit outside 1–40, or not a whole number. */
export class LimitError extends Error {}

/**
 * The seat's night limit (Slice 5b-4, D54): at most `calls` AI calls a night for its own night
 * work, or null for none. A founder click, called only from app/api/team/[seat]/route.ts. It
 * changes no status, starts and stops nothing: the night reads it before each step.
 */
export async function setSeatLimit(key: string, calls: number | null): Promise<void> {
  if (!limitable(key)) throw new LimitError('This team member can’t have a night limit.')
  if (calls !== null && !(Number.isInteger(calls) && calls >= SEAT_LIMIT_MIN && calls <= SEAT_LIMIT_MAX)) {
    throw new LimitError(`Choose a whole number from ${SEAT_LIMIT_MIN} to ${SEAT_LIMIT_MAX}, or no limit.`)
  }
  const { data, error } = await db().from('seats').update({ night_calls: calls }).eq('key', key).neq('status', 'retired').select('key')
  if (error) throw new Error(`Could not save the limit: ${error.message}`)
  if (!data?.length) {
    // A retired seat keeps its last limit; a hire through markos_hire_seat sets a new one.
    const { data: row } = await db().from('seats').select('status').eq('key', key).maybeSingle()
    if (row?.status === 'retired') throw new SeatRetired()
    throw new LimitError('There is no such seat.')
  }
}

/** The words on a seat the seat breaker turned off (Slice 4b-4). */
export const TRIPPED_TEXT = 'This seat is off after 3 failed nights'

/**
 * The seat breaker's one write (lib/company/breaker.ts): sets the trip, only from null, so it is
 * one-way and a second call changes nothing. Never writes `status`. True when this call tripped it.
 */
export async function tripSeat(key: string, reason: string): Promise<boolean> {
  const { data, error } = await db().from('seats').update({ tripped_at: nowIso(), tripped_reason: reason.slice(0, 300) })
    .eq('key', key).is('tripped_at', null).select('key')
  if (error) throw new Error(`Could not turn the seat off: ${error.message}`)
  return (data ?? []).length > 0
}

/** Turn it back on was refused: the Test on the seat's model didn't pass. */
export class TripError extends Error {}

/**
 * Turn it back on (a founder click, only from app/api/settings/models/route.ts). The full-size
 * Test runs on the model the seat will use first (Slice 4a-3; a role's own pick since 7c); a failing Test refuses, and the seat stays
 * off. A Paused MarkOS refuses the Test (CapReached 'paused' is thrown, nothing changes).
 * Returns false when the seat wasn't off.
 */
export async function clearTrip(key: string): Promise<boolean> {
  const seat = (await readSeats()).find(s => s.key === key)
  if (!seat) throw new TripError('There is no such seat.')
  if (!seat.tripped_at) return false
  await loadModelOverrides()
  const [{ seatOwnModel }, { fullSizeTest }] = await Promise.all([import('./llm'), import('./ai-test')])
  // The model the seat will really use (7c fix): a role you added on its own pick, else its AI key's;
  // the AI Engineer on its own Claude Code pick, else Claude Code's default, never Engineering's model.
  const ref = seatOwnModel(key, seat.runs_as, key === ENGINEER_KEY ? parseRef(ENGINEER_DEFAULT_MODEL) : null)
  const test = await fullSizeTest(ref)
  if (!test.ok) throw new TripError(`The Test on ${ref.model} didn’t pass, so ${seat.name} stays off. Try another AI for it in Settings.`)
  const { error } = await db().from('seats').update({ tripped_at: null, tripped_reason: null, trip_cleared_at: nowIso() })
    .eq('key', key).not('tripped_at', 'is', null)
  if (error) throw new Error(`Could not turn the seat back on: ${error.message}`)
  const { forgetSeatStates } = await import('./seat-of')
  forgetSeatStates(key)
  if (key === 'gate') { const { requeueChecks } = await import('./checker'); await requeueChecks() }
  return true
}

// ---- hiring (Slice 6a-3, D64–D67) -----------------------------------------------------------

/** Why a hire, Keep, Extend or Retire was refused: the code from the SQL function, and its words. */
export class HireError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

const HIRE_WORDS: Record<string, string> = {
  HIRE_REFUSED: 'That isn’t a hire you approved.',
  HIRE_USED: 'That hire was already made.',
  HIRE_ON_TEAM: 'That role is already on the team.',
  TRIAL_FULL: 'Two roles are already on trial.',
  TEAM_FULL: 'The team already has 20 seats.',
  HIRE_CLASH: 'Another seat already owns one of its words.',
  RETIRE_REFUSED: 'Only a role you added can be retired here.',
}

function hireError(message: string): HireError {
  const code = /^([A-Z_]+):/.exec(message)?.[1] ?? 'HIRE_FAILED'
  return new HireError(code, HIRE_WORDS[code] ?? `Couldn’t add the role: ${message}`)
}

/**
 * The one seat insert (D64): a founder click on Approve (or Start, D67) on a `hire` card, from
 * the Needs-you route only. The database does every check in one transaction (markos_hire_seat):
 * the decision is an approved, unused hire; its template is one of the five; at most 2 on trial
 * and 20 on the team; the words move; nothing clashes. Returns the new seat's key.
 */
export async function hireFromDecision(id: string): Promise<string> {
  const { data, error } = await db().rpc('markos_hire_seat', { p_decision: id, p_now: nowIso() })
  if (error) throw hireError(error.message)
  const key = String(data)
  const { forgetSeatStates } = await import('./seat-of')
  forgetSeatStates(key)
  await calendarChanged()
  return key
}


/** Keep (D66): the trial ends and the seat stays. A founder click on the day-14 card, for the trial it names. */
export async function keepTrial(key: string, trialStartedAt: string): Promise<void> {
  const { data, error } = await db().from('seats').update({ trial_kept_at: nowIso() })
    .eq('key', key).eq('origin', 'founder').neq('status', 'retired').eq('trial_started_at', trialStartedAt).is('trial_kept_at', null).select('key')
  if (error) throw new Error(`Could not keep the role: ${error.message}`)
  if (!data?.length) throw new HireError('NOT_ON_TRIAL', 'That role isn’t on trial.')
  await calendarChanged()
}

/** Extend (D66): 7 more full nights, once. A founder click on the day-14 card, for the trial it names. */
export async function extendTrial(key: string, trialStartedAt: string): Promise<void> {
  const { data, error } = await db().from('seats').update({ trial_extended: true })
    .eq('key', key).eq('origin', 'founder').neq('status', 'retired').eq('trial_started_at', trialStartedAt).is('trial_kept_at', null).eq('trial_extended', false).select('key')
  if (error) throw new Error(`Could not extend the trial: ${error.message}`)
  if (!data?.length) throw new HireError('NOT_EXTENDABLE', 'A trial can be extended once.')
  await calendarChanged()
}

/** What a task cancelled by Retire carries. */
export const retiredText = (name: string) => `You retired ${name}`

/**
 * Retire (D66), a founder click on the day-14 card: as Turn off (its calls refused at once, its
 * work in flight stopped, its open tasks cancelled with "You retired <name>"), but the write is
 * the retirement, which gives its words back to the seats they came from (markos_retire_hired_seat).
 * Its history stays. Returns how many tasks ended cancelled.
 */
export async function retireSeat(key: string, trialStartedAt?: string): Promise<number> {
  const seat = (await readSeats()).find(s => s.key === key)
  if (!seat || seat.origin !== 'founder') throw new HireError('RETIRE_REFUSED', HIRE_WORDS.RETIRE_REFUSED)
  if (seat.status === 'retired') return 0
  // From a day-14 card: only the trial the card names (a role added again has a new trial).
  if (trialStartedAt !== undefined && !sameInstant(seat.trial_started_at, trialStartedAt)) throw new HireError('NOT_ON_TRIAL', 'That role isn’t on trial.')
  const { seatName } = await import('@/lib/ui/seats')
  const n = await stopSeat(key, retiredText(seatName(key) ?? seat.name), async () => {
    const { error } = await db().rpc('markos_retire_hired_seat', { p_key: key, p_now: nowIso() })
    if (error) throw hireError(error.message)
  })
  await calendarChanged()
  return n
}

/** A trial started, moved or ended: the calendar file is rewritten (7c-1, D106). Never throws. */
const calendarChanged = () => import('./calendar-file').then(c => c.refreshCalendarFile())

/** Two timestamps for the same instant (a key's text and the column's may be written differently). */
export function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && (a === b || Date.parse(a) === Date.parse(b))
}

/** How many full nights a trial runs: 14, or 21 once extended (D65, D66). */
export const TRIAL_NIGHTS = 14
export const trialLength = (s: { trial_extended?: boolean | null }) => TRIAL_NIGHTS + (s.trial_extended ? 7 : 0)

/** The seats on trial that are on now (on, not tripped): the night reads them as it starts (6a review). */
export async function trialSeatsOn(): Promise<string[]> {
  const { data, error } = await db().from('seats').select('key')
    .eq('origin', 'founder').eq('status', 'active').is('tripped_at', null).not('trial_started_at', 'is', null).is('trial_kept_at', null)
  if (error) throw new Error(`Could not read the trials: ${error.message}`)
  return (data ?? []).map(s => s.key as string)
}

/**
 * The night's count (D65): each hired seat on trial that was on all night gets this full night,
 * once. `night` is the calendar night's key (breaker.ts nightKey: the 07:00 it belongs to), so
 * several Run-now nights on one date, or a night picked up after MarkOS closed, add one night, as
 * the breaker and the week count them (6a review). Away, Pause, a late start and a night stopped
 * because the AI provider failed don't count (breaker.ts trialNight decides, in the night).
 * `onAtStart`: the seats on trial that were on when the night started (trialSeatsOn); a seat
 * turned on during the night, or off at its end, isn't counted. Returns how many seats it counted.
 */
export async function countTrialNights(night: string, onAtStart: readonly string[]): Promise<number> {
  const { data, error } = await db().from('seats').select('key, trial_nights')
    .eq('origin', 'founder').eq('status', 'active').is('tripped_at', null).not('trial_started_at', 'is', null).is('trial_kept_at', null)
  if (error) throw new Error(`Could not count the trials: ${error.message}`)
  let n = 0
  for (const s of data ?? []) {
    if (!onAtStart.includes(s.key as string)) continue
    const counted = (s.trial_nights ?? []) as string[]
    if (counted.includes(night)) continue
    const { data: done } = await db().from('seats').update({ trial_nights: [...counted, night] })
      .eq('key', s.key).eq('trial_nights', `{${counted.join(',')}}`).select('key')
    n += (done ?? []).length
  }
  return n
}

// ---- Support (Slice 6b-1, D72) ------------------------------------------------------------

/** Generic Turn on, while Support waits for its first click. */
export const SUPPORT_NEEDS_CLICK = 'Connect the inbox or paste an email to turn Support on.'

/**
 * Support's first click: Connect inbox (app/api/settings/connections/imap) or Paste an email (the
 * Support room's paste route), both founder clicks. Clears `waiting_for` and turns Support on, in
 * one conditional update on the row as it waits. A seat you turned off since (no `waiting_for`)
 * stays off: later clicks never turn it back on (Turn on in its room does). The only writer of
 * `waiting_for` besides disconnectSupport and the seed (tests/company/seat-writers.test.ts).
 * Returns true when this click turned it on.
 */
export async function connectSupport(): Promise<boolean> {
  const { data, error } = await db().from('seats').update({ status: 'active', waiting_for: null })
    .eq('key', SUPPORT_KEY).eq('waiting_for', 'connection').neq('status', 'retired').select('key')
  if (error) throw new Error(`Could not turn Support on: ${error.message}`)
  const { forgetSeatStates } = await import('./seat-of')
  forgetSeatStates(SUPPORT_KEY)
  return (data ?? []).length > 0
}

/**
 * Disconnect inbox (a founder click): Support goes back to waiting, off, so it makes no call until
 * Connect or Paste again. Its open work stops as with Turn off. Returns how many tasks ended cancelled.
 */
export async function disconnectSupport(): Promise<number> {
  const row = (await readSeats()).find(s => s.key === SUPPORT_KEY)
  if (!row || row.waiting_for) return 0
  const { seatName } = await import('@/lib/ui/seats')
  return stopSeat(SUPPORT_KEY, turnedOffText(seatName(SUPPORT_KEY) ?? 'Support'), async () => {
    const { error } = await db().from('seats').update({ status: 'off', waiting_for: 'connection' }).eq('key', SUPPORT_KEY).neq('status', 'retired')
    if (error) throw new Error(`Could not turn Support off: ${error.message}`)
  })
}

// ---- the AI Engineer's preflight (Slice 7b-1, D90) -------------------------------------------

/** Said when Turn on is clicked on an AI Engineer whose preflight failed. */
export const PREFLIGHT_NEEDS_TRY_AGAIN = 'The AI Engineer’s practice run didn’t pass. Use Try again in its room: it turns back on only after a pass.'

/**
 * Whether the AI Engineer may take a real item now (D90's invariant): on the team, at work (not
 * off, not tripped, not retired) and its preflight passed on this computer since it was hired or
 * restored. Pure, over the seat row; 7b-2's queue asks it before every item.
 */
export function engineerMayTakeItem(row: Pick<Seat, 'key' | 'status'> & { tripped_at?: string | null; preflight_ok_at?: string | null; preflight_state?: string | null } | null | undefined): boolean {
  return !!row && row.key === ENGINEER_KEY && isWorking(row) && !!row.preflight_ok_at && row.preflight_state == null
}

/** engineerMayTakeItem for the seat as it is in the database now (never a cached read). */
export async function engineerReady(): Promise<boolean> {
  const { data, error } = await db().from('seats').select('key, status, tripped_at, preflight_ok_at, preflight_state').eq('key', ENGINEER_KEY).maybeSingle()
  if (error) throw new Error(`Could not read the AI Engineer: ${error.message}`)
  return engineerMayTakeItem(data as Seat | null)
}

/**
 * The preflight run this process is running, if any (the promise lives here, so the seat room can
 * tell a live "running" from one whose process lost track of it, fix round 1 N2).
 */
const preflightShared = globalThis as { __markosPreflight?: Promise<unknown> | null }
export function setPreflightLive(p: Promise<unknown> | null): void { preflightShared.__markosPreflight = p }
export function preflightLive(): boolean { return !!preflightShared.__markosPreflight }
export function preflightLivePromise(): Promise<unknown> | null { return preflightShared.__markosPreflight ?? null }

/**
 * The preflight starts: after Approve (`first`: a hired AI Engineer with no preflight yet), or on
 * Try again (`retry`: from a failure, which had turned it off; from a hired seat whose first run
 * never started; or from a "running" that no live run in this process owns, so a run whose verdict
 * couldn't be saved is never stuck). It is turned back on, still with no pass, so Turn off can stop
 * the run. Returns the run's token (its verdict is saved only with it), or null when it couldn't
 * start. A row that is retired never starts one.
 */
export async function markPreflightRunning(how: 'first' | 'retry', o: { stuckOk?: boolean } = {}): Promise<string | null> {
  const run = randomUUID()
  const start = async (from: 'failed' | 'never' | 'stuck') => {
    let q = db().from('seats')
      .update(how === 'retry' ? { preflight_state: 'running', preflight_reason: null, preflight_ok_at: null, preflight_run: run, status: 'active' } : { preflight_state: 'running', preflight_reason: null, preflight_run: run })
      .eq('key', ENGINEER_KEY).eq('origin', 'founder').neq('status', 'retired')
    q = from === 'failed' ? q.eq('preflight_state', 'failed') : from === 'stuck' ? q.eq('preflight_state', 'running') : q.is('preflight_state', null).is('preflight_ok_at', null)
    const { data, error } = await q.select('key')
    if (error) throw new Error(`Could not start the AI Engineer’s practice run: ${error.message}`)
    return !!data?.length
  }
  // Try again also covers a first run that never started, and a "running" nobody here is running.
  const ok = how === 'retry'
    ? (await start('failed')) || (await start('never')) || ((o.stuckOk ?? !preflightLive()) && (await start('stuck')))
    : await start('never')
  forgetSeatStatesSoon()
  return ok ? run : null
}
const forgetSeatStatesSoon = () => { void import('./seat-of').then(m => m.forgetSeatStates(ENGINEER_KEY)) }

/** Whether a seat is at work now (on, not tripped), read from the database, never a cached state. */
export async function seatWorkingNow(key: string): Promise<boolean> {
  const { data, error } = await db().from('seats').select('status, tripped_at').eq('key', key).maybeSingle()
  if (error) throw new Error(`Could not read the seat: ${error.message}`)
  return !!data && isWorking(data as Pick<Seat, 'status'> & { tripped_at?: string | null })
}

/** Said for a preflight this process was running when MarkOS stopped. */
export const PREFLIGHT_INTERRUPTED = 'MarkOS stopped before it finished'

/**
 * At boot: a preflight marked running belongs to a process that is gone, so it failed (the seat is
 * turned off and its room shows Try again). Its copy, practice repo and outside files sit under the
 * AI Engineer's own folders and the system temp folder, and the next run's place check reports them.
 */
export async function failInterruptedPreflight(): Promise<number> {
  const { data, error } = await db().from('seats')
    .update({ preflight_state: 'failed', preflight_reason: PREFLIGHT_INTERRUPTED, preflight_ok_at: null, preflight_run: null, status: 'off' })
    .eq('key', ENGINEER_KEY).eq('preflight_state', 'running').neq('status', 'retired').select('key')
  if (error) throw new Error(`Could not read the AI Engineer’s practice run: ${error.message}`)
  if (data?.length) forgetSeatStatesSoon()
  return data?.length ?? 0
}

/**
 * The preflight's verdict, written by code, only from 'running': a pass sets preflight_ok_at; a
 * failure turns the seat off with the reason, so it reads "Off · preflight failed: <reason>" and
 * only Try again brings it back. A pass never turns the seat on (you may have turned it off meanwhile).
 */
export async function finishPreflight(v: { ok: true } | { ok: false; reason: string }, run: string): Promise<boolean> {
  const patch = v.ok
    ? { preflight_state: null, preflight_reason: null, preflight_ok_at: nowIso(), preflight_run: null }
    : { preflight_state: 'failed', preflight_reason: v.reason.slice(0, 300), preflight_ok_at: null, preflight_run: null, status: 'off' }
  // Only the run that started it (its token) writes its verdict: an older run finishing late can't.
  const { data, error } = await db().from('seats').update(patch).eq('key', ENGINEER_KEY).eq('preflight_state', 'running').eq('preflight_run', run).neq('status', 'retired').select('key')
  if (error) throw new Error(`Could not save the AI Engineer’s practice run: ${error.message}`)
  const { forgetSeatStates } = await import('./seat-of')
  forgetSeatStates(ENGINEER_KEY)
  return !!data?.length
}
