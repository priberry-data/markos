// How last night's shift went, for the banner (design §4 "Missed and late nights", §9
// Alarms). Computed when a page renders, from the nights table and the schedule marker:
// nothing is written at boot. A night that never ran shows as missed, because the expected
// 02:00 slot passed with no night in it.
import fs from 'node:fs'
import path from 'node:path'
import { supportDir } from '@/lib/utils/app-dirs'
import { aiCause, type FaultEntry } from './ai-health'

export interface NightRow {
  id: string
  status: string            // running | completed | partial | failed | cancelled
  started_at: string
  finished_at?: string | null
  error_message?: string | null
  paused_reason?: string | null
  /** The night's log: a step the AI provider failed carries its cause (Slice 4a-2). */
  log?: FaultEntry[] | null
}

/** night-schedule.json in the support folder, written when the night is scheduled at install. */
export interface NightSchedule {
  hour: number
  how?: string              // launchd | task-scheduler | systemd | cron ...
  at?: string               // when it was scheduled (ISO)
}

export type NightHealth =
  | { status: 'ok'; key: string; nightId: string; running: boolean; message: string }
  | { status: 'failed'; key: string; nightId: string; reason: string; message: string }
  | { status: 'partial'; key: string; nightId: string; reason: string; message: string }
  | { status: 'missed'; key: string; slot: string; message: string }
  | { status: 'late'; key: string; nightId: string; running: boolean; message: string }
  | { status: 'not_scheduled'; key: string; message: string }

/** No night by this long after the slot: it was missed (the computer was off or asleep). */
export const MISSED_AFTER_MS = 3 * 3600_000
/** The night stops at 07:00 local (tune); a night starting after that is late. */
export const STOP_HOUR = 7

export const NIGHT_SCHEDULE_FILE = 'night-schedule.json'

export function readNightSchedule(dir: string = supportDir()): NightSchedule | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(/*turbopackIgnore: true*/ dir, NIGHT_SCHEDULE_FILE), 'utf8')) as Partial<NightSchedule>
    const hour = Number(raw.hour)
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null
    return { hour, how: typeof raw.how === 'string' ? raw.how : undefined, at: typeof raw.at === 'string' ? raw.at : undefined }
  } catch {
    return null
  }
}

// ---- time zone arithmetic (no setHours: the server's zone isn't necessarily the founder's) --

function partsIn(tz: string, ms: number) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]))
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second }
}

/** Local minus UTC, in ms, at instant `ms`. */
function offsetAt(tz: string, ms: number): number {
  const p = partsIn(tz, ms)
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000
}

/**
 * The instant of local y-m-d at `hour`:00 in `tz`. On a spring-forward day where that hour
 * doesn't exist, the moment the clocks jump (the later reading); on a fall-back day, the
 * single real occurrence (02:00 is never the repeated hour in practice; if it is, the first).
 */
export function zonedTime(y: number, m: number, d: number, hour: number, tz: string): number {
  const t = Date.UTC(y, m - 1, d, hour)
  const o1 = offsetAt(tz, t)
  const u1 = t - o1
  const o2 = offsetAt(tz, u1)
  if (o1 === o2) return u1
  const u2 = t - o2
  if (offsetAt(tz, u2) === o2) return u2
  return Math.max(u1, u2)   // the hour doesn't exist today
}

/** The latest local `hour`:00 at or before `now`. */
export function latestSlot(now: number, hour: number, tz: string): number {
  const p = partsIn(tz, now)
  const today = zonedTime(p.y, p.m, p.d, hour, tz)
  if (today <= now) return today
  const y = new Date(Date.UTC(p.y, p.m - 1, p.d - 1))
  return zonedTime(y.getUTCFullYear(), y.getUTCMonth() + 1, y.getUTCDate(), hour, tz)
}

/** Local `hour`:00 on the calendar day after `now`'s, in `tz` (Needs you's "Not now"). */
export function tomorrowAt(now: number, hour: number, tz: string): number {
  const p = partsIn(tz, now)
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + 1))
  return zonedTime(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), hour, tz)
}

