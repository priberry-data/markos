// Keys for outside services (Slice 6b-0, D70): the Support inbox's app password, a GitHub token,
// a Stripe restricted key and (7c-3, D108) a Plausible Stats API key. One file, outside-keys.json in MarkOS's own folder on this computer
// (beside ai.json and ai-policy.json, readable only by you), never in the database: so never in a
// backup, an export or Analytics' SQL, by construction. Keyed by product, then service.
//
// No route ever returns a stored value: the screens show "Connected" only. liveSecrets()
// (./secret-scan.ts) reads every value here, so the event log, the brief email and the Checker hide
// one if a model ever echoes it. A key is never put in a prompt: the connectors and the inbox use it
// in code only (./outside-fetch.ts, ./support/imap.ts).
//
// Env overrides, for CI and setups that keep keys in the environment: MARKOS_IMAP_PASSWORD,
// MARKOS_GITHUB_TOKEN, MARKOS_STRIPE_KEY and MARKOS_PLAUSIBLE_KEY (their names end in _PASSWORD,
// _TOKEN and _KEY, so liveSecrets already treats them as secrets). An override applies to every product.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { supportDir } from '@/lib/utils/app-dirs'
import { githubTokenProblem, plausibleKeyProblem, stripeKeyProblem } from './key-shapes'

// `github_write` (7a-4, D105): the AI Engineer's write token, a separate slot from the read-only
// `github`. It has no env override (an override would apply to every product). 7b-3 connects it in
// Settings → Connections ("AI Engineer: write access"); CONNECT_SERVICES is what Settings' route takes.
export const OUTSIDE_SERVICES = ['imap', 'github', 'stripe', 'github_write', 'plausible'] as const
export type OutsideService = (typeof OUTSIDE_SERVICES)[number]
export const isOutsideService = (s: unknown): s is OutsideService => typeof s === 'string' && (OUTSIDE_SERVICES as readonly string[]).includes(s)
/** The services Settings → Connections can connect today. */
export const CONNECT_SERVICES = ['imap', 'github', 'stripe', 'github_write', 'plausible'] as const
export type ConnectService = (typeof CONNECT_SERVICES)[number]
export const isConnectService = (s: unknown): s is ConnectService => typeof s === 'string' && (CONNECT_SERVICES as readonly string[]).includes(s)

/** One connection: the secret (null for a public GitHub repo read with no token) and plain settings (host, user, repo). */
export interface OutsideKey {
  secret: string | null
  /** Never a secret: shown on the screen (the repo, the mailbox address, the provider). */
  config: Record<string, string>
  /** When it was saved. */
  at: string
}

interface KeyFile { v: 1; products: Record<string, Partial<Record<OutsideService, OutsideKey>>> }

/** The env overrides. None for `github_write` (D105): MARKOS_GITHUB_WRITE_TOKEN is never read. */
const ENV: Partial<Record<OutsideService, string>> = { imap: 'MARKOS_IMAP_PASSWORD', github: 'MARKOS_GITHUB_TOKEN', stripe: 'MARKOS_STRIPE_KEY', plausible: 'MARKOS_PLAUSIBLE_KEY' }
const envValue = (service: OutsideService, env: Record<string, string | undefined>) => { const name = ENV[service]; return name ? (env[name] ?? '').trim() : '' }

export const outsideKeysFile = () => path.join(/*turbopackIgnore: true*/ supportDir(), 'outside-keys.json')

/** Said when the file would sit somewhere a commit or a backup could carry it. */
export const KEYS_FILE_REFUSED = 'MarkOS keeps outside keys only in its own folder on this computer, and that folder is inside this code folder or the backup folder. Move MarkOS’s folder (MARKOS_HOME) somewhere else first.'
/** Said when the file is there but can't be read: nothing is overwritten. */
export const KEYS_FILE_UNREADABLE = 'MarkOS can’t read outside-keys.json in its folder on this computer, so nothing was changed. Fix or delete that file, then connect again.'

const fold = (p: string) => (process.platform === 'win32' ? path.resolve(/*turbopackIgnore: true*/ p).toLowerCase() : path.resolve(/*turbopackIgnore: true*/ p))
function inside(file: string, folder: string): boolean {
  const rel = path.relative(fold(folder), fold(file))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}
/** The real path of a folder, or the path itself while it doesn't exist yet. */
const real = (p: string) => { try { return fs.realpathSync(p) } catch { return path.resolve(/*turbopackIgnore: true*/ p) } }

/**
 * The folders the file must never be inside: this code folder (a commit could carry it) and the
 * backup folders (MARKOS_BACKUP_DIR, iCloud Drive's "MarkOS Backups", and the support folder's own
 * "backups"). Checked on real paths, so a link can't move the file into one.
 */
export function forbiddenFolders(env: Record<string, string | undefined> = process.env): string[] {
  const out = [process.cwd(), path.join(/*turbopackIgnore: true*/ supportDir(env), 'backups'),
    path.join(/*turbopackIgnore: true*/ os.homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'MarkOS Backups')]
  if (env.MARKOS_BACKUP_DIR) out.push(env.MARKOS_BACKUP_DIR)
  return out
}

/** Whether the key file's place is allowed (never inside the repo or a backup folder). */
export function keysFilePlaceOk(file: string = outsideKeysFile(), env: Record<string, string | undefined> = process.env): boolean {
  const dir = real(path.dirname(file))
  return !forbiddenFolders(env).some(f => inside(dir, real(f)) || inside(path.join(/*turbopackIgnore: true*/ dir, path.basename(file)), real(f)))
}

