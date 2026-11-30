// Settings in one place (design §9 "Settings"). The sections, in the design's order, and the
// words for the night shift. Plain values only: client components import this too, so it
// reads no files and no database (lib/ui/settings-view.ts does that).
import type { NightSchedule } from '@/lib/company/night-health'

export const SETTINGS_SECTIONS = [
  { id: 'your-ai', label: 'Your AI' },
  { id: 'night-shift', label: 'Night shift' },
  { id: 'connections', label: 'Connections' },
  { id: 'spend', label: 'Spend and caps' },
  { id: 'away', label: 'Away and Pause' },
  { id: 'backups', label: 'Backups' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'product', label: 'Your product' },
  { id: 'advanced', label: 'Advanced' },
] as const

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id']

/** A link to one section of Settings. */
export function settingsHref(section: SettingsSection): string {
  return `/settings#${section}`
}

/** What the founder runs to schedule the night shift (scripts/markos.mjs night-shift). */
export const SCHEDULE_COMMAND = 'node scripts/markos.mjs night-shift'

export interface NightShiftWords {
  on: boolean
  /** The one line under "Night shift". */
  line: string
  /** A caveat, when the scheduler has one. */
  note: string | null
}

const hh = (h: number) => `${String(h).padStart(2, '0')}:00`

/** How the night shift is set up, in plain words. */
export function nightShiftWords(schedule: NightSchedule | null): NightShiftWords {
  if (!schedule) {
    return { on: false, line: 'Not scheduled yet, so nothing runs while you sleep. You can still press Run now.', note: null }
  }
  return {
    on: true,
    line: `Works while you sleep: starts at ${hh(schedule.hour)} every night and stops when the work is done.`,
    note: schedule.how === 'cron' ? 'Cron misses a night when the computer is asleep at that hour.' : null,
  }
}
