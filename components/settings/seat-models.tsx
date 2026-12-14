'use client'

import { useId, useState } from 'react'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'
import type { HiredModel, ModelChoice, SeatModel } from '@/lib/ui/settings-view'
import { customerProviderLine } from '@/lib/ui/settings'

const providerOf = (ref: string) => ref.slice(0, ref.indexOf(':'))

// A model per seat. Each follows the team's AI unless one is chosen here. A seat the seat breaker
// turned off (Slice 4b-4) says why, with Turn it back on (the full-size Test runs first). Moving
// the Customer team to another provider needs its own tick: the customers' emails go there too.
// Slice 7c-2 (D107): each role you added has a row of its own, saved to its own seat; it is sent
// only when you change it, so a role that follows the AI it runs as keeps following it. The AI
// Engineer's row offers Claude Code models only.
export function SeatModels({ seats, models, hired = [] }: { seats: SeatModel[]; models: ModelChoice[]; hired?: HiredModel[] }) {
  const rows: HiredModel[] = [...seats, ...hired]
  const [choices, setChoices] = useState<Record<string, string>>(Object.fromEntries(rows.map(s => [s.key, s.current])))
  const changedHired = Object.fromEntries(hired.filter(h => choices[h.key] !== h.current).map(h => [h.key, choices[h.key]]))
  const optionsFor = (s: HiredModel) => (s.claudeOnly ? models.filter(m => providerOf(m.value) === 'claude-code') : models)
  const [confirmCx, setConfirmCx] = useState(false)
  const { busy, run } = useSave()
  const base = useId()
  const cxNow = seats.find(s => s.key === 'cx')?.current ?? ''
  const cxMoves = !!choices.cx && !!cxNow && providerOf(choices.cx) !== providerOf(cxNow)
  return (
    <form className="space-y-3" onSubmit={e => {
      e.preventDefault()
      const body = { ...Object.fromEntries(seats.map(r => [r.key, choices[r.key]])), ...changedHired }
      run('models', () => send('/api/settings/models', 'POST', cxMoves ? { ...body, confirmCustomerProvider: confirmCx } : body), 'Models saved')
    }}>
      <ul className={cls.list}>
        {rows.map(s => (
          <li key={s.key} className={cls.row}>
            <span className="min-w-0">
              <label htmlFor={`${base}-${s.key}`} className="text-mk-text">{s.name} <span className="text-sm text-mk-muted">· {s.title}{s.place ? ` · ${s.place}` : ''}</span></label>
              {hired.some(h => h.key === s.key) && <span className="block text-sm text-mk-muted" data-hired-row>A role you added{s.claudeOnly ? ' · Claude Code only' : ''}</span>}
              {s.tripped && <span className="block text-sm text-mk-body">Off: {s.tripped}. The Test runs before it’s back on.</span>}
            </span>
            <span className="flex flex-wrap items-center gap-2">
              {s.tripped && (
                <button type="button" className={cls.secondary} disabled={busy !== null}
                  onClick={() => run(`trip-${s.key}`, () => send('/api/settings/models', 'POST', { clearTrip: s.key }), `${s.name} is back on`)}>
                  <BusyDot on={busy === `trip-${s.key}`} />Turn it back on
                </button>
              )}
              <select id={`${base}-${s.key}`} value={choices[s.key]} onChange={e => setChoices({ ...choices, [s.key]: e.target.value })}
                className="max-w-full rounded-lg border border-mk-control-line bg-mk-bg px-3 py-1.5 text-sm text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent">
                {optionsFor(s).map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </span>
          </li>
        ))}
      </ul>
      {cxMoves && (
        <label className="flex items-start gap-2 text-sm text-mk-body">
          <input type="checkbox" checked={confirmCx} onChange={e => setConfirmCx(e.target.checked)} className="mt-0.5" />
          <span>{customerProviderLine(providerOf(choices.cx))}</span>
        </label>
      )}
      <button type="submit" className={cls.primary} disabled={busy !== null || (cxMoves && !confirmCx)}><BusyDot on={busy === 'models'} />Save models</button>
    </form>
  )
}