class Unreadable extends Error {}

function readFile(): KeyFile {
  const file = outsideKeysFile()
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { v: 1, products: {} }
    throw new Unreadable(KEYS_FILE_UNREADABLE)
  }
  try {
    const parsed = JSON.parse(raw) as KeyFile
    if (!parsed || typeof parsed !== 'object' || typeof parsed.products !== 'object' || parsed.products === null) throw new Error('shape')
    return parsed
  } catch {
    throw new Unreadable(KEYS_FILE_UNREADABLE)
  }
}

/** Tests only: a rename that fails the way Windows fails while another program holds the file. */
let renameForTests: ((from: string, to: string) => void) | null = null
export function setRenameForTests(fn: ((from: string, to: string) => void) | null): void {
  if (!process.env.VITEST) throw new Error('setRenameForTests is for tests only')
  renameForTests = fn
}

/**
 * The whole file, written to a temporary file and renamed over, so it is never half-written; 0600.
 * On Windows the per-user folder is the guard (as privacy.ts). A rename refused because another
 * program holds the file (EPERM, EBUSY, EACCES on Windows) is tried once more, then a plain error.
 */
function writeFile(next: KeyFile): void {
  const file = outsideKeysFile()
  if (!keysFilePlaceOk(file)) throw new Error(KEYS_FILE_REFUSED)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 })
  const rename = renameForTests ?? fs.renameSync
  try {
    try {
      rename(tmp, file)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw err
      rename(tmp, file)
    }
  } catch {
    try { fs.unlinkSync(tmp) } catch { /* already gone */ }
    // Never the error's own text: it names the path, and nothing about the key, but stays plain.
    throw new Error('MarkOS couldn’t save the key on this computer: another program may have outside-keys.json open. Close it and try again.')
  }
  try { fs.chmodSync(file, 0o600) } catch { /* Windows: the folder is already per-user */ }
}

/**
 * Why an env override's key is refused, by the same checks as Connect (review 6b): a classic GitHub
 * token or a Stripe secret key in MARKOS_GITHUB_TOKEN or MARKOS_STRIPE_KEY is never used, nor a
 * MARKOS_PLAUSIBLE_KEY that isn't shaped like a Plausible key (7c-3). Null
 * when there is no override, or it passes.
 */
export function envKeyProblem(service: OutsideService, env: Record<string, string | undefined> = process.env): string | null {
  const override = envValue(service, env)
  if (!override) return null
  return service === 'github' ? githubTokenProblem(override) : service === 'stripe' ? stripeKeyProblem(override) : service === 'plausible' ? plausibleKeyProblem(override) : null
}

/** The connection for a product and service, with the env override applied to the secret; null when there's none. */
export function readOutsideKey(productId: string, service: OutsideService, env: Record<string, string | undefined> = process.env): OutsideKey | null {
  let stored: OutsideKey | undefined
  try { stored = readFile().products[productId]?.[service] } catch { stored = undefined }
  const override = envValue(service, env)
  if (override && !envKeyProblem(service, env)) return { secret: override, config: stored?.config ?? {}, at: stored?.at ?? '' }
  return stored ?? null
}

/** Whether a product has this service connected (a value stored or an env override). Never the value. */
export function hasOutsideKey(productId: string, service: OutsideService, env: Record<string, string | undefined> = process.env): boolean {
  return readOutsideKey(productId, service, env) !== null
}

/** Saves (or replaces) one connection. A founder click only (app/api/settings/connections). */
export function writeOutsideKey(productId: string, service: OutsideService, value: { secret: string | null; config?: Record<string, string> }, at: string): void {
  const file = readFile()
  const forProduct = file.products[productId] ?? {}
  forProduct[service] = { secret: value.secret, config: { ...(value.config ?? {}) }, at }
  file.products[productId] = forProduct
  writeFile(file)
  forgetLiveSecrets()
}

/** Removes one connection; true when there was one. A founder click only (Disconnect). */
export function deleteOutsideKey(productId: string, service: OutsideService): boolean {
  const file = readFile()
  const had = !!file.products[productId]?.[service]
  if (!had) return false
  delete file.products[productId][service]
  if (!Object.keys(file.products[productId]).length) delete file.products[productId]
  writeFile(file)
  forgetLiveSecrets()
  return true
}

/** Removes every connection a product has (the product was deleted, review 6b); true when there were any. */
export function deleteProductKeys(productId: string): boolean {
  const file = readFile()
  if (!file.products[productId]) return false
  delete file.products[productId]
  writeFile(file)
  forgetLiveSecrets()
  return true
}

/** Every stored secret, for liveSecrets (./secret-scan.ts). Unreadable or missing: none. */
export function storedOutsideSecrets(): string[] {
  try {
    return Object.values(readFile().products).flatMap(p => Object.values(p ?? {}).map(k => k?.secret ?? '')).filter(Boolean)
  } catch {
    return []
  }
}

// The event log caches liveSecrets for a minute (./events.ts). A key saved now must be hidden at
// once, so a save or a delete clears that cache. On globalThis, so every module copy sees it.
const shared = globalThis as { __markosSecretsGen?: number }
export const secretsGeneration = () => shared.__markosSecretsGen ?? 0
function forgetLiveSecrets(): void { shared.__markosSecretsGen = secretsGeneration() + 1 }
