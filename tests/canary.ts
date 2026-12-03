import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The canary (round 1 of the 7a review): a vitest globalSetup that fingerprints the places in your
// real home where a test that escaped could do lasting harm, before the whole run and after it,
// and fails the run loudly if any changed. The home is the account's own (os.userInfo), never
// HOME, which tests/setup-env.ts moves. Files that hold settings are hashed; the ssh folder and
// the LaunchAgents and Startup folders are listed by name, size and modified time only, so no key
// is ever read.

/** Files hashed whole (any that exist), relative to the home folder. */
export const HASHED = ['.gitconfig', '.zshrc', '.zshenv', '.zprofile', '.bashrc', '.bash_profile', '.profile',
  path.join('Documents', 'PowerShell', 'Microsoft.PowerShell_profile.ps1'), path.join('Documents', 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1')]
/** Folders whose files are hashed whole. */
export const HASHED_DIRS = [path.join('.config', 'git')]
/** Folders listed by name, size and modified time only (never their contents). */
export const LISTED_DIRS = ['.ssh', path.join('Library', 'LaunchAgents'), path.join('AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')]

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex')

function walk(dir: string, each: (file: string, st: fs.Stats) => void): void {
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name)
    let st: fs.Stats
    try { st = fs.lstatSync(p) } catch { continue }
    each(p, st)
    if (st.isDirectory()) walk(p, each)
  }
}

/** The fingerprint of a home folder: one entry per watched place ("absent" when it isn't there). */
export function homeSnapshot(home: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rel of HASHED) {
    const p = path.join(home, rel)
    try { out[rel] = sha(fs.readFileSync(p)) } catch (e) { out[rel] = (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : `unreadable:${(e as NodeJS.ErrnoException).code}` }
  }
  for (const rel of HASHED_DIRS) {
    const top = path.join(home, rel)
    const parts: string[] = []
    walk(top, (p, st) => { parts.push(`${path.relative(top, p)}\0${st.isFile() ? sha(fs.readFileSync(p)) : st.isSymbolicLink() ? `link:${fs.readlinkSync(p)}` : 'dir'}`) })
    out[rel] = fs.existsSync(top) ? sha(parts.join('\n')) : 'absent'
  }
  for (const rel of LISTED_DIRS) {
    const top = path.join(home, rel)
    const parts: string[] = []
    walk(top, (p, st) => { parts.push(`${path.relative(top, p)}\0${st.mode}\0${st.size}\0${st.mtimeMs}`) })
    out[rel] = fs.existsSync(top) ? sha(parts.join('\n')) : 'absent'
  }
  return out
}

/** The watched places whose fingerprint changed. */
export function changedPlaces(before: Record<string, string>, after: Record<string, string>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(k => before[k] !== after[k]).sort()
}

/** The account's own home folder: os.userInfo, which no variable moves. */
export function realHome(): string {
  try { return os.userInfo().homedir } catch { return os.homedir() }
}

/** The globalSetup for a given home (tests pass a fake one); the default export watches the real one. */
export function canary(home: string = realHome(), log: (msg: string) => void = console.error): () => void {
  const before = homeSnapshot(home)
  return () => {
    const changed = changedPlaces(before, homeSnapshot(home))
    if (!changed.length) return
    const msg = `\n\nTHE TESTS CHANGED THIS COMPUTER. In ${home}: ${changed.join(', ')}.\nCompare them with a backup now; a test escaped the guard in tests/setup-env.ts.\n`
    log(msg)
    // A throw from a globalSetup teardown is reported, but the exit code is what CI and
    // scripts/ci-local.sh read: set it as well.
    process.exitCode = 1
    throw new Error(msg)
  }
}

export default function setup(): () => void {
  return canary()
}
