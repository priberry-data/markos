// The Cmd/Ctrl+K palette (Slice 5b-1, D48). Pure, so the tests need no browser.
//
// It goes places and searches. It runs exactly one command, Pause, which only tightens: it never
// approves, sends, posts, resumes, runs a night or sends words to a member of the team. Anything
// that loosens or spends keeps its own button on its own page.
import type { KeyInfo } from './keys'
import { SETTINGS_SECTIONS, settingsHref } from './settings'
import { SEAT_NAMES, isSeat } from './seats'
import { VIEWS } from './route-map'

export type Platform = 'mac' | 'other'

/** Mac (and iPad) keyboards use Cmd; Windows and Linux use Ctrl. */
export function platformOf(ua: string | null | undefined): Platform {
  return /Mac|iPhone|iPad|iPod/i.test(ua ?? '') ? 'mac' : 'other'
}

/**
 * True for Cmd+K on a Mac and Ctrl+K on Windows and Linux, with no other modifier and not while
 * an input method is composing. Unlike "/", it works from inside the Ask bar and any other box.
 */
export function paletteKey(e: KeyInfo, platform: Platform): boolean {
  if (e.key.toLowerCase() !== 'k') return false
  if (e.isComposing || e.altKey || e.shiftKey) return false
  return platform === 'mac' ? Boolean(e.metaKey) && !e.ctrlKey : Boolean(e.ctrlKey) && !e.metaKey
}

/** Escape closes the palette. */
export function closesPalette(e: Pick<KeyInfo, 'key' | 'isComposing'>): boolean {
  return e.key === 'Escape' && !e.isComposing
}

/** What the palette shows for the keys, in the words of this computer. */
export function paletteHint(platform: Platform): string {
  return platform === 'mac' ? '⌘K' : 'Ctrl+K'
}

/** The one thing the palette may do besides going somewhere. Pause only tightens. */
export type PaletteAction = 'pause'

export interface PaletteCommand {
  id: string
  label: string
  /** Shown small beside the label ("Settings", "Team"). */
  group: string
  href?: string
  action?: PaletteAction
}

export interface PaletteState {
  paused: boolean
  /** Seats that have a room: retired ones are left out by the caller. */
  seats: Array<{ key: string }>
  /** Each product's tabs show only with two or more products (5b-2). */
  products: Array<{ id: string; name: string }>
  /** The Monday page exists (5b-5). */
  week?: boolean
}

/**
 * Where a product goes once there are two: its Overview tab (6a-4). With one product, Settings →
 * Your product covers it (and the tab would send you there).
 */
export function productHref(id: string): string {
  return `/products/${encodeURIComponent(id)}/overview`
}

export const PAUSE_LABEL = 'Pause everything'
/** Beside a result built from a customer's words or pasted text, as its own card says. */
export const MARKED_NOTE = 'from a customer’s words or text you pasted'

/**
 * Every command, in the order shown. Navigation only, plus Pause while MarkOS isn't paused.
 * There is no command that approves, sends, posts, resumes, runs a night or takes free text.
 */
export function commands(state: PaletteState): PaletteCommand[] {
  const out: PaletteCommand[] = [
    { id: 'go:today', label: 'Today', group: 'Go to', href: VIEWS.today },
    { id: 'go:asks', label: 'Asks', group: 'Go to', href: VIEWS.asks },
    { id: 'go:review', label: 'Review drafts', group: 'Go to', href: VIEWS.drafts },
    { id: 'go:team', label: 'Team', group: 'Go to', href: VIEWS.team },
    { id: 'go:what-happened', label: 'What happened', group: 'Go to', href: VIEWS.whatHappened },
  ]
  if (state.week) out.push({ id: 'go:week', label: 'This week', group: 'Go to', href: WEEK_HREF })
  for (const s of state.seats) {
    if (!isSeat(s.key)) continue
    out.push({ id: `seat:${s.key}`, label: SEAT_NAMES[s.key].name, group: 'Team', href: `/team/${s.key}` })
  }
  out.push({ id: 'go:settings', label: 'Settings', group: 'Go to', href: VIEWS.settings })
  for (const sec of SETTINGS_SECTIONS) out.push({ id: `settings:${sec.id}`, label: sec.label, group: 'Settings', href: settingsHref(sec.id) })
  if (state.products.length >= 2) {
    for (const p of state.products) {
      out.push({ id: `product:${p.id}`, label: p.name, group: 'Products', href: productHref(p.id) })
    }
  }
  if (!state.paused) out.push({ id: 'do:pause', label: PAUSE_LABEL, group: 'Stops all AI work now', action: 'pause' })
  return out
}

/** The Monday page's address, any day (5b-5). */
export const WEEK_HREF = '/what-happened/week'

/** Commands whose words contain every typed word, in their order. Instant: no fetch, no AI. */
export function filterCommands(list: PaletteCommand[], q: string): PaletteCommand[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return list
  return list.filter(c => {
    const hay = `${c.label} ${c.group}`.toLowerCase()
    return words.every(w => hay.includes(w))
  })
}

/** Search runs on the server after a 200 ms pause, for 2 characters or more. */
export const SEARCH_DELAY_MS = 200
export const SEARCH_MIN = 2
export function searchable(q: string): boolean {
  return q.trim().length >= SEARCH_MIN
}

/** The next highlighted row for an arrow key, wrapping round; -1 when the list is empty. */
export function moveActive(current: number, length: number, key: string): number {
  if (length <= 0) return -1
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % length
  if (key === 'ArrowUp') return current <= 0 ? length - 1 : current - 1
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  return Math.min(Math.max(current, 0), length - 1)
}
