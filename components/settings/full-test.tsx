'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { cls } from './styles'
import { BusyDot } from './save'
import type { ModelTestView } from '@/lib/ui/settings-view'
import { FULL_TEST_WARNING, testWords } from '@/lib/ui/settings'

// The full-size Test (Slice 4a-3): one real-sized job about a made-up product to each AI the team
// uses. It says first what it does and how long it can take.
export function FullTest({ models }: { models: ModelTestView[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function run() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/settings/test-ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'full' }) })
      const out = await res.json().catch(() => ({})) as { error?: string; ok?: boolean }
      if (out.error) setError(out.error)
      router.refresh()
    } catch {
      setError('That didn’t work. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2">
      <h3 className="font-medium text-mk-text">Full-size test</h3>
      <p className={cls.note}>{FULL_TEST_WARNING}</p>
      {models.length > 0 && (
        <ul className={cls.list}>
          {models.map(m => (
            <li key={m.model} className={cls.row}>
              <span className="min-w-0 flex-1 text-mk-text">{m.label}</span>
              <span className="text-sm text-mk-muted">{testWords(m.test, m.simple)}</span>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className={cls.secondary} disabled={busy} onClick={run}><BusyDot on={busy} />Run the full-size test</button>
      {error && <p role="alert" className="text-sm text-mk-bad">{error}</p>}
    </div>
  )
}
