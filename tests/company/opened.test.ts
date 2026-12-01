import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { allowWakes, noteSkippedNights, resetBootForTests, wakeAtBoot, wakeQueuedDaytime } from '@/lib/company/leases'
import { isWaking } from '@/lib/company/wakes'
import { GET as health } from '@/app/api/health/route'
import { POST as opened } from '@/app/api/opened/route'
import { resetControls } from './controls-helpers'
import { TASK, newDirective, newProduct, status, taskIn } from './work-helpers'

// Review 4b round 2: work requeued under MARKOS_NO_WAKE (the hourly post check's server) is never
// stranded. A normal server wakes queued daytime work at boot (must-fix 2a); opening MarkOS on the
// post check's server makes it a normal one (2b); the wake is filtered as the night's queue is (4).

let productId = ''
const asks: string[] = []
const until = async (fn: () => Promise<boolean>, ms = 30_000) => {
  const end = Date.now() + ms
  while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 100)) }
}

/** Yours to run (from your ask), a repeat's with no active repeat behind it, and one that is yours to do. */
async function threeQueued(tag: string) {
  const ask = await newDirective(`TEST: opened ${tag}`)
  asks.push(ask)
  const mine = await taskIn('queued', { exec: 'cmo', product_id: productId, origin: 'founder', directive_id: ask, task: `TEST: opened ${tag} mine` })
  const repeat = await taskIn('queued', { exec: 'cmo', product_id: productId, origin: 'routine', directive_id: ask, task: `TEST: opened ${tag} repeat` })
  const yours = await taskIn('queued', { exec: 'founder', product_id: productId, origin: 'founder', directive_id: ask, task: `TEST: opened ${tag} yours` })
  return { mine, repeat, yours }
}

beforeAll(async () => {
  await resetControls()
  productId = await newProduct('TEST opened')
  setFakeHandler(req => ({ text: req.jsonSchema ? JSON.stringify(TASK) : 'notes' }))
})

afterEach(() => {
  resetBootForTests()
  delete process.env.MARKOS_NO_WAKE
  delete process.env.MARKOS_NIGHT_BOOT
})

afterAll(async () => {
  await db().from('agent_runs').delete().eq('product_id', productId)
  await db().from('team_messages').delete().eq('product_id', productId)
  await db().from('content_items').delete().eq('product_id', productId)
  await db().from('pipeline').delete().eq('product_id', productId)
  await db().from('tasks').delete().eq('product_id', productId)
  if (asks.length) await db().from('directives').delete().in('id', asks)
  await db().from('products').delete().eq('id', productId)
})

