import Link from 'next/link'
import { redirect } from 'next/navigation'
import { db } from '@/lib/db'
import { AutoRefresh } from '@/components/execs/brief-client'
import { ProductCard, type ProductCardItem } from '@/components/settings/product-card'
import { cls } from '@/components/settings/styles'
import { hrefFor } from '@/lib/ui/route-map'

export const dynamic = 'force-dynamic'

// Every product the team works on. With one product its settings live in Settings
// (design §9), so this page sends you to Settings > Your product.
export default async function ProductsPage() {
  const { data } = await db().from('products')
    .select('id, name, url, repo_paths, notes_paths, night_enabled, intake_status, intake').eq('status', 'active').order('created_at')
  const products = (data ?? []) as ProductCardItem[]
  if (products.length === 1) redirect(hrefFor('settingsProduct'))
  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8 md:px-8">
      <AutoRefresh active={products.some(p => p.intake_status === 'reading')} />
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold text-mk-text sm:text-3xl">Products</h1>
          <p className="text-mk-body">Every product your team works on.</p>
        </div>
        <Link href={hrefFor('newProduct')} className={cls.primary}>Add a product</Link>
      </header>
      {products.map(p => <ProductCard key={p.id} p={p} />)}
    </div>
  )
}
