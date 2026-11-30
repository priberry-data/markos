import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { latestSlot, nightHealth, nightNeedsBanner, readNightSchedule, type NightRow } from '@/lib/company/night-health'

// The failed-night banner (design §4, §9 Alarms): computed at render from the last night and
// the schedule marker, in the founder's own time zone.

const KOL = 'Asia/Kolkata'           // +05:30, no DST
const NY = 'America/New_York'
const BER = 'Europe/Berlin'
const sched = { hour: 2, how: 'launchd', at: '2026-11-01T00:00:00Z' }
const night = (startedAt: string, status = 'completed', extra: Partial<NightRow> = {}): NightRow =>
  ({ id: `n-${startedAt}-${status}`, status, started_at: startedAt, ...extra })

// 02:00 in Kolkata is 20:30Z the day before.
describe('nightHealth', () => {
  it.each([
    ['on time and done', night('2026-11-26T20:31:00Z'), '2026-11-27T04:00:00Z', 'ok'],
    ['failed', night('2026-11-26T20:31:00Z', 'failed', { error_message: 'The AI was signed out.' }), '2026-11-27T04:00:00Z', 'failed'],
    ['partial, with the usage-limit reason', night('2026-11-26T20:31:00Z', 'partial', { paused_reason: 'Claude usage limit until 09:00' }), '2026-11-27T04:00:00Z', 'partial'],
    ['stopped by the founder', night('2026-11-26T20:31:00Z', 'cancelled'), '2026-11-27T04:00:00Z', 'partial'],
    ['missed: nothing since yesterday and the slot is more than 3 h past', night('2026-11-25T20:31:00Z'), '2026-11-27T00:00:00Z', 'missed'],
    ['not missed yet: the slot is less than 3 h past, so last night is judged', night('2026-11-25T20:31:00Z'), '2026-11-26T22:00:00Z', 'ok'],
    ['catch-up in progress after sleep, before the stop hour', night('2026-11-26T23:00:00Z', 'running'), '2026-11-26T23:30:00Z', 'ok'],
    ['catch-up running late, after the stop hour', night('2026-11-27T03:42:00Z', 'running'), '2026-11-27T04:00:00Z', 'late'],
    ['ran late and finished', night('2026-11-27T03:42:00Z'), '2026-11-27T06:00:00Z', 'late'],
    ['a long night started before the slot is still running', night('2026-11-26T19:00:00Z', 'running'), '2026-11-27T01:00:00Z', 'ok'],
    ['never a night, scheduled long ago', null, '2026-11-27T04:00:00Z', 'missed'],
  ] as const)('%s', (_name, last, now, status) => {
    expect(nightHealth({ lastNight: last, schedule: sched, now: new Date(now), tz: KOL }).status).toBe(status)
  })

  it('gives the reason and plain words', () => {
    const h = nightHealth({ lastNight: night('2026-11-26T20:31:00Z', 'partial', { paused_reason: 'Claude usage limit until 09:00' }), schedule: sched, now: new Date('2026-11-27T04:00:00Z'), tz: KOL })
    expect(h).toMatchObject({ status: 'partial', reason: 'Claude usage limit until 09:00' })
    const missed = nightHealth({ lastNight: null, schedule: sched, now: new Date('2026-11-27T04:00:00Z'), tz: KOL })
    expect(missed.message).toBe("Last night's shift didn't run: computer off or asleep.")
    expect(missed).toMatchObject({ slot: '2026-11-26T20:30:00.000Z', key: 'missed:2026-11-26T20:30:00.000Z' })
    const late = nightHealth({ lastNight: night('2026-11-27T03:42:00Z'), schedule: sched, now: new Date('2026-11-27T06:00:00Z'), tz: KOL })
    expect(late.message).toBe("Last night's shift ran at 09:12 because your computer was asleep.")
  })

  it('no marker: not scheduled, unless a night run by hand failed today', () => {
    expect(nightHealth({ lastNight: null, schedule: null, now: new Date('2026-11-27T04:00:00Z'), tz: KOL }).status).toBe('not_scheduled')
    expect(nightHealth({ lastNight: night('2026-11-26T20:31:00Z'), schedule: null, now: new Date('2026-11-27T04:00:00Z'), tz: KOL }).status).toBe('not_scheduled')
    expect(nightHealth({ lastNight: night('2026-11-27T01:00:00Z', 'failed'), schedule: null, now: new Date('2026-11-27T04:00:00Z'), tz: KOL }).status).toBe('failed')
  })

  it('install day: scheduled after the last slot, so nothing is missed yet', () => {
    const h = nightHealth({ lastNight: null, schedule: { hour: 2, at: '2026-11-27T05:00:00Z' }, now: new Date('2026-11-27T10:00:00Z'), tz: KOL })
    expect(h.status).toBe('not_scheduled')
    expect(nightNeedsBanner(h)).toBe(false)
  })

  describe('daylight saving changeover days', () => {
    const sched = { hour: 2, how: 'launchd', at: '2026-01-01T00:00:00Z' }
    it('New York, spring forward (02:00 doesn’t exist on 8 Mar 2026): the slot is 03:00 EDT', () => {
      expect(new Date(latestSlot(Date.parse('2026-03-08T12:00:00Z'), 2, NY)).toISOString()).toBe('2026-03-08T07:00:00.000Z')
      expect(nightHealth({ lastNight: night('2026-03-08T07:02:00Z'), schedule: sched, now: new Date('2026-03-08T12:30:00Z'), tz: NY }).status).toBe('ok')
      expect(nightHealth({ lastNight: night('2026-03-07T07:02:00Z'), schedule: sched, now: new Date('2026-03-08T12:30:00Z'), tz: NY }).status).toBe('missed')
    })

    it('New York, fall back (1 Nov 2026): the slot is 02:00 EST', () => {
      expect(new Date(latestSlot(Date.parse('2026-11-01T12:00:00Z'), 2, NY)).toISOString()).toBe('2026-11-01T07:00:00.000Z')
      expect(nightHealth({ lastNight: night('2026-11-01T07:05:00Z'), schedule: sched, now: new Date('2026-11-01T12:00:00Z'), tz: NY }).status).toBe('ok')
    })

    it('Berlin, spring forward (29 Mar 2026) and fall back (25 Oct 2026)', () => {
      expect(new Date(latestSlot(Date.parse('2026-03-29T10:00:00Z'), 2, BER)).toISOString()).toBe('2026-03-29T01:00:00.000Z')
      expect(new Date(latestSlot(Date.parse('2026-10-25T10:00:00Z'), 2, BER)).toISOString()).toBe('2026-10-25T01:00:00.000Z')
      // A normal day either side.
      expect(new Date(latestSlot(Date.parse('2026-03-28T10:00:00Z'), 2, BER)).toISOString()).toBe('2026-03-28T01:00:00.000Z')
      expect(new Date(latestSlot(Date.parse('2026-03-30T10:00:00Z'), 2, BER)).toISOString()).toBe('2026-03-30T00:00:00.000Z')
    })

    it('before today’s slot, the slot is yesterday’s', () => {
      expect(new Date(latestSlot(Date.parse('2026-11-27T05:00:00Z'), 2, NY)).toISOString()).toBe('2026-11-26T07:00:00.000Z')
    })
  })
})

describe('the schedule marker', () => {
  it('reads night-schedule.json, and treats a missing or broken one as not scheduled', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markos-sched-'))
    expect(readNightSchedule(dir)).toBeNull()
    fs.writeFileSync(path.join(dir, 'night-schedule.json'), '{ broken')
    expect(readNightSchedule(dir)).toBeNull()
    fs.writeFileSync(path.join(dir, 'night-schedule.json'), JSON.stringify({ hour: 2, how: 'systemd', at: '2026-11-27T00:00:00Z' }))
    expect(readNightSchedule(dir)).toEqual({ hour: 2, how: 'systemd', at: '2026-11-27T00:00:00Z' })
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
