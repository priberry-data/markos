import { readFileSync } from 'node:fs'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setClockForTests } from '@/lib/utils/clock'
import {
  attentionLine, dayBefore, localMinute, minutesPerDay, minutesToday, purgeOldMinutes, recordMinute, ATTENTION_LINE, KEEP_MINUTE_DAYS,
} from '@/lib/company/attention'
import { minutesPerDayLine, minutesTodayLine, shouldPing, PING_MS } from '@/lib/ui/attention'
import { POST as minuteRoute } from '@/app/api/presence/minute/route'
import { bootSafety } from '@/lib/company/boot'

// Slice 4b-6: the attention meter. The clock is pinned far ahead (2102), so these minutes are the
// only ones in their days, and every row written here is deleted after each test.

const MIN = 60_000
const DAY = 86400_000
const T0 = new Date(2102, 2, 10, 9, 30, 0).getTime()
const days = new Set<string>()
const at = (ms: number) => { setClockForTests(ms); days.add(localMinute(ms).day) }

afterEach(async () => {
  if (days.size) await db().from('attention_minutes').delete().in('day', [...days])
  days.clear()
  setClockForTests(null)
})
afterAll(() => setClockForTests(null))

describe('the browser rule (pure)', () => {
  it('pings with no recent input don’t count', () => {
    expect(shouldPing({ visible: true, lastInputMs: null, nowMs: T0 })).toBe(false)
    expect(shouldPing({ visible: true, lastInputMs: T0 - PING_MS - 1, nowMs: T0 })).toBe(false)
    expect(shouldPing({ visible: true, lastInputMs: T0 - 5_000, nowMs: T0 })).toBe(true)
    // A background tab counts nothing, however recent the input.
    expect(shouldPing({ visible: false, lastInputMs: T0 - 5_000, nowMs: T0 })).toBe(false)
  })

  it('the client checks the rule before every ping, and pings only the minute route', () => {
    const src = readFileSync('components/shell/attention.tsx', 'utf8')
    expect(src).toMatch(/if \(!shouldPing\(\{ visible: document\.visibilityState === 'visible'/)
    expect([...src.matchAll(/fetch\(/g)]).toHaveLength(1)
    expect(readFileSync('app/(dashboard)/layout.tsx', 'utf8')).toMatch(/<Attention \/>/)
  })
})

describe('counting minutes', () => {
  it('two pings in one minute count once', async () => {
    at(T0)
    expect((await minuteRoute()).status).toBe(200)
    at(T0 + 20_000)
    expect((await minuteRoute()).status).toBe(200)
    expect(await minutesToday()).toBe(1)
    at(T0 + MIN)
    await recordMinute()
    expect(await minutesToday()).toBe(2)
    const { data } = await db().from('attention_minutes').select('day, minute').eq('day', localMinute(T0).day).order('minute')
    expect(data).toEqual([{ day: localMinute(T0).day, minute: 9 * 60 + 30 }, { day: localMinute(T0).day, minute: 9 * 60 + 31 }])
  })

  it('the local day and minute: 00:00 is minute 0, 23:59 is 1439', () => {
    expect(localMinute(new Date(2102, 0, 1, 0, 0, 30).getTime())).toEqual({ day: '2102-01-01', minute: 0 })
    expect(localMinute(new Date(2102, 0, 1, 23, 59, 59).getTime())).toEqual({ day: '2102-01-01', minute: 1439 })
    expect(dayBefore(new Date(2102, 2, 1, 12).getTime(), 1)).toBe('2102-02-28')
  })

  it('the weekly average: over 7 days, or the days since the first minute', async () => {
    // Day 1: 40 minutes; day 3: 26 minutes. Three days since the first: (40 + 26) / 3 = 22.
    for (let m = 0; m < 40; m++) { at(T0 + m * MIN); await recordMinute() }
    for (let m = 0; m < 26; m++) { at(T0 + 2 * DAY + m * MIN); await recordMinute() }
    expect(await minutesPerDay()).toBe(22)
    // Ten days on, only day 3's 26 minutes are in the week: 26 / 7 = 4.
    at(T0 + 8 * DAY)
    expect(await minutesPerDay()).toBe(4)
    at(T0 + 20 * DAY)
    expect(await minutesPerDay()).toBeNull()
  })

  it('a meter older than the week divides by 7, even with empty days at the week’s start (review 4b)', async () => {
    // A minute 10 days ago, then 70 minutes today: 70 / 7 = 10, not 70 / 1.
    at(T0 - 10 * DAY); await recordMinute()
    for (let m = 0; m < 70; m++) { at(T0 + m * MIN); await recordMinute() }
    expect(await minutesPerDay()).toBe(10)
  })

  it('counts past 1000 minutes in a week (no row limit applies)', async () => {
    // 1200 minutes over two days, written in bulk: 600 a day over 2 days since the first.
    const d1 = localMinute(T0).day
    const d2 = localMinute(T0 + DAY).day
    days.add(d1); days.add(d2)
    const rows = [...Array.from({ length: 600 }, (_, i) => ({ day: d1, minute: i })), ...Array.from({ length: 600 }, (_, i) => ({ day: d2, minute: i }))]
    const { error } = await db().from('attention_minutes').insert(rows)
    expect(error).toBeNull()
    at(T0 + DAY)
    expect(await minutesToday()).toBe(600)
    expect(await minutesPerDay()).toBe(600)
  })

  it('What happened’s line shows only above 30 minutes a day', () => {
    expect(attentionLine(null)).toBeNull()
    expect(attentionLine(ATTENTION_LINE)).toBeNull()
    expect(attentionLine(34)).toBe('This week: 34 minutes a day here, above your 30-minute line')
    expect(minutesTodayLine(0)).toBeNull()
    expect(minutesTodayLine(1)).toBe('1 minute here today')
    expect(minutesTodayLine(12)).toBe('12 minutes here today')
    expect(minutesPerDayLine(null)).toBeNull()
    expect(minutesPerDayLine(9)).toBe('This week: about 9 minutes a day')
  })
})

describe('the purge', () => {
  it('minutes older than 90 days go, newer ones stay', async () => {
    at(T0 - (KEEP_MINUTE_DAYS + 1) * DAY)
    await recordMinute()
    at(T0 - (KEEP_MINUTE_DAYS - 1) * DAY)
    await recordMinute()
    at(T0)
    expect(await purgeOldMinutes()).toBe(1)
    const { data } = await db().from('attention_minutes').select('day').in('day', [...days])
    expect(data!.map(r => r.day)).toEqual([localMinute(T0 - (KEEP_MINUTE_DAYS - 1) * DAY).day])
  })

  it('boot runs the purge', async () => {
    at(T0 - (KEEP_MINUTE_DAYS + 5) * DAY)
    await recordMinute()
    at(T0)
    await bootSafety(new Date(T0))
    const { data } = await db().from('attention_minutes').select('day').in('day', [...days])
    expect(data).toEqual([])
  })
})
