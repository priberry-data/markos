import fs from 'node:fs'
import path from 'node:path'
import { db } from '@/lib/db'
import { repoFromFolder } from '@/lib/company/connectors/repo-origin'
import { claudeAuthStatus } from '@/lib/llm/providers/claude-code'
import { MIN_CLAUDE_CODE, parseClaudeVersion, versionAtLeast } from './args'
import { claudeVersionText, wslClaudeAuth } from './runner'
import { ensureProbe, FIX_BWRAP, FIX_TOOLCHAIN, FIX_USERNS, FIX_WINDOWS, FIX_WSL } from './sandbox'
import { listDistros, NEEDS_WSL2, PICK_DISTRO, readWslChoice, runWsl, windowsToolLine, wslArgv, wslRoute, wslTools } from './wsl'

// Slice 7b-1 (D89): the check that gates Approve on the AI Engineer's card. Code checks five things
// and names each one that fails in plain words:
//   1. Claude Code is installed, at least MIN_CLAUDE_CODE, and signed in with a Claude plan (an
//      API-key sign-in bills each call with no cap MarkOS can hold on a CLI, so it is refused);
//   2. the OS sandbox probe passes on this computer (the walls the tests run inside);
//   3. a product has a code folder whose origin is a GitHub repo;
//   4. on Windows, WSL2 (7b-4, D100): a WSL2 distro picked in Settings, with Claude Code, git,
//      bubblewrap and Node inside it (Claude Code's own line is then the one inside WSL2);
//   5. Claude Code's managed (admin) settings allow nothing wider than the runner's own rules.
//      The runner passes --restricted and --setting-sources '', so your user, project and local
//      settings never apply (7b-0); managed settings still do, so they are what is read here.
// The card reads it (cached for a few minutes, so a page load doesn't start the sandbox each time),
// and the Approve click runs it again on the server (decisions.ts), so a stale card can't hire.
// judgeRuntime is pure, so every line, Windows included, is tested on every OS.

export type CheckKey = 'claude' | 'walls' | 'repo' | 'windows' | 'settings'
export interface CheckLine { key: CheckKey; label: string; ok: boolean; reason: string | null }
export interface RuntimeCheck { ok: boolean; lines: CheckLine[] }

/**
 * How `claude auth status` names a Claude plan sign-in, and an API-key (or cloud) one (A62). Only
 * these are known; any other value fails closed, saying what it read. Not run for real while
 * building 7b-1 (departures-7b): the values come from Claude Code's documented sign-in kinds.
 */
export const PLAN_AUTH = /^(claude\.ai|claudeai|oauth|oauth_token|subscription)$/i
export const KEY_AUTH = /api[_ -]?key|apikey|console|bedrock|vertex|foundry|third[_ -]?party/i

export interface RuntimeInputs {
  platform: string
  /** `timedOut`: `claude auth status` didn't answer in time (fails closed). */
  claude: { installed: boolean; version: string | null; loggedIn: boolean; method: string | null; timedOut?: boolean }
  /** The probe: passed, or the message it failed with. */
  walls: { ok: true } | { ok: false; message: string }
  /** A product whose first code folder's origin is on GitHub (its name), or null. */
  repo: { product: string; repo: string } | null
  /** Problems found in Claude Code's managed settings, with every file read (all of them, fix round 1). */
  managed: { files: string[]; problems: string[] }
  /**
   * 7b-4, Windows: the WSL2 distro picked (null: none), what is missing inside it, Node's major
   * version there, or the problem that stopped MarkOS from asking (no wsl.exe, no WSL2 distro).
   */
  wsl?: { distro: string | null; problem: string | null; missing: string[]; nodeMajor: number | null }
}

/** The oldest Node inside WSL2 the AI Engineer runs your tests with. */
export const MIN_WSL_NODE = 18
/** What the AI Engineer needs inside WSL2, by the name you'd install. */
const WSL_NEEDS = [['claude', 'Claude Code'], ['git', 'git'], ['bwrap', 'bubblewrap'], ['node', 'Node'], ['bash', 'bash'], ['setsid', 'setsid'], ['timeout', 'timeout']] as const

export const CHECK_LABELS: Record<CheckKey, string> = {
  claude: `Claude Code ${MIN_CLAUDE_CODE} or newer, signed in with your Claude plan`,
  walls: 'Tests can run walled off on this computer: no network, and no reach outside the AI Engineer’s copy',
  repo: 'A product whose code folder comes from GitHub',
  windows: 'On Windows: WSL2',
  settings: 'Claude Code’s admin settings allow nothing wider than the AI Engineer’s own rules',
}

