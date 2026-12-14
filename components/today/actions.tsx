'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { ASK_EVENT, askFill, type AskEventDetail } from '@/lib/ui/keys'
import { askHref } from '@/lib/ui/route-map'

// The verbs on Needs-you items. Each is one click on one item; the server reads the
// decision back from its row (a clarify answer is sent as its index, never its text), so
// nothing typed here becomes an instruction except through the Ask bar (Edit). A decision built
// from a customer's words or pasted text takes no one-click answer: its button fills the Ask bar
// with the text marked as pasted, so sending it unchanged still runs as pasted work.

const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'
const primary = cn(btn, 'bg-mk-accent-strong font-medium text-white hover:opacity-90')
const plain = cn(btn, 'border border-mk-control-line text-mk-text hover:bg-mk-line')
const quiet = cn(btn, 'text-mk-body hover:bg-mk-line hover:text-mk-text')

type Verb = 'approve' | 'not_now' | 'no' | 'seen'

function useAnswer(itemKey: string) {
  const router = useRouter()
  const [busy, setBusy] = useState<Verb | null>(null)
  async function answer(verb: Verb, option?: number | string) {
    setBusy(verb)
    try {
      const res = await fetch('/api/needs-you', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(option === undefined ? { key: itemKey, verb } : { key: itemKey, verb, option }) })
      const json = await res.json().catch(() => ({})) as { error?: string; directiveId?: string; already?: boolean; gone?: boolean; did?: string; seat?: string; queued?: boolean; until?: string; days?: number }
      if (res.status === 423) { toast.error('Paused. Resume to give the team new work.'); return }
      if (!res.ok) { toast.error(json.error ?? 'That didn’t go through. Try again.'); return }
      // A day-14 card that outlived its trial (6a review): cleared, and nothing changed.
      if (json.gone) {
        toast.success('That trial had already ended, so the card was cleared. Nothing changed.')
      } else if (verb === 'approve' && json.directiveId) {
        const id = json.directiveId
        toast.success('Approved. The team is on it.', { action: { label: 'See it in Asks', onClick: () => router.push(askHref(id)) } })
      } else if (verb === 'approve' && json.queued) {
        toast.success('Approved. Two roles are on trial, so a Start card waits in Needs you.')
      } else if (verb === 'approve' && json.seat && option === undefined) {
        toast.success('Added to the team. Its trial of 14 full nights has started.')
      } else if (verb === 'approve' && json.seat) {
        toast.success(option === 'keep' ? 'Kept. The trial is over.' : option === 'extend' ? 'Extended by 7 full nights.' : 'Retired. Its words went back.')
      } else if (verb === 'approve' && json.did) {
        toast.success(json.did === 'draft' ? 'The draft is ready. It’s on the ask, nothing was sent.'
          : json.did === 'fix' ? 'Done. The rest is with you.'
          : 'Added to your to-dos.')
      } else if (verb === 'not_now' && json.days) {
        toast.success(`Hidden for ${json.days} days`)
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

export { askFill }

function fillAskBar(detail: AskEventDetail, tainted: boolean) {
  window.dispatchEvent(new CustomEvent<AskEventDetail>(ASK_EVENT, { detail: askFill(detail, tainted) }))
}

/** What a marked decision's button says: no one-click answer, only your own words. */
export const WRITE_IT = 'Write it in the Ask bar'

/**
 * A hire proposal (6a-3): Approve (or Start, for one that waited for a trial place) · Not now ·
 * No. A planned role has no Approve. No Edit: the roles are fixed.
 */
export function HireActions({ itemKey, title, planned = false, start = false, blocked = false }: { itemKey: string; title: string; planned?: boolean; start?: boolean; blocked?: boolean }) {
  const { busy, answer } = useAnswer(itemKey)
  return (
    <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
      {planned
        ? <span className="text-sm text-mk-muted">Planned · in a later release</span>
        // The AI Engineer (7b-1, D89): Approve appears only when every check above passed.
        : blocked
        ? <span className="text-sm text-mk-muted">Approve appears when every check above passes</span>
        : <button type="button" className={primary} disabled={busy !== null} onClick={() => answer('approve')}>{busy === 'approve' && <Dot />}{start ? 'Start' : 'Approve'}</button>}
      <button type="button" className={plain} disabled={busy !== null} onClick={() => answer('not_now')}>{busy === 'not_now' && <Dot />}Not now</button>
      {!start && <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('no')}>{busy === 'no' && <Dot />}No</button>}
    </div>
  )
}

/** The day-14 card (6a-3): Keep · Extend · Retire. Nothing happens until you click one. */
export function TrialActions({ itemKey, title, extended = false }: { itemKey: string; title: string; extended?: boolean }) {
  const { busy, answer } = useAnswer(itemKey)
  return (
    <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
      <button type="button" className={primary} disabled={busy !== null} onClick={() => answer('approve', 'keep')}>{busy === 'approve' && <Dot />}Keep</button>
      {!extended && <button type="button" className={plain} disabled={busy !== null} onClick={() => answer('approve', 'extend')}>Extend</button>}
      <button type="button" className={plain} disabled={busy !== null} onClick={() => answer('approve', 'retire')}>Retire</button>
    </div>
  )
}

/** Approve · Edit · Not now · No, on a decision from the morning brief. */
export function DecisionActions({ itemKey, recommendation, exec, question, tainted = false }: { itemKey: string; recommendation: string; exec: string | null; question: string; tainted?: boolean }) {
  const { busy, answer } = useAnswer(itemKey)
  // Your version keeps the question, so the seat knows what it decides (Approve sends the same framing).
  const edit = () => fillAskBar({ text: editAsk(question, recommendation), exec, markKey: itemKey }, tainted)
  return (
    <div role="group" aria-label={`Your answer: ${question}`} className="flex flex-wrap items-center gap-2">
      {tainted
        ? <button type="button" className={primary} disabled={busy !== null} onClick={edit}>{WRITE_IT}</button>
        : !recommendation.trim()
          // Nothing recommended: there is nothing to approve, only your answer.
          ? <button type="button" className={primary} disabled={busy !== null} onClick={edit}>Answer in the Ask bar</button>
          : <>
          <button type="button" className={primary} disabled={busy !== null} onClick={() => answer('approve')}>{busy === 'approve' && <Dot />}Approve</button>
          <button type="button" className={plain} disabled={busy !== null} onClick={edit}>Edit</button>
        </>}
      <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('not_now')}>{busy === 'not_now' && <Dot />}Not now</button>
      <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('no')}>{busy === 'no' && <Dot />}No</button>
    </div>
  )
}

