// The attention meter (Slice 4b-6). Counts the minutes the founder spends in MarkOS, from the
// minute pings of components/shell/attention.tsx, so Today, Settings and What happened can say
// how long it takes. Code only: no AI call reads it, and it never leaves this computer.
//
// A minute ping is never a visit: nothing here writes founder_events, so the pings can't end
// automatic Away or stamp a countdown. tests/company/controls.test.ts keeps it so.
import { db } from '@/lib/db'
import { nowMs } from '@/lib/utils/clock'

/** The founder's line: a 7-day average above this adds one line to What happened. */
export const ATTENTION_LINE = 30
/** Minutes are kept this many days. */
export const KEEP_MINUTE_DAYS = 90
/** The days the weekly average covers, today included. */
const WEEK = 7

const pad = (n: number) => String(n).padStart(2, '0')
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** This computer's local date and minute of the day. Pure. */
export function localMinute(ms: number): { day: string; minute: number } {
  const d = new Date(ms)
  return { day: dayOf(d), minute: d.getHours() * 60 + d.getMinutes() }
}

/** The local date `days` days before `ms` (calendar days, so a clock change doesn't skip one). Pure. */
export function dayBefore(ms: number, days: number): string {
  const d = new Date(ms)
  d.setDate(d.getDate() - days)
  return dayOf(d)
}

/** One minute in use. Two pings in one minute count once. */
export async function recordMinute(ms: number = nowMs()): Promise<void> {
  const row = localMinute(ms)
  const { error } = await db().from('attention_minutes').upsert(row, { onConflict: 'day,minute', ignoreDuplicates: true })
  if (error) throw new Error(`Could not count the minute: ${error.message}`)
}

/** Minutes here today. */
export async function minutesToday(ms: number = nowMs()): Promise<number> {
  const { count, error } = await db().from('attention_minutes').select('minute', { count: 'exact', head: true }).eq('day', localMinute(ms).day)
  if (error) throw new Error(`Could not read the minutes: ${error.message}`)
  return count ?? 0
}

/**
 * The average minutes a day over the last 7 days, today included, rounded. Only a meter started
 * inside those 7 days (no minute before them) averages over the days since its first minute, so a
 * new install isn't shown a fraction of its real time. Null when there are no minutes this week.
 * Counted in the database (head requests), so no row limit applies.
 */
export async function minutesPerDay(ms: number = nowMs()): Promise<number | null> {
  const from = dayBefore(ms, WEEK - 1)
  const today = localMinute(ms).day
  const t = db().from('attention_minutes')
  const { count: total, error } = await t.select('minute', { count: 'exact', head: true }).gte('day', from).lte('day', today)
  if (error) throw new Error(`Could not read the minutes: ${error.message}`)
  if (!total) return null
  let days = WEEK
  const { count: before, error: e2 } = await db().from('attention_minutes').select('minute', { count: 'exact', head: true }).lt('day', from)
  if (e2) throw new Error(`Could not read the minutes: ${e2.message}`)
  if (!before) {
    const { data: firstRow, error: e3 } = await db().from('attention_minutes').select('day').gte('day', from).order('day').limit(1).maybeSingle()
    if (e3) throw new Error(`Could not read the minutes: ${e3.message}`)
    const first = (firstRow?.day as string | undefined) ?? today
    // Calendar days from the first minute to today, both included, at most 7.
    days = 1
    while (days < WEEK && dayBefore(ms, days) >= first) days++
  }
  return Math.round(total / days)
}

/** What happened's line, only above the founder's 30-minute line. Pure. */
export function attentionLine(perDay: number | null): string | null {
  if (perDay === null || perDay <= ATTENTION_LINE) return null
  return `This week: ${perDay} minutes a day here, above your ${ATTENTION_LINE}-minute line`
}

/** Deletes minutes older than 90 days. Runs at boot. */
export async function purgeOldMinutes(ms: number = nowMs()): Promise<number> {
  const { count, error } = await db().from('attention_minutes').delete({ count: 'exact' }).lt('day', dayBefore(ms, KEEP_MINUTE_DAYS))
  if (error) throw new Error(`Could not clear old minutes: ${error.message}`)
  return count ?? 0
}
