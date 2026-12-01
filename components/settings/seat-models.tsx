'use client'

import { useId, useState } from 'react'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'
import type { ModelChoice, SeatModel } from '@/lib/ui/settings-view'
import { customerProviderLine } from '@/lib/ui/settings'

const providerOf = (ref: string) => ref.slice(0, ref.indexOf(':'))

// A model per seat. Each follows the team's AI unless one is chosen here. A seat the seat breaker
// turned off (Slice 4b-4) says why, with Turn it back on (the full-size Test runs first). Moving
// the Customer team to another provider needs its own tick: the customers' emails go there too.
export function SeatModels({ seats, models }: { seats: SeatModel[]; models: ModelChoice[] }) {
  const [choices, setChoices] = useState<Record<string, string>>(Object.fromEntries(seats.map(s => [s.key, s.current])))
  const [confirmCx, setConfirmCx] = useState(false)
  const { busy, run } = useSave()
  const base = useId()
  const cxNow = seats.find(s => s.key === 'cx')?.current ?? ''
  const cxMoves = !!choices.cx && !!cxNow && providerOf(choices.cx) !== providerOf(cxNow)
  return (
    <form className="space-y-3" onSubmit={e => {
      e.preventDefault()
      run('models', () => send('/api/settings/models', 'POST', cxMoves ? { ...choices, confirmCustomerProvider: confirmCx } : choices), 'Models saved')
    }}>
      <ul className={cls.list}>
        {seats.map(s => (
          <li key={s.key} className={cls.row}>
            <span className="min-w-0">
              <label htmlFor={`${base}-${s.key}`} className="text-mk-text">{s.name} <span className="text-sm text-mk-muted">· {s.title}{s.place ? ` · ${s.place}` : ''}</span></label>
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
                {models.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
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
