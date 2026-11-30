// The "/" key focuses the Ask bar from anywhere, except while you're typing somewhere else.
// Pure: it takes the parts of a keyboard event it needs, so the test needs no browser.

export interface KeyInfo {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  /** IME composition in progress (Japanese, Chinese, Hindi input...). */
  isComposing?: boolean
  defaultPrevented?: boolean
  /** The focused element's tag name, e.g. 'INPUT'. */
  tagName?: string | null
  isContentEditable?: boolean
}

const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

export function shouldFocusAskBar(e: KeyInfo): boolean {
  if (e.key !== '/') return false
  // Shift is allowed: some keyboard layouts need it to type "/".
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.defaultPrevented) return false
  if (e.isContentEditable) return false
  if (e.tagName && TYPING_TAGS.has(e.tagName.toUpperCase())) return false
  return true
}

export const ASK_BAR_ID = 'ask-bar-input'
export const ASK_EVENT = 'markos:ask'
/**
 * Fills the Ask bar. `markKey`: the Needs-you item being edited (Edit on a decision); once
 * the edited ask is sent, that item is marked edited and leaves Needs you. `answers`: the id of
 * an ask waiting for your answer; what you send is that answer, and the ask is settled.
 * `pasted: 'all'`: the text came from a customer's words or pasted text (a marked decision), so
 * it is sent as pasted, never with your authority, until you clear the bar. `threadId`: the
 * thread a reply goes to (the ask's own page sets it too).
 */
export interface AskEventDetail { text?: string; exec?: string | null; markKey?: string | null; answers?: string | null; pasted?: 'all'; threadId?: string | null }

/** What fills the Ask bar. `tainted`: the whole text is marked as pasted (it came from outside). */
export function askFill(detail: AskEventDetail, tainted: boolean): AskEventDetail {
  return tainted ? { ...detail, pasted: 'all' } : detail
}
