// Whose work an AI call is, and Turn off's one enforcement point (Slice 5a-5, D43).
//
// seatForAgent() moved here from lib/ui/team.ts (which re-exports it), so the gateway in
// ./llm.ts can ask it without importing a screen. refuseIfSeatOff() is called by that gateway
// before every call: a call whose agent belongs to a seat that is off (turned off by you, or by
// the seat breaker) throws SeatOff and never starts. Myra's calls are always allowed (she can't be
// turned off), calls with no seat (product intake, the assistant) are unaffected, and the
// full-size Test is exempt: it tests a model, not a seat's work, so Turn it back on still works.
import type { SeatKey } from '@/lib/engine/execs/team-status'
import { AGENT_KEYS, parseRef } from '@/lib/llm/models'
import type { ModelRef } from '@/lib/llm/types'
import { isSeat, seatName } from '@/lib/ui/seats'
import { ENGINEER_KEY, RETIRED_SEAT_TEXT, ownsItsRuns } from '@/lib/engine/schemas'
import { currentItem } from './item-scope'

/**
 * The marketing specialists work for the CMO. `director` (the AI key that checks drafts) counts
 * toward the Checker since Slice 5a-2: the Checker runs as it.
 */
const MARKETING_AGENTS = ['research', 'strategy', 'content', 'search', 'distribution', 'creative', 'pr', 'ads', 'review']

/**
 * The seat an llm_calls row counts toward. Seats count their own calls; the marketing team
 * counts toward Marketing; fundraising (`investor`) toward Money, where its page lives
 * (/team/cfo/fundraising). Product intake and the assistant are nobody's seat: null.
 */
/**
 * The seats MarkOS retired in 7a-1 (D86). Their keys are no longer seats on Team, but a call made as
 * one still belongs to it: outside a hired seat's run it is refused (the seat isn't active), and an
 * old llm_calls row still counts toward it. `platform` is Security's AI key: inside Security's own
 * run seatOfCall gives `security`, so Security's calls still run.
 */
const RETIRED_IN_7A: readonly string[] = ['qa', 'platform']

export function seatForAgent(agent: string): SeatKey | null {
  if (isSeat(agent)) return agent
  if (RETIRED_IN_7A.includes(agent)) return agent as SeatKey
  if (agent === 'director') return 'gate'
  if (MARKETING_AGENTS.includes(agent)) return 'cmo'
  if (agent === 'investor') return 'cfo'
  return null
}

/**
 * The seat a call belongs to (Slice 6a-2, D58): one rule for Turn off, the seat limit's count, the
 * breaker's charge and spend. Inside a hired seat's run (the item scope executeTask opens) every
 * call is that seat's, nested calls included (V5 as the rule), except the Checker's and Myra's,
 * which stay theirs. Everywhere else it is seatForAgent(agent), as before 6a: the seed seats'
 * runs_as keys are unique, so for them nothing changes. That is how two seats share one AI key:
 * the Designer runs as `creative`, and its calls are the Designer's, never Marketing's.
 */
export function seatOfCall(agent: string): SeatKey | null {
  const own = seatForAgent(agent)
  const item = currentItem()
  if (!item || !ownsItsRuns(item.seat)) return own
  if (own === 'gate' || own === 'chief_of_staff') return own
  return item.seat
}

/**
 * seatOfCall for a recorded call (6a-2): `runSeat` is the seat of the seat run it was made in
 * (llm_calls.run_id -> agent_runs.seat), standing in for the item scope. A call in a hired seat's
 * run is that seat's, the Checker's and Myra's excepted; any other call is seatForAgent(agent).
 */
export function seatOfRow(agent: string, runSeat: string | null | undefined): SeatKey | null {
  // The AI Engineer runs as `cto` (D88): a call in its run is its own (7a-3). It joins ownsItsRuns
  // with HIRE_KEYS in 7b-1; until then it is named here, and nothing makes such a run but its runner.
  if (runSeat === ENGINEER_KEY) return ENGINEER_KEY as unknown as SeatKey
  const own = seatForAgent(agent)
  if (!ownsItsRuns(runSeat) || own === 'gate' || own === 'chief_of_staff') return own
  return runSeat
}

