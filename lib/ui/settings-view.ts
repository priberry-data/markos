// Everything Settings shows, read once on the server. The screen itself
// (components/settings/settings-screen.tsx) renders from this view without a database, so
// a test can render it from a fixture.
import fs from 'node:fs'
import { connectionsView, type ConnectionView } from '@/lib/company/connections'
import os from 'node:os'
import path from 'node:path'
import { db } from '@/lib/db'
import { now } from '@/lib/utils/clock'
import { getActiveProduct } from '@/lib/products/active'
import { AGENTS, AGENT_KEYS, MODEL_CHOICES, OPEN_PROVIDERS, modelFor, parseRef, refToString, teamDefault } from '@/lib/llm/models'
import { ENGINEER_DEFAULT_MODEL, listSeats, loadModelOverrides, type Seat } from '@/lib/company/seats'
import { ENGINEER_KEY, RETIRED_AGENT_KEYS, isHireKey } from '@/lib/engine/schemas'
import { aiStatus, modelLabel } from '@/lib/llm/ai-status'
import type { AiStatus } from '@/lib/llm/presets'
import { billedCapFrom, modelPriceUnknown } from '@/lib/company/spend'
import { holdState, toView, type ControlsView } from '@/lib/company/controls'
import { readNightSchedule } from '@/lib/company/night-health'
import { NIGHT_ATTEMPTS, NIGHT_HOURS } from '@/lib/engine/execs/night'
import { dataConnections } from '@/lib/engine/execs/data-team'
import { pageReader } from '@/lib/api/firecrawl'
import { supportDir } from '@/lib/utils/app-dirs'
import { morningEmailView, type MorningEmailView } from '@/lib/company/brief-email'
import { POLICY_UNREADABLE, aiPolicy, aiPolicyUnreadable, fallbackModels, keepEverythingLocal, seatsNotHere, workingAgents } from '@/lib/company/privacy'
import { smallModel, testOf } from '@/lib/company/ai-test'
import { fallbackAllowed, placeWords, whereItRuns } from '@/lib/company/local'
import { listOllamaModels } from '@/lib/llm/providers/ollama'
import { searchModelFor } from '@/lib/company/llm'
import type { ModelRef } from '@/lib/llm/types'
import { runningNight } from './nights'
import { plainRole } from './seats'

/** Security runs as `platform` (6a-2); since Platform retired (7a-1) that model row is Security's, in its own words. */
const SECURITY_TITLE = 'reads your code for risky patterns'
import { nightShiftWords, type NightShiftWords } from './settings'
import { minutesPerDay } from '@/lib/company/attention'
import { windowsEngineerLabel } from '@/lib/ui/windows-label'

export interface BackupPlace {
  folder: string
  /** custom: MARKOS_BACKUP_DIR; icloud: iCloud Drive on a Mac; here: the MarkOS folder on this computer. */
  where: 'custom' | 'icloud' | 'here'
}

/**
 * Where the nightly backup goes. Mirrors backupDirFor() in scripts/paths.mjs: MARKOS_BACKUP_DIR,
 * else iCloud Drive on a Mac (not for a second install or a test, and not while Keep everything
 * on this computer is on: F7), else the support folder.
 */
