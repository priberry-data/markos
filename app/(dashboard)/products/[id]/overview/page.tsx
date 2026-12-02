import Link from 'next/link'
import { db } from '@/lib/db'
import { needsYou } from '@/lib/ui/needs-you'
import { listGoals } from '@/lib/engine/execs/goals'
import { productForTab } from '@/lib/ui/product-tab-page'
import { overviewHref, productTabHref } from '@/lib/ui/product-tabs'
import { hrefFor } from '@/lib/ui/route-map'

export const dynamic = 'force-dynamic'

const card = 'rounded-2xl border border-mk-line bg-mk-card px-5 py-4'
const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

// A product's Overview tab (6a-4): what it is, whether the night shift works on it, what waits for
// you about it, and its numbers, all read from what's already stored. No AI call.
export default async function ProductOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const product = await productForTab((await params).id, 'overview')
  const supabase = db()
  const [{ count: drafts }, { count: issues }, goals, items] = await Promise.all([
    supabase.from('content_items').select('id', { count: 'exact', head: true }).eq('product_id', product.id).eq('status', 'draft'),
    supabase.from('issues').select('id', { count: 'exact', head: true }).eq('product_id', product.id).eq('status', 'open'),
    // The same goals the Goals tab lists (active and proposed), so the two counts agree (6a review).
    listGoals(['active', 'proposed']),
    needsYou(),
  ])
  const mine = items.filter(i => i.product?.id === product.id)
  const goalCount = goals.filter(g => g.product_id === product.id).length
  const url = typeof product.url === 'string' ? product.url : ''
  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 md:px-8">
      <section aria-labelledby="about-heading" className={`${card} space-y-1`}>
        <h2 id="about-heading" className="font-semibold text-mk-text">About</h2>
        {url && <p className="text-sm text-mk-body break-all">{url}</p>}
        <p className="text-sm text-mk-body">{product.night_enabled === false ? 'The night shift skips this product.' : 'The night shift works on this product.'}</p>
        <p className="text-sm"><Link href={`/products/${encodeURIComponent(product.id)}/edit`} className={linkCls}>Edit its details</Link></p>
      </section>

      <section aria-labelledby="waiting-heading" className="space-y-2">
        <h2 id="waiting-heading" className="text-lg font-semibold text-mk-text">Waiting for you</h2>
        {mine.length === 0
          ? <p className={`${card} text-mk-body`}>Nothing about {product.name} waits for you.</p>
          : (
            <ul className="space-y-2">
              {mine.map(i => (
                <li key={i.key} className={card}>
                  <Link href={overviewHref(i, product.id)} className={linkCls}>{i.title}</Link>
                  {i.detail && <p className="text-sm text-mk-body">{i.detail}</p>}
                </li>
              ))}
            </ul>
          )}
      </section>

      <section aria-labelledby="numbers-heading" className="space-y-2">
        <h2 id="numbers-heading" className="text-lg font-semibold text-mk-text">Its numbers</h2>
        <ul className="grid gap-2 sm:grid-cols-3">
          <li className={card}><Link href={productTabHref(product.id, 'marketing')} className={linkCls}>{drafts ?? 0} draft{drafts === 1 ? '' : 's'} to review</Link></li>
          <li className={card}><Link href={productTabHref(product.id, 'code')} className={linkCls}>{issues ?? 0} open issue{issues === 1 ? '' : 's'}</Link></li>
          <li className={card}><Link href={productTabHref(product.id, 'goals')} className={linkCls}>{goalCount} goal{goalCount === 1 ? '' : 's'}</Link></li>
        </ul>
        <p className="text-sm text-mk-body">Everything the team did for every product is in <Link href={hrefFor('whatHappened')} className={linkCls}>What happened</Link>.</p>
      </section>
    </div>
  )
}
