'use client'
// Onboarding screen 3 (Slice 5b-3): the first goal, tonight's line, and Work while I sleep.
// Each button is the founder's click. Nothing here schedules, posts or sends.
import { useState } from 'react'
import Link from 'next/link'
import { cls, send } from '@/components/settings/styles'
import { BusyDot } from '@/components/settings/save'
import { NIGHT_COMMAND } from '@/lib/company/onboarding-text'
import type { StartOutcome, StartResult } from '@/lib/company/onboarding'

export function outcomeLine(o: StartOutcome): string {
  if (o.launch === 'started') return 'The launch started: the team researches your market, then drafts a strategy for you to approve. Nothing is posted or sent without your click.'
  if (o.launch === 'already') return 'The launch had already started for this product.'
  if (o.launch === 'local') return `On the AI on this computer, the launch takes about ${o.minutes} minutes. Run it now, or leave it for tonight’s shift.`
  return `The launch didn’t start: ${o.why}`
}

export function FirstGoal({ productId, goal, tonight, scheduled }: { productId: string; goal: string; tonight: string | null; scheduled: boolean }) {
  const [title, setTitle] = useState(goal)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<StartResult | null>(null)

  async function start() {
    setBusy(true)
    setError(null)
    try {
      setResult(await send('/api/onboarding', 'POST', { action: 'start', productId, goal: title }) as StartResult)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function runNow() {
    setBusy(true)
    setError(null)
    try {
      const out = await send('/api/onboarding', 'POST', { action: 'run-now', productId }) as { outcome: StartOutcome }
      setResult(r => (r ? { ...r, outcome: out.outcome } : r))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <p className={cls.label}>Your first goal</p>
        {editing || result ? (
          <input className={cls.input} value={title} disabled={!!result} onChange={e => setTitle(e.target.value)} aria-label="Your first goal" />
        ) : (
          <p className="flex flex-wrap items-baseline gap-3 text-mk-text">{title}
            <button type="button" className={cls.secondary} onClick={() => setEditing(true)}>Change</button></p>
        )}
      </div>
      {tonight && <p className={cls.note}>{tonight}</p>}
      {!scheduled && (
        <p className={cls.note}>The night shift isn’t scheduled on this computer yet. To schedule it, run <code className={cls.code}>{NIGHT_COMMAND}</code> in the MarkOS folder.</p>
      )}
      {!result ? (
        <button type="button" className={cls.primary} disabled={busy || !title.trim()} onClick={start}><BusyDot on={busy} />Work while I sleep</button>
      ) : (
        <div role="status" className="space-y-3 rounded-lg border border-mk-line p-4">
          <p className="text-mk-text">Done: the goal is set and nights are on for this product.</p>
          <p className="text-mk-body">First results, with no AI used: {result.checks}</p>
          <p className="text-mk-body">{outcomeLine(result.outcome)}</p>
          <div className="flex flex-wrap gap-2">
            {result.outcome.launch === 'local' && <button type="button" className={cls.primary} disabled={busy} onClick={runNow}><BusyDot on={busy} />Run now</button>}
            <Link href="/" className={cls.secondary}>{result.outcome.launch === 'local' ? 'Leave it for tonight' : 'Go to Today'}</Link>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-mk-bad">{error}</p>}
    </div>
  )
}
