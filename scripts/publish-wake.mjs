// The hourly post check (Slice 4b-3, F6): `node scripts/markos.mjs publish`, run by the schedule
// every hour from 07:00 to 23:00. It reads next-post.json, which the server writes after every
// publisher tick, every approval, and Pause, Resume, Away and Release: { next_due_at, held, at }.
//
// - Before 07:00 (a schedule that replays a missed check when the computer wakes): nothing.
// - Nothing due before midnight in the next 65 minutes, or sends held (Pause, Away): it exits at
//   once, starting nothing (no database, no server).
// - MarkOS already running (the window, `markos.mjs start`, the night shift): that server posts by
//   itself, and this check leaves it alone.
// - Otherwise it starts MarkOS and owns the whole job (review 4b round 2, must-fix 1): the
//   schedules on a Mac, Linux and Windows never start a second check while this one runs, so it
//   re-reads the file every few seconds and keeps the server up while any approved post is due
//   within 65 minutes of now (a rolling window) and before midnight. Once nothing is, it stops:
//   so by midnight, or a tick after a post due just before it. (Not a 65-minute linger with
//   nothing due: a server kept up for nothing costs memory on a small computer.) It stops only a
//   server it started: never one you opened meanwhile (`markos.mjs open` turns it into a normal
//   server, see scripts/adopt.mjs), and never while a MarkOS window is open.
// The claim still decides what goes out: the hold, 7-day expiry, 12 hours late, Pause and Away.
// The server it starts has MARKOS_NO_WAKE=1: it posts, and starts no AI call by itself.
// No next-post.json yet (a new install, or one from before 4b-3): it starts MarkOS, as before.
import fs from 'node:fs'

export const WINDOW_MS = 65 * 60_000
/** The first hourly check; a post due between midnight and this hour goes out then. */
export const MORNING_HOUR = 7

/** @param {unknown} raw */
export function readNextPost(raw) {
  try {
    const v = JSON.parse(String(raw))
    if (!v || typeof v !== 'object') return null
    return { next_due_at: typeof v.next_due_at === 'string' ? v.next_due_at : null, held: v.held === true, at: typeof v.at === 'string' ? v.at : null }
  } catch { return null }
}

/** The next local midnight after `ms`. @param {number} ms */
export function nextMidnight(ms) {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
}

/**
 * A post's time, when it is due within 65 minutes of `now` and before `midnight` (the end of the
 * check's own day: a post due after it goes out at the 07:00 check).
 * @param {string | null} at @param {number} now @param {number} midnight
 */
function dueSoon(at, now, midnight) {
  if (!at) return null
  const due = Date.parse(at)
  return Number.isFinite(due) && due <= now + WINDOW_MS && due < midnight ? due : null
}

/**
 * Whether the hourly check should start MarkOS.
 * @param {{ next_due_at: string | null, held: boolean } | null} next @param {number} now
 */
export function shouldStart(next, now) {
  if (!next) return true
  if (next.held) return false
  return dueSoon(next.next_due_at, now, nextMidnight(now)) !== null
}

/** Health checks (5 s apart) a live server may miss before the check stops it as hung: 10 minutes. */
const HUNG_AFTER = 120

/** How often the server's publisher ticks (lib/social/publish.ts), and so how long after a post's time it goes out. */
export const TICK_MS = 5 * 60_000

/**
 * Whether a post in this tick's file still needs the server: due within the window and before
 * midnight, and not one the claim won't take (a tick ran a full tick after its time and it is
 * still next: it failed, or a rule refused it; nothing waits for it).
 * @param {{ next_due_at: string | null, held: boolean, at: string | null }} f @param {number} now @param {number} midnight
 */
export function postWaiting(f, now, midnight) {
  if (f.held) return false
  const due = dueSoon(f.next_due_at, now, midnight)
  if (due === null) return false
  return !(f.at && Date.parse(f.at) >= due + TICK_MS)
}

/**
 * @param {{ file: string, now: () => number, start: () => Promise<boolean>, stop: () => Promise<void>,
 *   health: () => Promise<{ running?: number, noWake?: boolean } | null>,
 *   sleep: (ms: number) => Promise<void>, say: (s: string) => void, env: Record<string, string | undefined>,
 *   exists?: (f: string) => boolean, read?: (f: string) => string, firstTickMs?: number,
 *   windowOpen?: () => boolean, adopt?: () => Promise<boolean>, serverAlive?: () => boolean }} o
 * @returns {Promise<'early' | 'skipped' | 'held' | 'running' | 'window' | 'posted-check' | 'opened' | 'gone'>}
 */
export async function publishWake(o) {
  const exists = o.exists ?? fs.existsSync
  const read = o.read ?? ((f) => fs.readFileSync(f, 'utf8'))
  const readFile = () => (exists(o.file) ? readNextPost(read(o.file)) : null)
  if (new Date(o.now()).getHours() < MORNING_HOUR) { o.say('Before 07:00: a post due now goes out at the 07:00 check.'); return 'early' }
  const next = readFile()
  if (next?.held) { o.say('Sends are held (Pause or Away): nothing started.'); return 'held' }
  if (!shouldStart(next, o.now())) { o.say('Nothing to post in the next hour: nothing started.'); return 'skipped' }
  o.env.MARKOS_NO_WAKE = '1'
  const started = await o.start()
  if (started === false) { o.say('MarkOS is already running: it posts by itself.'); return 'running' }
  // A MarkOS window is open, and start() replaced its server (restarted on a new build, or it had
  // stopped): that server is the window's, a normal one, never a post check's.
  if (o.windowOpen?.()) { await o.adopt?.(); o.say('A MarkOS window is open: its server posts by itself.'); return 'window' }
  const began = o.now()
  // The first tick runs 30 s after start; wait for it (up to firstTickMs) before trusting the file.
  const firstTickBy = began + (o.firstTickMs ?? 4 * 60_000)
  const midnight = nextMidnight(began)
  const lastCall = midnight + TICK_MS + 60_000
  let missed = 0
  for (;;) {
    const now = o.now()
    const h = await o.health()
    if (!h) {
      missed++
      // Stopped from elsewhere (`markos.mjs stop`): nothing left to look after. A server whose
      // process is still alive but doesn't answer is still this check's: it keeps looking, and
      // after 10 minutes without an answer it stops it (a hung server posts nothing).
      if (missed >= 3 && !o.serverAlive?.()) { o.say('MarkOS stopped meanwhile.'); return 'gone' }
      if (missed >= HUNG_AFTER) break
    } else {
      missed = 0
      // You opened MarkOS: it is a normal server now, and it posts by itself. This check is done.
      if (h.noWake === false) { o.say('MarkOS was opened meanwhile: it keeps running.'); return 'opened' }
      const f = readFile()
      const ticked = !!f?.at && Date.parse(f.at) >= began
      const waiting = ticked ? postWaiting(f, now, midnight) : now < firstTickBy
      // Nothing due soon and nothing running: stop. Work still running (a night shift that
      // attached) is waited for here, so a post that becomes due meanwhile is still seen.
      if (!waiting && !(h.running > 0)) break
    }
    if (now >= lastCall) break
    await o.sleep(5000)
  }
  await o.stop()
  return 'posted-check'
}
