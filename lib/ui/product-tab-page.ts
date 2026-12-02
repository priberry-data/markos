// The server half of a product's tabs (Slice 6a-4): which product a tab shows, read from the URL.
import { notFound, redirect } from 'next/navigation'
import { db } from '@/lib/db'
import { getActiveProduct, type ActiveProduct } from '@/lib/products/active'
import { oneProductHref, type ProductTab } from './product-tabs'

/** The products that count: active ones (as /products lists them). */
export const activeOnly = (ps: ActiveProduct[]) => ps.filter(p => (p.status ?? 'active') === 'active')

/**
 * The product a tab shows. With one product there are no tabs: the tab sends you where its view
 * lives (as /products does). An id that isn't a product is a 404. The selection isn't changed.
 */
export async function productForTab(id: string, tab: ProductTab): Promise<ActiveProduct> {
  const { product, products } = await getActiveProduct(db(), id)
  if (activeOnly(products).length < 2) redirect(oneProductHref(tab))
  if (!product || (product.status ?? 'active') !== 'active') notFound()
  return product
}
