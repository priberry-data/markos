// A product's own tabs (Slice 6a-4, D84; SLICE5 D49): with two products, /products/<id> has
// Overview · Marketing · Users · Code · Goals, each the existing view for that product, not the
// active one. With one product nothing changes: each tab sends you where its view lives.
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { PRODUCT_TABS, oneProductHref, overviewHref, productTabHref } from '@/lib/ui/product-tabs'
import { hrefFor } from '@/lib/ui/route-map'
import { pageFileFor } from './pages'
import { readSource } from '../source'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/products',
  useSearchParams: () => new URLSearchParams(linkQuery),
  redirect: (to: string) => { throw new Error(`redirect:${to}`) },
  notFound: () => { throw new Error('notFound') },
}))

// "One product": the real reader, narrowed to the product asked for (the test database holds others).
// `activeAs` stands in for your product selection (no test writes profiles): with no id asked
// for, the reader answers as if that product were active.
let onlyOne = false
let activeAs: string | null = null
vi.mock('@/lib/products/active', async orig => {
  const real = await orig<typeof import('@/lib/products/active')>()
  return {
    ...real,
    getActiveProduct: async (...args: Parameters<typeof real.getActiveProduct>) => {
      const r = await real.getActiveProduct(args[0], args[1] ?? activeAs ?? undefined)
      return onlyOne ? { product: r.product, products: r.product ? [r.product] : [] } : r
    },
  }
})
// Overview's "Waiting for you": the real Needs-you list, or a made-up one for the filter test.
let fakeNeeds: unknown[] | null = null
let linkQuery = ''
vi.mock('@/lib/ui/needs-you', async orig => {
  const real = await orig<typeof import('@/lib/ui/needs-you')>()
  return { ...real, needsYou: async () => (fakeNeeds ?? await real.needsYou()) as Awaited<ReturnType<typeof real.needsYou>> }
})

const products: string[] = []
beforeAll(async () => {
  for (const name of ['TEST: tabs A', 'TEST: tabs B']) {
    const { data, error } = await db().from('products').insert({ name, status: 'active', url: '', intake_status: 'none', night_enabled: false }).select('id').single()
    if (error) throw error
    products.push(data.id as string)
  }
  const [a, b] = products
  for (const p of products) await db().from('product_brains').upsert({ product_id: p, strategy_status: 'approved' }, { onConflict: 'product_id' })
  const { error } = await db().from('content_items').insert([
    { product_id: a, platform: 'twitter', title: 'TEST-TABS a1', body: 'One for A', status: 'draft' },
    { product_id: b, platform: 'linkedin', title: 'TEST-TABS b1', body: 'One for B', status: 'draft' },
  ])
  if (error) throw error
})

afterEach(() => { onlyOne = false; activeAs = null; fakeNeeds = null })

afterAll(async () => {
  await db().from('content_items').delete().in('product_id', products)
  await db().from('product_brains').delete().in('product_id', products)
  await db().from('products').delete().in('id', products)
})

const TAB_PAGES = {
  overview: () => import('@/app/(dashboard)/products/[id]/overview/page'),
  marketing: () => import('@/app/(dashboard)/products/[id]/marketing/page'),
  users: () => import('@/app/(dashboard)/products/[id]/users/page'),
  code: () => import('@/app/(dashboard)/products/[id]/code/page'),
  goals: () => import('@/app/(dashboard)/products/[id]/goals/page'),
} as const

async function render(tab: keyof typeof TAB_PAGES, id: string, query: Record<string, string> = {}) {
  const { default: Page } = await TAB_PAGES[tab]()
  const el = await (Page as (p: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>)({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) })
  return renderToStaticMarkup(el)
}