/** What Edit puts in the Ask bar: the question and the recommendation, ready to change. */
export function editAsk(question: string, recommendation: string): string {
  return recommendation.trim() ? `About “${question}”: ${recommendation}` : `About “${question}”: `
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

/**
 * The Chief of Staff's one question before routing: its answers as buttons (each sends its
 * index), Write your own (the Ask bar answers the ask), Not now and No. A marked question's
 * answers fill the Ask bar marked as pasted instead of sending.
 */
export function ClarifyActions({ itemKey, directiveId, title, options = [], tainted = false }: { itemKey: string; directiveId: string; title: string; options?: string[]; tainted?: boolean }) {
  const { busy, answer } = useAnswer(itemKey)
  const fill = (text = '') => fillAskBar({ text, exec: null, answers: directiveId }, tainted && text !== '')
  return (
    <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
      {options.map((o, i) => (
        <button key={i} type="button" className={i === 0 ? primary : plain} disabled={busy !== null}
          onClick={() => (tainted ? fill(o) : answer('approve', i))}>{busy === 'approve' && <Dot />}{o}</button>
      ))}
      <button type="button" className={options.length ? quiet : plain} disabled={busy !== null} onClick={() => fill()}>{options.length ? 'Write your own' : 'Answer'}</button>
      <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('not_now')}>{busy === 'not_now' && <Dot />}Not now</button>
      <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('no')}>{busy === 'no' && <Dot />}No</button>
    </div>
  )
}

