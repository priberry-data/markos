'use client'

import { useId, useState } from 'react'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'

// The two dollar caps, both through /api/profile.
export function SpendCaps({ runBudgetUsd, nightBudgetUsd }: { runBudgetUsd: number; nightBudgetUsd: number }) {
  const [run, setRun] = useState(String(runBudgetUsd))
  const [night, setNight] = useState(String(nightBudgetUsd))
  const { busy, run: save } = useSave()
  const runId = useId()
  const nightId = useId()
  return (
    <form className="space-y-4" onSubmit={e => {
      e.preventDefault()
      save('caps', () => send('/api/profile', 'PATCH', { run_budget_usd: Number(run), night_budget_usd: Number(night) }), 'Caps saved')
    }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={runId} className={cls.label}>Most one job can spend (US$)</label>
          <input id={runId} className={cls.input} type="number" inputMode="decimal" min={0.05} max={100} step={0.05} value={run} onChange={e => setRun(e.target.value)} aria-describedby={`${runId}-hint`} />
          <span id={`${runId}-hint`} className={cls.hint}>A single job, day or night, stops cleanly before its AI work passes this.</span>
        </div>
        <div>
          <label htmlFor={nightId} className={cls.label}>Most one night can spend (US$)</label>
          <input id={nightId} className={cls.input} type="number" inputMode="decimal" min={1} max={500} step={1} value={night} onChange={e => setNight(e.target.value)} aria-describedby={`${nightId}-hint`} />
          <span id={`${nightId}-hint`} className={cls.hint}>The whole night shift stops when it reaches this.</span>
        </div>
      </div>
      <button type="submit" className={cls.primary} disabled={busy !== null}><BusyDot on={busy === 'caps'} />Save caps</button>
    </form>
  )
}
