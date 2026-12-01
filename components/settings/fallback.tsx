'use client'

import { useState } from 'react'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'
import { State } from './state'
import type { FallbackView } from '@/lib/ui/settings-view'
import { FALLBACK_TITLE, fallbackLine } from '@/lib/ui/settings'

// When your Claude plan runs out at night (Slice 4a-4, F1). Off until you turn it on. The row
// shows only once an Ollama model on this computer has passed the full-size test; until then,
// a model Ollama has here can be tested from this spot.
export function Fallback({ f }: { f: FallbackView }) {
  const { busy, run } = useSave()
  const [model, setModel] = useState(f.model)
  const [testing, setTesting] = useState(f.untested[0]?.value ?? '')
  const label = f.ready.find(m => m.value === model)?.label ?? model
  if (!f.ready.length && !f.untested.length) return null
  return (
    <div className="space-y-2">
      {f.ready.length > 0 && (
        <>
          <div className={cls.row}>
            <span className="min-w-0 flex-1 text-mk-text">{FALLBACK_TITLE}</span>
            <State on={f.on}>{f.on ? 'On' : 'Off'}</State>
            <button type="button" className={cls.secondary} disabled={busy !== null}
              onClick={() => run('fallback', () => send('/api/settings/privacy', 'POST', { fallback: { on: !f.on, model } }), f.on ? 'Turned off' : 'Turned on')}>
              <BusyDot on={busy === 'fallback'} />{f.on ? 'Turn off' : 'Turn on'}
            </button>
          </div>
          {f.ready.length > 1 && (
            <label className="block">
              <span className={cls.label}>Model on this computer</span>
              <select className={cls.input} value={model} disabled={busy !== null}
                onChange={e => { setModel(e.target.value); if (f.on) void run('fallback', () => send('/api/settings/privacy', 'POST', { fallback: { on: true, model: e.target.value } }), 'Saved') }}>
                {f.ready.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </label>
          )}
          <p className={cls.note}>{fallbackLine(label)}</p>
        </>
      )}
      {f.untested.length > 0 && (
        <div className={cls.row}>
          <span className="min-w-0 flex-1 text-sm text-mk-muted">
            {f.ready.length ? 'Test another model on this computer:' : `${FALLBACK_TITLE}: first test a model on this computer.`}
          </span>
          {f.untested.length > 1 && (
            <select aria-label="Model to test" className="rounded-lg border border-mk-control-line bg-mk-bg px-2 py-1 text-sm text-mk-text" value={testing} onChange={e => setTesting(e.target.value)}>
              {f.untested.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          )}
          <button type="button" className={cls.secondary} disabled={busy !== null || !testing}
            onClick={() => run('fallback-test', async () => {
              const out = await send('/api/settings/test-ai', 'POST', { action: 'full', model: testing }) as { ok?: boolean; error?: string; results?: Array<{ error?: string }> }
              if (!out.ok) throw new Error(out.error ?? out.results?.[0]?.error ?? 'The test didn’t pass.')
            }, 'Test passed')}>
            <BusyDot on={busy === 'fallback-test'} />Test {f.untested.length === 1 ? f.untested[0].label : 'it'}
          </button>
        </div>
      )}
    </div>
  )
}
