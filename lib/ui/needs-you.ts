import { cache } from 'react'
import { inboxItems, type InboxItem } from '@/lib/engine/execs/inbox'

// Needs you: everything waiting for the founder, read once per page render. The nav badge
// and Today's heading show the same number. Only this file calls inboxItems() from the UI.
// From Slice 3a-4 there is no second list of what the founder did (the old marks table): each item
// keeps its own state (a decision row, a to-do's snoozed_until, a profile field), so what
// inboxItems() returns is exactly what waits, and the badge never counts something Today hides.

export const needsYou = cache(async (): Promise<InboxItem[]> => inboxItems())

export function needsYouCount(items: Pick<InboxItem, 'count'>[]): number {
  return items.reduce((n, i) => n + i.count, 0)
}