/**
 * A card for work nobody on the team can do. Its options come from the server, fixed by code
 * (lib/company/gaps.ts gapOptions); each sends its key, never its index or text. With a written fix, the fix shows with a
 * Copy button. A marked card has no options: only your own words in the Ask bar, Not now and No.
 */
export function GapActions({ itemKey, title, options = [], optionKeys = [], fix, directiveId = null, tainted = false }: { itemKey: string; title: string; options?: string[]; optionKeys?: string[]; fix?: string; directiveId?: string | null; tainted?: boolean }) {
  const { busy, answer } = useAnswer(itemKey)
  const write = () => fillAskBar({ text: tainted ? title : '', exec: null, markKey: itemKey, threadId: directiveId }, tainted)
  async function copy() {
    try {
      await navigator.clipboard.writeText(fix ?? '')
      toast.success('Copied')
    } catch {
      toast.error('Couldn’t copy. Select the text and copy it yourself.')
    }
  }
  return (
    <div className="w-full space-y-3">
      {fix && !tainted && (
        <div className="space-y-2">
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-xl border border-mk-line bg-mk-bg px-3 py-2 text-sm text-mk-body">{fix}</pre>
          <button type="button" className={plain} onClick={copy}>Copy the fix</button>
        </div>
      )}
      <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
        {tainted
          ? <button type="button" className={primary} disabled={busy !== null} onClick={write}>{WRITE_IT}</button>
          : options.map((o, i) => optionKeys[i] && (
            <button key={optionKeys[i]} type="button" className={i === 0 ? primary : plain} disabled={busy !== null}
              onClick={() => answer('approve', optionKeys[i])}>{busy === 'approve' && <Dot />}{o}</button>
          ))}
        <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('not_now')}>{busy === 'not_now' && <Dot />}Not now</button>
        <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('no')}>{busy === 'no' && <Dot />}No</button>
      </div>
    </div>
  )
}

/**
 * A health card (Slice 4b-4). A seat the seat breaker turned off: Turn it back on (Settings runs
 * the full-size Test on its AI first; a failing Test leaves it off), Use another AI (Settings,
 * where each seat's AI and its price are), Not now. A model whose answers weren't usable: Open
 * Your AI, Not now. Nothing here changes anything without the click.
 */
export function HealthActions({ itemKey, title, seat, href }: { itemKey: string; title: string; seat: string | null; href: string }) {
  const router = useRouter()
  const { busy, answer } = useAnswer(itemKey)
  const [testing, setTesting] = useState(false)
  async function turnOn() {
    setTesting(true)
    try {
      const res = await fetch('/api/settings/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clearTrip: seat }) })
      const json = await res.json().catch(() => ({})) as { error?: string }
      if (!res.ok) { toast.error(json.error ?? 'That didn’t go through. Try again.'); return }
      toast.success('The Test passed. It’s back on.')
      router.refresh()
    } catch {
      toast.error('MarkOS didn’t answer. Is it still running?')
    } finally {
      setTesting(false)
    }
  }
  const off = busy !== null || testing
  return (
    <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
      {seat
        ? <>
            <button type="button" className={primary} disabled={off} onClick={turnOn}>{testing && <Dot />}{testing ? 'Running the Test' : 'Turn it back on'}</button>
            <Link href={href} className={plain}>Use another AI</Link>
          </>
        : <Link href={href} className={plain}>Open Your AI</Link>}
      <button type="button" className={quiet} disabled={off} onClick={() => answer('not_now')}>{busy === 'not_now' && <Dot />}Not now</button>
    </div>
  )
}

/** A draft the Chief of Staff prepared for a gap, on its ask: the text and a Copy button. Nothing was sent. */
export function GapDraft({ draft }: { draft: string }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(draft)
      toast.success('Copied')
    } catch {
      toast.error('Couldn’t copy. Select the text and copy it yourself.')
    }
  }
  return (
    <div className="space-y-2">
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-xl border border-mk-line bg-mk-bg px-3 py-2 text-sm text-mk-body">{draft}</pre>
      <button type="button" className={plain} onClick={copy}>Copy the draft</button>
    </div>
  )
}

