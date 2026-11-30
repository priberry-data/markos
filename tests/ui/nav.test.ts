import { describe, expect, it } from 'vitest'
import { isCurrent, navItems } from '@/lib/ui/nav'
import { pageFileFor } from './pages'

describe('the main navigation', () => {
  it('is Today, Asks, Team and Settings with one product (or none)', () => {
    for (const n of [0, 1]) expect(navItems(n).map(i => i.label)).toEqual(['Today', 'Asks', 'Team', 'Settings'])
  })

  it('adds Products, before Settings, from the second product', () => {
    expect(navItems(2).map(i => i.label)).toEqual(['Today', 'Asks', 'Team', 'Products', 'Settings'])
    expect(navItems(5).filter(i => i.key === 'products')).toHaveLength(1)
  })

  it('links only to pages that answer', () => {
    for (const i of navItems(2)) expect(pageFileFor(i.href), i.href).not.toBeNull()
  })

  it('lights up the right item', () => {
    const on = (path: string) => navItems(2).filter(i => isCurrent(i, path)).map(i => i.key)
    expect(on('/')).toEqual(['today'])
    expect(on('/review')).toEqual(['today'])
    expect(on('/what-happened')).toEqual(['today'])
    expect(on('/what-happened/00000000-0000-0000-0000-000000000001')).toEqual(['today'])
    expect(on('/asks')).toEqual(['asks'])
    expect(on('/asks/123')).toEqual(['asks'])
    expect(on('/team/cmo/content')).toEqual(['team'])
    expect(on('/room')).toEqual(['team'])
    expect(on('/settings/goals')).toEqual(['settings'])
    expect(on('/products/new')).toEqual(['products'])
    expect(on('/asksomething')).toEqual([])
  })
})
