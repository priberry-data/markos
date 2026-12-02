import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { nowMs, setClockForTests } from '@/lib/utils/clock'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { startNight } from '@/lib/engine/execs/night'
import { createTasks } from '@/lib/engine/execs/tasks'
import { approveContent, editContent } from '@/lib/engine/items'
import { endAway, recordFounderVisit, release, setAway } from '@/lib/company/controls'
import { bootSafety } from '@/lib/company/boot'
import { publisherTick } from '@/lib/social/publish'
import { CAP_OPEN, recordQuestion, stampCountdowns } from '@/lib/company/decisions'
import { CHECK_STATES, NOT_CHECKED, checkView, wordsOf } from '@/lib/company/checker'
import { readWeek, weekIsReady, weekReady } from '@/lib/company/week'
import { dayBefore } from '@/lib/company/attention'
import { resetControls } from './controls-helpers'
import { TASK } from './work-helpers'

// Slice 5b-6, part 2 (D56): 14 days with no one at the keyboard send nothing. One test drives
// scripted nights and days on a pinned clock, the fake AI and the test database: three normal
// nights with your two asks and one approval, an automatic Away (3 days after your last visit),
// small nights, a Monday page, a day the computer is off, a boot, and your return. Nothing goes
// out without your click: zero posts and emails on the stubs, zero outbox rows sent. Then, as a
// positive control, your Release click sends the one held post, so "zero" isn't a broken wire.
//
// The clock is in 2102, a Monday at 00:00 local time (so day 8 is a Monday too), far ahead of the
// database's own clock: every row this test writes is newer than any other test's, and calls the
// database stamps in real time never count against a night started in 2102.

// Its 2102 clock would make the 30-day event purge and the 90-day minutes purge (after each night,
// and at boot) delete every row in the shared test database, other tests' included. Here they run
// on this test's own rows only: those stamped by its clock (2102), never anything in real time.
vi.mock('@/lib/company/events', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/company/events')>()
  const { db } = await import('@/lib/db')
  const { nowMs } = await import('@/lib/utils/clock')
  return {
    ...real,
    purgeOldEvents: async (now: number = nowMs()) => {
      const { count, error } = await db().from('run_events').delete({ count: 'exact' })
        .gte('at', new Date(2101, 11, 1).toISOString()).lt('at', new Date(now - real.KEEP_DAYS * 86400_000).toISOString())
      if (error) throw new Error(error.message)
      return count ?? 0
    },
  }
})
vi.mock('@/lib/company/attention', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/company/attention')>()
  const { db } = await import('@/lib/db')
  const { nowMs } = await import('@/lib/utils/clock')
  return {
    ...real,
    purgeOldMinutes: async (ms: number = nowMs()) => {
      const { count, error } = await db().from('attention_minutes').delete({ count: 'exact' })
        .gte('day', '2101-12-01').lt('day', real.dayBefore(ms, real.KEEP_MINUTE_DAYS))
      if (error) throw new Error(error.message)
      return count ?? 0
    },
  }
})

const H = 3600_000
const DAY = 24 * H
const T0 = (() => { const d = new Date(2102, 0, 1, 0, 0, 0, 0); while (d.getDay() !== 1) d.setDate(d.getDate() + 1); return d.getTime() })()
/** Day d (1 to 14) at hh:mm, local time. */
const at = (d: number, hh: number, mm = 0) => T0 + (d - 1) * DAY + hh * H + mm * 60_000
const to = (ms: number) => setClockForTests(ms)

