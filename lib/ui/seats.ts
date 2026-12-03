// How each seat is named: one plain name on every founder-facing screen (Team, Today, the Ask
// bar, Asks, What happened), with the role beside it only on Team ("Marketing · CMO").
// Slice 3b-4: Myra is the Chief of Staff ("Myra · Chief of Staff"); her calendar seat (`ea`) is
// retired, and its old rows read "Myra (calendar, retired)". 3b-5: the COO is retired too ("Operations
// (retired)"); its record questions go to the Chief of Staff.
// PEOPLE (lib/engine/execs/people.ts) keeps the old short labels for the old screens.
// Type-only: team-status reads the database, and client components (the Ask bar, the task row)
// import this file.
import type { SeatKey } from '@/lib/engine/execs/team-status'
import { takesTasks, type HireKey } from '@/lib/engine/schemas'
import { HIREABLE } from '@/lib/company/templates'

export interface SeatName {
  /** The plain name on the tile and the desk. */
  name: string
  /** The role beside it, in today's words. */
  role: string
  /** For "Ask <short>". */
  short: string
}

export const SEAT_NAMES: Record<SeatKey, SeatName> = {
  chief_of_staff: { name: 'Myra · Chief of Staff', role: 'passes your asks on and writes the morning brief', short: 'Myra' },
  gate: { name: 'Checker', role: 'checks drafts before you see them', short: 'Checker' },
  cmo: { name: 'Marketing', role: 'CMO', short: 'Marketing' },
  sales: { name: 'Sales', role: 'Sales and partnerships', short: 'Sales' },
  cfo: { name: 'Money', role: 'CFO', short: 'Money' },
  data: { name: 'Analytics', role: 'Data', short: 'Analytics' },
  cpo: { name: 'Product', role: 'CPO', short: 'Product' },
  cto: { name: 'Engineering', role: 'CTO', short: 'Engineering' },
  cx: { name: 'Customers', role: 'Customer team', short: 'Customers' },
  // Support (6b-1): a seed seat, off until you connect the inbox or paste an email.
  support: { name: 'Support', role: 'reads customer messages and drafts replies', short: 'Support' },
  // The roles you can add (6a, lib/company/templates.ts). Named here so every screen names them
  // the same way; they appear on Team only once you approved one.
  ...Object.fromEntries(HIREABLE.map(t => [t.key, { name: t.name, role: t.role, short: t.short }])) as Record<HireKey, SeatName>,
}

/**
 * Seats MarkOS retired: their old rows keep this name, and their page goes to the seat that took
 * over (`href` when that's not a seat's room). 7a-1 (D86): Quality checks' page goes to Engineering's
 * Live pages tab, and Platform's (it watched MarkOS itself) to What happened.
 */
export const RETIRED_SEATS: Record<string, { name: string; to: SeatKey; href?: string }> = {
  ea: { name: 'Myra (calendar, retired)', to: 'chief_of_staff' },
  coo: { name: 'Operations (retired)', to: 'chief_of_staff' },
  qa: { name: 'Quality checks (retired)', to: 'cto', href: '/team/cto/live-pages' },
  platform: { name: 'Platform (retired)', to: 'chief_of_staff', href: '/what-happened' },
}

/** Where a retired seat's page goes now, or null. */
export function retiredSeatPage(seat: string): string | null {
  if (!Object.prototype.hasOwnProperty.call(RETIRED_SEATS, seat)) return null
  return RETIRED_SEATS[seat].href ?? `/team/${RETIRED_SEATS[seat].to}`
}

export function isSeat(seat: string | null | undefined): seat is SeatKey {
  return typeof seat === 'string' && Object.prototype.hasOwnProperty.call(SEAT_NAMES, seat)
}

/**
 * The one name a seat goes by in running text ("Money", "Marketing", "Chief of Staff": lines
 * like "Your Chief of Staff passed it on" use the role, and Team shows "Myra · Chief of Staff"),
 * "You" for the founder, a retired seat's old name, or null for anything else.
 */
/**
 * Where an issue came from, in the screen's words (7a-1, D86): the live page checks file theirs as
 * `monitor`, and older ones carry `qa` as stored data; both read "live page check".
 */
export function issueFrom(origin: string): string {
  if (origin === 'qa' || origin === 'monitor') return 'live page check'
  return seatName(origin) ?? origin
}

export function seatName(seat: string | null | undefined): string | null {
  if (seat === 'founder') return 'You'
  if (seat === 'system') return 'MarkOS'
  if (typeof seat === 'string' && Object.prototype.hasOwnProperty.call(RETIRED_SEATS, seat)) return RETIRED_SEATS[seat].name
  if (!isSeat(seat)) return null
  return seat === 'chief_of_staff' ? 'Chief of Staff' : SEAT_NAMES[seat].name
}

/** The seat key the Ask bar can send to, or null (the Chief of Staff gets every ask without one). */
export function askExecFor(seat: SeatKey): string | null {
  // Not the AI Engineer (7b-1, D93): an ask in its room goes to your Chief of Staff, as any ask
  // without a seat; 7b-2 makes your words to it a card with Start · No.
  return takesTasks(seat) ? seat : null
}

/** Role text written for the team's own instructions, in the words the screens use ("PR" is "Press"). */
export function plainRole(text: string): string {
  return text.replace(/\bPR\b/g, 'Press')
}

/** Turn off's confirm, the same wherever Turn off is offered (the seat room, a Monday cut). */
export function turnOffConfirm(name: string): string {
  return `Turn ${name} off? Its open work is cancelled now, a call already under way stops within seconds, and it starts no new AI calls until you turn it back on.`
}