describe('opening MarkOS on the post check\'s server', () => {
  it('the post check\'s server wakes nothing; opening MarkOS on it wakes the daytime work (filtered) and the night it left alone', async () => {
    process.env.MARKOS_NO_WAKE = '1'
    const t = await threeQueued('adopt')
    await wakeAtBoot(false)
    expect(await wakeQueuedDaytime()).toBe(0)
    expect(isWaking(`task:${t.mine}`)).toBe(false)
    noteSkippedNights([{ id: 'night-a', trigger: 'schedule', started_at: new Date().toISOString() }])
    noteSkippedNights([{ id: 'night-a', trigger: 'schedule', started_at: new Date().toISOString() }])
    expect((await (await health()).json()).noWake).toBe(true)

    const picked: string[][] = []
    const r = await allowWakes(async n => { picked.push(n.map(x => x.id)) })
    expect(r).toEqual({ adopted: true, woke: 1, nights: 1 })
    expect(process.env.MARKOS_NO_WAKE).toBeUndefined()
    expect(picked).toEqual([['night-a']])
    expect((await (await health()).json()).noWake).toBe(false)
    // Only your ask's task runs: never one that is yours to do, nor a repeat's without an active repeat.
    expect(isWaking(`task:${t.repeat}`)).toBe(false)
    expect(isWaking(`task:${t.yours}`)).toBe(false)
    await until(async () => (await status(t.mine)) === 'done')
    expect(await status(t.repeat)).toBe('queued')
    expect(await status(t.yours)).toBe('queued')
    // A normal server: nothing more to do.
    expect(await allowWakes()).toEqual({ adopted: false, woke: 0, nights: 0 })
    await db().from('tasks').delete().in('id', [t.repeat, t.yours])
  })

  it('POST /api/opened does it, and only the local token opens it from a script', async () => {
    const call = (body?: unknown) => opened(new Request('http://localhost/api/opened', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }))
    process.env.MARKOS_NO_WAKE = '1'
    expect(await (await call()).json()).toMatchObject({ adopted: true })
    expect(process.env.MARKOS_NO_WAKE).toBeUndefined()
    const { TOKEN_PATHS } = await import('@/lib/utils/local-guard')
    expect(TOKEN_PATHS).toEqual(['/api/night', '/api/opened'])
  })

  it('a normal server wakes the daytime work at boot, filtered; not after a restore, and not in the post check\'s server', async () => {
    const t = await threeQueued('boot')
    expect(await wakeAtBoot(true)).toBe(0)
    expect(isWaking(`task:${t.mine}`)).toBe(false)
    // Opening the post check's server after a restore doesn't start the restored queue either.
    process.env.MARKOS_NO_WAKE = '1'
    expect(await allowWakes()).toMatchObject({ adopted: true, woke: 0 })
    resetBootForTests()
    process.env.MARKOS_NO_WAKE = '1'
    expect(await wakeAtBoot(false)).toBe(0)
    delete process.env.MARKOS_NO_WAKE
    expect(await wakeAtBoot(false)).toBe(1)
    await until(async () => (await status(t.mine)) === 'done')
    expect(await status(t.repeat)).toBe('queued')
    expect(await status(t.yours)).toBe('queued')
    await db().from('tasks').delete().in('id', [t.repeat, t.yours])
  })

  it('a server the night shift started wakes nothing at boot: tonight\'s plan takes the queue', async () => {
    const t = await threeQueued('night boot')
    process.env.MARKOS_NIGHT_BOOT = '1'
    expect(await wakeAtBoot(false)).toBe(0)
    await new Promise(r => setTimeout(r, 200))
    expect(isWaking(`task:${t.mine}`)).toBe(false)
    expect(await status(t.mine)).toBe('queued')
    // markos.mjs night and night-shift.sh both start the server with it.
    const mjs = readFileSync('scripts/markos.mjs', 'utf8')
    const night = mjs.slice(mjs.indexOf('async function night()'))
    expect(night.indexOf("process.env.MARKOS_NIGHT_BOOT = '1'")).toBeGreaterThan(-1)
    expect(night.indexOf("process.env.MARKOS_NIGHT_BOOT = '1'")).toBeLessThan(night.indexOf('await start()'))
    expect(night).toMatch(/await adopt\(\{ night: true \}\)/)
    const sh = readFileSync('scripts/night-shift.sh', 'utf8')
    expect(sh.indexOf('export MARKOS_NIGHT_BOOT=1')).toBeGreaterThan(-1)
    expect(sh.indexOf('export MARKOS_NIGHT_BOOT=1')).toBeLessThan(sh.indexOf('\nensure_server'))
    await db().from('tasks').delete().in('id', [t.mine, t.repeat, t.yours])
  })

  it('the night shift attaching to the post check\'s server clears the flag but wakes nothing and picks up nothing', async () => {
    const t = await threeQueued('night adopt')
    process.env.MARKOS_NO_WAKE = '1'
    noteSkippedNights([{ id: 'night-c', trigger: 'schedule', started_at: new Date().toISOString() }])
    const picked: string[] = []
    const res = await opened(new Request('http://localhost/api/opened', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ night: true }) }))
    expect(await res.json()).toEqual({ adopted: true, woke: 0, nights: 0 })
    expect(process.env.MARKOS_NO_WAKE).toBeUndefined()
    expect(await allowWakes(async n => { picked.push(...n.map(x => x.id)) })).toEqual({ adopted: false, woke: 0, nights: 0 })
    expect(picked).toEqual([])
    expect(isWaking(`task:${t.mine}`)).toBe(false)
    expect(await status(t.mine)).toBe('queued')
    await db().from('tasks').delete().in('id', [t.mine, t.repeat, t.yours])
  })

  it('a normal server keeps no skipped nights: it picks them up itself', () => {
    noteSkippedNights([{ id: 'night-b', trigger: 'schedule', started_at: null }])
    expect((globalThis as { __markosSkippedNights?: unknown[] }).__markosSkippedNights).toBeUndefined()
  })

  it('boot reads the restore marker before the publisher removes it, then wakes the queue (a source check)', () => {
    const src = readFileSync('instrumentation.ts', 'utf8')
    const marker = src.indexOf('const restored = existsSync(restoredMarkerPath())')
    expect(marker).toBeGreaterThan(-1)
    expect(marker).toBeLessThan(src.indexOf('await recoverInterruptedWork()'))
    expect(src.indexOf('await wakeAtBoot(restored)')).toBeLessThan(src.indexOf('await startPublisher()'))
    expect(src).toMatch(/noteSkippedNights\(r\.interrupted\)/)
    const wq = readFileSync('lib/company/leases.ts', 'utf8')
    const body = wq.slice(wq.indexOf('export async function wakeQueuedDaytime('), wq.indexOf('\n}\n', wq.indexOf('export async function wakeQueuedDaytime(')))
    expect(body).toMatch(/\.neq\('exec', 'founder'\)/)
    expect(body).toMatch(/await runnableQueued\(/)
  })
})