// ---- a hired seat's own model (6a-2) ------------------------------------------------------
// A hired seat shares its AI key (runs_as) with another seat or the marketing team, so its model
// can't go into lib/llm's per-agent overrides. ./seats.ts loadModelOverrides keeps the picks here;
// ./llm.ts applies one per call, inside that seat's own runs only. On globalThis, like the rest.
const modelShared = globalThis as { __markosHiredModels?: Record<string, string> }

export function setHiredModels(models: Record<string, string>): void {
  modelShared.__markosHiredModels = { ...models }
}

/** Every hired seat's model, parsed (for the probe of models on this computer). */
export function hiredModelRefs(): ModelRef[] {
  return Object.values(modelShared.__markosHiredModels ?? {}).map(v => parseRef(v)).filter((r): r is ModelRef => !!r)
}

/**
 * The model this call's hired seat picked, or null: not inside a hired seat's run, the seat is on
 * the team's AI, or a test forces one model for everything (as lib/llm's modelFor: forced first).
 */
export function hiredModelFor(agent: string): ModelRef | null {
  return hiredModelOf(seatOfCall(agent))
}

/** A hired seat's own model by its key, outside any run (the night's paid-key check), or null. */
export function hiredModelOf(seat: string | null | undefined): ModelRef | null {
  if (!ownsItsRuns(seat) || parseRef(process.env.MARKOS_FORCE_MODEL)) return null
  return parseRef(modelShared.__markosHiredModels?.[seat])
}

/** Every agent name whose calls count toward a seat. */
export function agentsFor(seat: SeatKey): string[] {
  return [seat, ...AGENT_KEYS.filter(a => a !== seat && seatForAgent(a) === seat)]
}

/** A call refused because its seat is off. Not the seat's fault and not the provider's. */
export class SeatOff extends Error {
  override name = 'SeatOff'
  /** `tripped`: the seat breaker turned it off, not you (the words never blame your Turn off then). */
  constructor(readonly seat: string, message = 'That team member is off.', readonly tripped = false) { super(message) }
}

/** The purpose the full-size Test's calls carry (lib/company/ai-test.ts): exempt from Turn off. */
export const FULL_SIZE_TEST = 'full-size test'

// One read of the seats per second at most (a monotonic timer, not the clock, so a pinned test
// clock never keeps it fresh); Turn off and Turn on clear it at once. The generation counter makes
// a clear final: a read that started before forgetSeatStates() can't put its older answer back.
// `offNow` holds the seats Turn off is turning off in this process, refused before the database
// says so, so no call starts in the moment between the click and the write.
const shared = globalThis as {
  __markosSeatOn?: { at: number; gen: number; on: Map<string, boolean>; tripped: Set<string> }
  __markosSeatGen?: number
  __markosSeatOffNow?: Set<string>
  __markosSeatWork?: Map<string, Set<(reason: SeatOff) => void>>
}
const generation = () => shared.__markosSeatGen ?? 0

/**
 * Forget the cached seat states, and what Turn off held in memory: for `seat` only when given (so
 * turning off a second seat can't drop the first one's hold), for every seat when not (tests).
 */
export function forgetSeatStates(seat?: string): void {
  shared.__markosSeatGen = generation() + 1
  shared.__markosSeatOn = undefined
  if (seat) shared.__markosSeatOffNow?.delete(seat)
  else shared.__markosSeatOffNow?.clear()
}

/** Turn off, before its write: this process refuses the seat's calls from now on. */
export function holdSeatOff(seat: string): void {
  shared.__markosSeatGen = generation() + 1
  shared.__markosSeatOn = undefined
  ;(shared.__markosSeatOffNow ??= new Set()).add(seat)
}

async function seatStates(): Promise<{ on: Map<string, boolean>; tripped: Set<string> }> {
  const hit = shared.__markosSeatOn
  if (hit && hit.gen === generation() && performance.now() - hit.at < 1000) return hit
  const { db } = await import('@/lib/db')
  // A clear while the read was out means the answer may be older than the clear: read again.
  for (let i = 0; ; i++) {
    const gen = generation()
    const { data, error } = await db().from('seats').select('key, status, tripped_at')
    if (error) throw new Error(`Could not read the team: ${error.message}`)
    const on = new Map((data ?? []).map(s => [String(s.key), s.status === 'active' && !s.tripped_at]))
    const tripped = new Set((data ?? []).filter(s => s.tripped_at).map(s => String(s.key)))
    if (gen === generation()) { shared.__markosSeatOn = { at: performance.now(), gen, on, tripped }; return shared.__markosSeatOn }
    if (i >= 4) return { on, tripped }
  }
}