/** The five lines, judged by code. Pure. */
export function judgeRuntime(i: RuntimeInputs): RuntimeCheck {
  const line = (key: CheckKey, reason: string | null): CheckLine => ({ key, label: CHECK_LABELS[key], ok: reason === null, reason })
  const c = i.claude
  const claude = !c.installed ? 'Claude Code isn’t installed on this computer.'
    : !parseClaudeVersion(c.version) ? 'MarkOS couldn’t read Claude Code’s version, so it doesn’t start.'
    : !versionAtLeast(c.version) ? `Claude Code ${parseClaudeVersion(c.version)!.join('.')} is older than ${MIN_CLAUDE_CODE}. Update Claude Code first.`
    : c.timedOut ? 'Claude Code didn’t answer when MarkOS asked how it is signed in, so it doesn’t start.'
    : !c.loggedIn ? 'Claude Code isn’t signed in. Open a terminal, run claude, and sign in with your Claude plan.'
    : c.method && KEY_AUTH.test(c.method) && !PLAN_AUTH.test(c.method) ? 'Claude Code is signed in with an API key, which bills every call with no cap MarkOS can hold. Sign in with your Claude plan instead.'
    : !c.method || !PLAN_AUTH.test(c.method) ? `MarkOS couldn’t tell how Claude Code is signed in (“${String(c.method ?? 'nothing').slice(0, 40)}”), so it doesn’t start.`
    : null
  const win = i.platform === 'win32'
  const m = i.walls.ok ? '' : i.walls.message
  const walls = i.walls.ok ? null
    : (win && !i.wsl?.distro) || m.includes(FIX_WINDOWS) ? 'Needs WSL2: on Windows the tests run inside WSL2.'
    : win && m.includes(FIX_WSL) ? FIX_WSL
    : win && m.includes(FIX_TOOLCHAIN) ? FIX_TOOLCHAIN
    : win ? 'The walls for the tests didn’t hold inside WSL2 when MarkOS tried them, so the AI Engineer can’t run here.'
    : m.includes(FIX_BWRAP) ? FIX_BWRAP
    : m.includes(FIX_USERNS) ? 'Your system blocks the user namespaces the walls need: see the README’s Linux line.'
    : m.includes(FIX_TOOLCHAIN) ? FIX_TOOLCHAIN
    : i.platform === 'darwin' ? 'This Mac’s walls for the tests didn’t hold when MarkOS tried them, so the AI Engineer can’t run here.'
    : 'The walls for the tests didn’t hold when MarkOS tried them, so the AI Engineer can’t run here.'
  const repo = i.repo ? null : 'None of your products has a code folder whose origin is on GitHub. Add the folder in the product’s settings.'
  // 7b-4 (D100): the distro's own line. With nothing known about WSL2 (no wsl.exe answered), or no
  // distro picked, it fails closed.
  const w = i.wsl
  const windows = !win ? null
    : !w ? 'Needs WSL2: on Windows the AI Engineer runs through WSL2, with Claude Code, git, bubblewrap and Node inside it.'
    : w.problem ? `Needs WSL2: ${w.problem}`
    : !w.distro ? `Needs WSL2: ${PICK_DISTRO}`
    : w.missing.length ? `Inside WSL2 (${w.distro}), install ${w.missing.join(', ')}.`
    : w.nodeMajor === null || w.nodeMajor < MIN_WSL_NODE ? `Inside WSL2 (${w.distro}), Node ${w.nodeMajor ?? '?'} is older than ${MIN_WSL_NODE}. Update Node there.`
    : null
  const settings = !i.managed.problems.length ? null
    : `Claude Code’s admin settings${i.managed.files.length ? ` (${i.managed.files.join(', ')})` : ''} ${i.managed.problems.join('; ')}. Remove that, or ask whoever manages this computer.`
  const lines = [line('claude', claude), line('walls', walls), line('repo', repo), line('windows', windows), line('settings', settings)]
  // Passed on Windows: the line says what it found inside WSL2.
  if (win && w?.distro && windows === null) {
    lines[3] = { ...lines[3], label: `WSL2 · ${w.distro}: Claude Code${claude === null ? ' signed in' : ''} · git · bubblewrap · Node ${w.nodeMajor}` }
  }
  return { ok: lines.every(l => l.ok), lines }
}

/** Where Claude Code reads managed (admin) settings, per OS. */
export function managedSettingsFiles(platform: string = process.platform, env: Record<string, string | undefined> = process.env): string[] {
  if (platform === 'darwin') return ['/Library/Application Support/ClaudeCode/managed-settings.json']
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files'
    const pd = env.ProgramData || 'C:\\ProgramData'
    return [path.win32.join(pf, 'ClaudeCode', 'managed-settings.json'), path.win32.join(pd, 'ClaudeCode', 'managed-settings.json')]
  }
  return ['/etc/claude-code/managed-settings.json']
}

