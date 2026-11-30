'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowUp, Mic, MicOff, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { EXEC_LABELS } from '@/lib/engine/execs/people'
import { seatName } from '@/lib/ui/seats'
import { ASK_BAR_ID, ASK_EVENT, type AskEventDetail } from '@/lib/ui/keys'
import { askHref } from '@/lib/ui/route-map'
import { askBody, hasPasted, nextRanges, threadFromPath, type Range } from '@/lib/ui/ask-paste'
import { DICTATION_LANGS, useDictation } from '@/components/execs/use-dictation'

// The Ask bar: the one place to give the team work, on top of every screen.
// Enter sends, Shift+Enter adds a line, "/" focuses it from anywhere, Escape leaves it.
// Nothing is sent anywhere while you type: the only request is the send itself. The line under
// it (about how many AI calls an ask takes) comes from the page, computed once per request.
// Pasted or dropped text is marked as you paste it, and stays marked through later edits.

const MAX_HEIGHT = 160

/** Said while the bar holds pasted text. */
export const PASTED_CHIP = 'Part of this was pasted · the team will work on it without your files, the web or private numbers'
/** The pasted chip's ×: it empties the bar, the only way (besides sending) to drop the mark. */
export const CLEAR_PASTED = 'Clear the bar to start again in your own words'