export function backupPlace(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
  home: string = os.homedir(),
  exists: (p: string) => boolean = fs.existsSync,
  keepLocal: boolean = keepEverythingLocal(env),
): BackupPlace {
  if (env.MARKOS_BACKUP_DIR) return { folder: env.MARKOS_BACKUP_DIR, where: 'custom' }
  const icloud = path.join(/*turbopackIgnore: true*/ home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs')
  if (platform === 'darwin' && !env.MARKOS_HOME && !keepLocal && exists(icloud)) return { folder: path.join(/*turbopackIgnore: true*/ icloud, 'MarkOS Backups'), where: 'icloud' }
  return { folder: path.join(/*turbopackIgnore: true*/ supportDir(env, platform, home), 'backups'), where: 'here' }
}

export interface SocialAccount { id: 'twitter' | 'linkedin'; name: string; connectHref: string; username: string | null; connected: boolean }
export interface ModelChoice { value: string; label: string }
/** place: where the seat's model runs, in words ("on this computer"), or null when there's nothing to say. */
/** tripped: why the seat breaker turned it off (Slice 4b-4), or null. */
export interface SeatModel { key: string; name: string; title: string; current: string; place?: string | null; tripped?: string | null }
/**
 * A role you added, on its own row in Advanced (Slice 7c-2, D107): its pick is saved to its own seat
 * row. `claudeOnly`: the AI Engineer, which offers Claude Code models only.
 */
export interface HiredModel extends SeatModel { claudeOnly?: boolean }

/** Keep everything on this computer (Slice 4a-1), read from ai-policy.json, not the env alone. */
export interface KeepLocalView {
  on: boolean
  /** MARKOS_KEEP_LOCAL=1 forces it on. */
  forced: boolean
  /** The founder chose; otherwise it follows the models. */
  chosen: boolean
  /** Seats whose model isn't on this computer: switch these first to turn it on. */
  notHere: string[]
  /** On a Mac, backups stay off iCloud Drive while it's on. */
  mac: boolean
  /** ai-policy.json is there but can't be read: it stays on and can't be changed (round 2). */
  unreadable?: string
}

/** A model the team uses, with its last full-size Test (Slice 4a-3). */
export interface ModelTestView { model: string; label: string; test: { at: string; seconds: number; ok: boolean; firstTry: boolean } | null; simple: boolean; asked: boolean }

/**
 * When your Claude plan runs out at night (Slice 4a-4, F1). Only on a team on the Claude plan.
 * ready: Ollama models on this computer that passed the full-size Test (the row shows only then);
 * untested: other Ollama models on this computer, which can be tested from here.
 */
export interface FallbackView { on: boolean; model: string; ready: ModelChoice[]; untested: ModelChoice[] }

/** One of your repeats as Settings > Repeats lists it (Slice 4a-5). */
export interface RepeatView { id: string; name: string; words: string; last: string | null; next: string | null; paused: boolean; held: boolean }

/** Where the team's AI and the search AI run, in words (Slice 4a-1). */
export interface AiPlaces { team: string | null; search: string | null }
export interface HouseRule { id: string; rule: string; origin: string }
export interface ProductSummary { id: string; name: string; url: string; intakeStatus: string }

export interface SettingsView {
  ai: AiStatus
  night: { words: NightShiftWords; running: boolean; attempts: number; hours: number; unpriced: string[] }
  connections: {
    social: SocialAccount[]
    data: Array<{ name: string; envVar: string; connected: boolean }>
    email: { ready: boolean; missing: 'key' | 'from' | null }
    /** The Support inbox, GitHub and Stripe for the active product (6b-0): "Connected" only, never a key. */
    outside?: ConnectionView[]
  }
  /** The morning brief by email (Connections). */
  morningEmail: MorningEmailView
  /** billedUsd: the night's cap on AI keys that bill per call (4a-7, F3), $5 unless changed. */
  spend: { runBudgetUsd: number; nightBudgetUsd: number; billedUsd?: number }
  hold: ControlsView
  /** The attention meter (Slice 4b-6): this week's minutes a day here; null with none this week. */
  attention?: { perDay: number | null }
  backups: BackupPlace
  privacy: { reader: { firecrawl: boolean; jina: boolean }; mac: boolean; keepLocal?: KeepLocalView }
  places?: AiPlaces
  /** Every distinct model the team uses, with its full-size Test (Slice 4a-3). */
  tests?: ModelTestView[]
  fallback?: FallbackView
  /** Your repeats; absent until one exists (week-one rule). */
  repeats?: RepeatView[]
  /** Slice 7c-1: Settings → Calendar: the combined file's place, how many dates it holds, and the events you typed. */
  calendar?: CalendarView
  /** Slice 7b-3: Settings → AI Engineer, while it is on the team; absent otherwise. */
  engineer?: EngineerSettingsView
  products: { count: number; active: ProductSummary | null }
  advanced: {
    seats: SeatModel[]
    /** Slice 7c-2: each role you added that isn't retired, with its model. */
    hired?: HiredModel[]
    models: ModelChoice[]
    rulesFor: { id: string; name: string } | null
    rules: HouseRule[]
    you: { name: string; role: string; company: string; replyTo: string }
  }
}

/** Settings → Calendar (7c-1, D106). */
export interface CalendarView { file: string; dates: number; typed: Array<{ id: string; title: string; startsAt: string; minutes: number }> }

/** Settings → AI Engineer (7b-3): the attribution opt-in (D98) and its copies with their size (D116). */
export interface EngineerSettingsView {
  saysAi: boolean
  copies: Array<{ folder: string; size: string; state: string | null; words: string | null }>
  /**
   * 7b-4 (D100), Windows only: the WSL2 distro it runs in. `label` is the one Windows line
   * (lib/ui/windows-label.ts); `distros` each with whether it can be picked (WSL2 only).
   */
  wsl?: { label: string; picked: string | null; distros: Array<{ name: string; label: string; usable: boolean }>; problem: string | null; rootUser?: string | null }
}

const SOCIAL = [
  { id: 'twitter', name: 'X', connectHref: '/api/auth/twitter' },
  { id: 'linkedin', name: 'LinkedIn', connectHref: '/api/auth/linkedin' },
] as const

export async function settingsView(): Promise<SettingsView> {
  const supabase = db()
  const { product } = await getActiveProduct(supabase)
  // The seats the seat breaker turned off (Slice 4b-4), with why; empty when the team can't be read.
  const seatRows = await listSeats().catch(() => [])
  const tripped = new Map(seatRows.filter(s => s.tripped_at).map(s => [s.key, s.tripped_reason ?? 'Off after 3 failed nights']))
  // Platform retired (7a-1, D86), but Security runs as its AI key: the row stays while Security is on the team, named Security.
  const securityOnTeam = seatRows.some(s => s.key === 'security' && s.status !== 'retired')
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
  // A role you added may run on a model of its own (7c-2): it is offered on every row too.
  const hiredRefs = seatRows.filter(s => isHireKey(s.key) && s.status !== 'retired' && s.model).map(s => parseRef(s.model)).filter((r): r is ModelRef => !!r)
  const extra = [...inUse, ...hiredRefs].filter(r => OPEN_PROVIDERS.includes(r.provider))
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
      outside: connectionsView(product?.id ?? null),
    },
    morningEmail,
    spend: { runBudgetUsd: Number(profile?.run_budget_usd ?? 1), nightBudgetUsd: Number(profile?.night_budget_usd ?? 20), billedUsd: billedCapFrom(profile?.night_billed_usd) },
    hold,
    attention: { perDay: await minutesPerDay().catch(() => null) },
    backups: backupPlace(),
    privacy: { reader: pageReader(), mac: process.platform === 'darwin', keepLocal: keepLocalView() },
    places: aiPlaces(team),
    tests: modelTests(),
    fallback: await fallbackView(),
    repeats: await repeatsView(),
    calendar: await calendarView(),
    ...(seatRows.some(s => s.key === 'ai_engineer' && s.status !== 'retired') ? { engineer: await engineerView(profile?.engineer_says_ai === true) } : {}),
    products: {
      count: count ?? 0,
      active: product ? { id: product.id, name: product.name, url: String(product.url ?? ''), intakeStatus: String(product.intake_status ?? 'none') } : null,
    },
    advanced: {
      seats: AGENT_KEYS.filter(k => k !== 'assistant' && !RETIRED_AGENT_KEYS.includes(k) && (k !== 'platform' || securityOnTeam)).map(k => ({ key: k, name: AGENTS[k].name, title: plainRole(AGENTS[k].title), current: refToString(modelFor(k)), place: placeWords(whereItRuns(modelFor(k))), tripped: tripped.get(k) ?? null }))
        .map(r => (r.key === 'platform' ? { ...r, name: 'Security', title: SECURITY_TITLE } : r)),
      hired: hiredRows(seatRows, tripped),
      models,
      rulesFor: product ? { id: product.id, name: product.name } : null,
      rules: (rules ?? []) as HouseRule[],
      you: { name: profile?.name ?? '', role: profile?.role ?? '', company: profile?.company ?? '', replyTo: profile?.sender_email ?? '' },
    },
  }
}

