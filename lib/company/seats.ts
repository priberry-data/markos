// The seats table (Slice 3a): who is on the team, which AI each seat runs as, what it owns and
// what it can use. Server-only. Not to be confused with lib/ui/seats.ts, which keeps the screen
// words (plain names and roles) and stays the import for UI code.
//
// The only app writers to `seats` are setSeatModel, setSeatStatus, clearSeatModels, tripSeat,
// clearTrip and setSeatLimit below, and none of them inserts: the seed comes from markos_ensure_seats() in the migration
// (tests/company/seat-writers.test.ts). A future "Add a role" needs its own founder-click
// handler here.
import { cache } from 'react'
import { db } from '@/lib/db'
import { EXEC_KEYS, RETIRED_SEAT_KEYS, type ExecKey } from '@/lib/engine/schemas'
import { AGENT_KEYS, DEFAULT_KEY, allowedRef, modelFor, setModelOverrides, type AgentKey } from '@/lib/llm/models'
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
}

const COLS = 'key, name, title, runs_as, model, reports_to, owns, capabilities, level, status, origin, created_at, tripped_at, tripped_reason, trip_cleared_at, night_calls'

/** Taking work: active, and not turned off by the seat breaker. */
export function isWorking(s: Pick<Seat, 'status'> & { tripped_at?: string | null }): boolean {
  return s.status === 'active' && !s.tripped_at
}

async function readSeats(): Promise<Seat[]> {
  const { data, error } = await db().from('seats').select(COLS).order('created_at').order('key')
  if (error) throw new Error(`Could not read the team: ${error.message}`)
  return (data ?? []) as Seat[]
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
  return (await activeSeats()).filter(s => (EXEC_KEYS as readonly string[]).includes(s.key))
}

export function isTaskSeat(seats: Array<Pick<Seat, 'key' | 'status'> & { tripped_at?: string | null }>, key: string | null | undefined): key is ExecKey {
  return !!key && (EXEC_KEYS as readonly string[]).includes(key) && seats.some(s => s.key === key && isWorking(s))
}

export async function seatFor(key: string): Promise<Seat | null> {
  return (await listSeats()).find(s => s.key === key) ?? null
}

/** The merged per-agent models: profiles.agent_models first, then each seat's own model wins. */
export function mergeModels(profileModels: Record<string, string> | null | undefined, seats: Pick<Seat, 'runs_as' | 'model'>[]): Partial<Record<AgentKey | typeof DEFAULT_KEY, string>> {
  const out: Record<string, string> = { ...(profileModels ?? {}) }
  for (const s of seats) if (s.model) out[s.runs_as] = s.model
  return out as Partial<Record<AgentKey | typeof DEFAULT_KEY, string>>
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
  // Each Ollama model on this computer is asked where it really runs (review 4a, S3), so a cloud
  // model under another name reads as remote everywhere, the gateway included. Cached; never fails.
  await probeSeatModels()
  // Keep everything on this computer follows the models when it is unset (lib/company/privacy.ts).
  noteModelsLoaded()
}

async function probeSeatModels(): Promise<void> {
  const { onThisComputer, probeOllama } = await import('./local')
  const models = new Set(AGENT_KEYS.map(k => modelFor(k)).filter(r => r.provider === 'ollama' && onThisComputer(r)).map(r => r.model))
  await Promise.all([...models].map(m => probeOllama(m).catch(() => null)))
}

/** At boot: any seed seat a restore or an old database lacks is put back. */
export async function ensureSeats(): Promise<number> {
  const { data, error } = await db().rpc('markos_ensure_seats')
  if (error) throw new Error(`Could not set up the team: ${error.message}`)
  return Number(data ?? 0)
}

/** Settings > Advanced: one seat's model (null puts it back on the team's AI). A founder click. */
export async function setSeatModel(key: string, ref: string | null): Promise<void> {
  if (ref !== null && !allowedRef(ref)) throw new Error('That model can’t be used here.')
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
  for (const k of seatKeys) seats[k] = null
  // Each agent's pick goes to the seat that runs as it: its own key, or one whose runs_as names it.
  const seatOf = (agent: string) => seatKeys.find(k => (runsAs[k] ?? k) === agent) ?? null
  for (const { key, defaultRef } of agents) {
    const v = body[key]
    const pick = typeof v === 'string' && allowedRef(v) && v !== (team ?? defaultRef) ? v : null
    const seat = seatOf(key)
    if (seat) seats[seat] = pick
    else if (pick) profile[key] = pick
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
  if (status !== 'retired' && RETIRED_SEAT_KEYS.includes(key)) throw new Error('That seat was retired.')
  if (status === 'active') {
    const clash = overlaps([seat, ...seats.filter(s => s.key !== key && s.status === 'active')])
    if (clash.length) throw new Error(`Another seat already owns: ${clash.join(', ')}`)
  }
  const { error } = await db().from('seats').update({ status }).eq('key', key)
  if (error) throw new Error(`Could not save the seat: ${error.message}`)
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
  if (!(EXEC_KEYS as readonly string[]).includes(key) && key !== 'gate') throw new Error('That seat can’t be turned off here.')
  // setSeatStatus's own refusals, checked before anything is stopped.
  if (!(await readSeats()).some(s => s.key === key)) throw new Error('There is no such seat.')
  if (RETIRED_SEAT_KEYS.includes(key)) throw new Error('That seat was retired.')
  const [{ SeatOff, forgetSeatStates, holdSeatOff, stopSeatWork }, { cancelJob, runningJobIds }, { setStatus }, { settleAsk }, { seatName }] = await Promise.all([
    import('./seat-of'), import('@/lib/utils/jobs'), import('./work'), import('@/lib/engine/execs/tasks'), import('@/lib/ui/seats'),
  ])
  const text = turnedOffText(seatName(key) ?? key)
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
  try { await setSeatStatus(key, 'off') } catch (err) { forgetSeatStates(key); throw err }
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
  await setSeatStatus(key, 'active')
  const { forgetSeatStates } = await import('./seat-of')
  forgetSeatStates(key)
  // The Checker back on: drafts it couldn't read while off go back to it (never throws).
  if (key === 'gate') { const { requeueChecks } = await import('./checker'); await requeueChecks() }
}

/** The night limit's bounds (the column's check, 20261230100000_seat_limits.sql). */
export const SEAT_LIMIT_MIN = 1
export const SEAT_LIMIT_MAX = 40

/** The seats that can have a night limit: the execs. Myra writes the brief and passes every ask on; the Checker's reads keep drafts out of Approve all. */
export function limitable(key: string): boolean {
  return (EXEC_KEYS as readonly string[]).includes(key) && !RETIRED_SEAT_KEYS.includes(key)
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
  const { data, error } = await db().from('seats').update({ night_calls: calls }).eq('key', key).select('key')
  if (error) throw new Error(`Could not save the limit: ${error.message}`)
  if (!data?.length) throw new LimitError('There is no such seat.')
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
 * Test runs on the seat's model first (Slice 4a-3); a failing Test refuses, and the seat stays
 * off. A Paused MarkOS refuses the Test (CapReached 'paused' is thrown, nothing changes).
 * Returns false when the seat wasn't off.
 */
export async function clearTrip(key: string): Promise<boolean> {
  const seat = (await readSeats()).find(s => s.key === key)
  if (!seat) throw new TripError('There is no such seat.')
  if (!seat.tripped_at) return false
  await loadModelOverrides()
  const [{ seatModel }, { fullSizeTest }] = await Promise.all([import('./llm'), import('./ai-test')])
  const ref = seatModel(seat.runs_as)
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
