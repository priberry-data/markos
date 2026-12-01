'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { CheckCheck } from 'lucide-react'
import { bulkResultLine } from '@/lib/ui/review-keys'

/**
 * Approves the drafts on the page, at the versions shown: one that changed or arrived since is left
 * to look at. Review across products (5a-4) sends each card's product with it and no productId.
 */
export function BulkApproveButton({ productId, items }: { productId?: string; items: Array<{ id: string; version: string; product?: string }> }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const count = items.length
  return (
    <button disabled={busy || count === 0} onClick={async () => {
      if (!confirm(`Approve all ${count} posts? Approving is your OK to publish: X and LinkedIn posts go out at their scheduled times if those accounts are connected. Any with a gap like [Name], that may already have gone out, or from a team member that’s off, are skipped.`)) return
      setBusy(true)
      const res = await fetch('/api/items/content/bulk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId, items }) })
      const body = await res.json().catch(() => ({}))
      setBusy(false)
      if (!res.ok) {
        toast.error(body.error ?? 'Something went wrong')
        if (res.status === 409) router.refresh()   // the page was out of date: show what's there now
        return
      }
      toast.success(bulkResultLine(body))
      router.refresh()
    }} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm text-mk-text border border-mk-control-line hover:border-mk-accent disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
      {busy ? <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current mk-breathe" /> : <CheckCheck className="w-4 h-4" aria-hidden="true" />} Approve all {count} posts
    </button>
  )
}
