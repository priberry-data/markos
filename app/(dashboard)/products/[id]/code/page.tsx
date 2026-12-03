import { QualityView } from '@/components/products/quality-view'
import { productForTab } from '@/lib/ui/product-tab-page'

export const dynamic = 'force-dynamic'

// A product's Code tab (6a-4): the live pages (the Checker's checks) and the open issues for this product.
export default async function ProductCodePage({ params }: { params: Promise<{ id: string }> }) {
  const product = await productForTab((await params).id, 'code')
  return QualityView({ product })
}