/** Is this seat taking calls right now? False when off (held by Turn off, or in the database). */
async function seatOn(seat: string): Promise<boolean> {
  if (shared.__markosSeatOffNow?.has(seat)) return false
  return (await seatStates()).on.get(seat) !== false
}

/** Why a call of this seat is refused: off by you, or by the seat breaker (then it says so). */
async function offError(seat: string): Promise<SeatOff> {
  const name = seatName(seat) ?? seat
  // A seat MarkOS retired (7a-1) never comes back on, so the words don't offer it.
  if (RETIRED_IN_7A.includes(seat)) return new SeatOff(seat, `${name}: ${RETIRED_SEAT_TEXT.toLowerCase()}, so it makes no AI calls.`)
  const tripped = !shared.__markosSeatOffNow?.has(seat) && (await seatStates()).tripped.has(seat)
  return tripped
    ? new SeatOff(seat, `${name} is off after 3 failed nights: it makes no AI calls until you turn it back on in Settings.`, true)
    : new SeatOff(seat, `${name} is off: it makes no AI calls until you turn it back on.`)
}

/** A SeatOff, by name (module copies can each have their own class). */
export function isSeatOff(err: unknown): err is SeatOff {
  return err instanceof Error && err.name === 'SeatOff'
}

/** The seat whose off switch stops this call, or null: Myra, seatless agents and the full-size Test. */
export function stoppableSeat(agent: string, purpose?: string | null): SeatKey | null {
  const seat = seatOfCall(agent)
  if (!seat || seat === 'chief_of_staff' || purpose === FULL_SIZE_TEST) return null
  return seat
}

/** Throws SeatOff when this agent's seat is off. Myra, seatless agents and the full-size Test pass. */
export async function refuseIfSeatOff(agent: string, purpose?: string | null): Promise<void> {
  const seat = stoppableSeat(agent, purpose)
  if (seat && !(await seatOn(seat))) throw await offError(seat)
}

// ---- work in flight, by seat --------------------------------------------------------------
// Turn off stops what the seat is doing now, in this process: every AI call in flight for it
// (lib/company/call.ts guarded), a task it is running (lib/engine/execs/tasks.ts), a night step
// of its (lib/engine/execs/night.ts), a check the Checker is reading (./checker.ts). Each
// registers how to stop itself while it runs, like Pause's trackCall. On globalThis, like the rest.

/** Registers a running piece of the seat's work. Returns the function that unregisters it. */
export function trackSeatWork(seat: string | null | undefined, stop: (reason: SeatOff) => void): () => void {
  if (!seat) return () => {}
  const all = (shared.__markosSeatWork ??= new Map())
  const set = all.get(seat) ?? new Set()
  all.set(seat, set)
  set.add(stop)
  return () => { set.delete(stop) }
}

/** Turn off: stops every registered piece of the seat's work with `reason`. Returns how many. */
export function stopSeatWork(seat: string, reason: SeatOff): number {
  const set = shared.__markosSeatWork?.get(seat)
  if (!set) return 0
  const all = [...set]
  for (const stop of all) stop(reason)
  return all.length
}

/**
 * What guarded() needs for one call's seat: how to register the call so Turn off stops it, and a
 * re-check run before every try, repair and limiter turn (a second process, such as a night run
 * on its own, learns of a Turn off within a second this way). Null when no switch stops the call.
 */
export function seatGate(agent: string, purpose?: string | null): { seat: string; track: (stop: (reason: Error) => void) => () => void; recheck: () => Promise<Error | null> } | null {
  const seat = stoppableSeat(agent, purpose)
  if (!seat) return null
  return { seat, track: stop => trackSeatWork(seat, stop), recheck: async () => (await seatOn(seat)) ? null : await offError(seat) }
}
