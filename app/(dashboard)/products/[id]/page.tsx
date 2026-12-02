import { redirect } from 'next/navigation'
import { productForTab } from '@/lib/ui/product-tab-page'
import { productTabHref } from '@/lib/ui/product-tabs'

export const dynamic = 'force-dynamic'

// /products/<id>: its Overview tab with two or more products; Settings > Your product with one.
export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const product = await productForTab(id, 'overview')
  redirect(productTabHref(product.id, 'overview'))
}
