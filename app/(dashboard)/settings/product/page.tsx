import Link from 'next/link'
import { redirect } from 'next/navigation'
import { db } from '@/lib/db'
import { getActiveProduct } from '@/lib/products/active'
import { AutoRefresh } from '@/components/execs/brief-client'
import { ProductCard, type ProductCardItem } from '@/components/settings/product-card'
import { cls } from '@/components/settings/styles'
import { hrefFor } from '@/lib/ui/route-map'
import { settingsHref } from '@/lib/ui/settings'

export const dynamic = 'force-dynamic'

const COLS = 'id, name, url, repo_paths, notes_paths, night_enabled, intake_status, intake'

// Settings > Your product, while there is one product. With two or more, Products lists them
// all, so this page sends you there (and /products sends one product here: no loop).
export default async function SettingsProductPage() {
  const supabase = db()
  const [{ data }, { product: chosen }] = await Promise.all([
    supabase.from('products').select(COLS).eq('status', 'active').order('created_at'),
    getActiveProduct(supabase),
  ])
  const active = (data ?? []) as ProductCardItem[]
  if (active.length > 1) redirect(hrefFor('products'))
  const p = active.find(x => x.id === chosen?.id) ?? active[0]
  if (!p) redirect('/onboarding')

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 md:px-8">
      <AutoRefresh active={p.intake_status === 'reading'} />
      <header className="space-y-1">
        <p><Link href={settingsHref('product')} className={cls.link}>Settings</Link></p>
        <h1 className="text-2xl font-bold text-mk-text sm:text-3xl">Your product</h1>
        <p className="text-mk-body">What the team knows about it, and what it may read.</p>
      </header>
      <ProductCard p={p} />
      <ul className="flex flex-wrap gap-x-4 gap-y-2">
        <li><Link href={hrefFor('goals')} className={cls.link}>Goals</Link></li>
        <li><Link href={hrefFor('newProduct')} className={cls.link}>Add a second product</Link></li>
      </ul>
    </div>
  )
}
