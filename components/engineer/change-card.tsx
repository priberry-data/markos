'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { BUTTON_LABELS, ENGINEERING_SAYS, INCLUDE_NOTE, NOTE_LABEL, POINTS_LABEL, READ_IT_WORDS, type CardButton } from '@/lib/ui/code-change'
import { PASTED_INPUTS } from '@/lib/ui/ask-paste'

// Slice 7b-2 (D93, D104): the buttons on an AI Engineer change's card, and "Have the AI Engineer
// try it" on a write_code gap card. Each is one founder click on one change: Start goes to the one
// Start route (app/api/engineer/start), the rest to the change's own route. Nothing typed here
// becomes an instruction: the words are yours from the Ask bar or the issue form.

const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent'
const primary = cn(btn, 'bg-mk-accent-strong font-medium text-white hover:opacity-90')
const plain = cn(btn, 'border border-mk-control-line text-mk-text hover:bg-mk-line')
const quiet = cn(btn, 'text-mk-body hover:bg-mk-line hover:text-mk-text')

async function post(url: string, body: Record<string, unknown>): Promise<{ ok: boolean; error?: string; stopped?: boolean; number?: number }> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const json = await res.json().catch(() => ({})) as { error?: string; stopped?: boolean; number?: number }
  if (res.status === 423) return { ok: false, error: 'Paused. Resume to give the team new work.' }
  return res.ok ? { ok: true, stopped: json.stopped, number: json.number } : { ok: false, error: json.error ?? 'That didn’t go through. Try again.' }
}

const ACTION: Partial<Record<CardButton, string>> = { run_now: 'run-now', open_pr: 'open-pr', stop: 'stop', no: 'no', start_again: 'start-again' }

/**
 * The card's buttons. 7b-3: Open pull request (with "Include its note" when the AI Engineer left
 * one: unticked, the note stays out), and the open pull request's link on GitHub. There is no
 * merge button: you merge on GitHub.
 */
