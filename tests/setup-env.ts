import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll } from 'vitest'
import { readSource } from './source'
import { plantSignIn, setFakeSecurity } from './helpers/sign-in'

// Tests run against a SEPARATE test database (test-db/, ports 563xx), never the
// founder's live data. scripts/test-db.sh starts it if needed and prints its keys.
const repo = path.resolve(__dirname, '..')
const file = path.join(repo, '.env.local')
if (fs.existsSync(file)) {
  for (const line of readSource(file).split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2]
  }
}

// The variables the guard below moves, as they were before any test file's setup ran (an earlier
// file's setup may already have moved them in this worker): the database scripts need the real ones.
const MOVED = ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME'] as const
const g = globalThis as unknown as { __markosRealEnv?: Record<string, string | undefined> }
g.__markosRealEnv ??= Object.fromEntries(MOVED.map(k => [k, process.env[k]]))
const realEnv = { ...process.env, ...g.__markosRealEnv }
for (const k of MOVED) if (realEnv[k] === undefined) delete realEnv[k]
// The account's home, whatever HOME says: test-db.sh finds Colima's socket and node under it.
if (process.platform !== 'win32') realEnv.HOME = os.userInfo().homedir

// On a Mac, test-db.sh (Docker or native); elsewhere the Docker-free test database.
const out = process.platform === 'darwin'
  ? execFileSync('zsh', [path.join(repo, 'scripts/test-db.sh')], { encoding: 'utf8', timeout: 240_000, env: realEnv })
  : execFileSync(process.execPath, [path.join(repo, 'scripts/test-db.mjs')], { encoding: 'utf8', timeout: 600_000, env: realEnv })
const env = Object.fromEntries(out.split('\n').map(l => l.match(/^([A-Z_]+)="?(.*?)"?$/)).filter(Boolean).map(m => [m![1], m![2]]))
if (!env.API_URL || !env.SERVICE_ROLE_KEY) throw new Error(`The test database didn't start:\n${out}`)
process.env.NEXT_PUBLIC_SUPABASE_URL = env.API_URL
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = env.ANON_KEY
process.env.SUPABASE_SERVICE_ROLE_KEY = env.SERVICE_ROLE_KEY
process.env.MARKOS_TEST_DB_URL = env.DB_URL
// test-db.sh starts a Docker-free database when Docker isn't running, and says so.
if (env.MARKOS_DB) process.env.MARKOS_DB = env.MARKOS_DB

// The one thing that must never happen: tests against the live database.
if (!/:563\d\d/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')) {
  throw new Error(`Refusing to run: tests must use the test database, not ${process.env.NEXT_PUBLIC_SUPABASE_URL}`)
}

// No product database connections leak in from .env.local.
for (const k of Object.keys(process.env)) if (k.startsWith('DATA_URL_')) delete process.env[k]

// Tests never touch the founder's real calendar.
process.env.MARKOS_CALENDAR = 'off'

// ── The guard: the tests never touch the computer running them (round 1 of the 7a review) ──────
// After the database has started (it needs the real home), every test file gets one fresh folder
// that stands in for every home-like place: HOME, USERPROFILE, LOCALAPPDATA, APPDATA and the XDG
// folders. git sees an empty global config and no system config, and no inherited GIT_* variable.
// Claude Code is a stub that always fails. The folder is deleted when the file's tests end.
// tests/canary.ts checks, around the whole run, that your real home's git config, ssh folder,
// LaunchAgents and shell files are exactly as they were.
// A fully skipped file never runs its afterAll, and vitest may end its worker without an `exit`,
// so each guard folder records the pid that made it, and any folder whose process is gone is removed.
for (const name of fs.readdirSync(os.tmpdir())) {
  if (!/^markos-test-[A-Za-z0-9]{6}$/.test(name)) continue
  const dir = path.join(os.tmpdir(), name)
  let pid = 0
  try { pid = Number(readSource(path.join(dir, 'pid')).trim()) } catch { continue }
  if (!pid || pid === process.pid) continue
  try { process.kill(pid, 0) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') fs.rmSync(dir, { recursive: true, force: true }) }
}
const guard = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-test-')))
fs.writeFileSync(path.join(guard, 'pid'), String(process.pid))
const home = path.join(guard, 'home')
const homes: Record<(typeof MOVED)[number], string> = {
  HOME: home, USERPROFILE: home,
  LOCALAPPDATA: path.join(home, 'AppData', 'Local'), APPDATA: path.join(home, 'AppData', 'Roaming'),
  XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'),
  XDG_CACHE_HOME: path.join(home, '.cache'), XDG_STATE_HOME: path.join(home, '.local', 'state'),
}
for (const [k, dir] of Object.entries(homes)) { fs.mkdirSync(dir, { recursive: true }); process.env[k] = dir }
for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k]
process.env.GIT_CONFIG_GLOBAL = path.join(guard, 'empty-gitconfig')
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '')
process.env.GIT_CONFIG_NOSYSTEM = '1'
process.env.MARKOS_CLAUDE_BIN = path.join(repo, 'tests', 'stubs', 'claude-always-fails.mjs')
// Review 7b sign-in: Claude Code's sign-in store is read by MarkOS outside the sandbox. Every test
// file gets a FAKE one that lasts 8 hours: a stand-in `security` in the guard's folder (a Mac) and
// $HOME/.claude/.credentials.json in the guard's home (Linux). The real store is never read in the
// tests (lib/engineer/sign-in.ts refuses it there), except by the one-off manual check with the real
// Claude Code (MARKOS_REAL_CLAUDE=1), which gets no stand-in.
if (process.env.MARKOS_REAL_CLAUDE !== '1') {
  setFakeSecurity(path.join(guard, 'security'))
  plantSignIn()
}
/** The guard's own folder, for tests/guard.test.ts. */
process.env.MARKOS_TEST_GUARD = guard
const dropGuard = () => { try { fs.rmSync(guard, { recursive: true, force: true }) } catch { /* already gone */ } }
afterAll(dropGuard)
// A file whose tests are all skipped never runs its afterAll; each file's worker exits after it.
process.once('exit', dropGuard)

// Tests never read or write the founder's own MarkOS folder (keys in ai.json, the local token).
// Each test file gets its own empty one, even when MARKOS_HOME is already set: CI sets it for the
// app it installs, and test files run in parallel, so a shared folder let one file's saved
// ai-policy.json (Keep everything on this computer, saved once it works out as on) switch it on
// for every other file (round 2 of review 4a). The app's own folder is left alone. It sits inside
// the guard's folder, so it is deleted with it.
process.env.MARKOS_HOME = path.join(guard, 'markos')
fs.mkdirSync(process.env.MARKOS_HOME)

// Every AI call in the test process goes to the fake provider.
process.env.MARKOS_FORCE_MODEL = 'fake:fake'
