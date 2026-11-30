'use client'

import { useId, useState } from 'react'
import { EXEC_LABELS } from '@/lib/engine/execs/people'
import { RETIRED_SEAT_KEYS } from '@/lib/engine/schemas'
import type { Goal } from '@/lib/engine/execs/goals'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'

// Goals: drafted by your Chief of Staff from your docs, confirmed or changed by you.
// Moved from components/execs/goals-client.tsx.

const STATUS_WORD: Record<string, string> = { proposed: 'Waiting for you to confirm', active: 'Active', achieved: 'Reached', dropped: 'Dropped' }

export function ProposeGoals({ again }: { again?: boolean }) {
  const { busy, run } = useSave()
  return (
    <button type="button" className={again ? cls.secondary : cls.primary} disabled={busy !== null}
      onClick={() => run('p', () => send('/api/goals', 'POST', { action: 'propose' }), 'Your Chief of Staff drafted goals from your docs')}>
      <BusyDot on={busy === 'p'} />{again ? 'Draft again' : 'Draft goals from my docs'}
    </button>
  )
}

export function ConfirmGoals() {
  const { busy, run } = useSave()
  return (
    <button type="button" className={cls.primary} disabled={busy !== null}
      onClick={() => run('c', () => send('/api/goals', 'POST', { action: 'confirm' }), 'Goals confirmed. The whole team now works toward them.')}>
      <BusyDot on={busy === 'c'} />Confirm these goals
    </button>
  )
}

/** One goal, editable in place: the number, the target, the date, the owner, or its status. */
export function GoalRow({ g, productName }: { g: Goal; productName: string | null }) {
  const { busy, run } = useSave()
  const id = useId()
  const [v, setV] = useState({ title: g.title, current: g.current ?? '', target: g.target ?? '', due: g.due ?? '', owner: g.owner ?? '' })
  const dirty = v.title !== g.title || String(v.current) !== String(g.current ?? '') || String(v.target) !== String(g.target ?? '') || v.due !== (g.due ?? '') || v.owner !== (g.owner ?? '')
  const pct = g.target && g.current !== null ? Math.min(100, Math.round((Number(g.current) / Number(g.target)) * 100)) : null
  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-sm text-mk-muted">{productName ?? 'Whole company'} · {STATUS_WORD[g.status] ?? g.status}</span>
        <label htmlFor={`${id}-status`} className="sr-only">Status of this goal</label>
        <select id={`${id}-status`} value={g.status} disabled={busy !== null} onChange={e => run('s', () => send(`/api/goals/${g.id}`, 'PATCH', { status: e.target.value }), 'Updated')}
          className="ml-auto rounded-lg border border-mk-control-line bg-mk-bg px-2 py-1 text-sm text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent">
          <option value="proposed">Proposed</option><option value="active">Active</option><option value="achieved">Reached</option><option value="dropped">Drop it</option>
        </select>
      </div>
      <label htmlFor={`${id}-title`} className="sr-only">Goal</label>
      <input id={`${id}-title`} className={`${cls.input} font-medium`} value={v.title} onChange={e => setV({ ...v, title: e.target.value })} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-24"><label htmlFor={`${id}-now`} className={cls.label}>Now</label><input id={`${id}-now`} className={cls.input} value={v.current} onChange={e => setV({ ...v, current: e.target.value })} placeholder="?" /></div>
        <div className="w-24"><label htmlFor={`${id}-target`} className={cls.label}>Target</label><input id={`${id}-target`} className={cls.input} value={v.target} onChange={e => setV({ ...v, target: e.target.value })} /></div>
        <div className="w-40"><label htmlFor={`${id}-due`} className={cls.label}>By</label><input id={`${id}-due`} type="date" className={cls.input} value={v.due} onChange={e => setV({ ...v, due: e.target.value })} /></div>
        <div className="w-40"><label htmlFor={`${id}-owner`} className={cls.label}>Owner</label>
          <select id={`${id}-owner`} className={cls.input} value={v.owner} onChange={e => setV({ ...v, owner: e.target.value })}>
            <option value="">Nobody yet</option>{Object.entries(EXEC_LABELS).filter(([k]) => !RETIRED_SEAT_KEYS.includes(k)).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
          </select></div>
        {dirty && <button type="button" className={cls.primary} disabled={busy !== null} onClick={() => run('e', () => send(`/api/goals/${g.id}`, 'PATCH', v), 'Saved')}><BusyDot on={busy === 'e'} />Save</button>}
      </div>
      {pct !== null && (
        <div role="progressbar" aria-label="Progress toward the target" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-mk-line">
          <div className="h-full bg-mk-accent" style={{ width: `${pct}%` }} />
        </div>
      )}
      {g.metric && <p className={cls.note}>Counts: {g.metric}{g.why ? ` · Why: ${g.why}` : ''}</p>}
    </li>
  )
}

export function AddGoal({ products }: { products: Array<{ id: string; name: string }> }) {
  const { busy, run } = useSave()
  const id = useId()
  const empty = { title: '', product_id: '', target: '', due: '', owner: '' }
  const [v, setV] = useState(empty)
  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={e => {
      e.preventDefault()
      if (!v.title.trim()) return
      run('a', async () => { await send('/api/goals', 'POST', { action: 'add', ...v }); setV(empty) }, 'Goal added')
    }}>
      <div className="min-w-[220px] flex-1"><label htmlFor={`${id}-title`} className={cls.label}>A goal of your own</label>
        <input id={`${id}-title`} className={cls.input} value={v.title} onChange={e => setV({ ...v, title: e.target.value })} placeholder="For example: 500 paying users" /></div>
      <div><label htmlFor={`${id}-for`} className={cls.label}>For</label>
        <select id={`${id}-for`} className={cls.input} value={v.product_id} onChange={e => setV({ ...v, product_id: e.target.value })}>
          <option value="">Whole company</option>{products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></div>
      <div className="w-24"><label htmlFor={`${id}-target`} className={cls.label}>Target</label>
        <input id={`${id}-target`} className={cls.input} value={v.target} onChange={e => setV({ ...v, target: e.target.value })} /></div>
      <div className="w-40"><label htmlFor={`${id}-due`} className={cls.label}>By</label>
        <input id={`${id}-due`} type="date" className={cls.input} value={v.due} onChange={e => setV({ ...v, due: e.target.value })} /></div>
      <button type="submit" className={cls.primary} disabled={busy !== null || !v.title.trim()}><BusyDot on={busy === 'a'} />Add</button>
    </form>
  )
}
