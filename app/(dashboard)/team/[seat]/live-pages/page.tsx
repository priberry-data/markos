import { notFound } from 'next/navigation'
import { db } from '@/lib/db'
import { getActiveProduct } from '@/lib/products/active'
import { QualityView } from '@/components/products/quality-view'

export const dynamic = 'force-dynamic'

// Engineering's Live pages tab (7a-1, D86: Quality checks retired) for the active product. A product's
// Code tab (6a-4) shows the same view for that product. /team/qa/... goes here (lib/ui/seats.ts).
export default async function LivePagesPage({ params }: { params: Promise<{ seat: string }> }) {
  if ((await params).seat !== 'cto') notFound()
  const { product } = await getActiveProduct(db())
  if (!product) return null
  return QualityView({ product })
}
