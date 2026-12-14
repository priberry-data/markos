// Settings in one place (design §9 "Settings"). The sections, in the design's order, and the
// words for the night shift. Plain values only: client components import this too, so it
// reads no files and no database (lib/ui/settings-view.ts does that).
import type { NightSchedule } from '@/lib/company/night-health'
import { isNearbyUrl, presetById } from '@/lib/llm/presets'

export const SETTINGS_SECTIONS = [
  { id: 'your-ai', label: 'Your AI' },
  { id: 'night-shift', label: 'Night shift' },
  // Shown only once a repeat exists (week-one rule, Slice 4a-5).
  { id: 'repeats', label: 'Repeats' },
  { id: 'connections', label: 'Connections' },
  // Slice 7c-1 (D106): the combined calendar file's place.
  { id: 'calendar', label: 'Calendar' },
  // Shown only while the AI Engineer is on the team (Slice 7b-3).
  { id: 'ai-engineer', label: 'AI Engineer' },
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

/** An AI provider in words, for a line on screen. */
export function providerWords(provider: string): string {
  switch (provider) {
    case 'claude-code': return 'your Claude plan (Claude Code)'
    case 'anthropic': return 'the Anthropic API'
    case 'gemini': return 'Google Gemini'
    case 'openai-compat': return 'your OpenAI-compatible AI'
    case 'ollama': return 'Ollama'
    default: return provider
  }
}

/**
 * What moving the Customer team to another provider means, in words (FINAL A5, Slice 4b-4).
 * `where` names the server for an OpenAI-compatible model (DeepSeek, api.example.com).
 */
export function customerProviderLine(provider: string, where?: string | null): string {
  return `Customer emails will go to ${where || providerWords(provider)}. Confirm to move the Customer team there.`
}

/**
 * Where a model of this provider sends its prompts (review 4b round 2, must-fix 3): the saved
 * server for OpenAI-compatible and Ollama models, else the provider itself. `key` (the provider
 * and the whole base address) tells two endpoints apart (two companies behind the one
 * OpenAI-compatible provider), `nearby` says it is on this computer or your network, and `words`
 * names it for the confirm line.
 */
export function endpointOf(
  provider: string,
  conn: { compat?: { preset: string; baseUrl: string }; ollama?: { baseUrl: string } },
): { key: string; nearby: boolean; words: string | null } {
  const url = provider === 'openai-compat' ? conn.compat?.baseUrl
    : provider === 'ollama' ? (conn.ollama?.baseUrl ?? presetById('ollama')!.baseUrl) : null
  if (!url) return { key: provider, nearby: false, words: null }
  let origin = url
  let host = url
  try { const u = new URL(url); origin = u.origin; host = u.hostname } catch { /* compared as written */ }
  const preset = provider === 'openai-compat' ? presetById(conn.compat?.preset) : null
  const words = provider !== 'openai-compat' ? null
    : preset && preset.id !== 'custom' && preset.baseUrl && origin === new URL(preset.baseUrl).origin ? preset.label.replace(/\s*\(.*\)$/, '') : host
  // The whole address, not just the host: two companies behind one gateway differ by path.
  return { key: `${provider} ${url.replace(/\/+$/, '')}`, nearby: isNearbyUrl(url), words }
}

/**
 * Whether moving the Customer team between these endpoints needs the founder's own click:
 * another provider, or another server that isn't on this computer or your network (on this
 * computer to any cloud, or one cloud company to another). Moving closer never asks.
 */
export function customerMoveAsks(before: { provider: string; key: string }, after: { provider: string; key: string; nearby: boolean }): boolean {
  if (before.provider !== after.provider) return true
  return before.key !== after.key && !after.nearby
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

/** The words beside Keep everything on this computer: what it stops, and what it doesn't (Slice 4a-1). */
export const KEEP_LOCAL_LINE = 'Only an AI on this computer is used: no web search, no cloud AI, no outside page reader and no morning email. Still going out: emails and posts you choose to send, this computer’s own visits to your site, databases you connected, MarkOS’s own reads of the inbox, GitHub and Stripe you connected, and dictation in Chrome.'

/** Under the switch on a Mac (Slice 4a-1, F7). */
export const KEEP_LOCAL_BACKUPS = 'Backups stay on this computer too, not in iCloud Drive (unless MARKOS_BACKUP_DIR picks another folder).'

/** Reading your product's site while the switch is on: Firecrawl and r.jina.ai are skipped (lib/api/firecrawl.ts). */
export const KEEP_LOCAL_READER = 'This computer reads the page itself, as the nightly page checks do: while Keep everything on this computer is on, Firecrawl and r.jina.ai are skipped.'

/** The fallback row (Slice 4a-4, F1). */
export const FALLBACK_TITLE = 'When your Claude plan runs out at night'
export function fallbackLine(model: string): string {
  return `Carry on with ${model} on this computer until 07:00. Work that needs the web or your files waits for your plan.`
}

/** Said before the full-size Test runs (Slice 4a-3). */
export const FULL_TEST_WARNING = 'This sends one full-size job to each AI your team uses. On a computer without a graphics card it can take several minutes.'

/** One model's last full-size Test, in words. */
export function testWords(test: { seconds: number; ok: boolean; firstTry: boolean } | null, simple: boolean): string {
  if (!test) return simple ? 'Not tested yet · simple answers' : 'Not tested yet'
  const secs = test.seconds >= 60 ? `${Math.round(test.seconds / 6) / 10} min` : `${Math.round(test.seconds)} s`
  if (!test.ok) return `Couldn’t do it · simple answers`
  return `${test.firstTry ? 'Passed' : 'Passed on a second try'} in ${secs}${simple ? ' · simple answers' : ''}`
}

/** Settings → Calendar (Slice 7c-1, D106): what the combined calendar file is, and what it isn't. */
export const CALENDAR_LINE = 'MarkOS puts the dates it knows in one calendar file on this computer: privacy requests to reply to, the last night of a role’s trial, and events you make from a card. Import it into the calendar app you use. There’s no feed: MarkOS sends the file nowhere, so import it again to bring in new dates.'