/**
 * What in a managed settings file reaches wider than the runner (pure): any allow rule (the runner
 * allows only its five tools inside the copy), extra working folders, a bypass mode, or hooks
 * (they would run inside its process). A file that can't be read as JSON fails closed.
 */
export function managedSettingsProblems(text: string): string[] {
  let s: { permissions?: { allow?: unknown; additionalDirectories?: unknown; defaultMode?: unknown }; hooks?: unknown; env?: unknown; apiKeyHelper?: unknown }
  try { s = JSON.parse(text) } catch { return ['couldn’t be read'] }
  if (!s || typeof s !== 'object') return ['couldn’t be read']
  const out: string[] = []
  const n = (v: unknown) => (Array.isArray(v) ? v.length : 0)
  if (n(s.permissions?.allow)) out.push(`allow ${n(s.permissions?.allow)} tool rule${n(s.permissions?.allow) === 1 ? '' : 's'}`)
  if (n(s.permissions?.additionalDirectories)) out.push('add working folders')
  if (s.permissions?.defaultMode === 'bypassPermissions') out.push('turn permission checks off')
  if (s.hooks && typeof s.hooks === 'object' && Object.keys(s.hooks as object).length) out.push('run hooks')
  // Where Claude Code sends its calls, or which key it bills (fix round 1): an admin can set these
  // under env, which no flag of the runner's overrides, so the plan sign-in check would mean nothing.
  const env = s.env && typeof s.env === 'object' ? Object.keys(s.env as object).filter(k => MANAGED_ENV.test(k)) : []
  if (env.length) out.push(`set where Claude Code sends its calls or what it signs in with (${env.slice(0, 3).join(', ')})`)
  if (typeof s.apiKeyHelper === 'string' && s.apiKeyHelper.trim()) out.push('run a key helper (apiKeyHelper)')
  return out
}

/** The managed env names that change where calls go or how they are billed. */
export const MANAGED_ENV = /^(ANTHROPIC_|CLAUDE_CODE_USE_|AWS_BEARER_TOKEN_BEDROCK$)/

/** Every managed settings file there is (Windows has two places), each read; none stops the others. */
export function readManaged(platform: string = process.platform, files: string[] = managedSettingsFiles(platform)): RuntimeInputs['managed'] {
  const found: string[] = []
  const problems: string[] = []
  for (const file of files) {
    let text: string
    try { text = fs.readFileSync(file, 'utf8') } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      found.push(file); problems.push('couldn’t be read'); continue
    }
    found.push(file)
    problems.push(...managedSettingsProblems(text))
  }
  return { files: found, problems: [...new Set(problems)] }
}

/** A promise, or `fallback` once `ms` passes (the child it waits on is lib/llm's; it is left to end). */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(fallback), ms)
    p.then(v => { clearTimeout(timer); resolve(v) }, () => { clearTimeout(timer); resolve(fallback) })
  })
}

/** How long `claude auth status` may take before the line fails closed. */
export const AUTH_WAIT_MS = 15_000

/** A product with a code folder whose origin is GitHub: the one named, else the first that has one. */
async function githubProduct(productId?: string | null): Promise<RuntimeInputs['repo']> {
  let q = db().from('products').select('id, name, repo_paths').order('created_at')
  if (productId) q = q.eq('id', productId)
  const { data } = await q
  for (const p of data ?? []) {
    const folder = ((p.repo_paths ?? []) as string[])[0]
    if (!folder) continue
    const { repo } = await repoFromFolder(folder)
    if (repo) return { product: String(p.name), repo }
  }
  return null
}

/** Gathers the inputs on this computer (the probe runs here when no recent pass is known). */
export async function gatherRuntime(productId?: string | null, platform: string = process.platform, o: { authWaitMs?: number } = {}): Promise<RuntimeInputs> {
  // Both only print (the runner and lib/llm's provider start them: only those two start Claude Code).
  // claudeAuthStatus (lib/llm, unchanged) has no time limit, and Today draws the card: it gets one here.
  const timedOut = { installed: true, loggedIn: false, method: null, timedOut: true }
  // 7b-4: on Windows the Claude Code that counts is the one inside WSL2 (its own sign-in).
  const win = platform === 'win32'
  const [version, auth, repo, wsl] = await Promise.all([
    claudeVersionText(),
    withTimeout<{ installed: boolean; loggedIn: boolean; method: string | null; timedOut?: boolean }>(win ? wslClaudeAuth() : claudeAuthStatus(), o.authWaitMs ?? AUTH_WAIT_MS, timedOut),
    githubProduct(productId),
    win ? gatherWsl() : Promise.resolve(undefined),
  ])
  let walls: RuntimeInputs['walls']
  try { await ensureProbe(); walls = { ok: true } } catch (err) { walls = { ok: false, message: String((err as Error).message ?? err) } }
  // Review 7b-4, S4: on Windows the Claude Code that runs is the one inside WSL2, so its managed
  // settings are the distro's /etc/claude-code/managed-settings.json, read there.
  const managed = win ? await readManagedInWsl() : readManaged(platform)
  return { platform, claude: { installed: auth.installed, version, loggedIn: auth.loggedIn, method: auth.method, timedOut: auth.timedOut }, walls, repo, managed, ...(wsl ? { wsl } : {}) }
}

