import path from 'node:path'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { listSeats } from '@/lib/company/seats'
import { overlaps } from '@/lib/company/registry'
import { forgetSeatStates, isSeatOff, refuseIfSeatOff } from '@/lib/company/seat-of'
import { withItem } from '@/lib/company/item-scope'
import { readSource } from '../source'
import { startNight } from '@/lib/engine/execs/night'
import { isJobRunning } from '@/lib/utils/jobs'
import { RETIRED_SEAT_KEYS } from '@/lib/engine/schemas'
import { issueFrom, retiredSeatPage } from '@/lib/ui/seats'
import { runChecks } from '@/lib/engine/execs/qa'
import { resetControls } from './controls-helpers'
import { clearLeftovers, markLeftovers, type Mark } from '../leftovers'

// Slice 7a-1 (D86): Quality checks (qa) and Platform retired by the migration
// 20270101100000_retire_qa_platform.sql, with no word lost. Test database, fake AI; the live page
// check's fetch is answered here, so no network call is made.

const repo = path.resolve(__dirname, '../..')
const MIGRATION = path.join(repo, 'supabase/migrations/20270101100000_retire_qa_platform.sql')
const QA_WORDS = ['errors', 'broken pages', 'crashes', 'testing', 'quality', 'reliability', 'regressions', 'things not working']
const PLATFORM_WORDS = ['MarkOS failures', 'agent failures', 'slow or wasted AI calls', 'broken hand-offs', 'guardrails that keep tripping', 'improvements to how the team works']
const HOST = 'retire-qa.example.test'
const DOWN = 'retire-qa-down.example.test'
const NAME = 'TEST retire qa platform'
const realFetch = globalThis.fetch
let sql: ReturnType<typeof postgres>
let productId = ''
let mark: Mark
const nights: string[] = []
const hireDecisions: string[] = []

beforeAll(async () => {
  sql = postgres(process.env.MARKOS_TEST_DB_URL!, { max: 1, onnotice: () => {} })
  mark = await markLeftovers()
  await resetControls()
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (u.host === HOST) return new Response('<html><title>ok</title><body>ok</body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
    if (u.host === DOWN) return new Response('down', { status: 500, headers: { 'content-type': 'text/html' } })
    return realFetch(input, init)
  })
  const { data, error } = await db().from('products').insert({ name: NAME, url: `https://${HOST}/`, night_enabled: false, intake_status: 'confirmed' }).select('id').single()
  if (error) throw error
  productId = data.id as string
  setFakeHandler(req => ({ text: req.jsonSchema ? '{}' : 'notes' }))
})

afterAll(async () => {
  vi.unstubAllGlobals()
  if (nights.length) {
    await db().from('decisions').delete().in('night_id', nights)
    await db().from('agent_runs').delete().in('night_id', nights)
    await db().from('nights').delete().in('id', nights)
  }
  // Retire gives Security's words back to their owners (markos_return_seat_words); then the row goes.
  if ((await sql`select 1 from seats where key = 'security' and origin = 'founder'`).length) {
    await sql`select markos_retire_hired_seat('security', now())`
    await sql`delete from seats where key = 'security' and origin = 'founder'`
  }
  if (hireDecisions.length) await sql`delete from decisions where id in ${sql(hireDecisions)}`
  forgetSeatStates()
  await db().from('qa_checks').delete().eq('product_id', productId)
  await db().from('issues').delete().eq('product_id', productId)
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('agent_runs').delete().eq('product_id', productId)
  await db().from('exec_reports').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
  await resetControls()
  await clearLeftovers(mark)
  await sql.end()
})

