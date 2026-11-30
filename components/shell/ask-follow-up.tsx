'use client'

import { ASK_EVENT, type AskEventDetail } from '@/lib/ui/keys'

/** Fills the Ask bar (and its "To:" chip, or "Your answer to a question") without sending anything. */
export function FillAskBar({ text = '', exec = null, answers = null, children, className }: AskEventDetail & { children: React.ReactNode; className?: string }) {
  return (
    <button type="button" className={className}
      onClick={() => window.dispatchEvent(new CustomEvent<AskEventDetail>(ASK_EVENT, { detail: { text, exec, answers } }))}>
      {children}
    </button>
  )
}