/** Claude Code's managed settings inside WSL2 (A56: the same Linux place as on Linux). */
export const WSL_MANAGED_FILE = '/etc/claude-code/managed-settings.json'
/**
 * The fixed text that reads it inside the distro: exit 3 when nothing is there, the file on stdout
 * when it is, any other exit when it can't be read.
 */
export const READ_MANAGED_SH = `f=${WSL_MANAGED_FILE}; if [ ! -e "$f" ] && [ ! -L "$f" ]; then exit 3; fi; exec cat -- "$f"`

/** Review 7b-4, S4: the distro's managed settings, judged as on Linux; none picked yet reads as none (the WSL2 line fails then). */
export async function readManagedInWsl(): Promise<RuntimeInputs['managed']> {
  let route
  try { route = wslRoute('win32') } catch { return { files: [], problems: [] } }
  if (!route) return { files: [], problems: [] }
  const label = `${route.distro}: ${WSL_MANAGED_FILE}`
  const r = await runWsl(wslArgv(route.distro, '/', ['/bin/sh', '-c', READ_MANAGED_SH, 'markos-managed']))
  if (r.error === null && r.code === 3) return { files: [], problems: [] }
  if (r.error !== null || r.code !== 0) return { files: [label], problems: ['couldn’t be read'] }
  return { files: [label], problems: managedSettingsProblems(r.stdout.toString('utf8')) }
}

/** 7b-4, Windows: the distro picked, still there as WSL2, and what is installed inside it. */
export async function gatherWsl(): Promise<NonNullable<RuntimeInputs['wsl']>> {
  const none = (problem: string | null) => ({ distro: null, problem, missing: [], nodeMajor: null })
  const list = await listDistros()
  if (list.problem) return none(list.problem)
  const picked = readWslChoice()
  if (!picked) return none(null)
  const d = list.distros.find(x => x.name === picked.distro)
  if (!d) return none(`The distro picked for the AI Engineer (${picked.distro}) isn’t installed any more. ${PICK_DISTRO}`)
  if (d.version !== 2) return none(`${picked.distro} ${NEEDS_WSL2}. ${PICK_DISTRO}`)
  const t = await wslTools(picked.distro)
  if (t.problem) return none(t.problem)
  // Review 7b-4, B1: a tool found only on the Windows side is said as that.
  const windows = WSL_NEEDS.filter(([k]) => t.windows.includes(k)).map(([, name]) => name)
  if (windows.length) return { ...none(windowsToolLine(picked.distro, windows)), distro: picked.distro }
  const missing = WSL_NEEDS.filter(([k]) => !t.paths[k]).map(([, name]) => name)
  const major = /^v?(\d+)\./.exec(t.nodeVersion ?? '')
  return { distro: picked.distro, problem: null, missing, nodeMajor: major ? Number(major[1]) : null }
}

/** How long the card may show a result without checking again. The Approve click always checks again. */
export const CHECK_FOR_MS = 5 * 60_000
const shared = globalThis as { __markosRuntimeCheck?: { at: number; key: string; result: RuntimeCheck } }

/** The five lines for the card (cached briefly) or, with `fresh`, checked now (the Approve click). */
export async function runtimeCheck(productId?: string | null, o: { fresh?: boolean } = {}): Promise<RuntimeCheck> {
  // Review 7b-4, S3: a result is for its own distro too (picking another one checks again).
  let distro = ''
  try { distro = wslRoute()?.distro ?? '' } catch { /* none picked */ }
  const key = `${productId ?? ''}|${distro}`
  const hit = shared.__markosRuntimeCheck
  if (!o.fresh && hit && hit.key === key && performance.now() - hit.at < CHECK_FOR_MS) return hit.result
  const result = judgeRuntime(await gatherRuntime(productId))
  shared.__markosRuntimeCheck = { at: performance.now(), key, result }
  return result
}

/** The failing lines as one sentence, for a refused Approve. */
export function failingText(c: RuntimeCheck): string {
  return c.lines.filter(l => !l.ok).map(l => l.reason).join(' ')
}
