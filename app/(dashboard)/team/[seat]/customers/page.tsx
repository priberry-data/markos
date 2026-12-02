import { notFound } from 'next/navigation'
import { db } from '@/lib/db'
import { getActiveProduct } from '@/lib/products/active'
import { CustomersView } from '@/components/products/customers-view'

export const dynamic = 'force-dynamic'

// The Customer team's view for the active product. A product's Users tab (6a-4) shows the same view for that product.
export default async function CustomersPage({ params }: { params: Promise<{ seat: string }> }) {
  if ((await params).seat !== 'cx') notFound()
  const { product } = await getActiveProduct(db())
  if (!product) return null
  return CustomersView({ product })
}
