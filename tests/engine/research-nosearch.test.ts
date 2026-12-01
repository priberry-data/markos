import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { startLaunch } from '@/lib/engine/orchestrator'
import { NOT_CONFIRMED, NO_SEARCH_DETAIL, runResearchNoSearch } from '@/lib/engine/agents/research'
import { loadBrain, webSafeResearch } from '@/lib/engine/brain'
import { Cite } from '@/components/engine/ui'
import { aiPolicyFile } from '@/lib/company/privacy'
import { RESEARCH, SOURCES, STRATEGY } from '../fixtures'
import { readSource } from '../source'

// The marketing plan without web search (FINAL A7, Slice 4a-6): with Keep everything on this
// computer on, or no AI that can search, REX works from your site (fetched by this computer), your
// answers and your code, in one call with no tools, and every claim is "not confirmed from a source".
const HOST = 'nosearch.example.test'
const realFetch = globalThis.fetch
const saved = { force: process.env.MARKOS_FORCE_MODEL, local: process.env.MARKOS_KEEP_LOCAL }
const seen: ProviderRequest[] = []
let productId = ''
let repo = ''

async function waitForRun(runId: string, statuses: string[], timeoutMs = 45_000) {
  const until = Date.now() + timeoutMs
  for (;;) {
    const { data } = await db().from('agent_runs').select('*').eq('id', runId).single()
    if (data && statuses.includes(data.status)) return data
    if (Date.now() > until) throw new Error(`run stayed ${data?.status}`)
    await new Promise(r => setTimeout(r, 100))
  }
}

function fakeAgents(req: ProviderRequest) {
  seen.push(req)
  if (req.grounded) return { text: 'Rival charges ₹999/mo [1].', sources: SOURCES }
  if (req.system.includes('REX')) return { text: JSON.stringify(RESEARCH) }
  if (req.system.includes('SAGE')) return { text: JSON.stringify(STRATEGY) }
  return { text: '{}' }
}

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (u.host === HOST) return new Response(`<html><title>Proofly</title><body>${'Proofly turns real work into verified proof of skill for job seekers. '.repeat(8)}</body></html>`, { status: 200, headers: { 'content-type': 'text/html' } })
    return realFetch(input, init)
  })
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'markos-nosearch-'))
  fs.writeFileSync(path.join(repo, 'README.md'), '# Proofly\nVerified proof of skill.\n')
  fs.writeFileSync(path.join(repo, '.env'), 'STRIPE_SECRET=sk_live_do_not_send\n')
  fs.writeFileSync(path.join(repo, 'secret.pem'), '-----BEGIN PRIVATE KEY-----\nnope\n')
  const { data, error } = await db().from('products').insert({ name: 'TEST: no search', url: `https://${HOST}/`, repo_paths: [repo] }).select('id').single()
  if (error) throw error
  productId = data.id
})

beforeEach(() => {
  seen.length = 0
  setFakeHandler(fakeAgents)
})

afterEach(() => {
  // A night on fake:local saves the switch as on (review 4a, S1): each test starts without it.
  fs.rmSync(aiPolicyFile(), { force: true })
  for (const [k, v] of [['MARKOS_FORCE_MODEL', saved.force], ['MARKOS_KEEP_LOCAL', saved.local]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

afterAll(async () => {
  vi.unstubAllGlobals()
  await db().from('products').delete().eq('id', productId)
  fs.rmSync(repo, { recursive: true, force: true })
})

describe('the marketing plan without web search', () => {
  it('with Keep everything on this computer on: the plan waits for your approval, no search ran, no sources, every claim unconfirmed', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    process.env.MARKOS_KEEP_LOCAL = '1'
    const runId = await startLaunch(productId)
    const run = await waitForRun(runId, ['awaiting_approval', 'failed'])
    expect(run.error_message).toBeNull()
    expect(run.status).toBe('awaiting_approval')
    expect(seen.some(r => r.grounded || r.readPaths?.length)).toBe(false)
    const { data: brain } = await db().from('product_brains').select('research, strategy_status').eq('product_id', productId).single()
    expect(brain!.research.unconfirmed).toBe(true)
    expect(brain!.strategy_status).toBe('draft')
    // Every citation is gone: there was nothing to cite.
    expect(brain!.research.audience.pain_points.every((p: { source: string | null }) => p.source === null)).toBe(true)
    const { data: out } = await db().from('agent_outputs').select('sources').eq('run_id', runId).eq('agent_name', 'research').single()
    expect(out!.sources).toEqual([])
    const { data: step } = await db().from('run_steps').select('detail').eq('run_id', runId).eq('agent', 'research').single()
    expect(step!.detail).toContain(NO_SEARCH_DETAIL)
    // The Today card for the strategy says so too.
    const { needsYou } = await import('@/lib/ui/needs-you')
    const items = await needsYou()
    const card = items.find(i => i.key === `strategy-${productId}`)
    expect(card?.detail).toContain(NO_SEARCH_DETAIL)
  })

  it('Cite shows "not confirmed from a source" on an unconfirmed dossier', () => {
    expect(renderToStaticMarkup(createElement(Cite, { url: null, unconfirmed: true }))).toContain(NOT_CONFIRMED)
    expect(renderToStaticMarkup(createElement(Cite, { url: null }))).toContain('unverified')
  })

  it('reads the site and the repo by code, never a .env or a key file', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    const r = await runResearchNoSearch({ agent: 'research' }, await loadBrain(productId))
    expect(r.sources).toEqual([])
    expect(r.siteRead).toBe(true)
    const prompt = seen.map(x => x.prompt).join('\n')
    expect(prompt).toContain('Proofly turns real work')
    expect(prompt).toContain('README.md')
    expect(prompt).not.toContain('sk_live_do_not_send')
    expect(prompt).not.toContain('secret.pem')
    expect(prompt).not.toContain('BEGIN PRIVATE KEY')
    expect(seen.every(x => !x.grounded && !x.readPaths?.length)).toBe(true)
  })

  it('with the switch off and an AI that can search, REX searches as before', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:fake'
    delete process.env.MARKOS_KEEP_LOCAL
    const runId = await startLaunch(productId)
    const run = await waitForRun(runId, ['awaiting_approval', 'failed'])
    expect(run.status).toBe('awaiting_approval')
    expect(seen.some(r => r.grounded)).toBe(true)
    const { data: brain } = await db().from('product_brains').select('research').eq('product_id', productId).single()
    expect(brain!.research.unconfirmed).toBeUndefined()
  })

  it('a dossier made from your files never feeds a later web search (review 4a, S4)', () => {
    const research = { ...RESEARCH, unconfirmed: true } as never
    expect(webSafeResearch({ research })).toBeNull()
    expect(webSafeResearch({ research: RESEARCH as never })).toEqual(RESEARCH)
    // The two agents that put dossier fields into a search prompt read them only through it.
    for (const f of ['lib/engine/agents/distribution.ts', 'lib/engine/agents/investor.ts']) {
      const src = readSource(path.join(process.cwd(), f))
      expect(src, f).not.toMatch(/brain\.research\b/)
      expect(src, f).toContain('webSafeResearch(brain)')
    }
  })
})
