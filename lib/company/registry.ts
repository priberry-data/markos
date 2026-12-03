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

export function toRegistry(seats: Array<Pick<Seat, 'key' | 'owns' | 'capabilities' | 'status'> & { tripped_at?: string | null; preflight_ok_at?: string | null; preflight_state?: string | null }>): RegistryEntry[] {
  // Active and not turned off by the seat breaker (4b-4): a tripped seat's words are nobody's.
  // The AI Engineer counts only once its preflight passed on this computer (7b-1, D90): before
  // that, its words are nobody's and nobody can write code, as before it joined.
  return seats.filter(s => s.status === 'active' && !s.tripped_at && (s.key !== 'ai_engineer' || (!!s.preflight_ok_at && s.preflight_state == null)))
    .map(s => ({ seat: s.key, owns: [...s.owns], capabilities: [...s.capabilities] }))
}

/** The seat that owns this exact phrase, or null. */
export function ownerOf(reg: RegistryEntry[], phrase: string): string | null {
  const p = norm(phrase)
  return reg.find(r => r.owns.some(o => norm(o) === p))?.seat ?? null
}

/**
 * The capability a need is held as: the router's `write_code` is the seats table's `code`, which
 * only the AI Engineer may hold (7b-1, D88: a CHECK in 20270102100000_engineer.sql).
 */
const HELD_AS: Record<string, string> = { write_code: 'code' }

/** The seats that can use a capability: an empty list when nobody on the team can. */
export function whoCan(reg: RegistryEntry[], capability: string): string[] {
  const held = HELD_AS[capability] ?? capability
  return reg.filter(r => r.capabilities.includes(held)).map(r => r.seat)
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
