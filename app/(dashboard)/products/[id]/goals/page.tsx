import Link from 'next/link'
import { listGoals } from '@/lib/engine/execs/goals'
import { productForTab } from '@/lib/ui/product-tab-page'
import { hrefFor } from '@/lib/ui/route-map'

export const dynamic = 'force-dynamic'

const card = 'rounded-2xl border border-mk-line bg-mk-card px-5 py-4'
const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

// A product's Goals tab (6a-4): this product's goals, read only. You change them in Settings > Goals.
export default async function ProductGoalsPage({ params }: { params: Promise<{ id: string }> }) {
  const product = await productForTab((await params).id, 'goals')
  const goals = (await listGoals(['active', 'proposed'])).filter(g => g.product_id === product.id)
  return (
    <div className="mx-auto max-w-5xl space-y-4 px-4 py-6 md:px-8">
      {goals.length === 0
        ? <p className={`${card} text-mk-body`}>No goals for {product.name} yet.</p>
        : (
          <ul className="space-y-2">
            {goals.map(g => (
              <li key={g.id} className={card}>
                <p className="font-medium text-mk-text">{g.title}{g.status === 'proposed' && <span className="font-normal text-mk-muted"> · proposed</span>}</p>
                <p className="text-sm text-mk-body">
                  {g.target !== null ? `${g.current ?? '?'} of ${g.target}${g.unit ? ` ${g.unit}` : ''}` : g.current !== null ? `${g.current}${g.unit ? ` ${g.unit}` : ''}` : 'Not measured yet'}
                  {g.due ? ` · by ${g.due}` : ''}{g.owner ? ` · ${g.owner}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
      <p className="text-sm text-mk-body">Change them in <Link href={hrefFor('goals')} className={linkCls}>Settings, under Goals</Link>.</p>
    </div>
  )
}
