'use client'

import { useState } from 'react'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'
import type { ModelTestView } from '@/lib/ui/settings-view'

// "Ask for simple answers" per model (Slice 4a-3): one piece of work or one "can't do" per call,
// no hand-offs, and a brief with no decisions.
export function SimpleAnswers({ models }: { models: ModelTestView[] }) {
  const [asked, setAsked] = useState<string[]>(models.filter(m => m.asked).map(m => m.model))
  const { busy, run } = useSave()
  return (
    <form className="space-y-3" onSubmit={e => { e.preventDefault(); run('simple', () => send('/api/settings/privacy', 'POST', { simpleAnswers: asked }), 'Saved') }}>
      <ul className={cls.list}>
        {models.map(m => (
          <li key={m.model} className={cls.row}>
            <label className="flex items-center gap-2 text-mk-text">
              <input type="checkbox" checked={asked.includes(m.model)} onChange={e => setAsked(e.target.checked ? [...asked, m.model] : asked.filter(x => x !== m.model))} />
              Ask {m.label} for simple answers
            </label>
          </li>
        ))}
      </ul>
      <button type="submit" className={cls.primary} disabled={busy !== null}><BusyDot on={busy === 'simple'} />Save</button>
    </form>
  )
}
