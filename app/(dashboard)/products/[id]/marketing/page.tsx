import { ContentView } from '@/components/products/content-view'
import { productForTab } from '@/lib/ui/product-tab-page'
import { productTabHref } from '@/lib/ui/product-tabs'

export const dynamic = 'force-dynamic'

// A product's Marketing tab (6a-4): the CMO's Content view for this product, not the active one.
export default async function ProductMarketingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ status?: string; platform?: string }> }) {
  const { id } = await params
  const product = await productForTab(id, 'marketing')
  const { status, platform } = await searchParams
  return ContentView({ product, status, platform, base: productTabHref(product.id, 'marketing') })
}
