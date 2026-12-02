'use client'

import { useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'

/** The views one seat owns. Wraps onto a second line rather than scrolling sideways. */
export function SeatTabs({ tabs, label = 'This seat' }: { tabs: Array<{ href: string; label: string }>; label?: string }) {
  const pathname = usePathname()
  return (
    <nav aria-label={label} className="flex flex-wrap gap-x-1 -mb-px">
      {tabs.map(t => {
        const on = pathname === t.href
        return (
          <Link key={t.href} href={t.href} aria-current={on ? 'page' : undefined}
            className={cn('px-3 py-2 text-sm border-b-2 transition-colors focus-visible:outline-2 focus-visible:outline-mk-accent rounded-t-md',
              on ? 'border-mk-accent text-mk-text font-medium' : 'border-transparent text-mk-muted hover:text-mk-text')}>
            {t.label}
          </Link>
        )
      })}
    </nav>
  )
}

/** Which product the seat's views show. Only rendered with two or more products. */
// A link from a product's Overview (?product=<id>) opens that product's view, so the switch
// names it too; switching drops the link's product so the page follows the switch.
export function ProductSwitch({ products, currentId }: { products: Array<{ id: string; name: string }>; currentId: string }) {
  const router = useRouter()
  const pathname = usePathname()
  const linked = useSearchParams().get('product')
  const shown = linked && products.some(p => p.id === linked) ? linked : currentId
  const [busy, setBusy] = useState(false)
  async function switchTo(id: string) {
    setBusy(true)
    try {
      const res = await fetch(`/api/products/${id}/activate`, { method: 'POST' })
      if (!res.ok) toast.error('Could not switch product')
      if (linked) router.replace(pathname)
      router.refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <label className="flex items-center gap-2 text-sm text-mk-muted">
      Product
      <select value={shown} disabled={busy} onChange={e => switchTo(e.target.value)}
        className="bg-mk-card border border-mk-control-line rounded-lg px-2 py-1 text-sm text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent">
        {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
  )
}