export function AskBar({ price = null }: { price?: { line: string; detail: string } | null }) {
  const router = useRouter()
  const pathname = usePathname()
  const [text, setText] = useState('')
  const [exec, setExec] = useState<string | null>(null)
  // Edit on a Needs-you decision: which item this ask answers.
  const [markKey, setMarkKey] = useState<string | null>(null)
  // "Answer" on an ask that needs one: which ask this answers.
  const [answers, setAnswers] = useState<string | null>(null)
  // Filled from a marked decision or ask: everything in the bar is sent as pasted until you clear it.
  const [allPasted, setAllPasted] = useState(false)
  // What was pasted or dropped in, as character ranges of the text.
  const [ranges, setRanges] = useState<Range[]>([])
  // The thread a reply goes to: from a Reply button, else the ask page you're on (until ×).
  const [eventThread, setEventThread] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const pathThread = threadFromPath(pathname)
  const threadId = eventThread ?? (pathThread && pathThread !== dismissed ? pathThread : null)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  // A paste (with the selection it replaces) or a drop that is about to land.
  const before = useRef<{ kind: 'paste'; start: number; end: number } | { kind: 'drop' } | null>(null)
  const dictation = useDictation(t => setText(prev => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${t}`))
  const { listening, interim, lang, setLang } = dictation
  const shown = interim ? `${text}${text ? ' ' : ''}${interim}` : text

  // Grow with the text, up to a few lines.
  useEffect(() => {
    const el = box.current
    if (!el) return
    // Empty: one line (the placeholder must not count toward the height).
    if (!shown) { el.style.height = ''; el.style.overflowY = 'hidden'; return }
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden'
  }, [shown])

  // Other pages fill the bar (Reply in this thread, Edit on a decision) with a CustomEvent.
  useEffect(() => {
    function onAsk(e: Event) {
      const d = (e as CustomEvent<AskEventDetail>).detail ?? {}
      // The pasted mark follows the text: a fill that leaves the words in place keeps it.
      if (typeof d.text === 'string') { setText(d.text); setAllPasted(d.pasted === 'all'); setRanges([]) }
      setExec(d.exec && d.exec in EXEC_LABELS ? d.exec : null)
      setMarkKey(typeof d.markKey === 'string' ? d.markKey : null)
      setAnswers(typeof d.answers === 'string' ? d.answers : null)
      setEventThread(typeof d.threadId === 'string' ? d.threadId : null)
      box.current?.focus()
    }
    window.addEventListener(ASK_EVENT, onAsk)
    return () => window.removeEventListener(ASK_EVENT, onAsk)
  }, [])

  function clear() {
    setMarkKey(null); setAnswers(null); setAllPasted(false); setRanges([])
  }

  /** Every change to the text moves the pasted ranges; a paste, drop, undo or redo adds one. */
  function onText(el: HTMLTextAreaElement, inputType: string | undefined) {
    const value = el.value
    const caret = el.selectionStart ?? value.length
    const b = before.current
    before.current = null
    setRanges(r => nextRanges(r, {
      before: shown, after: value, caret: b?.kind === 'drop' ? el.selectionEnd ?? caret : caret, inputType,
      paste: b?.kind === 'paste' ? b : null, dropped: b?.kind === 'drop',
    }))
    setText(value)
    // An empty box drops what the draft was for, never its pasted mark (undo can bring the text back).
    if (!value) { setMarkKey(null); setAnswers(null) }
  }

  /** The Clear button: a fresh, empty draft with nothing marked. */
  function clearAll() {
    setText('')
    clear()
    box.current?.focus()
  }

  async function send() {
    if (!shown.trim() || busy) return
    dictation.stop()
    setBusy(true)
    try {
      // The text as it is (the server trims it and moves the ranges to match).
      const body = askBody({ text: shown, exec, answers, threadId: answers ? null : threadId, ranges, allPasted })
      const res = await fetch('/api/directives', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json().catch(() => ({})) as { id?: string; error?: string }
      if (res.status === 423) { toast.error('Paused. Resume to give the team new work.'); return }
      if (!res.ok || !json.id) { toast.error(json.error ?? 'That didn’t send. Try again.'); return }
      const id = json.id
      if (markKey) {
        // The decision you edited leaves Needs you; your version is the ask that was just sent.
        await fetch('/api/needs-you', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: markKey, verb: 'edit', directiveId: id }) }).catch(() => null)
      }
      toast.success(exec ? `Sent to ${seatName(exec)}` : 'Sent. Your Chief of Staff is passing it to the right person.', {
        action: { label: 'See it in Asks', onClick: () => router.push(askHref(id)) },
      })
      setText('')
      setExec(null)
      clear()
      setEventThread(null)
      router.refresh()
    } catch {
      toast.error('MarkOS didn’t answer. Is it still running?')
    } finally {
      setBusy(false)
      // Keyboard focus stays in the bar, ready for the next ask.
      box.current?.focus()
    }
  }

  return (
    <form data-surface="ask-bar" aria-label="Ask your team" onSubmit={e => { e.preventDefault(); send() }}
      className={cn('flex flex-wrap items-start gap-2 rounded-2xl border bg-mk-card px-3 py-2 transition-colors focus-within:border-mk-accent',
        listening ? 'border-mk-bad' : 'border-mk-control-line')}>
      {threadId && !answers && (
        <span className="mt-1 inline-flex shrink-0 items-center gap-1 rounded-full bg-mk-line/70 py-0.5 pl-2.5 pr-1 text-sm text-mk-text">
          Reply in this thread{exec && seatName(exec) ? ` · To: ${seatName(exec)}` : ''}
          <button type="button" onClick={() => { setEventThread(null); setDismissed(pathThread) }} aria-label="Send this as a new ask instead"
            className="rounded-full p-0.5 text-mk-muted hover:text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </span>
      )}
      {exec && !(threadId && !answers) && (
        <span className="mt-1 inline-flex shrink-0 items-center gap-1 rounded-full bg-mk-line/70 py-0.5 pl-2.5 pr-1 text-sm text-mk-text">
          To: {seatName(exec)}
          <button type="button" onClick={() => setExec(null)} aria-label={`Send to anyone, not only ${seatName(exec)}`}
            className="rounded-full p-0.5 text-mk-muted hover:text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </span>
      )}
      {markKey && (
        <span className="mt-1 inline-flex shrink-0 items-center gap-1 rounded-full bg-mk-line/70 py-0.5 pl-2.5 pr-1 text-sm text-mk-text">
          Your version of a decision
          <button type="button" onClick={() => setMarkKey(null)} aria-label="Send this as a new ask instead"
            className="rounded-full p-0.5 text-mk-muted hover:text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </span>
      )}
      {answers && (
        <span className="mt-1 inline-flex shrink-0 items-center gap-1 rounded-full bg-mk-line/70 py-0.5 pl-2.5 pr-1 text-sm text-mk-text">
          Your answer to a question
          <button type="button" onClick={() => setAnswers(null)} aria-label="Send this as a new ask instead"
            className="rounded-full p-0.5 text-mk-muted hover:text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </span>
      )}
      {hasPasted(ranges, allPasted) && (
        <span className="mt-1 inline-flex shrink-0 items-center gap-1 rounded-full bg-mk-line/70 py-0.5 pl-2.5 pr-1 text-sm text-mk-text"
          title="Clear the bar and type it in your own words to give the team your files, the web and private numbers.">
          {PASTED_CHIP}
          <button type="button" onClick={clearAll} aria-label={CLEAR_PASTED}
            className="rounded-full p-0.5 text-mk-muted hover:text-mk-text focus-visible:outline-2 focus-visible:outline-mk-accent">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </span>
      )}
      <label htmlFor={ASK_BAR_ID} className="sr-only">Ask your team or give an instruction</label>
      <textarea id={ASK_BAR_ID} ref={box} rows={1} value={shown} readOnly={busy} aria-busy={busy}
        onPaste={e => { before.current = { kind: 'paste', start: e.currentTarget.selectionStart ?? 0, end: e.currentTarget.selectionEnd ?? 0 } }}
        onDrop={() => { before.current = { kind: 'drop' } }}
        onChange={e => onText(e.currentTarget, (e.nativeEvent as InputEvent).inputType)}
        onKeyDown={e => {
          if (e.key === 'Escape') { e.currentTarget.blur(); return }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
        }}
        placeholder="Ask your team or give an instruction…"
        aria-describedby={listening ? 'ask-bar-voice' : undefined}
        className="min-h-[2rem] min-w-[10rem] flex-1 resize-none overflow-hidden bg-transparent py-1 text-[15px] leading-6 text-mk-text placeholder:text-mk-muted focus:outline-none" />
      {!shown && <kbd aria-hidden="true" className="mt-1 hidden rounded-md border border-mk-line px-1.5 py-0.5 text-xs text-mk-muted sm:inline">/</kbd>}
      <select value={lang} onChange={e => setLang(e.target.value)} disabled={listening} aria-label="Dictation language"
        className="mt-1 hidden rounded-md bg-transparent px-1 py-0.5 text-xs text-mk-muted focus-visible:outline-2 focus-visible:outline-mk-accent sm:block">
        {DICTATION_LANGS.map(l => <option key={l.code} value={l.code}>{l.short}</option>)}
      </select>
      <button type="button" onClick={dictation.toggle} aria-pressed={listening}
        aria-label={listening ? 'Stop dictation' : 'Dictate (Chrome sends your voice to Google to turn it into text)'}
        title={listening ? 'Stop dictation' : 'Dictate. Chrome sends your voice to Google to turn it into text.'}
        className={cn('rounded-lg p-1.5 focus-visible:outline-2 focus-visible:outline-mk-accent', listening ? 'bg-mk-bad text-mk-on-bad' : 'text-mk-muted hover:bg-mk-line hover:text-mk-text')}>
        {listening ? <MicOff className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-4 w-4" aria-hidden="true" />}
      </button>
      <button type="submit" disabled={busy || !shown.trim()} aria-label="Send"
        className="rounded-lg bg-mk-accent-strong p-1.5 text-white hover:opacity-90 disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mk-accent">
        <ArrowUp className="h-4 w-4" aria-hidden="true" />
      </button>
      {listening && <p id="ask-bar-voice" className="basis-full pb-1 text-sm text-mk-body" aria-live="polite">Listening. Chrome sends your voice to Google to turn it into text.</p>}
      {price && shown.trim() && <p className="basis-full pb-0.5 text-xs text-mk-muted" title={price.detail}>{price.line}</p>}
    </form>
  )
}