/** A question a finished ask left open: Edit (answer it in the Ask bar, in that ask's thread), Not now, No. */
export function QuestionActions({ itemKey, exec, title, directiveId = null, tainted = false, options = [], recommended = null }: { itemKey: string; exec: string | null; title: string; directiveId?: string | null; tainted?: boolean; options?: string[]; recommended?: number | null }) {
  const { busy, answer } = useAnswer(itemKey)
  const edit = (text = tainted ? title : '') => fillAskBar({ text, exec, markKey: itemKey, threadId: directiveId }, tainted)
  // A seat's decision (5a-1): each option is a button, the recommended one first in weight. A
  // marked one only fills the Ask bar, marked, to send in your own words.
  const first = recommended !== null && recommended >= 0 && recommended < options.length ? recommended : 0
  return (
    <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
      {options.map((o, i) => (
        <button key={i} type="button" className={i === first ? primary : plain} disabled={busy !== null}
          onClick={() => (tainted ? edit(o) : answer('approve', i))}>{busy === 'approve' && <Dot />}{o}</button>
      ))}
      <button type="button" className={options.length ? quiet : plain} disabled={busy !== null} onClick={() => edit()}>{tainted ? WRITE_IT : options.length ? 'Write your own' : 'Edit'}</button>
      <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('not_now')}>{busy === 'not_now' && <Dot />}Not now</button>
      <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('no')}>{busy === 'no' && <Dot />}No</button>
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

/** The scorecard's draft (6a-5): Approve · No. */
export function ScorecardActions({ itemKey, title }: { itemKey: string; title: string }) {
  const { busy, answer } = useAnswer(itemKey)
  return (
    <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
      <button type="button" className={primary} disabled={busy !== null} onClick={() => answer('approve')}>{busy === 'approve' && <Dot />}Approve</button>
      <button type="button" className={quiet} disabled={busy !== null} onClick={() => answer('no')}>{busy === 'no' && <Dot />}No</button>
    </div>
  )
}

/**
 * What the team remembers (7c-4, D109): Apply · Not now. Apply sends the card's version, so only
 * the changes on screen are applied; a card that is out of date is refused, and the page reloads
 * to show the changes as they are now.
 */
export function MemoryActions({ itemKey, title, version }: { itemKey: string; title: string; version: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState<'approve' | 'not_now' | null>(null)
  async function answer(verb: 'approve' | 'not_now') {
    setBusy(verb)
    try {
      const res = await fetch('/api/needs-you', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(verb === 'approve' ? { key: itemKey, verb, option: version } : { key: itemKey, verb }) })
      const json = await res.json().catch(() => ({})) as { error?: string; already?: boolean }
      if (!res.ok) {
        toast.error(json.error ?? 'That didn’t go through. Try again.')
        if (res.status === 409 || res.status === 404) router.refresh()
        return
      }
      toast.success(verb === 'not_now' ? 'Hidden until next week’s card' : json.already ? 'Already applied' : 'Applied. Each role’s room shows what it remembers.')
      router.refresh()
    } catch {
      toast.error('MarkOS didn’t answer. Is it still running?')
    } finally {
      setBusy(null)
    }
  }
  return (
    <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
      <button type="button" className={primary} disabled={busy !== null} onClick={() => answer('approve')}>{busy === 'approve' && <Dot />}Apply</button>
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
