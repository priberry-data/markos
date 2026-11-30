// Review lists every product's drafts, so Today's "Review (n) drafts" is what Review shows. A post
// that may already have gone out says so first and is never part of Approve all. Also: the task
// row on asks and desks, and what Edit puts in the Ask bar.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { needsYou } from '@/lib/ui/needs-you'
import { reviewHref } from '@/components/today/needs-you'
import { editAsk } from '@/components/today/actions'
import { TaskRow, taskWord } from '@/components/shell/task-row'
import { repo } from './pages'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {}, back: () => {}, prefetch: () => {} }),
  usePathname: () => '/review',
  useSearchParams: () => new URLSearchParams(),
  redirect: () => { throw new Error('redirect') },
  notFound: () => { throw new Error('notFound') },
}))

const products: string[] = []

beforeAll(async () => {
  for (const name of ['TEST: review A', 'TEST: review B']) {
    const { data, error } = await db().from('products').insert({ name, status: 'active', url: '', intake_status: 'none', night_enabled: false }).select('id').single()
    if (error) throw error
    products.push(data.id as string)
  }
  const [a, b] = products
  const { error } = await db().from('content_items').insert([
    { product_id: a, platform: 'twitter', title: 'TEST-REVIEW a1', body: 'One for A', status: 'draft', edited: false, rejected_reason: null },
    { product_id: b, platform: 'linkedin', title: 'TEST-REVIEW b1', body: 'One for B', status: 'draft', edited: false, rejected_reason: null },
    { product_id: b, platform: 'linkedin', title: 'TEST-REVIEW b2', body: 'Two for B', status: 'draft', edited: false, rejected_reason: null },
    { product_id: b, platform: 'twitter', title: 'TEST-REVIEW b3', body: 'Three for B', status: 'draft', edited: true,
      rejected_reason: 'This may have gone out: timed out. Check X before approving it again.' },
  ])
  if (error) throw error
})

afterAll(async () => {
  await db().from('products').delete().in('id', products)
})

describe('Review', () => {
  it('with two products, lists every product’s drafts: the count matches Today’s', async () => {
    const { default: ReviewPage } = await import('@/app/(dashboard)/review/page')
    const html = renderToStaticMarkup((await ReviewPage({ searchParams: Promise.resolve({}) }))!)
    const items = await needsYou()
    const todayPosts = items.filter(i => i.kind === 'posts').reduce((n, i) => n + i.count, 0)
    const tab = html.match(/Posts <span[^>]*>(\d+)<\/span>/)
    expect(Number(tab?.[1])).toBe(todayPosts)
    for (const t of ['TEST-REVIEW a1', 'TEST-REVIEW b1', 'TEST-REVIEW b2', 'TEST-REVIEW b3']) expect(html).toContain(t)
    expect(html).toContain('TEST: review A')
    expect(html).toContain('TEST: review B')
    // B's maybe-posted draft says so first, and B's Approve all leaves it out (2 of 3).
    expect(html).toContain('Read this first:')
    expect(html).toContain('This may have gone out')
    const bSection = html.slice(html.indexOf('TEST: review B'))
    expect(bSection.replace(/<!-- -->/g, '')).toContain('Approve all 2 posts')
    // Each product's own Today row links to Review narrowed to it.
    expect(items.find(i => i.key === `posts-${products[1]}`)?.href).toBe(`/review?product=${products[1]}`)
  })

  it('?product= narrows Review to that product', async () => {
    const { default: ReviewPage } = await import('@/app/(dashboard)/review/page')
    const html = renderToStaticMarkup((await ReviewPage({ searchParams: Promise.resolve({ product: products[0] }) }))!)
    expect(html).toContain('TEST-REVIEW a1')
    expect(html).not.toContain('TEST-REVIEW b1')
  })

  it('Approve all on the server skips a draft that may have gone out', async () => {
    const { POST } = await import('@/app/api/items/content/bulk/route')
    const { data: rows } = await db().from('content_items').select('id, updated_at, title').eq('product_id', products[1]).eq('status', 'draft')
    const res = await POST(new Request('http://localhost/api/items/content/bulk', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productId: products[1], items: rows!.map(r => ({ id: r.id, version: r.updated_at })) }),
    }))
    expect(await res.json()).toMatchObject({ approved: 2, skipped: 1 })
    const { data: maybe } = await db().from('content_items').select('status').eq('title', 'TEST-REVIEW b3').single()
    expect(maybe).toEqual({ status: 'draft' })
  })

  it('Today’s review row opens Outreach when only outreach waits', () => {
    expect(reviewHref([{ kind: 'posts', count: 2 }, { kind: 'outreach', count: 1 }])).toBe('/review')
    expect(reviewHref([{ kind: 'outreach', count: 1 }])).toBe('/review?tab=outreach')
  })
})

describe('the task row', () => {
  const base = { id: '00000000-0000-0000-0000-000000000009', exec: 'cfo', product: null, task: 'Price check', status: 'running', origin: 'cmo', result_summary: null, deliverable: 'Long notes', error_message: null }

  it('uses the five status words, plain names and readable sizes; moving work takes two steps', () => {
    // Cancelled counts as finished (lib/company/words.ts), as Asks has always read it.
    expect(['queued', 'running', 'done', 'failed', 'cancelled', 'cannot_do', 'in_review'].map(taskWord)).toEqual(['Working', 'Working', 'Done', "Couldn't do it", 'Done', "Couldn't do it", 'Working'])
    const html = renderToStaticMarkup(createElement(TaskRow, { t: base })).replace(/<!-- -->/g, '')
    expect(html).toContain('Working')
    expect(html).toContain('Money · all products · passed on by Marketing')
    expect(html).not.toMatch(/portfolio|text-\[1[01]px\]|animate-spin|focus:outline-none/)
    // The result toggle says whether it's open.
    expect(html).toMatch(/aria-expanded="false"/)
    // No select until "Give it to someone else" (and none while it runs).
    expect(html).not.toContain('<select')
    const idle = renderToStaticMarkup(createElement(TaskRow, { t: { ...base, status: 'failed', error_message: 'No source' } }))
    expect(idle).toContain('Give it to someone else')
    expect(idle).toContain('Try again')
    expect(idle).not.toContain('<select')
  })
})

describe('Edit on a decision', () => {
  it('keeps the question with your version, as Approve does', () => {
    expect(editAsk('Raise the Pro plan from $9 to $12 for new customers?', 'Raise to $12 for new customers'))
      .toBe('About “Raise the Pro plan from $9 to $12 for new customers?”: Raise to $12 for new customers')
  })
})

describe('check-pages', () => {
  const run = (env: Record<string, string>) => {
    const clean: NodeJS.ProcessEnv = { ...process.env }
    delete clean.CI
    delete clean.MARKOS_CHECK_URL
    return spawnSync(process.execPath, [join(repo, 'scripts/check-pages.mjs'), '--yes'], { env: { ...clean, ...env }, encoding: 'utf8', timeout: 20_000 })
  }

  it('outside CI it needs a throwaway address, never port 3001', () => {
    const none = run({})
    expect(none.status).toBe(2)
    expect(none.stderr).toMatch(/set MARKOS_CHECK_URL/)
    const live = run({ MARKOS_CHECK_URL: 'http://localhost:3001' })
    expect(live.status).toBe(2)
    expect(live.stderr).toMatch(/port 3001/)
  })
})
