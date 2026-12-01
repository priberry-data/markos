import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import {
  awayState, endAway, getControls, holdState, isPaused, pause, recordFounderVisit, release, resume, setAway,
} from '@/lib/company/controls'
import { setClockForTests } from '@/lib/utils/clock'
import { POST as presence } from '@/app/api/presence/route'
import { POST as pauseRoute } from '@/app/api/controls/pause/route'
import { POST as resumeRoute } from '@/app/api/controls/resume/route'
import { POST as minuteRoute } from '@/app/api/presence/minute/route'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resetControls } from './controls-helpers'
import { readSource } from '../source'

// Pause and Away (design §9, A6.1): any hold beats any send time, a visit after three days
// away holds what was approved BEFORE it counts, and only Release lets held sends go.

const DAY = 86400_000
const T0 = new Date('2026-12-01T10:00:00Z')
let productId = ''

beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: 'TEST: controls', url: 'https://controls.example.test', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id
})

afterEach(async () => {
  await resetControls()
  await db().from('content_items').delete().eq('product_id', productId)
})

afterAll(async () => {
  await db().from('products').delete().eq('id', productId)
})

async function approved(fields: Record<string, unknown> = {}) {
  const { data, error } = await db().from('content_items').insert({
    product_id: productId, platform: 'twitter', title: 't', body: 'b', status: 'approved',
    scheduled_at: new Date(T0.getTime() + DAY).toISOString(), ...fields,
  }).select('id').single()
  if (error) throw error
  return data.id as string
}

async function visitAt(at: Date) {
  await db().from('founder_events').insert({ kind: 'visit', at: at.toISOString() })
}

const held = async (id: string) => (await db().from('content_items').select('held_reason').eq('id', id).single()).data!.held_reason

describe('awayState (pure)', () => {
  const none = { paused_at: null, away_until: null, away_auto_since: null, updated_at: null }
  it.each([
    ['a visit an hour ago', new Date(T0.getTime() - 3600_000), none, 'none'],
    ['no visit for 2 days 23 hours', new Date(T0.getTime() - 71 * 3600_000), none, 'none'],
    ['no visit for 3 days and a minute', new Date(T0.getTime() - 3 * DAY - 60_000), none, 'away_auto'],
    ['never a visit (fail closed)', null, none, 'away_auto'],
    ['a dated Away still running', new Date(T0.getTime() - 3600_000), { ...none, away_until: new Date(T0.getTime() + DAY).toISOString() }, 'away'],
    ['a dated Away that has ended', new Date(T0.getTime() - 3600_000), { ...none, away_until: new Date(T0.getTime() - 1).toISOString() }, 'none'],
    ['Pause beats a dated Away', new Date(T0.getTime() - 3600_000), { ...none, paused_at: T0.toISOString(), away_until: new Date(T0.getTime() + DAY).toISOString() }, 'paused'],
    ['Pause beats the automatic Away', null, { ...none, paused_at: T0.toISOString() }, 'paused'],
  ] as const)('%s', (_name, last, controls, kind) => {
    expect(awayState(last, controls, T0).kind).toBe(kind)
  })

  it('the automatic Away starts three days after the last visit', () => {
    const last = new Date(T0.getTime() - 5 * DAY)
    expect(awayState(last, null, T0)).toEqual({ kind: 'away_auto', since: new Date(last.getTime() + 3 * DAY) })
  })
})

describe('the founder visit', () => {
  it('after more than 3 days away, holds approved sends first, raises one card, then counts the visit', async () => {
    setClockForTests(T0)
    await visitAt(new Date(T0.getTime() - 4 * DAY))
    const a = await approved()
    const b = await approved()
    const draft = await approved({ status: 'draft' })

    const res = await recordFounderVisit('/')
    expect(res).toEqual({ hold: null, held: 2 })
    expect(await held(a)).toBe('away')
    expect(await held(b)).toBe('away')
    expect(await held(draft)).toBeNull()

    const { data: cards } = await db().from('notifications').select('title, read').eq('type', 'held_sends')
    expect(cards).toEqual([{ title: 'Release 2 held sends?', read: false }])

    // The visit counted: Away is over, but the two stay held until Release.
    const state = await holdState(T0)
    expect(state.hold.kind).toBe('none')
    expect(state.held).toBe(2)
    expect(state.holdsSends).toBe(false)

    // Another visit doesn't raise a second card.
    setClockForTests(T0.getTime() + 3600_000)
    await recordFounderVisit('/')
    expect((await db().from('notifications').select('id').eq('type', 'held_sends')).data).toHaveLength(1)

    expect(await release()).toBe(2)
    expect(await held(a)).toBeNull()
    expect((await db().from('notifications').select('read').eq('type', 'held_sends').single()).data!.read).toBe(true)
  })

  it('a recent visit holds nothing', async () => {
    setClockForTests(T0)
    await visitAt(new Date(T0.getTime() - DAY))
    const a = await approved()
    expect(await recordFounderVisit('/')).toEqual({ hold: null, held: 0 })
    expect(await held(a)).toBeNull()
    expect((await db().from('notifications').select('id').eq('type', 'held_sends')).data).toEqual([])
  })

  it('records one event per five minutes', async () => {
    setClockForTests(T0)
    await visitAt(new Date(T0.getTime() - 60_000))
    await recordFounderVisit('/a')
    setClockForTests(T0.getTime() + 6 * 60_000)
    await recordFounderVisit('/b')
    const { data } = await db().from('founder_events').select('path').order('at')
    expect(data!.map(r => r.path)).toEqual([null, '/b'])
  })

  it('the presence route counts as a visit and returns the state', async () => {
    setClockForTests(T0)
    const res = await presence(new Request('http://localhost/api/presence', { method: 'POST', body: JSON.stringify({ path: '/' }) }) as never)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ kind: 'none', until: null, since: null, held: 0 })
    expect((await db().from('founder_events').select('at').single()).data!.at).toBeTruthy()
  })
})

