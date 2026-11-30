'use client'

import { ASK_EVENT, type AskEventDetail } from '@/lib/ui/keys'

/**
 * Fills the Ask bar (and its "To:" chip, or "Your answer to a question") without sending anything.
 * `pasted: 'all'`: the text came from outside (a marked ask), so it is sent as pasted.
 * `threadId`: the reply goes into that thread.
 */
export function FillAskBar({ text = '', exec = null, answers = null, pasted, threadId = null, children, className }: AskEventDetail & { children: React.ReactNode; className?: string }) {
  const detail: AskEventDetail = { text, exec, answers, threadId, ...(pasted === 'all' ? { pasted } : {}) }
  return (
    <button type="button" className={className}
      onClick={() => window.dispatchEvent(new CustomEvent<AskEventDetail>(ASK_EVENT, { detail }))}>
      {children}
    </button>
  )
}
