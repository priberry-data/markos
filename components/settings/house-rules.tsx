'use client'

import { useId, useState } from 'react'
import { cls, send } from './styles'
import { BusyDot, useSave } from './save'
import type { HouseRule } from '@/lib/ui/settings-view'

const ORIGIN: Record<string, string> = { manual: 'you wrote it', rejection: 'from a No with a reason', edit: 'from one of your edits', review: 'from a weekly review' }

// Rules every seat follows for one product.
export function HouseRules({ product, rules }: { product: { id: string; name: string }; rules: HouseRule[] }) {
  const [rule, setRule] = useState('')
  const { busy, run } = useSave()
  const id = useId()
  return (
    <div className="space-y-3">
      {rules.length === 0
        ? <p className={cls.note}>No rules yet.</p>
        : (
          <ul className={cls.list}>
            {rules.map(r => (
              <li key={r.id} className={cls.row}>
                <span className="min-w-0 flex-1 text-mk-body">{r.rule} <span className="text-sm text-mk-muted">· {ORIGIN[r.origin] ?? r.origin}</span></span>
                <button type="button" className={cls.secondary} disabled={busy !== null} aria-label={`Remove the rule: ${r.rule}`}
                  onClick={() => run(`rule-${r.id}`, () => send(`/api/house-rules/${r.id}`, 'DELETE'), 'Rule removed')}>
                  <BusyDot on={busy === `rule-${r.id}`} />Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      <form className="space-y-1.5" onSubmit={e => {
        e.preventDefault()
        if (!rule.trim()) return
        run('add-rule', async () => { await send('/api/house-rules', 'POST', { productId: product.id, rule }); setRule('') }, 'Rule added')
      }}>
        <label htmlFor={id} className={cls.label}>Add a rule for {product.name}</label>
        <div className="flex flex-wrap gap-2 sm:flex-nowrap">
          <input id={id} className={cls.input} value={rule} onChange={e => setRule(e.target.value)} placeholder="For example: never mention pricing" />
          <button type="submit" className={cls.primary} disabled={!rule.trim() || busy !== null}><BusyDot on={busy === 'add-rule'} />Add</button>
        </div>
      </form>
    </div>
  )
}
