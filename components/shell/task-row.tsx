'use client'

import { useId, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { EXEC_LABELS } from '@/lib/engine/execs/people'
import { RETIRED_SEAT_KEYS } from '@/lib/engine/schemas'
import { seatName } from '@/lib/ui/seats'
import { StatusWordChip, type StatusWord } from './status-word'
import { ITEM_STATUSES, statusWord, type ItemStatus } from '@/lib/company/words'

// One piece of work, on an ask's page and on a seat's desk: what it is, who has it, the status
// word, what came back. Moving it to someone else is two steps (Give it to… then Move), so a key
// press on a focused list can never move it by accident.

export interface TaskView {
  id: string
  exec: string
  product: string | null
  task: string
  status: string
  origin: string
  result_summary: string | null
  deliverable: string | null
  error_message: string | null
}

/** A task's status in the five status words (lib/company/words.ts). An unknown status reads Off. */
export function taskWord(status: string): StatusWord {
  return (ITEM_STATUSES as readonly string[]).includes(status) ? statusWord({ status: status as ItemStatus }).word : 'Off'
}

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'
const small = `inline-flex items-center rounded-lg px-2.5 py-1 text-sm ${focus}`

async function act(id: string, body: Record<string, unknown>) {
  const res = await fetch(`/api/tasks/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const json = await res.json().catch(() => ({})) as { error?: string }
  if (res.status === 423) throw new Error('Paused. Resume to give the team new work.')
  if (!res.ok) throw new Error(json.error ?? 'That didn’t go through. Try again.')
}

export function TaskRow({ t }: { t: TaskView }) {
  const router = useRouter()
  const id = useId()
  const [open, setOpen] = useState(false)
  const [moving, setMoving] = useState(false)
  const [to, setTo] = useState(t.exec)
  const [busy, setBusy] = useState(false)
  const who = seatName(t.exec) ?? t.exec
  const from = t.origin !== 'founder' ? seatName(t.origin) : null

  async function run(body: Record<string, unknown>, ok: string) {
    setBusy(true)
    try {
      await act(t.id, body)
      toast.success(ok)
      setMoving(false)
      router.refresh()
    } catch (err) {
      toast.error((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="space-y-2 rounded-xl border border-mk-line bg-mk-card px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 flex-1 text-mk-text [overflow-wrap:anywhere]">{t.task}</p>
        <StatusWordChip word={taskWord(t.status)} />
      </div>
      <p className="text-sm text-mk-muted">
        {who}{t.product ? ` · ${t.product}` : ' · all products'}{from ? ` · passed on by ${from}` : ''}{t.status === 'queued' ? ' · waiting its turn' : t.status === 'cancelled' ? ' · cancelled' : ''}
      </p>
      {t.result_summary && <p className="text-sm text-mk-body">{t.result_summary}</p>}
      {t.error_message && t.status !== 'done' && <p className="text-sm text-mk-bad">{t.error_message}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {t.deliverable && (
          <button type="button" className={`${small} gap-1 text-mk-accent-soft hover:bg-mk-line`} aria-expanded={open} aria-controls={`${id}-result`} onClick={() => setOpen(!open)}>
            {open ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
            {open ? 'Hide the result' : 'Show the result'}
          </button>
        )}
        {(t.status === 'failed' || t.status === 'cancelled' || t.status === 'cannot_do') && (
          <button type="button" className={`${small} border border-mk-control-line text-mk-text hover:bg-mk-line`} disabled={busy} onClick={() => run({ action: 'retry' }, 'Running it again')}>Try again</button>
        )}
        {t.status !== 'running' && t.status !== 'in_review' && t.status !== 'done' && t.status !== 'rejected' && !moving && (
          <button type="button" className={`${small} text-mk-body hover:bg-mk-line hover:text-mk-text`} disabled={busy} onClick={() => { setTo(t.exec); setMoving(true) }}>Give it to someone else</button>
        )}
      </div>

      {moving && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); if (to !== t.exec) run({ action: 'reroute', exec: to }, `Moved to ${seatName(to) ?? to}`) }}>
          <div>
            <label htmlFor={`${id}-to`} className="mb-1 block text-sm font-medium text-mk-text">Give it to</label>
            <select id={`${id}-to`} value={to} onChange={e => setTo(e.target.value)}
              className={`rounded-lg border border-mk-control-line bg-mk-bg px-2.5 py-1.5 text-sm text-mk-text ${focus}`}>
              {Object.keys(EXEC_LABELS).filter(k => !RETIRED_SEAT_KEYS.includes(k)).map(k => <option key={k} value={k}>{seatName(k) ?? EXEC_LABELS[k]}</option>)}
            </select>
          </div>
          <button type="submit" disabled={busy || to === t.exec} className={`${small} bg-mk-accent-strong font-medium text-white hover:opacity-90 disabled:opacity-50`}>Move</button>
          <button type="button" onClick={() => setMoving(false)} className={`${small} text-mk-body hover:bg-mk-line hover:text-mk-text`}>Cancel</button>
        </form>
      )}

      {open && t.deliverable && (
        <pre id={`${id}-result`} className="whitespace-pre-wrap border-t border-mk-line pt-2 font-sans text-sm leading-relaxed text-mk-body">{t.deliverable}</pre>
      )}
    </article>
  )
}
