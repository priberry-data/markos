'use client'

import { useId, useState } from 'react'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'

// The dollar caps, all through /api/profile. Billed AI (Slice 4a-7, F3) counts only AI keys that
// bill per call, never your Claude plan.
export function SpendCaps({ runBudgetUsd, nightBudgetUsd, billedUsd = 5 }: { runBudgetUsd: number; nightBudgetUsd: number; billedUsd?: number }) {
  const [run, setRun] = useState(String(runBudgetUsd))
  const [night, setNight] = useState(String(nightBudgetUsd))
  const [billed, setBilled] = useState(String(billedUsd))
  const { busy, run: save } = useSave()
  const runId = useId()
  const nightId = useId()
  const billedId = useId()
  return (
    <form className="space-y-4" onSubmit={e => {
      e.preventDefault()
      save('caps', () => send('/api/profile', 'PATCH', { run_budget_usd: Number(run), night_budget_usd: Number(night), night_billed_usd: billed.trim() === '' ? null : Number(billed) }), 'Caps saved')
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
        <div>
          <label htmlFor={billedId} className={cls.label}>Billed AI a night (US$)</label>
          <input id={billedId} className={cls.input} type="number" inputMode="decimal" min={0} max={500} step={0.5} value={billed} onChange={e => setBilled(e.target.value)} aria-describedby={`${billedId}-hint`} />
          <span id={`${billedId}-hint`} className={cls.hint}>Only AI keys that bill per call count, and only calls whose price MarkOS knows; never your Claude plan. At $0, no paid key is used at night; your own asks wait for one, and other work that would need one is skipped or cancelled. Leave it blank for the $5 default. Billed AI: ${billedUsd} a night now.</span>
        </div>
      </div>
      <button type="submit" className={cls.primary} disabled={busy !== null}><BusyDot on={busy === 'caps'} />Save caps</button>
    </form>
  )
}
