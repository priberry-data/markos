// Everything Settings shows, read once on the server. The screen itself
// (components/settings/settings-screen.tsx) renders from this view without a database, so
// a test can render it from a fixture.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { db } from '@/lib/db'
import { getActiveProduct } from '@/lib/products/active'
import { AGENTS, AGENT_KEYS, MODEL_CHOICES, OPEN_PROVIDERS, modelFor, refToString } from '@/lib/llm/models'
import { loadModelOverrides } from '@/lib/company/seats'
import { aiStatus, modelLabel } from '@/lib/llm/ai-status'
import type { AiStatus } from '@/lib/llm/presets'
import { modelPriceUnknown } from '@/lib/company/spend'
import { holdState, toView, type ControlsView } from '@/lib/company/controls'
import { readNightSchedule } from '@/lib/company/night-health'
import { NIGHT_ATTEMPTS, NIGHT_HOURS } from '@/lib/engine/execs/night'
import { dataConnections } from '@/lib/engine/execs/data-team'
import { pageReader } from '@/lib/api/firecrawl'
import { supportDir } from '@/lib/utils/app-dirs'
import { morningEmailView, type MorningEmailView } from '@/lib/company/brief-email'
import { runningNight } from './nights'
import { nightShiftWords, type NightShiftWords } from './settings'

export interface BackupPlace {
  folder: string
  /** custom: MARKOS_BACKUP_DIR; icloud: iCloud Drive on a Mac; here: the MarkOS folder on this computer. */
  where: 'custom' | 'icloud' | 'here'
}

/**
 * Where the nightly backup goes. Mirrors backupDir() in scripts/markos.mjs: MARKOS_BACKUP_DIR,
 * else iCloud Drive on a Mac (not for a second install or a test), else the support folder.
 */
