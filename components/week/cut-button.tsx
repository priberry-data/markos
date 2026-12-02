'use client'

// One of Myra's proposed cuts on the Monday page (Slice 5b-5, D52). Each is one of your existing
// clicks through its existing route, and nothing applies until you press it:
//   repeat  -> POST /api/routines { action: 'pause', id }
//   seat    -> POST /api/team/<seat> { action: 'off' }, after Turn off's own confirm
//   product -> PATCH /api/products/<id> { night_enabled: false }
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { turnOffConfirm } from '@/lib/ui/seats'

export type CutAction = { kind: 'repeat'; id: string } | { kind: 'seat'; seat: string; name: string } | { kind: 'product'; id: string }

const LABEL = { repeat: 'Pause it', seat: 'Turn off', product: 'Stop its nights' } as const

export function CutButton({ cut }: { cut: CutAction }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  async function apply() {
    if (cut.kind === 'seat' && !confirm(turnOffConfirm(cut.name))) return
    setBusy(true)
    try {
      const json = { 'Content-Type': 'application/json' }
      const res = cut.kind === 'repeat'
        ? await fetch('/api/routines', { method: 'POST', headers: json, body: JSON.stringify({ action: 'pause', id: cut.id }) })
        : cut.kind === 'seat'
          ? await fetch(`/api/team/${cut.seat}`, { method: 'POST', headers: json, body: JSON.stringify({ action: 'off' }) })
          : await fetch(`/api/products/${cut.id}`, { method: 'PATCH', headers: json, body: JSON.stringify({ night_enabled: false }) })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(out.error ?? 'Something went wrong')
      toast.success('Done')
      router.refresh()
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(false) }
  }
  return (
    <button type="button" disabled={busy} onClick={apply}
      className="shrink-0 rounded-lg border border-mk-control-line px-3 py-1.5 text-sm text-mk-text hover:border-mk-accent disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
      {LABEL[cut.kind]}
    </button>
  )
}
