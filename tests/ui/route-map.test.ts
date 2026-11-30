// Slice 2's route map: every old page lands on a working screen in one hop, and the
// redirects only ever run after the local guard (proxy.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { proxy } from '@/proxy'
import { inboxItems } from '@/lib/engine/execs/inbox'
import { NONCE_COOKIE, NONCE_HEADER } from '@/lib/utils/local-guard'
import { hrefFor, redirectFor, ROUTES, VIEWS } from '@/lib/ui/route-map'
import { pageFileFor } from './pages'

// The 31 pages MarkOS had before Slice 2 (app/page.tsx and app/(dashboard), plus onboarding).
const OLD_PAGES = [
  '/', '/brief', '/dashboard', '/inbox', '/approvals', '/review',
  '/research', '/strategy', '/content', '/creative', '/search', '/distribution', '/pr', '/ads',
  '/investor', '/pipeline', '/customers', '/quality', '/agents', '/agent/:seat', '/team',
  '/goals', '/portfolio', '/products', '/products/new', '/products/:id/edit',
  '/room', '/meetings', '/meetings/:id', '/settings', '/onboarding',
]

const sample = (p: string) => p.replace(':seat', 'cmo').replace(':id', '00000000-0000-0000-0000-000000000000')

describe('the route map', () => {
  it('classifies all 31 old pages exactly once', () => {
    expect(OLD_PAGES).toHaveLength(31)
    expect(ROUTES.map(r => r.path).sort()).toEqual([...OLD_PAGES].sort())
    for (const r of ROUTES) expect(['redirect', 'moved', 'kept'], r.path).toContain(r.kind)
  })

  it('sends every redirect to a real page, and no target is itself redirected', () => {
    for (const r of ROUTES.filter(x => x.kind === 'redirect')) {
      const target = sample(r.to!)
      expect(pageFileFor(target), `${r.path} -> ${target}`).not.toBeNull()
      expect(redirectFor(target), `${target} chains`).toBeNull()
      expect(redirectFor(sample(r.path)), r.path).toBe(target)
    }
  })

  it('keeps kept pages, and gives moved pages a new home', () => {
    for (const r of ROUTES.filter(x => x.kind === 'kept')) {
      expect(pageFileFor(sample(r.path)), r.path).not.toBeNull()
      expect(redirectFor(sample(r.path)), r.path).toBeNull()
    }
    for (const r of ROUTES.filter(x => x.kind === 'moved')) {
      expect(pageFileFor(r.now!), `${r.path} now at ${r.now}`).not.toBeNull()
      expect(pageFileFor(r.path), `${r.path} still answers`).not.toBeNull()
    }
  })

  it('keeps the query, maps the seat, and matches exact paths only', () => {
    expect(redirectFor('/approvals', '?tab=outreach')).toBe('/review?tab=outreach')
    expect(redirectFor('/agent/cmo')).toBe('/team/cmo')
    expect(redirectFor('/agent/sales', '?x=1')).toBe('/team/sales?x=1')
    expect(redirectFor('/brief/')).toBe('/')
    expect(redirectFor('/investor')).toBe('/team/cfo/fundraising')
    expect(redirectFor('/products/new')).toBeNull()
    expect(redirectFor('/api/pipeline')).toBeNull()
    expect(redirectFor('/pipeline/extra')).toBeNull()
    expect(redirectFor('/agent/cmo/more')).toBeNull()
    expect(redirectFor('/team/cmo/content')).toBeNull()
    expect(redirectFor('/review')).toBeNull()
  })

  it('names every view at a path that answers and is never redirected', () => {
    for (const [k, path] of Object.entries(VIEWS)) {
      expect(pageFileFor(path), k).not.toBeNull()
      expect(redirectFor(path), k).toBeNull()
    }
    expect(hrefFor('drafts', { tab: 'outreach', product: undefined })).toBe('/review?tab=outreach')
  })
})

describe('the redirects run after the local guard', () => {
  const req = (path: string, init: { method?: string; host?: string; headers?: Record<string, string> } = {}) => {
    const host = init.host ?? 'localhost:3001'
    return new NextRequest(`http://${host}${path}`, { method: init.method ?? 'GET', headers: { host, ...init.headers } })
  }

  it('answers a foreign Host on an old page with 403, not a redirect', async () => {
    const res = proxy(req('/brief', { host: 'evil.example' }))
    expect(res.status).toBe(403)
    expect(res.headers.get('location')).toBeNull()
  })

  it('redirects an old page with 307, keeps the query and sets the nonce', async () => {
    const res = proxy(req('/approvals?tab=outreach'))
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('http://localhost:3001/review?tab=outreach')
    expect(res.cookies.get(NONCE_COOKIE)?.value).toMatch(/^[0-9a-f]{64}$/)
    // The target is always on this same address, whatever the old path held.
    for (const odd of ['/agent/%5Cevil.example', '/agent/%2F%2Fevil.example', '/agent/..']) {
      const loc = proxy(req(odd)).headers.get('location')
      if (loc) expect(loc.startsWith('http://localhost:3001/team/') || loc === 'http://localhost:3001/team', odd).toBe(true)
    }
    const head = proxy(req('/agent/cmo', { method: 'HEAD' }))
    expect(head.status).toBe(307)
    expect(head.headers.get('location')).toBe('http://localhost:3001/team/cmo')
  })

  it('never redirects a POST, even one the guard lets through', async () => {
    const nonce = proxy(req('/')).cookies.get(NONCE_COOKIE)?.value
    expect(nonce).toBeTruthy()
    const res = proxy(req('/brief', { method: 'POST', headers: { origin: 'http://localhost:3001', [NONCE_HEADER]: nonce! } }))
    expect(res.status).not.toBe(307)
    expect(res.status).not.toBe(403)
    expect(res.headers.get('location')).toBeNull()
  })

  it('lets current pages through untouched', async () => {
    for (const p of ['/', '/review', '/asks', '/team/cmo/content', '/products/new']) {
      const res = proxy(req(p))
      expect(res.headers.get('location'), p).toBeNull()
      expect(res.status, p).toBe(200)
    }
  })
})

describe('the links Needs you writes', () => {
  let productId = ''
  beforeAll(async () => {
    const { data, error } = await db().from('products')
      .insert({ name: 'TEST: route map', url: 'https://route-map.example.test', night_enabled: false, intake_status: 'draft' }).select('id').single()
    if (error) throw error
    productId = data.id
    const { error: e1 } = await db().from('content_items').insert({ product_id: productId, platform: 'twitter', title: 't', body: 'b', status: 'draft' })
    if (e1) throw e1
    const { error: e2 } = await db().from('pipeline').insert({ product_id: productId, kind: 'partner', name: 'Route map partner', pitch_subject: 's', pitch_body: 'b' })
    if (e2) throw e2
  })
  afterAll(async () => {
    await db().from('products').delete().eq('id', productId)
  })

  it('every href is a current page, never an old one', async () => {
    const items = await inboxItems()
    const mine = items.filter(i => i.product?.id === productId).map(i => i.kind)
    expect(mine).toEqual(expect.arrayContaining(['posts', 'pitches', 'profile']))
    for (const i of items) {
      const path = i.href.split(/[?#]/)[0]
      expect(redirectFor(path), `${i.kind}: ${i.href}`).toBeNull()
      expect(pageFileFor(path), `${i.kind}: ${i.href}`).not.toBeNull()
    }
  })
})
