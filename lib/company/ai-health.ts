// One plain line about the AI from a night's log (Slice 4a-2): the first cause stamped on an entry
// whose fault was the provider's. The failed-night banner carries it as its reason, so an AI that
// isn't answering is one banner that names the cause, never a seat.
import type { Fault } from './faults'

export interface FaultEntry { status: string; fault?: Fault; cause?: string; step?: string }

/** The AI's cause, or null when nothing in the night was the provider's fault. */
export function aiCause(log: readonly FaultEntry[] | null | undefined): string | null {
  for (const l of log ?? []) {
    if (l.fault === 'provider' && l.cause && l.status !== 'done') return l.cause
  }
  return null
}