/**
 * Advanced's rows for the roles you added (7c-2, D107), each with the model its work uses: its own
 * pick, else the model of the AI key it runs as. The AI Engineer's is Claude Code's, Sonnet unless
 * picked. Call after the seats' models are loaded.
 */
export function hiredRows(seats: Array<Pick<Seat, 'key' | 'name' | 'title' | 'runs_as' | 'model' | 'status' | 'origin'>>, tripped: Map<string, string> = new Map()): HiredModel[] {
  return seats.filter(s => isHireKey(s.key) && s.origin === 'founder' && s.status !== 'retired').map(s => {
    const engineer = s.key === ENGINEER_KEY
    const current = engineer ? (s.model?.startsWith('claude-code:') ? s.model : ENGINEER_DEFAULT_MODEL) : s.model ?? refToString(modelFor(s.runs_as))
    const ref = parseRef(current)
    return { key: s.key, name: s.name, title: plainRole(s.title), current, place: ref ? placeWords(whereItRuns(ref)) : null, tripped: tripped.get(s.key) ?? null, ...(engineer ? { claudeOnly: true } : {}) }
  })
}

/** Settings → Calendar (7c-1): read only; the file itself is written where a date changes. */
export async function calendarView(): Promise<CalendarView | undefined> {
  const c = await import('@/lib/company/calendar-file')
  try {
    const [events, typed] = await Promise.all([c.calendarEvents(), c.typedRows()])
    return { file: c.calendarFile(), dates: events.length, typed: typed.map(t => ({ id: t.id, title: t.title, startsAt: t.starts_at, minutes: t.minutes })) }
  } catch {
    return undefined
  }
}

