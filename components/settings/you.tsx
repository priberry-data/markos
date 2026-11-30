'use client'

import { useId, useState } from 'react'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'

const FIELDS = [
  { key: 'name', label: 'Your name', type: 'text' },
  { key: 'role', label: 'Your role', type: 'text' },
  { key: 'company', label: 'Company', type: 'text' },
  { key: 'replyTo', label: 'Reply-to address for emails you send', type: 'email' },
] as const

// Who you are, for the morning brief and the emails you send.
export function You(p: { name: string; role: string; company: string; replyTo: string }) {
  const [v, setV] = useState({ ...p })
  const { busy, run } = useSave()
  const id = useId()
  return (
    <form className="space-y-4" onSubmit={e => {
      e.preventDefault()
      run('you', () => send('/api/profile', 'PATCH', { name: v.name, role: v.role, company: v.company, sender_email: v.replyTo }), 'Saved')
    }}>
      <div className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map(f => (
          <div key={f.key}>
            <label htmlFor={`${id}-${f.key}`} className={cls.label}>{f.label}</label>
            <input id={`${id}-${f.key}`} type={f.type} className={cls.input} value={v[f.key]} onChange={e => setV({ ...v, [f.key]: e.target.value })} />
          </div>
        ))}
      </div>
      <button type="submit" className={cls.primary} disabled={busy !== null}><BusyDot on={busy === 'you'} />Save</button>
    </form>
  )
}
