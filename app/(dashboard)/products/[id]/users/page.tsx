import { CustomersView } from '@/components/products/customers-view'
import { productForTab } from '@/lib/ui/product-tab-page'

export const dynamic = 'force-dynamic'

// A product's Users tab (6a-4): the Customer team's view for this product.
export default async function ProductUsersPage({ params }: { params: Promise<{ id: string }> }) {
  const product = await productForTab((await params).id, 'users')
  return CustomersView({ product })
}