/** Settings → AI Engineer (7b-3). The copies are read from disk; a folder that can't be read lists none. */
async function engineerView(saysAi: boolean, platform: string = process.platform): Promise<EngineerSettingsView> {
  const { listCopies, sizeWords } = await import('@/lib/engineer/copies')
  const copies = await listCopies().catch(() => [])
  const view: EngineerSettingsView = { saysAi, copies: copies.map(c => ({ folder: c.folder, size: sizeWords(c.bytes), state: c.state, words: c.words })) }
  const label = windowsEngineerLabel(platform)
  if (label) view.wsl = await wslView(label)
  return view
}

/** Settings → AI Engineer on Windows (7b-4): the WSL2 distros, the one picked, or why none can be. */
export async function wslView(label: string): Promise<NonNullable<EngineerSettingsView['wsl']>> {
  const w = await import('@/lib/engineer/wsl')
  const list = await w.listDistros().catch(() => ({ distros: [], problem: w.WSL_MISSING }))
  const picked = w.readWslChoice()
  return {
    label,
    picked: picked?.distro ?? null,
    // Review 7b-4, N3: a distro whose default user is root.
    rootUser: picked?.home === '/root' ? `${picked.distro}’s default user is root. Make a normal user its default, so the AI Engineer doesn’t work as root there.` : null,
    distros: list.distros.map(d => ({ name: d.name, label: w.distroLabel(d), usable: d.version === 2 })),
    problem: list.problem,
  }
}

/** The switch as Settings shows it. Call after the seats' models are loaded. */
export function keepLocalView(env: Record<string, string | undefined> = process.env): KeepLocalView {
  return {
    on: keepEverythingLocal(env),
    forced: env.MARKOS_KEEP_LOCAL?.trim() === '1',
    chosen: typeof aiPolicy().keepLocal === 'boolean',
    notHere: [...new Set(seatsNotHere().map(s => s.name))],
    mac: process.platform === 'darwin',
    ...(aiPolicyUnreadable() ? { unreadable: POLICY_UNREADABLE } : {}),
  }
}

/** "on this computer" for the team's AI; "searches use Gemini · billed" for the AI that searches. */
export function aiPlaces(team: ModelRef): AiPlaces {
  const search = searchModelFor('research')
  const searchPlace = search ? placeWords(whereItRuns(search)) : null
  return {
    team: placeWords(whereItRuns(team)),
    search: search ? `searches use ${modelLabel(search)}${searchPlace ? ` · ${searchPlace}` : ''}` : null,
  }
}

/** Each distinct model the working seats use, with its last full-size Test. */
export function modelTests(): ModelTestView[] {
  const refs = new Map<string, ModelRef>()
  for (const k of workingAgents()) { const r = modelFor(k); refs.set(refToString(r), r) }
  const asked = aiPolicy().simpleAnswers ?? []
  return [...refs.entries()].map(([model, ref]) => ({ model, label: modelLabel(ref), test: testOf(ref), simple: smallModel(ref), asked: asked.includes(model) }))
}

/** The fallback row's facts, or undefined when the team isn't on the Claude plan. Never makes an AI call. */
export async function fallbackView(list: () => Promise<string[]> = () => listOllamaModels()): Promise<FallbackView | undefined> {
  if (teamDefault()?.provider !== 'claude-code') return undefined
  const choice = (key: string): ModelChoice => {
    const ref = parseRef(key)
    return { value: key, label: ref ? modelLabel(ref) : key }
  }
  const ready = fallbackModels()
  // What Ollama on this computer has (a short request to this computer, no AI call).
  const installed = await list().catch(() => [] as string[])
  const untested = installed.map(m => `ollama:${m}`).filter(k => !ready.includes(k) && fallbackAllowed(parseRef(k)))
  const saved = aiPolicy().fallback
  return {
    on: Boolean(saved?.on && ready.includes(saved.model)),
    model: saved?.model && ready.includes(saved.model) ? saved.model : ready[0] ?? '',
    ready: ready.map(choice),
    untested: untested.map(choice),
  }
}

/** Settings > Repeats: every repeat that isn't deleted, or undefined when there are none. */
export async function repeatsView(at: Date = now()): Promise<RepeatView[] | undefined> {
  const { cadenceWords, listRoutines, nextRun, nightDateOf } = await import('@/lib/company/routines')
  const { routines, runs } = await listRoutines().catch(() => ({ routines: [], runs: [] }))
  if (!routines.length) return undefined
  return routines.map(r => {
    const last = runs.find(x => x.routine_id === r.id)?.at ?? null
    // From the next night's date (review 4a, D2): at 15:00 today's 02:00 night has gone.
    const next = nextRun(r, runs, nightDateOf(at))
    return { id: r.id, name: r.name, words: cadenceWords(r), last, next: next ? next.toISOString() : null, paused: Boolean(r.paused_at), held: Boolean(r.held_reason) }
  })
}
