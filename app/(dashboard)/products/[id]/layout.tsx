import Link from 'next/link'
import { db } from '@/lib/db'
import { getActiveProduct } from '@/lib/products/active'
import { SeatTabs } from '@/components/shell/seat-tabs'
import { PRODUCT_TABS, productTabHref } from '@/lib/ui/product-tabs'
import { activeOnly } from '@/lib/ui/product-tab-page'
import { hrefFor } from '@/lib/ui/route-map'

export const dynamic = 'force-dynamic'

const linkCls = 'rounded font-medium text-mk-accent-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

// A product's own tabs (6a-4): with two or more products, Overview · Marketing · Users · Code ·
// Goals above each page under /products/<id>. With one product there are no tabs (each tab page
// sends you to where its view lives), and /products/<id>/edit shows as before.
export default async function ProductLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params
  const { product, products } = await getActiveProduct(db(), id)
  // No header or tabs for a product that isn't active (6a review): its tab pages are a 404.
  if (!product || (product.status ?? 'active') !== 'active' || activeOnly(products).length < 2) return <>{children}</>
  return (
    <div>
      <div className="mx-auto max-w-5xl space-y-2 px-4 pt-8 md:px-8">
        <p><Link href={hrefFor('products')} className={linkCls}>Products</Link></p>
        <h1 className="text-2xl font-bold text-mk-text sm:text-3xl">{product.name}</h1>
        <div className="border-b border-mk-line">
          <SeatTabs label="This product" tabs={PRODUCT_TABS.map(t => ({ href: productTabHref(product.id, t.key), label: t.label }))} />
        </div>
      </div>
      {children}
    </div>
  )
}