describe('Quality checks and Platform retired (7a-1)', () => {
  it('both seats are retired, named as retired, own no words, and the code lists them retired', async () => {
    const rows = await sql`select key, status, name, owns from seats where key in ('qa', 'platform') order by key`
    expect(rows.map(r => [r.key, r.status, r.name, r.owns])).toEqual([
      ['platform', 'retired', 'Platform (retired)', []],
      ['qa', 'retired', 'Quality checks (retired)', []],
    ])
    expect(RETIRED_SEAT_KEYS).toEqual(expect.arrayContaining(['qa', 'platform']))
    // Their old pages forward: Quality checks to Engineering's Live pages tab, Platform to What happened.
    expect(retiredSeatPage('qa')).toBe('/team/cto/live-pages')
    expect(retiredSeatPage('platform')).toBe('/what-happened')
  })

  it('each word has the owner D86 names: QA’s eight with Engineering, Platform’s six with Myra; nothing owned twice', async () => {
    const seats = await listSeats()
    const owns = (key: string) => seats.find(s => s.key === key)!.owns
    for (const w of QA_WORDS) expect(owns('cto'), w).toContain(w)
    for (const w of PLATFORM_WORDS) expect(owns('chief_of_staff'), w).toContain(w)
    expect(overlaps(seats)).toEqual([])
    // QA's web tool went with its words, so a page test still has one seat to go to.
    expect(seats.find(s => s.key === 'cto')!.capabilities).toEqual(expect.arrayContaining(['files', 'web']))
  })

  it('their open work ends "This seat was retired" with a status event, and their goals move', async () => {
    const [qa] = await sql`insert into tasks (exec, task, origin, status) values ('qa', 'TEST: retire qa open', 'night', 'queued') returning id`
    const [plat] = await sql`insert into tasks (exec, task, origin, status) values ('platform', 'TEST: retire platform open', 'night', 'waiting') returning id`
    const [g1] = await sql`insert into goals (title, owner) values ('TEST: retire qa goal', 'qa') returning id`
    const [g2] = await sql`insert into goals (title, owner) values ('TEST: retire platform goal', 'platform') returning id`
    try {
      await sql`select markos_ensure_seats()`
      const tasks = await sql`select exec, status, error_message from tasks where id in ${sql([qa.id, plat.id])} order by exec`
      expect(tasks.map(t => [t.exec, t.status, t.error_message])).toEqual([
        ['platform', 'cannot_do', 'This seat was retired'],
        ['qa', 'cannot_do', 'This seat was retired'],
      ])
      const ev = await sql`select seat, data from run_events where kind = 'status' and task_id in ${sql([qa.id, plat.id])} order by seat`
      expect(ev.map(e => [e.seat, e.data.to, e.data.from])).toEqual([['platform', 'cannot_do', 'waiting'], ['qa', 'cannot_do', 'queued']])
      const goals = await sql`select title, owner from goals where id in ${sql([g1.id, g2.id])} order by title`
      expect(goals.map(g => g.owner)).toEqual(['chief_of_staff', 'cto'])
    } finally {
      await sql`delete from run_events where task_id in ${sql([qa.id, plat.id])}`
      await sql`delete from tasks where id in ${sql([qa.id, plat.id])}`
      await sql`delete from goals where id in ${sql([g1.id, g2.id])}`
    }
  })

  it('a second run of the migration changes nothing', async () => {
    const snap = async () => (await sql`select key, status, name, owns, reports_to from seats order by key`).map(r => ({ ...r }))
    const before = await snap()
    await sql.unsafe(readSource(MIGRATION))
    expect(await snap()).toEqual(before)
  })

  it('a word or tool taken off Engineering later stays off: boot (markos_ensure_seats) moves only what a retired row still holds', async () => {
    const [{ owns }] = await sql`select owns from seats where key = 'cto'`
    try {
      await sql`update seats set owns = array_remove(owns, 'quality'), capabilities = array_remove(capabilities, 'web') where key = 'cto'`
      await sql`select markos_ensure_seats()`
      const [cto] = await sql`select owns, capabilities from seats where key = 'cto'`
      expect(cto.owns).not.toContain('quality')
      expect(cto.capabilities).not.toContain('web')
    } finally {
      await sql`update seats set owns = ${owns}, capabilities = array_append(array_remove(capabilities, 'web'), 'web') where key = 'cto'`
    }
  })

  it('a night logs "Live page checks" under the Checker, and no QA or Platform step or report', async () => {
    const id = await startNight('manual', { onlyProducts: [productId] })
    nights.push(id)
    for (let i = 0; i < 1200 && isJobRunning(`night:${id}`); i++) await new Promise(r => setTimeout(r, 100))
    const { data } = await db().from('nights').select('log').eq('id', id).single()
    const log = data!.log as Array<{ step: string; seat?: string; status: string }>
    const live = log.find(l => l.step === `Live page checks · ${NAME}`)
    expect(live).toMatchObject({ seat: 'gate', status: 'done' })
    expect(log.some(l => /^QA (checks|report)|^Platform team report|^QA report/.test(l.step))).toBe(false)
    expect(log.some(l => l.seat === 'qa' || l.seat === 'platform')).toBe(false)
  })

  it('a call as `platform` is refused outside a hired seat’s run (the seat is retired), and runs inside Security’s', async () => {
    forgetSeatStates()
    const err = await refuseIfSeatOff('platform').then(() => null, e => e)
    expect(isSeatOff(err)).toBe(true)
    expect((err as Error).message).toMatch(/^Platform \(retired\): this seat was retired, so it makes no AI calls\.$/)
    // Security, a role you add, runs as `platform`: inside its own run its calls are its own.
    const [d] = await sql`insert into decisions (key, kind, seat, question, options, created_at, state, answered_by, answered_at)
      values ('hire:security:TEST-retire-qa', 'hire', 'chief_of_staff', 'TEST: retire qa hire', '[]', now(), 'approved', 'founder', now()) returning id`
    hireDecisions.push(d.id)
    await sql`select markos_hire_seat(${d.id}::uuid, now())`
    forgetSeatStates()
    await expect(withItem({ taskId: null, seat: 'security', runId: '00000000-0000-0000-0000-000000000000' }, () => refuseIfSeatOff('platform'))).resolves.toBeUndefined()
    // And `qa`, which no seat runs as any more, is refused too.
    expect(isSeatOff(await refuseIfSeatOff('qa').then(() => null, e => e))).toBe(true)
  })
  it('a failing live page is filed by the Checker for Engineering, and the screen calls it a live page check', async () => {
    const { data, error } = await db().from('products').insert({ name: `${NAME} down`, url: `https://${DOWN}/`, night_enabled: false }).select('id').single()
    if (error) throw error
    const down = data.id as string
    const since = new Date(Date.now() - 1000).toISOString()
    try {
      await runChecks(down)
      const { data: notes } = await db().from('run_events').select('seat, data').eq('kind', 'note').gte('at', since)
      const mine = (notes ?? []).filter(n => (n.data as { about?: string; text?: string }).about === 'issue' && String((n.data as { text?: string }).text).includes(DOWN))
      expect(mine.map(n => [n.seat, (n.data as { seats?: string[] }).seats])).toEqual([['gate', ['cto']]])
      expect(issueFrom('monitor')).toBe('live page check')
      expect(issueFrom('qa')).toBe('live page check')
      expect(issueFrom('cx')).toBe('Customers')
    } finally {
      await db().from('qa_checks').delete().eq('product_id', down)
      await db().from('issues').delete().eq('product_id', down)
      await db().from('products').delete().eq('id', down)
    }
  })
})