/** "02:05" in `tz`. */
export function clockTime(ms: number, tz: string): string {
  const p = partsIn(tz, ms)
  return `${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`
}

// ---- the verdict -----------------------------------------------------------------------------

function verdict(n: NightRow, slot: number, hour: number, tz: string): NightHealth {
  const started = Date.parse(n.started_at)
  const running = n.status === 'running'
  if (n.status === 'failed') {
    const reason = n.error_message || 'It stopped with an error.'
    return { status: 'failed', key: n.id, nightId: n.id, reason, message: `Last night's shift: Couldn't do it. ${reason}` }
  }
  if (n.status === 'partial' || n.status === 'cancelled') {
    // One banner: when the AI was the cause, it says so, and never names a seat.
    const cause = aiCause(n.log)
    const reason = n.status === 'cancelled' ? 'It was stopped before it finished.' : (n.paused_reason || (cause ? `Your AI: ${cause}.` : null) || n.error_message || 'Some of it didn’t finish.')
    return { status: 'partial', key: n.id, nightId: n.id, reason, message: `Last night's shift did part of its work. ${reason}` }
  }
  const lateAfter = Math.max(1, STOP_HOUR - hour) * 3600_000
  if (started - slot > lateAfter) {
    const at = clockTime(started, tz)
    return {
      status: 'late', key: n.id, nightId: n.id, running,
      message: running
        ? `Last night's shift is running late (started ${at}) because your computer was asleep.`
        : `Last night's shift ran at ${at} because your computer was asleep.`,
    }
  }
  return { status: 'ok', key: n.id, nightId: n.id, running, message: running ? "Tonight's shift is Working." : "Last night's shift is Done." }
}

/**
 * ok | failed | partial (with reason) | missed | late | not_scheduled.
 * `lastNight` is the most recent nights row (by started_at). `tz` is the founder's zone.
 */
export function nightHealth({ lastNight, schedule, now, tz }: {
  lastNight: NightRow | null
  schedule: NightSchedule | null
  now: Date | number
  tz: string
}): NightHealth {
  const t = typeof now === 'number' ? now : now.getTime()
  const hour = schedule?.hour ?? 2

  if (!schedule) {
    // Not scheduled: still say so if a night run by hand failed in the last day.
    if (lastNight && t - Date.parse(lastNight.started_at) < 24 * 3600_000 && ['failed', 'partial', 'cancelled'].includes(lastNight.status)) {
      return verdict(lastNight, Date.parse(lastNight.started_at), hour, tz)
    }
    return { status: 'not_scheduled', key: 'not_scheduled', message: 'The night shift isn’t scheduled on this computer.' }
  }

  let slot = latestSlot(t, hour, tz)
  const inCycle = (n: NightRow | null, s: number) => Boolean(n && Date.parse(n.started_at) >= s)
  // Too early to judge tonight's slot and nothing has started in it: judge the one before.
  if (!inCycle(lastNight, slot) && t - slot <= MISSED_AFTER_MS) slot = latestSlot(slot - 1, hour, tz)

  if (inCycle(lastNight, slot)) return verdict(lastNight!, slot, hour, tz)
  // A night that started before the slot and is still going covers it.
  if (lastNight?.status === 'running') return verdict(lastNight, Date.parse(lastNight.started_at), hour, tz)

  // Scheduled after that slot: the first night isn't due yet.
  if (schedule.at && Date.parse(schedule.at) > slot) {
    return { status: 'not_scheduled', key: 'first-night', message: `The first night shift runs at ${String(hour).padStart(2, '0')}:00.` }
  }
  return {
    status: 'missed', key: `missed:${new Date(slot).toISOString()}`, slot: new Date(slot).toISOString(),
    message: "Last night's shift didn't run: computer off or asleep.",
  }
}

/** Whether the banner shows for this verdict. */
export function nightNeedsBanner(h: NightHealth): boolean {
  return h.status === 'failed' || h.status === 'partial' || h.status === 'missed' || h.status === 'late'
}
