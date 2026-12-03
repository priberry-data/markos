// Slice 5b-3 (D50): first output before any night. After Work while I sleep, Today's Overnight
// region has the page-check line, with no llm_calls row. A product left after screen 2 (nights
// off) gets no work from a scheduled night.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { firstResults, workWhileISleep } from '@/lib/company/onboarding'
import { runChecks } from '@/lib/engine/execs/qa'
import { Overnight } from '@/components/today/overnight'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { startNight } from '@/lib/engine/execs/night'
import { resetControls } from './controls-helpers'

const HOST = 'first-output.test'
const made: string[] = []
const nights: string[] = []

afterEach(() => { vi.unstubAllGlobals() })
afterAll(async () => {
  if (nights.length) await db().from('nights').delete().in('id', nights)
  if (made.length) {
    await db().from('tasks').delete().in('product_id', made)
    await db().from('agent_runs').delete().in('product_id', made)
    await db().from('goals').delete().in('product_id', made)
    await db().from('qa_checks').delete().in('product_id', made)
    await db().from('issues').delete().in('product_id', made)
    await db().from('products').delete().in('id', made)
  }
  await resetControls()
})

function stubSite() {
  const real = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.host !== HOST) return real(input, init)
    if (url.pathname === '/') return new Response('<html><body><a href="/pricing">Pricing</a></body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
    if (url.pathname === '/pricing') return new Response('<html><body>Plans</body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
    return new Response('not found', { status: 404 })
  })
}

async function quietProduct(name: string, url = `https://${HOST}/`) {
  const { data, error } = await db().from('products').insert({ name, url, night_enabled: false, status: 'active', intake_status: 'confirmed' }).select('id').single()
  if (error) throw error
  made.push(data.id as string)
  return data.id as string
}

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('first output (test database)', () => {
  it('after Work while I sleep, Overnight shows the page-check line, and no AI call was made', async () => {
    stubSite()
    const since = new Date(Date.now() - 1000).toISOString()
    const name = `TEST first output ${Date.now().toString(36)}`
    const id = await quietProduct(name)
    const r = await workWhileISleep(id, 'Get the first 100 users', { where: 'local', runChecks, startLaunch: async () => { throw new Error('not in this test') } })
    expect(r.checks).toMatch(/pages? checked, all up/)
    const mine = (await firstResults()).find(f => f.text.includes(name))!
    expect(mine.text).toMatch(/^The Checker looked at \d+ live pages? of .*: all up\. No AI was used\.$/)
    const html = renderToStaticMarkup(createElement(Overnight, { view: null, tz: 'UTC', first: [mine] }))
    expect(html).toContain('data-surface="overnight"')
    expect(html).toContain(mine.text)
    const { count } = await db().from('llm_calls').select('id', { count: 'exact', head: true }).gte('created_at', since)
    expect(count).toBe(0)
  })

  it('a product left after screen 2 gets no work from a scheduled night', async () => {
    await resetControls()
    await db().from('founder_events').insert({ kind: 'visit', at: new Date(Date.now() - 60_000).toISOString() })
    const name = `TEST left after two ${Date.now().toString(36)}`
    const id = await quietProduct(name, '')
    setFakeHandler(req => ({ text: req.jsonSchema ? '{}' : 'ok' }))
    const nightId = await startNight('manual', { breaker: false, countdowns: false })
    nights.push(nightId)
    type Night = { status: string; log: Array<{ step: string }> }
    let night: Night | null = null
    for (let i = 0; i < 400; i++) {
      const { data } = await db().from('nights').select('status, log').eq('id', nightId).single()
      if (data && data.status !== 'running') { night = data as unknown as Night; break }
      await new Promise(res => setTimeout(res, 250))
    }
    expect(night).not.toBeNull()
    expect(night!.log.some(l => l.step.includes(name))).toBe(false)
    expect((await db().from('tasks').select('id').eq('product_id', id)).data).toEqual([])
    expect((await db().from('qa_checks').select('id').eq('product_id', id)).data).toEqual([])
    setFakeHandler(() => ({ text: '{}' }))
  }, 120_000)
})
