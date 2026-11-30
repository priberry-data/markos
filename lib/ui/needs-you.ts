import { cache } from 'react'
import { db } from '@/lib/db'
import { inboxItems, type InboxItem } from '@/lib/engine/execs/inbox'
import { nowMs } from '@/lib/utils/clock'

// Needs you: everything waiting for the founder, read once per page render. The nav badge
// and Today's heading show the same number. Only this file calls inboxItems() from the UI.
// What the founder already did with an item (needs_you_marks) is applied here, so the badge
// never counts something Today hides.

export type MarkState = 'approved' | 'edited' | 'not_now' | 'declined'
export interface NeedsYouMark { key: string; state: MarkState; until: string | null }

/** The items still waiting at `now`: Approve, Edit and No hide one for good; Not now until `until`. */
export function stillWaiting<T extends Pick<InboxItem, 'key'>>(items: T[], marks: NeedsYouMark[], now: number): T[] {
  const hidden = new Set(marks
    .filter(m => m.state !== 'not_now' || (m.until !== null && Date.parse(m.until) > now))
    .map(m => m.key))
  return items.filter(i => !hidden.has(i.key))
}

export const needsYou = cache(async (): Promise<InboxItem[]> => {
  const items = await inboxItems()
  if (!items.length) return items
  const { data, error } = await db().from('needs_you_marks').select('key, state, until').in('key', items.map(i => i.key))
  // Unreadable marks: show everything rather than hide what's waiting.
  if (error) { console.error('[needs-you] could not read marks:', error.message); return items }
  return stillWaiting(items, (data ?? []) as NeedsYouMark[], nowMs())
})

export function needsYouCount(items: Pick<InboxItem, 'count'>[]): number {
  return items.reduce((n, i) => n + i.count, 0)
}
