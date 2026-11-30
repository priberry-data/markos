// The main navigation (design §9): Today · Asks · Team · Settings, plus Products once
// there's a second product. Pure, so the test needs no browser.

export interface NavItem {
  key: 'today' | 'asks' | 'team' | 'products' | 'settings'
  href: string
  label: string
  /** Paths that light this item up. '/' matches only itself; the others match their sub-pages. */
  match: string[]
}

export function navItems(productCount: number): NavItem[] {
  const items: NavItem[] = [
    { key: 'today', href: '/', label: 'Today', match: ['/', '/review', '/what-happened'] },
    { key: 'asks', href: '/asks', label: 'Asks', match: ['/asks'] },
    { key: 'team', href: '/team', label: 'Team', match: ['/team', '/room', '/meetings'] },
  ]
  if (productCount >= 2) items.push({ key: 'products', href: '/products', label: 'Products', match: ['/products'] })
  items.push({ key: 'settings', href: '/settings', label: 'Settings', match: ['/settings'] })
  return items
}

export function isCurrent(item: NavItem, pathname: string): boolean {
  return item.match.some(p => (p === '/' ? pathname === '/' : pathname === p || pathname.startsWith(`${p}/`)))
}
