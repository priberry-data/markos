// Slice 5b-3 (D50): three-screen onboarding. Each screen renders; screen 2 saves with nights off
// and no launch; a product left after screen 2 gets the setup card and does nothing; screen 3
// stays open until done; Work while I sleep sets the goal and nights, starts one launch on a plan,
// and on a model here starts nothing until Run now; the server never schedules.
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { NIGHT_COMMAND, SETUP_CARD, defaultGoal, onboardingStep, setupHref } from '@/lib/company/onboarding-text'
import { launchMinutes, runLaunchNow, setupRows, workWhileISleep } from '@/lib/company/onboarding'
import { FirstGoal, outcomeLine } from '@/components/onboarding/first-goal'
import { WhatBuilding } from '@/components/onboarding/what-building'
import { POST as createProduct } from '@/app/api/products/route'
import { readSource } from '../source'
import { repo } from './pages'
import { sourceFiles, rel } from './source'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/onboarding',
  redirect: () => { throw new Error('redirect') },
}))

describe('onboarding, pure', () => {
  const p = (id: string, done: boolean) => ({ id, name: id.toUpperCase(), done })

  it('a fresh install opens screen 1; each screen can be asked for; done goes to Today', () => {
    expect(onboardingStep([])).toEqual({ redirect: false, n: 1, target: null })
    expect(onboardingStep([], '2')).toMatchObject({ n: 2 })
    // Screen 3 with nothing to finish falls back to screen 2.
    expect(onboardingStep([], '3')).toMatchObject({ n: 2, target: null })
    expect(onboardingStep([p('a', true)])).toEqual({ redirect: true })
    expect(onboardingStep([p('a', true)], '3', 'a')).toEqual({ redirect: true })
  })

  it('screen 3 stays open for a product that isn’t done, until it is', () => {
    expect(onboardingStep([p('a', true), p('b', false)])).toMatchObject({ redirect: false, n: 3, target: { id: 'b' } })
    expect(onboardingStep([p('a', false), p('b', false)], '3', 'b')).toMatchObject({ n: 3, target: { id: 'b' } })
    expect(onboardingStep([p('a', false)], '1')).toMatchObject({ n: 1 })
  })

  it('each screen renders; the goal is pre-filled; the command shows only when the night isn’t scheduled', () => {
    const two = renderToStaticMarkup(createElement(WhatBuilding))
    for (const w of ['Its name', 'Its site', 'What it does, in one line', 'More details', 'Saving starts nothing']) expect(two).toContain(w)
    const three = renderToStaticMarkup(createElement(FirstGoal, { productId: 'x', goal: defaultGoal('Tare'), tonight: 'Tonight: ≈ 12 AI calls · stops by 07:00 · uses your Claude plan', scheduled: false }))
    expect(three).toContain('Get the first 100 users for Tare')
    expect(three).toContain('>Change<')
    expect(three).toContain('Work while I sleep')
    expect(three).toContain('Tonight: ≈ 12 AI calls')
    expect(three).toContain(NIGHT_COMMAND)
    expect(renderToStaticMarkup(createElement(FirstGoal, { productId: 'x', goal: 'g', tonight: null, scheduled: true }))).not.toContain(NIGHT_COMMAND)
    expect(outcomeLine({ launch: 'local', minutes: 45 })).toContain('about 45 minutes')
    expect(launchMinutes(null)).toBe(45)
    expect(launchMinutes(120)).toBe(18)
  })

  it('the page has the three screens and the Test with its warning', () => {
    const src = readSource(join(repo, 'app/onboarding/page.tsx'))
    expect(src).toContain('<FullTest models={modelTests()} />')
    expect(src).toContain('<YourAi status={aiStatus()} />')
    expect(src).toContain('<WhatBuilding />')
    expect(src).toContain('<FirstGoal ')
    expect(readSource(join(repo, 'components/settings/full-test.tsx'))).toContain('{FULL_TEST_WARNING}')
  })

  it('the command is the CLI’s own', () => {
    const cli = readSource(join(repo, 'scripts/markos.mjs'))
    expect(cli).toContain(`Run: ${NIGHT_COMMAND}`)
    expect(cli).toContain("'night-shift': () => nightShift(arg)")
  })

  it('no onboarding or API file imports the scheduler or starts a process (source check)', () => {
    const files = [...sourceFiles('app/onboarding', 'app/api', 'components/onboarding'), join(repo, 'lib/company/onboarding.ts'), join(repo, 'lib/company/onboarding-text.ts')]
    expect(files.length).toBeGreaterThan(20)
    for (const f of files) {
      const src = readSource(f)
      expect(src, rel(f)).not.toMatch(/night-schedule|install-night-shift|child_process|spawn\(|execFile|launchctl|schtasks|crontab/)
    }
  })
})

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('onboarding (test database)', () => {
  const made: string[] = []
  const launches: string[] = []
  const tag = `TEST onboarding ${Date.now().toString(36)}`

  beforeAll(async () => {
    await db().from('seats').update({ status: 'active', tripped_at: null }).eq('key', 'cmo')
  })
  afterAll(async () => {
    if (made.length) {
      await db().from('agent_runs').delete().in('product_id', made)
      await db().from('goals').delete().in('product_id', made)
      await db().from('qa_checks').delete().in('product_id', made)
      await db().from('products').delete().in('id', made)
    }
  })

  async function screenTwo(name: string): Promise<string> {
    const res = await createProduct(new Request('http://127.0.0.1/api/products', { method: 'POST', body: JSON.stringify({ name, url: 'https://onboarding.test', description: 'one line', launch: false }) }))
    expect(res.status).toBe(201)
    const { product } = await res.json() as { product: { id: string } }
    made.push(product.id)
    return product.id
  }
  const fakeLaunch = async (productId: string) => {
    const { data, error } = await db().from('agent_runs').insert({ product_id: productId, run_type: 'launch', status: 'running' }).select('id').single()
    if (error) throw error
    launches.push(data.id as string)
    return data.id as string
  }

  it('screen 2 saves with nights off and no launch: no agent_runs row starts', async () => {
    const id = await screenTwo(`${tag} quiet`)
    const { data } = await db().from('products').select('night_enabled, status').eq('id', id).single()
    expect(data).toEqual({ night_enabled: false, status: 'active' })
    const { count } = await db().from('agent_runs').select('id', { count: 'exact', head: true }).eq('product_id', id)
    expect(count).toBe(0)
    // Only the boolean false is quiet: the Products page's create is unchanged (it starts a launch).
    expect(readSource(join(repo, 'app/api/products/route.ts'))).toContain('const quiet = body.launch === false')
  })

  it('leaving after screen 2 shows the setup card, and screen 3 stays reachable', async () => {
    const id = await screenTwo(`${tag} left`)
    const row = (await setupRows()).find(r => r.id === id)!
    expect(row.done).toBe(false)
    const { inboxItems } = await import('@/lib/engine/execs/inbox')
    const items = await inboxItems()
    const card = items.find(i => i.key === `setup-goal:${id}`)!
    expect(card.title).toBe(SETUP_CARD)
    expect(card.href).toBe(setupHref(id))
    expect(onboardingStep(await setupRows(), undefined, id)).toMatchObject({ redirect: false, n: 3 })
  })

  it('Work while I sleep activates the goal and turns nights on; on a plan it starts one launch, once', async () => {
    const id = await screenTwo(`${tag} plan`)
    let started = 0
    const deps = { where: 'plan' as const, runChecks: async () => [{ ok: true }, { ok: false }], startLaunch: async (p: string) => { started++; await new Promise(r => setTimeout(r, 50)); return fakeLaunch(p) } }
    const [a, b] = await Promise.allSettled([workWhileISleep(id, defaultGoal('Plan'), deps), workWhileISleep(id, defaultGoal('Plan'), deps)])
    const ok = [a, b].filter(r => r.status === 'fulfilled').map(r => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof workWhileISleep>>>).value)
    expect(ok.length).toBe(1)
    expect(ok[0].outcome).toEqual({ launch: 'started' })
    expect(ok[0].checks).toBe('2 pages checked, 1 failing')
    // Again later: no second launch.
    expect((await workWhileISleep(id, 'another', deps)).outcome).toEqual({ launch: 'already' })
    expect(started).toBe(1)
    const { data: goals } = await db().from('goals').select('title, status').eq('product_id', id)
    expect(goals).toEqual([{ title: 'Get the first 100 users for Plan', status: 'active' }])
    expect((await db().from('products').select('night_enabled').eq('id', id).single()).data!.night_enabled).toBe(true)
    // Done: screen 3 is no longer offered for it, and the card is gone.
    expect((await setupRows()).find(r => r.id === id)!.done).toBe(true)
  })

  it('on a model on this computer it shows minutes and starts nothing until Run now', async () => {
    const id = await screenTwo(`${tag} local`)
    let started = 0
    const start = async (p: string) => { started++; return fakeLaunch(p) }
    const r = await workWhileISleep(id, defaultGoal('Local'), { where: 'local', testSecondsPerCall: 60, runChecks: async () => [], startLaunch: start })
    expect(r.outcome).toEqual({ launch: 'local', minutes: 9 })
    expect(started).toBe(0)
    expect(await runLaunchNow(id, start)).toEqual({ launch: 'started' })
    expect(await runLaunchNow(id, start)).toEqual({ launch: 'already' })
    expect(started).toBe(1)
  })

  it('a refused launch (Paused, Marketing off) says why; the goal and nights stay set', async () => {
    const id = await screenTwo(`${tag} refused`)
    const r = await workWhileISleep(id, 'A goal', { where: 'billed', runChecks: async () => [], startLaunch: async () => { throw new Error('MarkOS is paused.') } })
    expect(r.outcome).toEqual({ launch: 'refused', why: 'MarkOS is paused.' })
    expect((await db().from('products').select('night_enabled').eq('id', id).single()).data!.night_enabled).toBe(true)
  })

  it('the route uses the real launch and page checks, and never a scheduler', () => {
    const src = readSource(join(repo, 'app/api/onboarding/route.ts'))
    expect(src).toContain("import('@/lib/engine/orchestrator')")
    expect(src).toContain("import('@/lib/engine/execs/qa')")
    expect(src).toMatch(/runChecks, startLaunch/)
  })
})
