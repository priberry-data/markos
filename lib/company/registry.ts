// The registry: which seat owns which words, and who can use what. The router (Slice 3a-3)
// reads it; the pure helpers below are what code decides with after the model has answered.
//
// An overlap is an exact phrase match: each owned phrase trimmed and lower-cased, compared
// whole. "revenue" and "revenue figures from the database" are different phrases; "bugs" owned
// by two seats is an overlap.
import type { Seat } from './seats'

export interface RegistryEntry { seat: string; owns: string[]; capabilities: string[] }

const norm = (phrase: string) => phrase.trim().toLowerCase()

/** The active seats' words and capabilities, for the router's prompt. */
export async function registry(): Promise<RegistryEntry[]> {
  const { activeSeats } = await import('./seats')
  return toRegistry(await activeSeats())
}

export function toRegistry(seats: Array<Pick<Seat, 'key' | 'owns' | 'capabilities' | 'status'> & { tripped_at?: string | null }>): RegistryEntry[] {
  // Active and not turned off by the seat breaker (4b-4): a tripped seat's words are nobody's.
  return seats.filter(s => s.status === 'active' && !s.tripped_at).map(s => ({ seat: s.key, owns: [...s.owns], capabilities: [...s.capabilities] }))
}

/** The seat that owns this exact phrase, or null. */
export function ownerOf(reg: RegistryEntry[], phrase: string): string | null {
  const p = norm(phrase)
  return reg.find(r => r.owns.some(o => norm(o) === p))?.seat ?? null
}

/** The seats that can use a capability: an empty list when nobody on the team can. */
export function whoCan(reg: RegistryEntry[], capability: string): string[] {
  return reg.filter(r => r.capabilities.includes(capability)).map(r => r.seat)
}

/** The phrases owned by more than one of these seats (lower-cased), sorted. */
export function overlaps(seats: Array<{ key?: string; seat?: string; owns: string[] }>): string[] {
  const by = new Map<string, Set<string>>()
  for (const s of seats) {
    const who = s.key ?? s.seat ?? ''
    for (const o of s.owns) {
      const p = norm(o)
      if (!p) continue
      if (!by.has(p)) by.set(p, new Set())
      by.get(p)!.add(who)
    }
  }
  return [...by.entries()].filter(([, who]) => who.size > 1).map(([p]) => p).sort()
}
