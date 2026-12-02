// Slice 5b-1 (D48): search for the palette. % and _ match themselves; a marked ask shows what its
// card shows; at most 20 results; a read only, with no AI call.
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { MAX_RESULTS, PER_KIND, cleanQuery, likePattern, matches, pickResults, searchAll, type SearchResult } from '@/lib/company/search'
import { GET } from '@/app/api/search/route'
import { readSource } from '../source'
import { newDirective, newProduct } from './work-helpers'

const repo = join(__dirname, '..', '..')

describe('search, pure', () => {
  it('escapes %, _ and \\, and reads * as one character only', () => {
    expect(likePattern('50%')).toBe('%50\\%%')
    expect(likePattern('a_b')).toBe('%a\\_b%')
    expect(likePattern('c:\\x')).toBe('%c:\\\\x%')
    expect(likePattern('a*b')).toBe('%a_b%')
    expect(matches('50%', 'We grew 50% this week')).toBe(true)
    expect(matches('50%', 'We grew 500 this week')).toBe(false)
    expect(matches('a*b', 'axb')).toBe(false)
    expect(cleanQuery('  two   words ')).toBe('two words')
    expect(cleanQuery('x'.repeat(500)).length).toBe(100)
  })

  it('keeps at most 5 a kind, newest first, and 20 in all', () => {
    const r = (kind: SearchResult['kind'], i: number): SearchResult => ({ kind, id: `${kind}${i}`, title: 't', detail: 'd', href: '/', marked: false, at: new Date(2026, 0, i + 1).toISOString() })
    const groups = (['ask', 'decision', 'task', 'draft', 'seat', 'product'] as const).map(k => Array.from({ length: 8 }, (_, i) => r(k, i)))
    const got = pickResults(groups)
    expect(got.length).toBe(MAX_RESULTS)
    expect(got.filter(x => x.kind === 'ask').length).toBe(PER_KIND)
    expect(got[0].id).toBe('ask7')
  })

  it('the route and the reader make no write and no AI call (source check)', () => {
    for (const f of ['app/api/search/route.ts', 'lib/company/search.ts']) {
      const src = readSource(join(repo, f))
      expect(src, f).not.toMatch(/\.(insert|update|upsert|delete|rpc)\(/)
      expect(src, f).not.toMatch(/@\/lib\/llm|lib\/company\/llm|guarded\(|callAgent|recordEvent/)
      expect(src, f).not.toMatch(/\.or\(/)
    }
    expect(readSource(join(repo, 'app/api/search/route.ts'))).not.toMatch(/export async function (POST|PUT|PATCH|DELETE)/)
  })
})

describe.skipIf(!process.env.MARKOS_TEST_DB_URL)('search (test database)', () => {
  let productId = ''
  const asks: string[] = []
  const tag = `zq${Date.now().toString(36)}`
  beforeAll(async () => {
    productId = await newProduct(`TEST search ${tag}`)
    asks.push(await newDirective(`TEST ${tag} grow 50% by March`))
    asks.push(await newDirective(`TEST ${tag} grow 500 by March`))
    asks.push(await newDirective(`TEST ${tag} a_b plain`))
    asks.push(await newDirective(`TEST ${tag} axb plain`))
    asks.push(await newDirective(`TEST ${tag} customer said the onboarding is slow`, { tainted: true }))
    for (let i = 0; i < 8; i++) asks.push(await newDirective(`TEST ${tag} many ${i}`))
    const { error } = await db().from('content_items').insert(Array.from({ length: 8 }, (_, i) => ({ product_id: productId, platform: 'twitter', title: `TEST ${tag} post ${i}`, body: 'b', status: 'draft' })))
    if (error) throw error
  })
  afterAll(async () => {
    await db().from('content_items').delete().eq('product_id', productId)
    await db().from('directives').delete().in('id', asks)
    await db().from('products').delete().eq('id', productId)
  })

  it('% and _ match only themselves', async () => {
    const pct = (await searchAll(`${tag} grow 50%`)).filter(r => r.kind === 'ask')
    expect(pct.map(r => r.title)).toEqual([`TEST ${tag} grow 50% by March`])
    const under = (await searchAll(`${tag} a_b`)).filter(r => r.kind === 'ask')
    expect(under.map(r => r.title)).toEqual([`TEST ${tag} a_b plain`])
    const star = (await searchAll(`${tag} a*b`)).filter(r => r.kind === 'ask')
    expect(star).toEqual([])
  })

  it('a marked ask’s result shows exactly what its card on Asks shows, with the note', async () => {
    const [hit] = (await searchAll(`${tag} customer said`)).filter(r => r.kind === 'ask')
    const { data } = await db().from('directives').select('text').eq('id', asks[4]).single()
    expect(hit.title).toBe(data!.text)
    expect(hit.marked).toBe(true)
    expect(hit.href).toBe(`/asks/${asks[4]}`)
  })

  it('returns 20 results at most, 5 a kind', async () => {
    const all = await searchAll(`TEST ${tag}`)
    expect(all.length).toBeLessThanOrEqual(MAX_RESULTS)
    expect(all.filter(r => r.kind === 'ask').length).toBe(PER_KIND)
    expect(all.filter(r => r.kind === 'draft').length).toBe(PER_KIND)
    expect(all.find(r => r.kind === 'draft')!.href).toBe('/review')
    expect(await searchAll('a')).toEqual([])
  })

  it('the route writes nothing and makes no AI call', async () => {
    const since = new Date(Date.now() - 1000).toISOString()
    const count = async (t: string) => (await db().from(t).select('id', { count: 'exact', head: true })).count
    const before = { d: await count('directives'), c: await count('content_items'), e: await count('run_events') }
    const res = await GET(new Request(`http://127.0.0.1/api/search?q=${encodeURIComponent(`${tag} many`)}`))
    const body = await res.json() as { results: SearchResult[] }
    expect(res.status).toBe(200)
    expect(body.results.length).toBe(PER_KIND)
    const { count: calls } = await db().from('llm_calls').select('id', { count: 'exact', head: true }).gte('created_at', since)
    expect(calls).toBe(0)
    expect({ d: await count('directives'), c: await count('content_items'), e: await count('run_events') }).toEqual(before)
  })
})
