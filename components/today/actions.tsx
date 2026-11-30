'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { ASK_EVENT, type AskEventDetail } from '@/lib/ui/keys'
import { askHref } from '@/lib/ui/route-map'

// The verbs on Needs-you items. Each is one click on one item; the server reads the
// decision back from the brief, so nothing typed here becomes an instruction except
// through the Ask bar (Edit).

const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'
const primary = cn(btn, 'bg-mk-accent-strong font-medium text-white hover:opacity-90')
const plain = cn(btn, 'border border-mk-control-line text-mk-text hover:bg-mk-line')
const quiet = cn(btn, 'text-mk-body hover:bg-mk-line hover:text-mk-text')

type Verb = 'approve' | 'not_now' | 'no' | 'seen'

function useAnswer(itemKey: string) {
  const router = useRouter()
  const [busy, setBusy] = useState<Verb | null>(null)
  async function answer(verb: Verb) {
    setBusy(verb)
    try {
      const res = await fetch('/api/needs-you', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: itemKey, verb }) })
      const json = await res.json().catch(() => ({})) as { error?: string; directiveId?: string; already?: boolean }
      if (res.status === 423) { toast.error('Paused. Resume to give the team new work.'); return }
      if (!res.ok) { toast.error(json.error ?? 'That didn’t go through. Try again.'); return }
      if (verb === 'approve' && json.directiveId) {
        const id = json.directiveId
        toast.success('Approved. The team is on it.', { action: { label: 'See it in Asks', onClick: () => router.push(askHref(id)) } })
      } else if (verb === 'not_now') {
        toast.success('Hidden until tomorrow morning')
      } else if (verb === 'no') {
        toast.success('Declined. It won’t come back.')
      } else if (verb === 'seen') {
        toast.success('Got it')
      }
      router.refresh()
    } catch {
      toast.error('MarkOS didn’t answer. Is it still running?')
    } finally {
      setBusy(null)
    }
  }
  return { busy, answer }
}

const Dot = () => <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current mk-breathe" />

/** Approve · Edit · Not now · No, on a decision from the morning brief. */
export function DecisionActions({ itemKey, recommendation, exec, question }: { itemKey: string; recommendation: string; exec: string | null; question: string }) {
  const { busy, answer } = useAnswer(itemKey)
  // Your version keeps the question, so the seat knows what it decides (Approve sends the same framing).
  const edit = () => window.dispatchEvent(new CustomEvent<AskEventDetail>(ASK_EVENT, { detail: { text: editAsk(question, recommendation), exec, markKey: itemKey } }))
  return (
    <div role="group" aria-label={`Your answer: ${question}`} className="flex flex-wrap items-center gap-2">
      <button type="button" className={primary} disabled={busy !== null} onClick={() => answer('approve')}>{busy === 'approve' && <Dot />}Approve</button>
      <button type="button" className={plain} disabled={busy !== null} onClick={edit}>Edit</button>
      <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('not_now')}>{busy === 'not_now' && <Dot />}Not now</button>
      <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('no')}>{busy === 'no' && <Dot />}No</button>
    </div>
  )
}

/** What Edit puts in the Ask bar: the question and the recommendation, ready to change. */
export function editAsk(question: string, recommendation: string): string {
  return `About “${question}”: ${recommendation}`
}

/** Got it, on a warning (a post that couldn't go out, approvals that expired, a failed run). */
export function WarningActions({ itemKey, title }: { itemKey: string; title: string }) {
  const { busy, answer } = useAnswer(itemKey)
  return (
    <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
      <button type="button" className={plain} disabled={busy !== null} onClick={() => answer('seen')}>{busy === 'seen' && <Dot />}Got it</button>
    </div>
  )
}

/** Answer · Not now, on an ask your Chief of Staff needs one answer to. */
export function ClarifyActions({ itemKey, directiveId, title }: { itemKey: string; directiveId: string; title: string }) {
  const { busy, answer } = useAnswer(itemKey)
  const fill = () => window.dispatchEvent(new CustomEvent<AskEventDetail>(ASK_EVENT, { detail: { text: '', exec: null, answers: directiveId } }))
  return (
    <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
      <button type="button" className={plain} disabled={busy !== null} onClick={fill}>Answer</button>
      <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('not_now')}>{busy === 'not_now' && <Dot />}Not now</button>
    </div>
  )
}

/** Not now, on a setup card. */
export function SetupActions({ itemKey, title }: { itemKey: string; title: string }) {
  const { busy, answer } = useAnswer(itemKey)
  return (
    <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
      <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('not_now')}>{busy === 'not_now' && <Dot />}Not now</button>
    </div>
  )
}

/** Done · Not now, on one of your own to-dos. */
export function TodoActions({ itemKey, taskId, title }: { itemKey: string; taskId: string; title: string }) {
  const router = useRouter()
  const { busy, answer } = useAnswer(itemKey)
  const [done, setDone] = useState(false)
  async function markDone() {
    setDone(true)
    try {
      const res = await fetch(`/api/tasks/${taskId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'done' }) })
      if (!res.ok) { toast.error('That didn’t go through. Try again.'); return }
      toast.success('Done')
      router.refresh()
    } finally {
      setDone(false)
    }
  }
  return (
    <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
      <button type="button" className={plain} disabled={done || busy !== null} onClick={markDone}>{done && <Dot />}Done</button>
      <button type="button" className={quiet} disabled={done || busy !== null} onClick={() => answer('not_now')}>{busy === 'not_now' && <Dot />}Not now</button>
    </div>
  )
}
