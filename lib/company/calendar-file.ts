// Calendar files (Slice 7c-1, D106). Dates MarkOS already knows go into your calendar as files you
// import: a privacy request's reply-by date, the day a role's trial reaches its last night, and
// events you type on a calendar gap card. Code builds every line (./ics.ts): no AI call, no feed,
// no network address, and MarkOS sends the file nowhere.
//
// One combined file, calendar/markos.ics in MarkOS's own folder, is rewritten (a temporary file,
// then a rename, retried once on Windows, as outside-keys.json) when one of these changes; each
// date can also be downloaded on its own ("Add to calendar"). A privacy event never holds the
// customer's name, address or subject: privacyEvent takes the message's id and dates only.
import fs from 'node:fs'
import path from 'node:path'
import { db } from '@/lib/db'
import { supportDir } from '@/lib/utils/app-dirs'
import { nowMs } from '@/lib/utils/clock'
import { nightKey } from './breaker'
import { buildCalendar, type CalendarEvent } from './ics'

export const calendarFile = (env: Record<string, string | undefined> = process.env) => path.join(/*turbopackIgnore: true*/ supportDir(env), 'calendar', 'markos.ics')

const DAY = 86400_000
/** Events you typed stay in the combined file until this many days after they start. */
export const KEEP_PAST_DAYS = 30
/** Privacy and trial dates are half-hour events. */
const REMINDER_MINUTES = 30
/** The hour (this computer's time) a trial's last night shows on. */
const TRIAL_HOUR = 9

export const PRIVACY_TITLE = 'Privacy request due'
export const PRIVACY_NOTE = 'A privacy request in MarkOS needs a reply by now. Open Support in MarkOS to see it.'

/**
 * A privacy request's reply-by date. Only the message's id and dates go in: never who sent it,
 * their address or the subject (D106).
 */
export function privacyEvent(m: { id: string; deadline_at: string; received_at: string }): CalendarEvent {
  return {
    kind: 'privacy', id: m.id, title: PRIVACY_TITLE, description: PRIVACY_NOTE,
    start: new Date(m.deadline_at), minutes: REMINDER_MINUTES, stamp: new Date(m.received_at),
  }
}

/** A date on this computer's calendar at `hour`, `days` after `from`'s date. */
function localAt(from: number, days: number, hour: number): Date {
  const d = new Date(from)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, hour, 0, 0, 0)
}