export function ChangeActions({ changeId, source, buttons, title, link, note, points, readIt, products, productId }: {
  changeId: string; source: string; buttons: CardButton[]; title: string; link?: string | null; note?: string | null
  /** Review 7b-3, S4: Engineering's points, which go in with the note only when ticked. */
  points?: string[]
  /** Review 7b-3, S1 (D96): a change to MarkOS's own core; Open pull request waits for "I read it". */
  readIt?: boolean
  /** 7b-3: a waiting card's products with a code folder (two or more), and the one it would use. */
  products?: Array<{ id: string; name: string }>; productId?: string | null
}) {
  const router = useRouter()
  const [busy, setBusy] = useState<CardButton | null>(null)
  const [withNote, setWithNote] = useState(false)
  const [typed, setTyped] = useState('')
  const [product, setProduct] = useState(productId ?? products?.[0]?.id ?? '')
  async function click(b: CardButton) {
    if (b === 'see') { router.push(`/team/ai_engineer/change/${changeId}`); return }
    setBusy(b)
    try {
      const r = b === 'start'
        ? await post('/api/engineer/start', { source: source === 'suggestion' ? 'suggestion' : 'ask', changeId, ...(products?.length ? { productId: product } : {}) })
        : await post(`/api/engineer/${changeId}`, { action: ACTION[b], ...(b === 'open_pr' ? { includeNote: withNote, ...(readIt ? { readIt: typed } : {}) } : {}) })
      if (!r.ok) { toast.error(r.error!); router.refresh(); return }
      // Stop answers whether a run was there to stop (it may have just ended).
      if (b === 'stop' && r.stopped === false) { toast.info('It wasn’t running any more.'); router.refresh(); return }
      toast.success(b === 'start' || b === 'start_again' ? 'Started. It runs tonight as the last step, or now with Run now.' : b === 'run_now' ? 'The AI Engineer is on it.' : b === 'stop' ? 'Stopped.'
        : b === 'open_pr' ? `Pull request #${r.number ?? ''} is open on GitHub. Read it and merge it there.` : 'Done. Its copy is gone.')
      router.refresh()
    } finally { setBusy(null) }
  }
  const canOpen = buttons.includes('open_pr')
  return (
    <div className="space-y-2">
      {canOpen && (note || !!points?.length) && (
        <div className="space-y-1 text-sm">
          <label className="flex items-center gap-2 text-mk-body">
            <input type="checkbox" checked={withNote} onChange={e => setWithNote(e.target.checked)} />
            {INCLUDE_NOTE}
          </label>
          {withNote && note && (
            <figure className="space-y-1">
              <figcaption className="text-mk-muted">{NOTE_LABEL}</figcaption>
              <blockquote className="whitespace-pre-wrap rounded-xl border border-mk-line bg-mk-bg px-3 py-2 text-mk-body">{note}</blockquote>
            </figure>
          )}
          {withNote && !!points?.length && (
            <figure className="space-y-1">
              <figcaption className="text-mk-muted">{POINTS_LABEL}</figcaption>
              <blockquote className="whitespace-pre-wrap rounded-xl border border-mk-line bg-mk-bg px-3 py-2 text-mk-body">{points.join('\n')}</blockquote>
            </figure>
          )}
        </div>
      )}
      {canOpen && readIt && (
        <label className="flex flex-wrap items-center gap-2 text-sm text-mk-body">Type “{READ_IT_WORDS}” to open its pull request
          <input value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off" className="rounded-lg border border-mk-control-line bg-mk-bg px-2 py-1" />
        </label>
      )}
      {buttons.includes('start') && products && products.length > 1 && (
        <label className="flex items-center gap-2 text-sm text-mk-body">Which product’s code
          <select value={product} onChange={e => setProduct(e.target.value)} className="rounded-lg border border-mk-control-line bg-mk-bg px-2 py-1">
            {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      <div role="group" aria-label={`Your answer: ${title}`} className="flex flex-wrap items-center gap-2">
        {buttons.map((b, i) => (
          <button key={b} type="button" className={i === 0 ? primary : b === 'no' ? quiet : plain} disabled={busy !== null || (b === 'open_pr' && readIt === true && typed.trim().toLowerCase() !== READ_IT_WORDS.toLowerCase())} onClick={() => click(b)}>{BUTTON_LABELS[b]}</button>
        ))}
        {link && <a href={link} target="_blank" rel="noopener noreferrer" className={plain}>See it on GitHub</a>}
      </div>
    </div>
  )
}

/** Engineering's words on a suggestion card: quoted and marked. */
export function EngineeringQuote({ text }: { text: string }) {
  return (
    <figure className="space-y-1">
      <figcaption className="text-sm text-mk-muted">{ENGINEERING_SAYS}</figcaption>
      <blockquote className="whitespace-pre-wrap rounded-xl border border-mk-line bg-mk-bg px-3 py-2 text-sm text-mk-body">{text}</blockquote>
    </figure>
  )
}

/** "Have the AI Engineer try it" on an unmarked write_code gap card. */
export function EngineerGapButton({ gapId }: { gapId: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  async function click() {
    setBusy(true)
    try {
      const r = await post('/api/engineer/start', { source: 'gap', gapId })
      if (!r.ok) { toast.error(r.error!); return }
      toast.success('Started. It runs tonight as the last step, or now with Run now.')
      router.refresh()
    } finally { setBusy(false) }
  }
  return <button type="button" className={plain} disabled={busy} onClick={click}>Have the AI Engineer try it</button>
}

/**
 * "Ask the AI Engineer" on an issue: your own sentence, the page, what should happen. Anything
 * pasted or dropped into the form is noted and sent as `pasted`, and the server refuses it (review
 * 7b-2, S7): the issue's text sits right above, and only words you typed are an instruction.
 */
export function AskEngineerForm({ issueId, pages }: { issueId: string; pages: string[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [pasted, setPasted] = useState(false)
  const [key, setKey] = useState(0)
  const marks = {
    onPaste: () => setPasted(true),
    onDrop: () => setPasted(true),
    onInput: (e: React.FormEvent) => { const t = (e.nativeEvent as InputEvent).inputType; if (t && PASTED_INPUTS.has(t)) setPasted(true) },
  }
  function clear() { setPasted(false); setKey(k => k + 1) }
  async function submit(form: FormData) {
    setBusy(true)
    try {
      const r = await post('/api/engineer/start', { source: 'issue', issueId, words: form.get('words'), page: form.get('page'), expected: form.get('expected'), pasted })
      if (!r.ok) { toast.error(r.error!); return }
      toast.success('Started. It runs tonight as the last step, or now with Run now in Needs you.')
      router.refresh()
    } finally { setBusy(false) }
  }
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-mk-body">Ask the AI Engineer</summary>
      <form key={key} action={submit} className="mt-2 space-y-2">
        <label className="block">In your own words, what should change?
          <textarea name="words" required rows={2} {...marks} className="mt-1 block w-full rounded-lg border border-mk-control-line bg-mk-bg px-2 py-1" />
        </label>
        <label className="block">Which page
          <select name="page" className="mt-1 block w-full rounded-lg border border-mk-control-line bg-mk-bg px-2 py-1">
            <option value="">Not one page</option>
            {pages.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label className="block">What should happen
          <input name="expected" {...marks} className="mt-1 block w-full rounded-lg border border-mk-control-line bg-mk-bg px-2 py-1" />
        </label>
        {pasted && (
          <p className="text-mk-body" role="status">
            Pasted text can’t be an instruction for the AI Engineer.{' '}
            <button type="button" onClick={clear} className="underline">Clear the form and type it in your own words</button>
          </p>
        )}
        <p className="text-mk-muted">The issue’s own text goes with it as outside text: the AI Engineer reads it, but follows only your words.</p>
        <button type="submit" className={plain} disabled={busy}>Ask the AI Engineer</button>
      </form>
    </details>
  )
}