describe('a product\'s tabs', () => {
  it('are Overview · Marketing · Users · Code · Goals, each a page file, and a product links to its Overview', () => {
    expect(PRODUCT_TABS.map(t => t.label)).toEqual(['Overview', 'Marketing', 'Users', 'Code', 'Goals'])
    for (const t of PRODUCT_TABS) expect(pageFileFor(productTabHref('00000000-0000-0000-0000-000000000000', t.key)), t.key).not.toBeNull()
  })

  it('Marketing of product B shows B\'s drafts and A\'s shows A\'s, whichever is active, and the filters stay on that product', async () => {
    // Whichever product is active (the test leaves your selection alone), each tab shows its own.
    const b = await render('marketing', products[1])
    expect(b).toContain('TEST-TABS b1')
    expect(b).not.toContain('TEST-TABS a1')
    expect(b).toContain(`href="${productTabHref(products[1], 'marketing')}?status=approved"`)
    const a = await render('marketing', products[0])
    expect(a).toContain('TEST-TABS a1')
    expect(a).not.toContain('TEST-TABS b1')
    // The tab reads the product from the URL, never the selection.
    expect(readSource('app/(dashboard)/products/[id]/marketing/page.tsx')).not.toMatch(/active_product_id|getActiveProduct\(db\(\)\)/)
  })

  it('the seat\'s Content view still follows the active product, through the same shared view', async () => {
    const { default: Content } = await import('@/app/(dashboard)/team/[seat]/content/page')
    const seat = async () => renderToStaticMarkup((await Content({ params: Promise.resolve({ seat: 'cmo' }), searchParams: Promise.resolve({}) }))!)
    activeAs = products[0]
    const a = await seat()
    expect(a).toContain('TEST-TABS a1')
    expect(a).not.toContain('TEST-TABS b1')
    activeAs = products[1]
    const b = await seat()
    expect(b).toContain('TEST-TABS b1')
    expect(b).not.toContain('TEST-TABS a1')
  })

  it('Overview lists only what waits for this product', async () => {
    fakeNeeds = [
      { key: 'TEST-for-a', kind: 'decision', title: 'TEST waiting for A', href: '/today', product: { id: products[0], name: 'TEST: tabs A' } },
      { key: 'TEST-for-b', kind: 'decision', title: 'TEST waiting for B', href: '/today', product: { id: products[1], name: 'TEST: tabs B' } },
      { key: 'TEST-for-none', kind: 'decision', title: 'TEST waiting for nobody', href: '/today' },
    ]
    const a = await render('overview', products[0])
    expect(a).toContain('TEST waiting for A')
    expect(a).not.toContain('TEST waiting for B')
    expect(a).not.toContain('TEST waiting for nobody')
    fakeNeeds = []
    expect(await render('overview', products[1])).toContain('Nothing about TEST: tabs B waits for you.')
  })

  it('Overview’s links open this product (6a review): its own tabs, or its page with the product named', async () => {
    const b = products[1]
    const item = (kind: string, href: string) => ({ key: `TEST-${kind}`, kind, title: `TEST ${kind}`, href, product: { id: b, name: 'TEST: tabs B' } })
    fakeNeeds = [
      item('strategy', hrefFor('strategy')), item('pitches', hrefFor('pipeline')), item('customer_emails', hrefFor('customers')),
      item('bug', hrefFor('quality')), item('posts', hrefFor('drafts', { product: b })),
    ]
    const html = await render('overview', b)
    expect(html).toContain(`href="${hrefFor('strategy', { product: b })}"`)
    expect(html).toContain(`href="${hrefFor('pipeline', { product: b })}"`)
    expect(html).toContain(`href="${productTabHref(b, 'users')}"`)
    expect(html).toContain(`href="${productTabHref(b, 'code')}"`)
    expect(html).toContain(`href="${hrefFor('drafts', { product: b })}"`)
    for (const bare of [hrefFor('strategy'), hrefFor('pipeline'), hrefFor('customers'), hrefFor('quality')]) expect(html).not.toContain(`href="${bare}"`)
    expect(overviewHref({ kind: 'decision', href: '/today' }, b)).toBe('/today')
    // The pages those links open show the product named, whichever is selected.
    activeAs = products[0]
    const { default: Pipeline } = await import('@/app/(dashboard)/team/[seat]/pipeline/page')
    const pipe = renderToStaticMarkup((await Pipeline({ params: Promise.resolve({ seat: 'sales' }), searchParams: Promise.resolve({ product: b }) }))!)
    expect(pipe).toContain('TEST: tabs B')
    expect(pipe).not.toContain('TEST: tabs A')
    const { default: Strategy } = await import('@/app/(dashboard)/team/[seat]/strategy/page')
    const strat = renderToStaticMarkup((await Strategy({ params: Promise.resolve({ seat: 'cmo' }), searchParams: Promise.resolve({ product: b }) }))!)
    expect(strat).toContain('TEST: tabs B')
    expect(strat).not.toContain('TEST: tabs A')
    await expect(Strategy({ params: Promise.resolve({ seat: 'cmo' }), searchParams: Promise.resolve({ product: '00000000-0000-0000-0000-000000000000' }) })).rejects.toThrow('notFound')
    // The seat's product switch names the linked product too, not the selected one.
    const { ProductSwitch } = await import('@/components/shell/seat-tabs')
    const list = [{ id: products[0], name: 'TEST: tabs A' }, { id: b, name: 'TEST: tabs B' }]
    const selected = (html: string) => html.match(/<option[^>]*selected[^>]*>([^<]*)</)?.[1]
    try {
      linkQuery = `product=${b}`
      expect(selected(renderToStaticMarkup(createElement(ProductSwitch, { products: list, currentId: products[0] })))).toBe('TEST: tabs B')
      linkQuery = 'product=00000000-0000-0000-0000-000000000000'
      expect(selected(renderToStaticMarkup(createElement(ProductSwitch, { products: list, currentId: products[0] })))).toBe('TEST: tabs A')
    } finally { linkQuery = '' }
    // Switching drops the link's product, so the page follows the switch.
    expect(readSource('components/shell/seat-tabs.tsx')).toMatch(/if \(!res\.ok\) toast\.error\('Could not switch product'\)\s*if \(linked\) router\.replace\(pathname\)\s*router\.refresh\(\)/)
  })

  it('each tab answers with two products', async () => {
    for (const t of PRODUCT_TABS) expect((await render(t.key, products[1])).length, t.key).toBeGreaterThan(0)
    expect(await render('overview', products[1])).toContain('1 draft to review')
  })

  it('with one product, each tab sends you where its view lives; an unknown id is a 404', async () => {
    onlyOne = true
    for (const t of PRODUCT_TABS) await expect(render(t.key, products[1]), t.key).rejects.toThrow(`redirect:${oneProductHref(t.key)}`)
    expect(oneProductHref('overview')).toBe(hrefFor('settingsProduct'))
    expect(oneProductHref('marketing')).toBe(hrefFor('content'))
    onlyOne = false
    await expect(render('overview', '00000000-0000-0000-0000-000000000000')).rejects.toThrow('notFound')
  })

  it('Overview counts the goals the Goals tab lists (active and proposed)', async () => {
    const b = products[1]
    const { data, error } = await db().from('goals').insert([
      { product_id: b, title: 'TEST-TABS goal active', status: 'active' },
      { product_id: b, title: 'TEST-TABS goal proposed', status: 'proposed' },
    ]).select('id')
    if (error) throw error
    try {
      const goals = await render('goals', b)
      expect(goals).toContain('TEST-TABS goal active')
      expect(goals).toContain('TEST-TABS goal proposed')
      expect(await render('overview', b)).toContain('2 goals')
    } finally {
      await db().from('goals').delete().in('id', data!.map(g => g.id as string))
    }
  })

  it('the layout draws no header or tabs for a product that isn’t active', async () => {
    const { default: Layout } = await import('@/app/(dashboard)/products/[id]/layout')
    const { data, error } = await db().from('products').insert({ name: 'TEST: tabs paused', status: 'paused', url: '', intake_status: 'none', night_enabled: false }).select('id').single()
    if (error) throw error
    try {
      expect(renderToStaticMarkup(await Layout({ children: 'CHILD', params: Promise.resolve({ id: data.id as string }) }))).toBe('CHILD')
    } finally {
      await db().from('products').delete().eq('id', data.id)
    }
  })

  it('the layout draws the tabs only with two products, so /products/<id>/edit is unchanged with one', async () => {
    const { default: Layout } = await import('@/app/(dashboard)/products/[id]/layout')
    const two = renderToStaticMarkup(await Layout({ children: 'CHILD', params: Promise.resolve({ id: products[1] }) }))
    expect(two).toContain('aria-label="This product"')
    expect(two).toContain('TEST: tabs B')
    expect(two).toContain('CHILD')
    onlyOne = true
    const one = renderToStaticMarkup(await Layout({ children: 'CHILD', params: Promise.resolve({ id: products[1] }) }))
    expect(one).toBe('CHILD')
  })
})
