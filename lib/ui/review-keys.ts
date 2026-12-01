// Review's keys (Slice 5a-4, D42). Pure: it takes the parts of a keyboard event it needs and the
// focused card, so the test needs no browser. The keys only call what the card's buttons call;
// no key sends anything to a person.
import type { KeyInfo } from './keys'

export type ReviewAction = 'approve' | 'edit' | 'changes' | 'reject' | 'snooze' | 'select' | 'next' | 'previous'

/** What a key needs to know about the focused card. */
export interface ReviewCard {
  kind: 'post' | 'outreach' | 'pitch' | 'reply'
  /**
   * The post may go in Approve all: its current check passed for the version on screen, it isn't
   * marked, and it isn't "may have gone out" (lib/company/checker.ts batchable()).
   */
  batchable: boolean
}

const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

/** What the page adds to a key press (5a review): held down, where focus is, whether the card shows. */
export interface ReviewKeyInfo extends KeyInfo {
  /** The key is held down (the browser repeats it): ignored, so one press is one action. */
  repeat?: boolean
  /** Focus is inside the review list: only then do the arrow keys move between cards. */
  inList?: boolean
  /** The focused card is at least partly on screen: only then do A and X act on it. */
  cardVisible?: boolean
}

const ARROWS = new Set(['arrowdown', 'arrowup'])

const KEYS: Record<string, ReviewAction> = {
  a: 'approve', e: 'edit', c: 'changes', r: 'reject', s: 'snooze', x: 'select',
  j: 'next', arrowdown: 'next', k: 'previous', arrowup: 'previous',
}

/** The words the key strip shows, in order. */
export const KEY_STRIP: Array<[string, string]> = [
  ['J / K', 'next / previous'], ['A', 'approve'], ['E', 'edit'], ['C', 'ask for changes'],
  ['R', 'reject'], ['S', 'snooze until tomorrow'], ['X', 'select'],
]

/**
 * The action for this key on this card, or null. The same guards as the "/" key: never while
 * typing, with a modifier (Shift is fine for J/K only), during IME composition, or after another
 * handler took the key. Approve and Select only on a post that may go in Approve all.
 *
 * Review of 5a: a held key does nothing after its first press; the arrow keys are taken only while
 * focus is inside the review list (anywhere else they scroll the page as usual); A and X act only
 * on a focused card that is at least partly on screen, so nothing is approved or selected unseen.
 */
export function reviewKey(e: ReviewKeyInfo, card: ReviewCard | null): ReviewAction | null {
  if (e.repeat) return null
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.defaultPrevented) return null
  if (e.isContentEditable) return null
  if (e.tagName && TYPING_TAGS.has(e.tagName.toUpperCase())) return null
  const action = KEYS[e.key.toLowerCase()]
  if (!action) return null
  if (ARROWS.has(e.key.toLowerCase()) && !e.inList) return null
  if (action === 'next' || action === 'previous') return action
  if (e.shiftKey || !card) return null
  if ((action === 'approve' || action === 'select') && !(card.kind === 'post' && card.batchable && e.cardVisible)) return null
  // Snooze is for drafts on Review: posts and outreach messages.
  if (action === 'snooze' && card.kind !== 'post' && card.kind !== 'outreach') return null
  return action
}

/** Posts that passed but were written by a team member that is off now: "2 from a team member that’s off: approve them one by one". Pure. */
export function offSeatLine(n: number): string | null {
  if (!n) return null
  return `${n} from a team member that’s off: approve ${n === 1 ? 'it' : 'them'} one by one`
}

/** What Approve all and Approve selected say after the bulk route answers. Pure. */
export function bulkResultLine(out: { approved?: number; skipped?: number; changed?: number; off?: number }): string {
  const skipped = (out.skipped ?? 0) - (out.off ?? 0)
  return [
    `Approved ${out.approved ?? 0}`,
    ...(skipped > 0 ? [`skipped ${skipped} that need a look first`] : []),
    ...(out.off ? [offSeatLine(out.off)!] : []),
    ...(out.changed ? [`${out.changed} changed since the page loaded: look at them again`] : []),
  ].join(', ')
}