/** A night's key (the date of the 07:00 it belongs to, unpadded: lib/company/breaker.ts nightKey) as noon that day, or null. */
function keyDay(key: string): number | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(key)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12).getTime() : null
}
const keyOf = (day: number) => { const d = new Date(day); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` }
/** Whole days from one noon to another (a DST day is 23 or 25 hours). */
const daysBetween = (from: number, to: number) => Math.round((to - from) / DAY)

/**
 * The day a trial reaches its last full night (14, or 21 once extended), at 09:00 on this computer.
 * A trial counts full nights, so the date is "about" (as the hire card's "a place frees about"). It
 * comes from the night now belongs to (fix round 1, review D1): the next night still to count is
 * this one, or the one after if this one already counted, and the last is that many nights on. So
 * the date is the same before and after a night's count and either side of midnight. Once every
 * night is counted, it is the last night's date.
 *
 * Calendar apps tell a changed event by SEQUENCE, then DTSTAMP (review D2). Both come from the
 * facts, so the same facts give the same bytes: SEQUENCE counts the days the date has moved past
 * the earliest it could be (each night that didn't count, and Extend's 7), and DTSTAMP is the 07:00
 * at which a night that didn't count last moved it (the trial's start before that).
 */
export function trialEvent(s: { key: string; name: string; trial_started_at: string; trial_nights?: string[] | null; trial_extended?: boolean | null }, now: number = nowMs()): CalendarEvent {
  const of = 14 + (s.trial_extended ? 7 : 0)
  const nights = s.trial_nights ?? []
  const counted = new Set(nights.map(keyDay).filter((d): d is number => d !== null).map(keyOf))
  const left = Math.max(0, of - nights.length)
  const days = nights.map(keyDay).filter((d): d is number => d !== null)
  const lastDay = left === 0 && days.length ? Math.max(...days) : null
  const nowKey = keyDay(nightKey(new Date(now).toISOString()))!
  const nextNight = counted.has(keyOf(nowKey)) ? localAt(nowKey, 1, 12).getTime() : nowKey
  const start = lastDay !== null ? localAt(lastDay, 0, TRIAL_HOUR) : localAt(nextNight, left - 1, TRIAL_HOUR)
  const startedAt = Date.parse(s.trial_started_at)
  const firstKey = Number.isNaN(startedAt) ? null : keyDay(nightKey(s.trial_started_at))
  let sequence = 0
  let stamp = new Date(startedAt)
  if (firstKey !== null) {
    sequence = Math.max(0, daysBetween(localAt(firstKey, 13, 12).getTime(), localAt(start.getTime(), 0, 12).getTime()))
    // The last night before now's that didn't count (and, once all are counted, before the last one).
    const until = lastDay ?? nowKey
    for (let d = localAt(until, -1, 12).getTime(), n = 0; d >= firstKey && n < 400; d = localAt(d, -1, 12).getTime(), n++) {
      if (!counted.has(keyOf(d))) { stamp = localAt(d, 0, 7); break }
    }
  }
  return {
    kind: 'trial', id: `${s.key}-${Number.isNaN(startedAt) ? 0 : startedAt}`,
    title: `${s.name}’s trial: night ${of}`,
    description: `About: a trial counts full nights, so Away, Pause and nights ${s.name} is off move this later. Keep, Extend or Retire it on its card in MarkOS.`,
    start, minutes: REMINDER_MINUTES, stamp, sequence,
  }
}

/** An event you typed: every word is yours. */
export function typedEvent(e: { id: string; title: string; starts_at: string; minutes: number; created_at: string }): CalendarEvent {
  return { kind: 'typed', id: e.id, title: e.title, start: new Date(e.starts_at), minutes: e.minutes, stamp: new Date(e.created_at) }
}

/** The open privacy requests with a reply-by date: not handled, not erased. */
async function privacyRows(): Promise<Array<{ id: string; deadline_at: string; received_at: string }>> {
  const { data, error } = await db().from('support_messages').select('id, deadline_at, received_at')
    .eq('privacy_request', true).not('deadline_at', 'is', null).not('state', 'in', '(handled,erased)').order('deadline_at')
  if (error) throw new Error(`Could not read the privacy requests: ${error.message}`)
  return (data ?? []) as Array<{ id: string; deadline_at: string; received_at: string }>
}

/** The trials still running: a role you added, not retired, not kept. */
async function trialRows(): Promise<Array<{ key: string; name: string; trial_started_at: string; trial_nights: string[] | null; trial_extended: boolean | null }>> {
  const { data, error } = await db().from('seats').select('key, name, trial_started_at, trial_nights, trial_extended')
    .eq('origin', 'founder').neq('status', 'retired').not('trial_started_at', 'is', null).is('trial_kept_at', null).order('key')
  if (error) throw new Error(`Could not read the trials: ${error.message}`)
  return (data ?? []) as Array<{ key: string; name: string; trial_started_at: string; trial_nights: string[] | null; trial_extended: boolean | null }>
}

/** The events you typed, from KEEP_PAST_DAYS ago on, soonest first. */
export async function typedRows(now: number = nowMs()): Promise<Array<{ id: string; title: string; starts_at: string; minutes: number; created_at: string }>> {
  const { data, error } = await db().from('calendar_events').select('id, title, starts_at, minutes, created_at')
    .gte('starts_at', new Date(now - KEEP_PAST_DAYS * DAY).toISOString()).order('starts_at').order('id')
  if (error) throw new Error(`Could not read your calendar events: ${error.message}`)
  return (data ?? []) as Array<{ id: string; title: string; starts_at: string; minutes: number; created_at: string }>
}

/** The years a calendar file can hold (four digits); outside them a date is no date. */
const FIRST_MS = Date.UTC(1970, 0, 1)
const LAST_MS = Date.UTC(9999, 11, 31)
const holdable = (d: Date) => !Number.isNaN(d.getTime()) && d.getTime() >= FIRST_MS && d.getTime() <= LAST_MS

/** Whether a file can hold the event: a real start, end and stamp in years 1970 to 9999. */
export function fileCanHold(e: CalendarEvent): boolean {
  return holdable(e.start) && holdable(new Date(e.start.getTime() + e.minutes * 60_000)) && holdable(e.stamp)
}

/**
 * Every event the combined file holds, in a fixed order. One whose date a file can't hold (an edited
 * backup, a direct request) is left out with a console line, so it never blocks the others (fix
 * round 1, review data N9).
 */
export async function calendarEvents(now: number = nowMs()): Promise<CalendarEvent[]> {
  const [privacy, trials, typed] = await Promise.all([privacyRows(), trialRows(), typedRows(now)])
  const all = [...privacy.map(privacyEvent), ...trials.map(t => trialEvent(t, now)), ...typed.map(typedEvent)]
  const kept = all.filter(fileCanHold)
  if (kept.length < all.length) console.error(`[markos] the calendar file leaves out ${all.length - kept.length} date(s) it can't hold`)
  return kept
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * One date as its own file, for "Add to calendar": `privacy:<message id>`, `trial:<seat key>` or
 * `typed:<event id>`; `all` is the combined file. Null when there is no such date (handled,
 * erased, kept, retired or removed meanwhile). Reads only.
 */
export async function calendarDownload(ref: string, now: number = nowMs()): Promise<{ name: string; text: string } | null> {
  if (ref === 'all') return { name: 'markos.ics', text: buildCalendar(await calendarEvents(now)) }
  const m = /^(privacy|trial|typed):([A-Za-z0-9_-]{1,64})$/.exec(ref)
  if (!m) return null
  const [, kind, id] = m
  let event: CalendarEvent | null = null
  if (kind === 'privacy' && UUID.test(id)) event = (await privacyRows()).filter(r => r.id === id).map(privacyEvent)[0] ?? null
  if (kind === 'trial') event = (await trialRows()).filter(r => r.key === id).map(t => trialEvent(t, now))[0] ?? null
  if (kind === 'typed' && UUID.test(id)) event = (await typedRows(now)).filter(r => r.id === id).map(typedEvent)[0] ?? null
  if (event && !fileCanHold(event)) event = null
  return event ? { name: `markos-${kind}.ics`, text: buildCalendar([event]) } : null
}

/** Tests only: a rename that fails the way Windows fails while a calendar app holds the file open. */
let renameForTests: ((from: string, to: string) => void) | null = null
export function setCalendarRenameForTests(fn: ((from: string, to: string) => void) | null): void {
  if (!process.env.VITEST) throw new Error('setCalendarRenameForTests is for tests only')
  renameForTests = fn
}

/** Said when the combined file couldn't be replaced. */
export const CALENDAR_FILE_BUSY = 'MarkOS couldn’t save its calendar file: another program may have markos.ics open. Close it and try again.'

/**
 * Writes the combined file when its text changed: a temporary file and a rename, so it is never
 * half-written. A rename refused because another program holds the file (EPERM, EBUSY, EACCES on
 * Windows) is tried once more, then a plain error. Returns the file and whether it changed.
 */
export async function writeCalendarFile(now: number = nowMs()): Promise<{ file: string; changed: boolean; events: number }> {
  const events = await calendarEvents(now)
  const text = buildCalendar(events)
  const file = calendarFile()
  let old: string | null = null
  try { old = fs.readFileSync(file, 'utf8') } catch { old = null }
  if (old === text) return { file, changed: false, events: events.length }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  const rename = renameForTests ?? fs.renameSync
  try {
    try {
      rename(tmp, file)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw err
      rename(tmp, file)
    }
  } catch {
    try { fs.unlinkSync(tmp) } catch { /* already gone */ }
    throw new Error(CALENDAR_FILE_BUSY)
  }
  try { fs.chmodSync(file, 0o600) } catch { /* Windows: the folder is already per-user */ }
  return { file, changed: true, events: events.length }
}

/** writeCalendarFile for the places a date changes (triage, trials, boot, the night): never throws. */
export async function refreshCalendarFile(): Promise<void> {
  try {
    await writeCalendarFile()
  } catch (err) {
    console.error('[markos] could not write the calendar file:', (err as Error).message)
  }
}

// ---- events you type (a founder click on a calendar gap card) ----------------------------------

export class CalendarInputError extends Error {}

export const EVENT_LENGTHS = [15, 30, 45, 60, 90, 120] as const

/**
 * "Make a calendar file" (D106): your title, start and length, saved as a calendar_events row, then
 * the combined file is rewritten. `gapId`: the calendar gap card it came from, which must still be
 * open, unmarked and about booking. Returns the new event's id. A founder click only
 * (app/api/calendar/events).
 */
export async function addCalendarEvent(input: { title: unknown; startsAt: unknown; minutes: unknown; gapId?: unknown }): Promise<string> {
  const title = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : ''
  if (!title) throw new CalendarInputError('Give the event a title.')
  if (title.length > 200) throw new CalendarInputError('Keep the title under 200 characters.')
  const start = typeof input.startsAt === 'string' ? new Date(input.startsAt) : new Date(NaN)
  if (!holdable(start)) throw new CalendarInputError('Pick a date and a time.')
  const minutes = Number(input.minutes)
  if (!(EVENT_LENGTHS as readonly number[]).includes(minutes)) throw new CalendarInputError('Pick a length.')
  let gapId: string | null = null
  if (input.gapId !== undefined && input.gapId !== null) {
    const { getGap, gapMarked } = await import('./gaps')
    const g = typeof input.gapId === 'string' ? await getGap(input.gapId) : null
    if (!g || g.state !== 'open' || g.capability !== 'calendar') throw new CalendarInputError('That card was already handled.')
    if (await gapMarked(g)) throw new CalendarInputError('This came from a customer’s words or text you pasted, so it has no calendar file.')
    gapId = g.id
  }
  const { data, error } = await db().from('calendar_events').insert({ title, starts_at: start.toISOString(), minutes, gap_id: gapId }).select('id').single()
  if (error) throw new Error(`Could not save the event: ${error.message}`)
  await refreshCalendarFile()
  return data.id as string
}

/** Removes an event you typed (Settings → Calendar). True when there was one. A founder click only. */
export async function removeCalendarEvent(id: string): Promise<boolean> {
  if (!UUID.test(id)) return false
  const { data, error } = await db().from('calendar_events').delete().eq('id', id).select('id')
  if (error) throw new Error(`Could not remove the event: ${error.message}`)
  await refreshCalendarFile()
  return (data ?? []).length > 0
}