export function backupPlace(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
  home: string = os.homedir(),
  exists: (p: string) => boolean = fs.existsSync,
): BackupPlace {
  if (env.MARKOS_BACKUP_DIR) return { folder: env.MARKOS_BACKUP_DIR, where: 'custom' }
  const icloud = path.join(/*turbopackIgnore: true*/ home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs')
  if (platform === 'darwin' && !env.MARKOS_HOME && exists(icloud)) return { folder: path.join(/*turbopackIgnore: true*/ icloud, 'MarkOS Backups'), where: 'icloud' }
  return { folder: path.join(/*turbopackIgnore: true*/ supportDir(env, platform, home), 'backups'), where: 'here' }
}

export interface SocialAccount { id: 'twitter' | 'linkedin'; name: string; connectHref: string; username: string | null; connected: boolean }
export interface ModelChoice { value: string; label: string }
export interface SeatModel { key: string; name: string; title: string; current: string }
export interface HouseRule { id: string; rule: string; origin: string }
export interface ProductSummary { id: string; name: string; url: string; intakeStatus: string }

export interface SettingsView {
  ai: AiStatus
  night: { words: NightShiftWords; running: boolean; attempts: number; hours: number; unpriced: string[] }
  connections: {
    social: SocialAccount[]
    data: Array<{ name: string; envVar: string; connected: boolean }>
    email: { ready: boolean; missing: 'key' | 'from' | null }
  }
  /** The morning brief by email (Connections). */
  morningEmail: MorningEmailView
  spend: { runBudgetUsd: number; nightBudgetUsd: number }
  hold: ControlsView
  backups: BackupPlace
  privacy: { reader: { firecrawl: boolean; jina: boolean }; mac: boolean }
  products: { count: number; active: ProductSummary | null }
  advanced: {
    seats: SeatModel[]
    models: ModelChoice[]
    rulesFor: { id: string; name: string } | null
    rules: HouseRule[]
    workingDay: { workStart: string; workEnd: string; meetingWindows: string; maxMeetings: number }
    you: { name: string; role: string; company: string; replyTo: string }
  }
}

const SOCIAL = [
  { id: 'twitter', name: 'X', connectHref: '/api/auth/twitter' },
  { id: 'linkedin', name: 'LinkedIn', connectHref: '/api/auth/linkedin' },
] as const

export async function settingsView(): Promise<SettingsView> {
  const supabase = db()
  const { product } = await getActiveProduct(supabase)
  const [{ data: profile }, { data: tokens }, { data: rules }, { count }, hold, running, data, morningEmail] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', 1).single(),
    // Only platform + username reach the browser, never the tokens themselves.
    supabase.from('social_tokens').select('platform, username'),
    product ? supabase.from('house_rules').select('id, rule, origin').eq('product_id', product.id).eq('active', true).order('created_at') : Promise.resolve({ data: [] }),
    supabase.from('products').select('id', { count: 'exact', head: true }).eq('status', 'active'),
    holdState().then(toView),
    runningNight(),
    dataConnections(),
    morningEmailView(),
  ])
  // Every render applies the seats' own models too, never profiles alone (lib/company/seats.ts).
  await loadModelOverrides()

  const team = modelFor('chief_of_staff')
  const inUse = [team, ...AGENT_KEYS.map(k => modelFor(k))]
  // Every model in use shows in the per-seat lists, plus the team's own AI.
  const extra = inUse.filter(r => OPEN_PROVIDERS.includes(r.provider))
  const models: ModelChoice[] = [
    ...MODEL_CHOICES.map(m => ({ value: refToString(m.ref), label: m.label })),
    ...[...new Set(extra.map(refToString))].map(v => ({ value: v, label: modelLabel(extra.find(r => refToString(r) === v)!) })),
  ]
  const linked = (tokens ?? []) as Array<{ platform: string; username: string | null }>
  const resendKey = Boolean(process.env.RESEND_API_KEY)
  const resendFrom = Boolean(process.env.RESEND_FROM_EMAIL)

  return {
    ai: aiStatus(),
    night: {
      words: nightShiftWords(readNightSchedule()),
      running: running !== null,
      attempts: NIGHT_ATTEMPTS,
      hours: NIGHT_HOURS,
      // AIs MarkOS can't price get no dollar cap: say so beside the night cap (gap J).
      unpriced: [...new Set(inUse.filter(modelPriceUnknown).map(r => modelLabel(r)))],
    },
    connections: {
      social: SOCIAL.map(s => {
        const t = linked.find(x => x.platform === s.id)
        return { ...s, username: t?.username ?? null, connected: Boolean(t) }
      }),
      data: data.map(d => ({ name: d.name, envVar: d.envVar, connected: d.connected })),
      email: { ready: resendKey && resendFrom, missing: !resendKey ? 'key' : !resendFrom ? 'from' : null },
    },
    morningEmail,
    spend: { runBudgetUsd: Number(profile?.run_budget_usd ?? 1), nightBudgetUsd: Number(profile?.night_budget_usd ?? 20) },
    hold,
    backups: backupPlace(),
    privacy: { reader: pageReader(), mac: process.platform === 'darwin' },
    products: {
      count: count ?? 0,
      active: product ? { id: product.id, name: product.name, url: String(product.url ?? ''), intakeStatus: String(product.intake_status ?? 'none') } : null,
    },
    advanced: {
      seats: AGENT_KEYS.filter(k => k !== 'assistant').map(k => ({ key: k, name: AGENTS[k].name, title: AGENTS[k].title, current: refToString(modelFor(k)) })),
      models,
      rulesFor: product ? { id: product.id, name: product.name } : null,
      rules: (rules ?? []) as HouseRule[],
      workingDay: {
        workStart: profile?.work_start ?? '10:00',
        workEnd: profile?.work_end ?? '19:00',
        meetingWindows: profile?.meeting_windows ?? '11:00-13:00,16:00-18:00',
        maxMeetings: Number(profile?.max_meetings_per_day ?? 3),
      },
      you: { name: profile?.name ?? '', role: profile?.role ?? '', company: profile?.company ?? '', replyTo: profile?.sender_email ?? '' },
    },
  }
}