describe('next-post.json follows the holds (review 4b, must-fix 1)', () => {
  const file = () => join(process.env.MARKOS_HOME!, 'next-post.json')
  const held = () => JSON.parse(readFileSync(file(), 'utf8')).held as boolean
  it('Pause, Resume, Away, the end of Away and Release each rewrite it, so the post check never keeps reading "held"', async () => {
    await visitAt(new Date())
    await pause()
    expect(held()).toBe(true)
    await resume()
    expect(held()).toBe(false)
    await setAway(new Date(Date.now() + 3 * DAY))
    expect(held()).toBe(true)
    await endAway()
    expect(held()).toBe(false)
    rmSync(file())
    await release()
    expect(held()).toBe(false)
  })

  it('a visit that ends an automatic Away rewrites a file that still says held', async () => {
    await visitAt(new Date(Date.now() - 4 * DAY))
    writeFileSync(file(), JSON.stringify({ next_due_at: null, held: true, at: new Date().toISOString() }))
    await recordFounderVisit('/')
    expect(held()).toBe(false)
  })
})

describe('the attention meter is never a visit (Slice 4b-6, D33)', () => {
  it('an hour of minute pings and no visit: automatic Away still starts after 3 days', async () => {
    const last = new Date(T0.getTime() - 3 * DAY - 2 * 3600_000)
    await visitAt(last)
    // An hour of pings, one a minute, starting an hour after the last visit.
    for (let m = 0; m < 60; m++) {
      setClockForTests(last.getTime() + 3600_000 + m * 60_000)
      expect((await minuteRoute()).status).toBe(200)
    }
    setClockForTests(T0)
    expect((await holdState()).hold).toEqual({ kind: 'away_auto', since: new Date(last.getTime() + 3 * DAY) })
    const { data } = await db().from('founder_events').select('at')
    expect(data).toHaveLength(1)
    const day = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
    const days = [...new Set([0, 59].map(m => day(last.getTime() + 3600_000 + m * 60_000)))]
    await db().from('attention_minutes').delete().in('day', days)
  })

  it('the minute route and the meter write no founder event (a source check)', () => {
    for (const f of ['app/api/presence/minute/route.ts', 'lib/company/attention.ts', 'components/shell/attention.tsx']) {
      // Code only: the comments say what it doesn't do.
      const src = readSource(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
      expect(src, f).not.toMatch(/founder_events|recordFounderVisit|record_founder_visit|stampCountdowns|from\(['"]founder/)
    }
    // The client pings its own route, never the visit route.
    expect(readSource('components/shell/attention.tsx')).toMatch(/'\/api\/presence\/minute'/)
  })
})

describe('Away until a date', () => {
  it('holds every approved send at once, and Pause beats it', async () => {
    setClockForTests(T0)
    await visitAt(T0)
    const a = await approved()
    await setAway(new Date(T0.getTime() + 10 * DAY))
    expect(await held(a)).toBe('away')
    expect((await holdState(T0)).hold.kind).toBe('away')
    expect((await holdState(T0)).smallNight).toBe('away')
    await pause()
    expect((await holdState(T0)).hold.kind).toBe('paused')
    expect((await holdState(T0)).smallNight).toBe('pause')
    await resume()
    await endAway()
    expect((await holdState(T0)).hold.kind).toBe('none')
    expect(await held(a)).toBe('away')   // still needs the Release click
  })

  it('refuses a date in the past', async () => {
    setClockForTests(T0)
    await expect(setAway(new Date(T0.getTime() - DAY))).rejects.toThrow(/after today/)
  })
})

describe('Pause', () => {
  it('pause and resume, through the routes', async () => {
    setClockForTests(T0)
    await visitAt(T0)
    expect((await (await pauseRoute()).json()).kind).toBe('paused')
    expect(await isPaused()).toBe(true)
    expect((await (await resumeRoute()).json()).kind).toBe('none')
    expect(await isPaused()).toBe(false)
  })

  it('works after a restore wiped the controls row', async () => {
    await db().from('company_controls').delete().eq('id', 1)
    expect((await getControls()).paused_at).toBeNull()
    await pause()
    expect(await isPaused()).toBe(true)
  })
})
