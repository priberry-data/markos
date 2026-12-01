// The five words (design §5). Every status a piece of work or a seat can be in maps to exactly
// one of Working · Needs you · Done · Couldn't do it · Off, with the reason as subtext. Asks
// (lib/ui/asks.ts askState) and Team (lib/ui/team.ts seatWord) both read their word from here.
import type { StatusWord } from '@/components/shell/status-word'

/** The nine work-item statuses (tasks.status). `running` is the design's "working". */
export const ITEM_STATUSES = ['queued', 'running', 'waiting', 'in_review', 'done', 'cannot_do', 'rejected', 'cancelled', 'failed'] as const
export type ItemStatus = (typeof ITEM_STATUSES)[number]

/** A seat that isn't taking work. */
export const SEAT_STATES = ['off', 'retired', 'paused'] as const
export type SeatState = (typeof SEAT_STATES)[number]

export interface WordInput {
  status: ItemStatus | SeatState
  /** Why, in plain words, when the status has one (a failure, a refusal). */
  reason?: string | null
}

export interface Word { word: StatusWord; reason: string | null }

const WORD: Record<ItemStatus | SeatState, StatusWord> = {
  queued: 'Working',
  running: 'Working',
  in_review: 'Working',
  // Paused for the plan's reset, a night cap, the fallback or a $0 billed cap (Slice 4b-1, D30):
  // nothing in a wait needs the founder, so it reads Working, with the wait as its reason.
  waiting: 'Working',
  done: 'Done',
  // Cancelled counts as finished: nothing more will happen to it.
  cancelled: 'Done',
  cannot_do: "Couldn't do it",
  // Reserved for Slice 5's Checker.
  rejected: "Couldn't do it",
  failed: "Couldn't do it",
  off: 'Off',
  retired: 'Off',
  paused: 'Off',
}

const DEFAULT_REASON: Partial<Record<ItemStatus | SeatState, string>> = {
  cancelled: 'Cancelled',
  off: 'turned off',
  retired: 'no longer on the team',
  paused: 'everything is paused',
}

export function statusWord(input: WordInput): Word {
  const word = WORD[input.status]
  if (!word) throw new Error(`Unknown status: ${String(input.status)}`)
  const reason = input.reason?.trim() || DEFAULT_REASON[input.status] || null
  return { word, reason }
}

/**
 * The open statuses: the work isn't finished. Every reader that counts open work (the
 * work-in-progress limit, hand-off de-duplication, Team, Asks) uses these, so a new open status
 * can't slip past them (lib/company/work.ts re-exports both).
 */
export const OPEN_STATUSES = ['queued', 'running', 'waiting', 'in_review'] as const

export function isOpen(status: string | null | undefined): boolean {
  return (OPEN_STATUSES as readonly string[]).includes(status ?? '')
}
