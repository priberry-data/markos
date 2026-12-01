'use client'

import { useId, useState } from 'react'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'
import type { ModelChoice, SeatModel } from '@/lib/ui/settings-view'

// A model per seat. Each follows the team's AI unless one is chosen here.
export function SeatModels({ seats, models }: { seats: SeatModel[]; models: ModelChoice[] }) {
  const [choices, setChoices] = useState<Record<string, string>>(Object.fromEntries(seats.map(s => [s.key, s.current])))
  const { busy, run } = useSave()
  const base = useId()
  return (
    <form className="space-y-3" onSubmit={e => { e.preventDefault(); run('models', () => send('/api/settings/models', 'POST', choices), 'Models saved') }}>
      <ul className={cls.list}>
        {seats.map(s => (
          <li key={s.key} className={cls.row}>
            <label htmlFor={`${base}-${s.key}`} className="text-mk-text">{s.name} <span className="text-sm text-mk-muted">· {s.title}{s.place ? ` · ${s.place}` : ''}</span></label>
            <select id={`${base}-${s.key}`} value={choices[s.key]} onChange={e => setChoices({ ...choices, [s.key]: e.target.value })}
              className="max-w-full rounded-lg border border-mk-control-line bg-mk-bg px-3 py-1.5 text-sm text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent">
              {models.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </li>
        ))}
      </ul>
      <button type="submit" className={cls.primary} disabled={busy !== null}><BusyDot on={busy === 'models'} />Save models</button>
    </form>
  )
}
