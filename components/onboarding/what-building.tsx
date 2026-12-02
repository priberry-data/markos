'use client'
// Onboarding screen 2 (Slice 5b-3): the name, the site and one line, with "More details" for the
// rest. Saved with `launch: false`: nothing starts and nights stay off until screen 3's click.
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { cls, send } from '@/components/settings/styles'
import { BusyDot } from '@/components/settings/save'
import { setupHref } from '@/lib/company/onboarding-text'

const MORE = [
  ['category', 'What kind of product it is'],
  ['stage', 'Stage (idea, beta, launched…)'],
  ['target_audience', 'Who it is for'],
  ['competitors', 'Others doing something like it'],
  ['brand_voice', 'How it should sound'],
] as const

export function WhatBuilding() {
  const router = useRouter()
  const [f, setF] = useState<Record<string, string>>({ name: '', url: '', description: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (k: string, v: string) => setF(prev => ({ ...prev, [k]: v }))
  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const out = await send('/api/products', 'POST', { ...f, launch: false }) as { product?: { id: string } }
      if (!out.product?.id) throw new Error('That didn’t work. Try again.')
      router.push(setupHref(out.product.id))
      router.refresh()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={save} className="space-y-4">
      <label className="block"><span className={cls.label}>Its name</span>
        <input className={cls.input} required value={f.name} onChange={e => set('name', e.target.value)} /></label>
      <label className="block"><span className={cls.label}>Its site</span>
        <input className={cls.input} required type="url" placeholder="https://" value={f.url} onChange={e => set('url', e.target.value)} /></label>
      <label className="block"><span className={cls.label}>What it does, in one line</span>
        <input className={cls.input} value={f.description} onChange={e => set('description', e.target.value)} /></label>
      <details className="rounded-lg border border-mk-line p-3">
        <summary className="cursor-pointer text-sm font-medium text-mk-text">More details</summary>
        <div className="mt-3 space-y-3">
          {MORE.map(([k, label]) => (
            <label key={k} className="block"><span className={cls.label}>{label}</span>
              <input className={cls.input} value={f[k] ?? ''} onChange={e => set(k, e.target.value)} /></label>
          ))}
        </div>
      </details>
      <p className={cls.note}>Saving starts nothing. The team reads your site in its first night, and what you typed is never overwritten.</p>
      <button type="submit" className={cls.primary} disabled={busy}><BusyDot on={busy} />Save and pick a goal</button>
      {error && <p role="alert" className="text-sm text-mk-bad">{error}</p>}
    </form>
  )
}
