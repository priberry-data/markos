// How each seat is named: one plain name on every founder-facing screen (Team, Today, the Ask
// bar, Asks, What happened), with the role beside it only on Team ("Marketing · CMO").
// Slice 2 keeps today's 12 seats; Myra is still the calendar assistant until Slice 3.
// PEOPLE (lib/engine/execs/people.ts) keeps the old short labels for the old screens (room,
// meetings) that Slice 3 removes.
// Type-only: team-status reads the database, and client components (the Ask bar, the task row)
// import this file.
import type { SeatKey } from '@/lib/engine/execs/team-status'
import { EXEC_KEYS } from '@/lib/engine/schemas'

export interface SeatName {
  /** The plain name on the tile and the desk. */
  name: string
  /** The role beside it, in today's words. */
  role: string
  /** For "Ask <short>". */
  short: string
}

export const SEAT_NAMES: Record<SeatKey, SeatName> = {
  chief_of_staff: { name: 'Chief of Staff', role: 'passes your asks on and writes the morning brief', short: 'your Chief of Staff' },
  ea: { name: 'Myra · your calendar', role: 'Executive assistant', short: 'Myra' },
  cmo: { name: 'Marketing', role: 'CMO', short: 'Marketing' },
  sales: { name: 'Sales', role: 'Sales and partnerships', short: 'Sales' },
  cfo: { name: 'Money', role: 'CFO', short: 'Money' },
  data: { name: 'Analytics', role: 'Data', short: 'Analytics' },
  cpo: { name: 'Product', role: 'CPO', short: 'Product' },
  cto: { name: 'Engineering', role: 'CTO', short: 'Engineering' },
  qa: { name: 'Quality checks', role: 'QA', short: 'Quality checks' },
  platform: { name: 'Platform', role: 'keeps MarkOS itself working', short: 'Platform' },
  cx: { name: 'Customers', role: 'Customer team', short: 'Customers' },
  coo: { name: 'Operations', role: 'COO', short: 'Operations' },
}

export function isSeat(seat: string | null | undefined): seat is SeatKey {
  return typeof seat === 'string' && Object.prototype.hasOwnProperty.call(SEAT_NAMES, seat)
}

/**
 * The one name a seat goes by on the new screens ("Money", "Marketing", "Myra"), "You" for
 * the founder, or null for anything else.
 */
export function seatName(seat: string | null | undefined): string | null {
  if (seat === 'founder') return 'You'
  if (seat === 'system') return 'MarkOS'
  if (!isSeat(seat)) return null
  return seat === 'ea' ? 'Myra' : SEAT_NAMES[seat].name
}

/** The seat key the Ask bar can send to, or null (the Chief of Staff gets every ask without one). */
export function askExecFor(seat: SeatKey): string | null {
  return (EXEC_KEYS as readonly string[]).includes(seat) ? seat : null
}

/** Role text written for the team's own instructions, in the words the screens use ("PR" is "Press"). */
export function plainRole(text: string): string {
  return text.replace(/\bPR\b/g, 'Press')
}
