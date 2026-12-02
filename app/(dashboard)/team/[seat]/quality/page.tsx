import { notFound } from 'next/navigation'
import { db } from '@/lib/db'
import { getActiveProduct } from '@/lib/products/active'
import { QualityView } from '@/components/products/quality-view'

export const dynamic = 'force-dynamic'

// Quality checks' view for the active product. A product's Code tab (6a-4) shows the same view for that product.
export default async function QualityPage({ params }: { params: Promise<{ seat: string }> }) {
  if ((await params).seat !== 'qa') notFound()
  const { product } = await getActiveProduct(db())
  if (!product) return null
  return QualityView({ product })
}