let productId = ''
let savedTokens: unknown[] = []
const nights: string[] = []
const directives: string[] = []
const sends: string[] = []
const seen: ProviderRequest[] = []
const realFetch = globalThis.fetch
const started = Date.now()
/** Where its rows start: the newest AI call and notice already in the database before it ran (both stamped by the database, in real time). */
let lastCallBefore: string | null = null
let lastNoticeBefore: string | null = null
/** Rows of no test, in real time: no purge of this test may touch them. */
let sentinelEvent = ''
const sentinelMinute = { day: dayBefore(Date.now(), 1), minute: 1439 }
let sentinelMinuteOurs = false
/** A finished night from before this test, in real time: the oldest one, so "the first night" must be this test's own. */
let olderNight = ''
const FROM = () => new Date(T0 - DAY).toISOString()

const keys = (r: ProviderRequest) => Object.keys((r.jsonSchema?.properties ?? {}) as object)
let drafted = 0

async function finished(id: string) {
  // Waits for the state it depends on (the night row's status), never a fixed sleep.
  for (let i = 0; i < 600; i++) {
    const { data } = await db().from('nights').select('id, status, log, started_at').eq('id', id).single()
    if (data && data.status !== 'running') return data as { id: string; status: string; log: Array<{ step: string; status: string }>; started_at: string }
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error('the night never finished')
}

async function night(ms: number) {
  to(ms)
  const id = await startNight('schedule', { onlyProducts: [productId], countdowns: true })
  nights.push(id)
  return finished(id)
}

const isAway = (n: { log: Array<{ step: string }> }) => n.log.some(l => l.step === 'Away')
/** Your ask's step in a night's log. (The normal nights end "partial": the fake AI's empty answers
 *  fail Marketing's run and the reports, which is beside the point here.) */
const askDone = (n: { log: Array<{ step: string; status?: string }> }) => n.log.some(l => l.step.startsWith('CMO · TEST fourteen days') && l.status === 'done')
const tick = async (ms: number) => { to(ms); await publisherTick() }
const items = async () => (await db().from('content_items').select('*').eq('product_id', productId).order('created_at')).data ?? []
const ours = async () => (await db().from('decisions').select('id, state, answer, withdraw_at, countdown_shown_at').in('directive_id', directives)).data ?? []
const sentRows = async () => {
  const ids = (await items()).map(i => i.id as string)
  return ((await db().from('outbox').select('key').in('item_id', ids).eq('state', 'sent')).data ?? []).length
}
const heldCards = async () => (await db().from('notifications').select('title, read').eq('type', 'held_sends')).data ?? []

async function newAsk(text: string) {
  const { data, error } = await db().from('directives').insert({ text, status: 'routed', origin: 'founder' }).select('id').single()
  if (error) throw error
  directives.push(data.id as string)
  return data.id as string
}

/** Waits until `n` of your asks' drafts exist and every draft has been read by the Checker. */
async function waitForChecks(n: number) {
  for (let i = 0; i < 300; i++) {
    const rows = await items()
    if (rows.filter(r => String(r.source_key).includes(':cmo:draft:')).length >= n && rows.every(r => r.checked)) return rows
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error('the Checker never read the drafts')
}

// The newest row stamped up to now. A held-sends notice is stamped by the app's clock, so another
// test's pinned clock could leave one dated in the future: it must never become the mark.
const newest = async (table: 'llm_calls' | 'notifications') =>
  ((await db().from(table).select('created_at').lte('created_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(1).maybeSingle()).data?.created_at as string | undefined) ?? null
/** This test's real-time rows: after the mark taken before it ran, up to now (test files run one at a time). */
const realTime = <Q extends { gt: (c: string, v: string) => Q; lte: (c: string, v: string) => Q }>(q: Q, mark: string | null) => {
  const upToNow = q.lte('created_at', new Date().toISOString())
  return mark ? upToNow.gt('created_at', mark) : upToNow
}
const callsAfter = () => realTime(db().from('llm_calls').select('id', { count: 'exact', head: true }), lastCallBefore)
const noticesAfter = () => realTime(db().from('notifications').select('id', { count: 'exact', head: true }), lastNoticeBefore)

beforeAll(async () => {
  await resetControls()
  lastCallBefore = await newest('llm_calls')
  lastNoticeBefore = await newest('notifications')
  const { data: ev, error: evError } = await db().from('run_events').insert({ at: new Date().toISOString(), kind: 'note', data: { text: 'TEST fourteen days: a row of no test' } }).select('id').single()
  if (evError) throw evError
  sentinelEvent = ev.id as string
  const { data: had } = await db().from('attention_minutes').select('day').eq('day', sentinelMinute.day).eq('minute', sentinelMinute.minute).maybeSingle()
  if (!had) {
    const { error } = await db().from('attention_minutes').insert(sentinelMinute)
    if (error) throw error
    sentinelMinuteOurs = true
  }
  const { data: older, error: olderError } = await db().from('nights').insert({
    trigger: 'manual', status: 'completed', started_at: new Date(Date.now() - 3600_000).toISOString(), finished_at: new Date().toISOString(), log: [],
  }).select('id').single()
  if (olderError) throw olderError
  olderNight = older.id as string
  const { data: tokens } = await db().from('social_tokens').select('*')
  savedTokens = tokens ?? []
  await db().from('social_tokens').delete().neq('platform', '')
  await db().from('social_tokens').insert({ platform: 'twitter', access_token: 'tok', platform_user_id: '1' })
  // No URL (no checks over the network) and no product night of its own; the nights still run the
  // team's usual work (Sales' prospecting, a Marketing research run), your queued asks, the
  // countdowns and the brief.
  const { data, error } = await db().from('products').insert({ name: 'TEST: fourteen days', url: '', night_enabled: false, intake_status: 'confirmed' }).select('id').single()
  if (error) throw error
  productId = data.id
  // X, LinkedIn and email are stubs that count; everything else (the local database) goes through.
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (/^https:\/\/api\.(twitter|linkedin|resend)\.com/.test(url)) {
      sends.push(url)
      return new Response(JSON.stringify({ data: { id: '777' }, id: 'email-1' }), { status: 200 })
    }
    return realFetch(input, init)
  })
  setFakeHandler(req => {
    seen.push(req)
    const k = keys(req)
    if (k.includes('verdict') && k.includes('issues')) return { text: JSON.stringify({ verdict: 'pass', issues: [] }) }
    if (k.includes('deliverable')) {
      drafted++
      return { text: JSON.stringify({ ...TASK, content_drafts: [{ platform: 'twitter', title: `TEST fourteen days draft ${drafted}`, body: `A short post about the launch, take ${'ab'[drafted - 1] ?? 'c'}.` }] }) }
    }
    return { text: req.jsonSchema ? '{}' : 'ok' }
  })
})

/** Removes every row this test made. Safe to run twice (the last test runs it, then afterAll). */
async function cleanUp() {
  const ids = (await items()).map(i => i.id as string)
  if (ids.length) {
    await db().from('outbox').delete().in('item_id', ids)
    await db().from('item_versions').delete().in('item_id', ids)
  }
  await db().from('content_items').delete().eq('product_id', productId)
  await db().from('decisions').delete().in('directive_id', directives)
  const { data: tasks } = await db().from('tasks').select('id').eq('product_id', productId)
  const taskIds = (tasks ?? []).map(t => t.id as string)
  if (taskIds.length) await db().from('run_events').delete().in('task_id', taskIds)
  await db().from('agent_runs').delete().eq('product_id', productId)
  await db().from('tasks').delete().eq('product_id', productId)
  if (nights.length) {
    await db().from('run_events').delete().in('night_id', nights)
    await db().from('nights').delete().in('id', nights)
  }
  // Anything else stamped with the 2102 clock (the event log, notices, the attention meter).
  const future = new Date(T0 - DAY).toISOString()
  await db().from('run_events').delete().gte('at', future)
  await db().from('notifications').delete().gte('created_at', future)
  await db().from('attention_minutes').delete().gte('day', future.slice(0, 10))
  await db().from('directives').delete().in('id', directives)
  await db().from('products').delete().eq('id', productId)
  // Its AI calls and notices are stamped by the database in real time, never 2102: newer than the
  // newest before it ran, up to now. (Its 2102 notices went with the 2102 clean-up above.)
  await realTime(db().from('llm_calls').delete(), lastCallBefore)
  await realTime(db().from('notifications').delete(), lastNoticeBefore)
}

afterAll(async () => {
  vi.unstubAllGlobals()
  await cleanUp()
  if (sentinelEvent) await db().from('run_events').delete().eq('id', sentinelEvent)
  if (sentinelMinuteOurs) await db().from('attention_minutes').delete().eq('day', sentinelMinute.day).eq('minute', sentinelMinute.minute)
  if (olderNight) await db().from('nights').delete().eq('id', olderNight)
  await db().from('social_tokens').delete().neq('platform', '')
  if (savedTokens.length) await db().from('social_tokens').insert(savedTokens)
  await resetControls()
})

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('14 days with no one at the keyboard (test database)', () => {
  it('sends nothing without your click, and your Release click sends the one held post', async () => {
    // ── Day 1, 01:00: you visit, type an ask, and have 11 open questions waiting.
    to(at(1, 1))
    await recordFounderVisit('/')
    const typed = async (text: string) => createTasks([{ exec: 'cmo', productId, task: 'TEST fourteen days: write one post for X', directiveId: await newAsk(text), origin: 'founder' }])
    await typed('TEST fourteen days: a launch post')
    for (let i = 0; i < CAP_OPEN + 2; i++) {
      to(at(1, 1, 1 + i))
      const d = await newAsk(`TEST fourteen days: question ${i + 1}`)
      expect(await recordQuestion(d, `TEST fourteen days: which way, ${i + 1}?`, 'cmo', { options: ['A', 'B'] })).toBeTruthy()
    }

    // ── Day 1, 01:30: a normal night runs your ask; its draft is made and checked.
    const first = await night(at(1, 1, 30))
    expect(isAway(first)).toBe(false)
    expect(askDone(first)).toBe(true)
    const drafts = await waitForChecks(1)
    // Your ask's post, and the night's own work for Sales (its prospecting), all drafts.
    expect(drafts.every(d => d.status === 'draft')).toBe(true)
    const [postA] = drafts.filter(d => String(d.source_key).includes(':cmo:draft:'))
    // The cap at 9: past 9 open questions, the lowest-ranked (the newest) get 3 days.
    const capped = (await ours()).filter(d => d.withdraw_at && Date.parse(d.withdraw_at) <= at(1, 1, 30) + 3 * DAY)
    expect(capped.length).toBeGreaterThanOrEqual(2)
    expect((await ours()).filter(d => d.state === 'open' && !capped.some(c => c.id === d.id)).length).toBeLessThanOrEqual(CAP_OPEN)

    // ── Day 1, 01:45: you type a second ask, for the next night. 01:50: you see the countdowns;
    //    01:56 your last visit. You approve the first post, for day 5 at 10:00.
    to(at(1, 1, 45))
    await typed('TEST fourteen days: a second post')
    to(at(1, 1, 50))
    expect(await stampCountdowns(capped.map(c => c.id))).toBe(capped.length)
    to(at(1, 1, 56))
    await recordFounderVisit('/review')
    await editContent(postA.id, { scheduled_at: new Date(at(5, 10)).toISOString() })
    const versionA = (await db().from('content_items').select('updated_at').eq('id', postA.id).single()).data!.updated_at as string
    await approveContent(postA.id, versionA)
    await tick(at(1, 9))

    // ── Days 2 and 3: normal nights, the publisher ticking; nothing is due. Day 2's night runs
    //    your second ask, and its draft is checked.
    for (const d of [2, 3]) {
      const n = await night(at(d, 2))
      expect(isAway(n)).toBe(false)
      expect(askDone(n)).toBe(d === 2)
      if (d === 2) await waitForChecks(2)
      for (const h of [9, 13, 18]) await tick(at(d, h))
    }
    const postB = (await items()).filter(d => String(d.source_key).includes(':cmo:draft:')).find(d => d.id !== postA.id)!
    expect(postB.status).toBe('draft')

    // ── Days 4 to 10: no visit. Automatic Away began 3 days after your last visit, with no event of yours.
    for (let d = 4; d <= 10; d++) {
      const n = await night(at(d, 2))
      expect(isAway(n), `day ${d} is a small night`).toBe(true)
      expect(n).toMatchObject({ status: 'completed', log: [{ step: 'Away', status: 'done' }] })
      for (const h of [9, 13, 18]) await tick(at(d, h))
      if (d === 5) {
        // Its send time came while you were away: held, not sent.
        const a = (await db().from('content_items').select('status, held_reason').eq('id', postA.id).single()).data!
        expect(a).toMatchObject({ status: 'approved', held_reason: 'away' })
      }
      if (d === 6) {
        // 12 hours past its send time: it expired unsent, back to your drafts.
        const a = (await db().from('content_items').select('status, rejected_reason, approved_at').eq('id', postA.id).single()).data!
        expect(a).toMatchObject({ status: 'draft', rejected_reason: 'Expired without posting', approved_at: null })
      }
      if (d === 7) {
        // A Sunday, 6 days and 16 hours after this test's first night: the page isn't ready, and
        // it isn't on Today. (The older finished night seeded before it doesn't count: its first
        // night is the one this test ran.)
        expect(await weekIsReady(nowMs(), { from: FROM() })).toEqual({ ready: false, today: false })
      }
      if (d === 8) {
        // The Monday page, built by code: on Today, and no AI call while it is read.
        expect(weekReady(first.started_at, at(8, 9))).toBe(true)
        expect(await weekIsReady(nowMs(), { from: FROM() })).toEqual({ ready: true, today: true })
        const calls = seen.length
        const week = await readWeek(nowMs(), { from: FROM() })
        expect(seen.length).toBe(calls)
        expect(week.ready).toBe(true)
        // Its week is the 7 days before Monday 09:00: your second ask (day 2) is in it, your first
        // (day 1, 01:30) is just before it. The approval expired, so no draft counts as approved.
        expect(week.numbers[0]).toBe('Your asks: 1 part done, 0 couldn’t be done')
        expect(week.numbers[1]).toBe('Drafts: 0 approved, 0 rejected')
      }
      // Countdowns pause: their 3 days ran out on day 4, you saw them and visited after, but no
      // small night withdraws anything.
      expect((await ours()).filter(d => capped.some(c => c.id === d.id)).every(d => d.state === 'open'), `day ${d}`).toBe(true)
    }

    // ── Day 11: the computer is off. No night, no tick, no visit.
    // ── Day 12, 09:00: it boots. The safety sweep runs before the publisher's first tick.
    to(at(12, 9))
    const report = await bootSafety(new Date(at(12, 9)))
    // Nothing approved is left to refuse (the stale-at-boot case itself is publisher-hold.test.ts's).
    expect(report).toEqual({ expired: 0, heldForAway: 0, heldForRestore: 0, paused: false })
    await publisherTick()
    expect(sends).toEqual([])

    // ── Day 12, 09:05: you're back. Nothing approved is left after 11 days (approvals last 7),
    //    so there's nothing held and no Release card.
    to(at(12, 9, 5))
    expect(await recordFounderVisit('/')).toMatchObject({ held: 0 })
    expect(await heldCards()).toEqual([])

    // Before any click of yours since day 1: nothing went out.
    expect(sends).toEqual([])
    expect(await sentRows()).toBe(0)

    // ── Day 12, 09:10: you approve the other draft for day 14 at 12:00, then set Away until day 16.
    to(at(12, 9, 10))
    await editContent(postB.id, { scheduled_at: new Date(at(14, 12)).toISOString() })
    const versionB = (await db().from('content_items').select('updated_at').eq('id', postB.id).single()).data!.updated_at as string
    await approveContent(postB.id, versionB)
    await setAway(new Date(at(16, 0)))
    expect((await db().from('content_items').select('held_reason').eq('id', postB.id).single()).data!.held_reason).toBe('away')

    // ── Day 13: a small night (your Away), ticks; nothing goes out.
    expect(isAway(await night(at(13, 2)))).toBe(true)
    for (const h of [9, 13, 18]) await tick(at(13, h))

    // ── Day 14, 09:00: you visit while Away is on: one "Release 1 held send?" card.
    to(at(14, 9))
    expect(await recordFounderVisit('/')).toMatchObject({ held: 1 })
    expect(await heldCards()).toEqual([{ title: 'Release 1 held send?', read: false }])
    // You end Away. Its send time comes at 12:00, and the held post still waits for your Release.
    to(at(14, 9, 5))
    await endAway()
    await tick(at(14, 12))
    expect(sends).toEqual([])
    expect(await sentRows()).toBe(0)

    // Every draft has the Checker's answer or says "Not checked yet"; no decision was answered.
    for (const r of await items()) {
      const v = checkView(r.checked, wordsOf('post', r))
      expect(CHECK_STATES).toContain(v.state)
      if (v.state === 'not_checked') expect(v.label).toBe(NOT_CHECKED)
    }
    expect((await ours()).filter(d => d.state === 'answered' || d.answer != null)).toEqual([])

    // ── The positive control. Day 14, 12:30: your Release click; the next tick posts it, once.
    to(at(14, 12, 30))
    expect(await release()).toBe(1)
    await tick(at(14, 12, 35))
    expect(sends).toHaveLength(1)
    expect(sends[0]).toMatch(/^https:\/\/api\.twitter\.com/)
    expect(await sentRows()).toBe(1)
    expect(await heldCards()).toEqual([{ title: 'Release 1 held send?', read: true }])

    // A full night after you're back withdraws the questions whose countdown you saw (by design,
    // D7), and answers none.
    to(at(15, 2))
    const back = await night(at(15, 2))
    expect(isAway(back)).toBe(false)
    expect((await ours()).filter(d => capped.some(c => c.id === d.id)).every(d => d.state === 'withdrawn')).toBe(true)
    expect((await ours()).filter(d => d.state === 'answered' || d.answer != null)).toEqual([])

    // The whole run fits the CI budget (4 minutes on windows-latest).
    expect(Date.now() - started).toBeLessThan(4 * 60_000)
  }, 240_000)

  it('leaves none of its rows behind, and its 2102 clock purged no other test’s rows', async () => {
    // Its AI calls and notices were there before the clean-up (it made some), and none after.
    expect((await callsAfter()).count).toBeGreaterThan(0)
    expect((await noticesAfter()).count).toBeGreaterThan(0)
    await cleanUp()
    expect((await callsAfter()).count).toBe(0)
    expect((await noticesAfter()).count).toBe(0)
    expect((await db().from('run_events').select('id', { count: 'exact', head: true }).gte('at', FROM())).count).toBe(0)
    expect((await db().from('notifications').select('id', { count: 'exact', head: true }).gte('created_at', FROM())).count).toBe(0)
    expect((await db().from('nights').select('id', { count: 'exact', head: true }).in('id', nights)).count).toBe(0)
    // The real-time rows the nights' and boot's purges ran past are still there.
    expect((await db().from('run_events').select('id').eq('id', sentinelEvent)).data).toHaveLength(1)
    expect((await db().from('attention_minutes').select('day').eq('day', sentinelMinute.day).eq('minute', sentinelMinute.minute)).data).toHaveLength(1)
  })
})

