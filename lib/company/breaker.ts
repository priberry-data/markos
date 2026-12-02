// The seat breaker and the model card (Slice 4b-4, F8). Run by the night shift at the end of every
// full night, before the brief (lib/engine/execs/night.ts). Code only: no AI call.
//
// The seat breaker counts, for each seat taking work, the nights in a row in which it had at least
// one `fault: 'seat'` entry in the night's log (a task that came back with nothing usable, D13).
//   night 2  one line in the brief: "Analytics failed two nights running".
//   night 3  the seat is turned off (seats.tripped_at, never `status`): its queued and waiting work
//            is Couldn't do it, "This seat is off after 3 failed nights", and the asks it belonged
//            to settle; its words are nobody's (activeSeats and the registry leave it out), so a
//            new ask for them gets the gap card; one health card in Needs you.
// Only the founder turns it back on (seats.ts clearTrip, after the full-size Test). Levels never
// change here. Provider faults (the AI wasn't reachable or refused) and model faults never count
// against a seat.
//
// Which nights count: finished full nights only (not Paused, Away, a late start or a test night
// scoped to some products), grouped by the night they belong to (nightDateOf), so a night that was
// interrupted and picked up, or run twice by hand, counts once. A full night in which the seat had
// no seat fault ends its run of bad nights. Nights before the founder last turned the seat back on
// don't count again.
//
// The model card: when two or more seats have `fault: 'model'` on one model in a night, or one
// model gave 3 unusable answers, one health card asks for a larger model. No seat is blamed or
// turned off. At most one waits per model.
import { db } from '@/lib/db'
import { TEAM_KEYS } from '@/lib/engine/schemas'
import type { LogEntry } from '@/lib/engine/execs/night'
import { nowIso } from '@/lib/utils/clock'
import { modelCardWaiting, recordHealth } from './decisions'
import { TRIPPED_TEXT, isWorking, listSeats, tripSeat, type Seat } from './seats'
import { setStatus } from './work'

/** Nights in a row with a seat fault that turn a seat off. */
export const TRIP_NIGHTS = 3
/** Unusable answers from one model in a night that bring the model card. */
export const MODEL_ANSWERS = 3

export const twoNightsLine = (name: string) => `${name} failed two nights running`
export const tripQuestion = (name: string, n: number) => `${name} failed ${TRIP_NIGHTS} nights: nothing usable came back (${n})`
export const modelQuestion = (model: string) => `Answers from ${model} weren’t usable. Try a larger model`

/** The steps that mark a night that wasn't a full one (night.ts writes them). */
const SHORT_STEPS = new Set(['Paused', 'Away', 'Late start'])

export interface NightForBreaker { id: string; started_at: string; log: LogEntry[] }

/** Whether a night's log is a full night's: not Paused, Away or a late start. */
export function fullNight(log: LogEntry[]): boolean {
  return !log.some(l => SHORT_STEPS.has(l.step))
}

/**
 * Whether a night counts toward a hired seat's trial (6a review): a full night (fullNight) that
 * wasn't stopped early because the AI provider stopped answering. Pure.
 */
export function trialNight(log: LogEntry[]): boolean {
  return fullNight(log) && !log.some(l => l.step === 'Night shift' && l.status === 'failed' && l.fault === 'provider')
}

/** The 07:00 a night belongs to, as a key: a night run twice by hand, or picked up, counts once. */
export function nightKey(startedAt: string, stopHour = 7): string {
  const at = new Date(startedAt)
  const end = new Date(at)
  end.setHours(stopHour, 0, 0, 0)
  if (end.getTime() <= at.getTime()) end.setDate(end.getDate() + 1)
  return `${end.getFullYear()}-${end.getMonth() + 1}-${end.getDate()}`
}

/**
 * For each seat, how many nights in a row (newest first) it had a seat fault, and how many failed
 * items those nights held. `nights` newest first, full nights only. Pure.
 */
export function seatStreaks(nights: NightForBreaker[], since: Record<string, string | null> = {}): Map<string, { nights: number; items: number }> {
  // startedAt: the newest run's start in the group (nights come newest first).
  const groups: Array<{ startedAt: string; faults: Map<string, number> }> = []
  const index = new Map<string, number>()
  for (const n of nights) {
    const k = nightKey(n.started_at)
    let i = index.get(k)
    if (i === undefined) { i = groups.length; index.set(k, i); groups.push({ startedAt: n.started_at, faults: new Map() }) }
    const g = groups[i]
    // A night picked up after MarkOS closed carries the steps it finished over: counted once.
    const seen = new Set<string>()
    for (const l of n.log ?? []) {
      if (l.fault !== 'seat' || !l.seat) continue
      const id = `${l.seat}|${l.step}|${(l.detail ?? '').replace(/ \(before MarkOS closed\)$/, '')}`
      if (seen.has(id)) continue
      seen.add(id)
      g.faults.set(l.seat, (g.faults.get(l.seat) ?? 0) + 1)
    }
  }
  const out = new Map<string, { nights: number; items: number }>()
  const seats = new Set(groups.flatMap(g => [...g.faults.keys()]))
  for (const seat of seats) {
    let count = 0
    let items = 0
    for (const g of groups) {
      if (since[seat] && Date.parse(g.startedAt) <= Date.parse(since[seat]!)) break
      const f = g.faults.get(seat)
      if (!f) break
      count++
      items += f
    }
    if (count) out.set(seat, { nights: count, items })
  }
  return out
}

