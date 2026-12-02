import { notFound } from 'next/navigation'
import { db } from '@/lib/db'
import { getActiveProduct } from '@/lib/products/active'
import { ContentView } from '@/components/products/content-view'
import { hrefFor } from '@/lib/ui/route-map'

export const dynamic = 'force-dynamic'

// The CMO's Content view for the active product. A product's Marketing tab (6a-4) shows the same view for that product.
export default async function ContentPage({ params, searchParams }: { params: Promise<{ seat: string }>; searchParams: Promise<{ status?: string; platform?: string }> }) {
  if ((await params).seat !== 'cmo') notFound()
  const { status, platform } = await searchParams
  const { product } = await getActiveProduct(db())
  if (!product) return null
  return ContentView({ product, status, platform, base: hrefFor('content') })
}
