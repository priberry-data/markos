'use client'

// GitHub in Engineering's room, Stripe in Money's (Slice 6b-3), Plausible in Analytics' (7c-3): what
// MarkOS's own code last read, Refresh now, and Watch on the scorecard. Issue titles and Plausible's
// top sources are for you only, labelled "from GitHub" or "from Plausible": no seat reads them.
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

export interface ConnectorPanelView {
  productId: string
  product: string
  title: string
  connected: boolean
  lines: string[]
  label: string | null
  error: string | null
  at: string | null
  titles: string[]
  /** What the list of outside text is called ("…, from GitHub (for you; …)"). */
  titlesLabel: string
  metrics: Array<{ metric: string; label: string }>
}

const btn = 'rounded-lg border border-mk-control-line px-3 py-1.5 text-sm text-mk-text hover:border-mk-accent disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'

export function ConnectorPanel({ v }: { v: ConnectorPanelView }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  async function act(body: Record<string, unknown>) {
    setBusy(true)
    try {
      const res = await fetch('/api/connectors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: v.productId, ...body }) })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(out.error ?? 'Something went wrong')
      toast.success(out.text ?? 'Done')
      router.refresh()
    } catch (err) { toast.error((err as Error).message) } finally { setBusy(false) }
  }
  return (
    <div className="space-y-2 rounded-2xl border border-mk-line bg-mk-card px-5 py-4" data-connector-panel>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-mk-text">{v.title} · {v.product}{v.label && <span className="text-sm font-normal text-mk-muted"> · {v.label}</span>}</p>
        {v.connected && <button type="button" className={btn} disabled={busy} onClick={() => act({ action: 'refresh' })}>Refresh now</button>}
      </div>
      {!v.connected && <p className="text-sm text-mk-body">Not connected. Connect it in Settings, Connections; the team carries on without it.</p>}
      {v.error && <p className="text-sm text-mk-warn">Couldn’t read: {v.error}</p>}
      {v.lines.map(l => <p key={l} className="text-sm text-mk-body">{l}</p>)}
      {v.at && <p className="text-sm text-mk-muted">Read {new Date(v.at).toLocaleString()}</p>}
      {v.titles.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-mk-body">{v.titlesLabel}</summary>
          <ul className="mt-2 list-disc pl-5 text-sm text-mk-body">{v.titles.map(t => <li key={t}>{t}</li>)}</ul>
        </details>
      )}
      {v.connected && v.metrics.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {v.metrics.map(m => <button key={m.metric} type="button" className={btn} disabled={busy} onClick={() => act({ action: 'watch', metric: m.metric })}>Watch {m.label.replace(/^(GitHub|Stripe|Plausible): /, '')}</button>)}
        </div>
      )}
    </div>
  )
}