/** Groups tonight's model faults: the models that bring the card. Pure. */
export function unusableModels(log: LogEntry[]): string[] {
  const by = new Map<string, { seats: Set<string>; n: number }>()
  for (const l of log) {
    if (l.fault !== 'model' || !l.model) continue
    const m = by.get(l.model) ?? { seats: new Set<string>(), n: 0 }
    if (l.seat) m.seats.add(l.seat)
    m.n++
    by.set(l.model, m)
  }
  return [...by].filter(([, m]) => m.seats.size >= 2 || m.n >= MODEL_ANSWERS).map(([model]) => model)
}

/** The model as the card names it: its name without the provider. */
const modelName = (ref: string) => ref.slice(ref.indexOf(':') + 1) || ref

/**
 * Turns a tripped seat's queued and waiting work into Couldn't do it, and settles the asks it
 * belonged to. Work already running finishes; anything the seat is given later is refused
 * (tasks.ts doTask and createTasks). Returns how many tasks it moved.
 */
export async function closeSeatWork(seat: string): Promise<number> {
  const { data } = await db().from('tasks').select('id, directive_id, root_id').eq('exec', seat).in('status', ['queued', 'waiting'])
  let moved = 0
  const { settleAsk } = await import('@/lib/engine/execs/tasks')
  for (const t of data ?? []) {
    const ok = await setStatus(t.id as string, ['queued', 'waiting'], 'cannot_do', {
      by: 'trip', patch: { cannot_do_reason: 'other', error_message: TRIPPED_TEXT, finished_at: nowIso(), wait_reason: null, resume_after: null },
    }).catch(() => false)
    if (!ok) continue
    moved++
    await settleAsk(t as { directive_id: string | null; root_id: string | null }).catch(e => console.error('[markos] could not write the ask outcome:', (e as Error).message))
  }
  return moved
}

/**
 * The end-of-night pass. `tonight` is this night with its log as it stands (its row isn't finished
 * yet). Returns the lines the brief adds. Never throws for one seat's trouble: each seat is its own.
 */
export async function runBreaker(tonight: NightForBreaker): Promise<{ lines: string[]; tripped: string[]; modelCards: string[] }> {
  const lines: string[] = []
  const tripped: string[] = []
  const modelCards: string[] = []
  if (!fullNight(tonight.log)) return { lines, tripped, modelCards }

  const seats = (await listSeats()).filter(s => (TEAM_KEYS as readonly string[]).includes(s.key) && isWorking(s))
  // Tonight is the newest night (one runs at a time); the ones before it, newest first.
  const { data: earlier } = await db().from('nights').select('id, started_at, log')
    .in('status', ['completed', 'partial']).neq('id', tonight.id)
    .order('started_at', { ascending: false }).limit(12)
  const nights = [tonight, ...((earlier ?? []) as NightForBreaker[]).filter(n => fullNight(n.log ?? []))]
  const since = Object.fromEntries(seats.map(s => [s.key, s.trip_cleared_at]))
  const streaks = seatStreaks(nights, since)
  // Only a seat that failed tonight can have a new streak.
  const tonightSeats = new Set(tonight.log.filter(l => l.fault === 'seat' && l.seat).map(l => l.seat!))

  for (const s of seats) {
    const st = streaks.get(s.key)
    if (!st || !tonightSeats.has(s.key)) continue
    try {
      if (st.nights === 2) lines.push(twoNightsLine(s.name))
      else if (st.nights >= TRIP_NIGHTS && await trip(s, st.items, tonight.id)) tripped.push(s.key)
    } catch (err) {
      console.error(`[markos] the seat breaker could not check ${s.key}:`, (err as Error).message)
    }
  }

  for (const model of unusableModels(tonight.log)) {
    try {
      if (await modelCardWaiting(model)) continue
      const id = await recordHealth({ key: `health:model:${model}:${tonight.id}`, seat: null, nightId: tonight.id, question: modelQuestion(modelName(model)) })
      if (id) modelCards.push(model)
    } catch (err) {
      console.error('[markos] could not record the model card:', (err as Error).message)
    }
  }
  return { lines, tripped, modelCards }
}

async function trip(s: Seat, items: number, nightId: string): Promise<boolean> {
  const reason = tripQuestion(s.name, items)
  if (!await tripSeat(s.key, reason)) return false
  await closeSeatWork(s.key)
  const { data } = await db().from('seats').select('tripped_at').eq('key', s.key).maybeSingle()
  await recordHealth({ key: `health:seat:${s.key}:${data?.tripped_at ?? nowIso()}`, seat: s.key, nightId, question: reason })
  return true
}
