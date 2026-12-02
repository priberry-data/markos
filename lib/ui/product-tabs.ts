// A product's own tabs (Slice 6a-4, D84; SLICE5 D49): with two or more products, /products/<id>
// has Overview · Marketing · Users · Code · Goals, each the existing view for that product. With
// one product nothing changes: each tab sends you where that view lives today. Pure and client-safe.
import { hrefFor, type ViewKey } from './route-map'

export const PRODUCT_TABS = [
  { key: 'overview', label: 'Overview', oneProduct: 'settingsProduct' },
  { key: 'marketing', label: 'Marketing', oneProduct: 'content' },
  { key: 'users', label: 'Users', oneProduct: 'customers' },
  { key: 'code', label: 'Code', oneProduct: 'quality' },
  { key: 'goals', label: 'Goals', oneProduct: 'goals' },
] as const satisfies ReadonlyArray<{ key: string; label: string; oneProduct: ViewKey }>

export type ProductTab = (typeof PRODUCT_TABS)[number]['key']

/** A product's tab: /products/<id>/<tab>. */
export function productTabHref(id: string, tab: ProductTab = 'overview'): string {
  return `/products/${encodeURIComponent(id)}/${tab}`
}

/** With one product, where a tab's view lives instead (no tabs then). */
export function oneProductHref(tab: ProductTab): string {
  return hrefFor(PRODUCT_TABS.find(t => t.key === tab)!.oneProduct)
}

/**
 * On a product's Overview (6a review), where a waiting item opens: that product's own tab, or its
 * page with the product named, never the selected product's. Items whose link already names the
 * product (drafts, outreach) keep it.
 */
export function overviewHref(item: { kind: string; href: string }, productId: string): string {
  switch (item.kind) {
    case 'customer_emails': return productTabHref(productId, 'users')
    case 'bug': return productTabHref(productId, 'code')
    case 'strategy': return hrefFor('strategy', { product: productId })
    case 'pitches': return hrefFor('pipeline', { product: productId })
    default: return item.href
  }
}
