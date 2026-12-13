import fs from 'node:fs'
import path from 'node:path'
import { nowMs } from '@/lib/utils/clock'
import { changeIdsIn, changesWithCopies, releaseOldCopy, type ChangeState } from './changes'
import { removeCopy } from './copy'
import { copyPaths, engineerRoot } from './paths'
import { toLinux, windowsDriveFree, wslFreeBytes, wslRoute } from './wsl'

// Slice 7b-3 (D116): Settings → AI Engineer lists the AI Engineer's copies of your repos on this
// computer, with their size on disk (the work folder and its git folder together). A copy goes when
// you click No, or when its pull request is merged or closed (D114).
// 7b-4 (the rest of D116): a copy with no open pull request goes after 30 days (the night's "Read
// connections" step, oldCopies and removeOldCopies below), and a run is refused when the disk that
// holds the copies has under 2 GB free (freeBytes, read by run.ts before it claims a change).

export interface CopyView {
  /** The copy's work folder on this computer. */
  folder: string
  bytes: number
  /** The change it belongs to, or null (a copy no change names any more). */
  changeId: string | null
  state: string | null
  words: string | null
}

/** The most a copy is counted to (a copy past this shows as at least this much). */
const COUNT_CAP = 50 * 1024 ** 3
/** Review 7b-3, N4: a folder's size is counted at most once in this long (Settings loads often). */
export const SIZE_FOR_MS = 10 * 60_000

const shared = globalThis as unknown as { __markosCopySizes?: Map<string, { bytes: number; at: number }> }
const counted = () => (shared.__markosCopySizes ??= new Map())

/**
 * Review 7b-3, N4: bytes on disk under a folder (links not followed, stopping past `cap`), counted
 * with the async file calls a few hundred entries at a time, so a copy's node_modules never holds
 * up the server; and remembered for SIZE_FOR_MS.
 */
export async function folderBytes(dir: string, o: { cap?: number; maxAgeMs?: number } = {}): Promise<number> {
  const cap = o.cap ?? COUNT_CAP
  const seen = counted().get(dir)
  if (seen && performance.now() - seen.at < (o.maxAgeMs ?? SIZE_FOR_MS)) return seen.bytes
  let total = 0
  const stack = [dir]
  while (stack.length && total <= cap) {
    const d = stack.pop()!
    let entries: fs.Dirent[]
    try { entries = await fs.promises.readdir(d, { withFileTypes: true }) } catch { continue }
    for (let i = 0; i < entries.length; i += 200) {
      const sizes = await Promise.all(entries.slice(i, i + 200).map(async e => {
        const p = path.join(/*turbopackIgnore: true*/ d, e.name)
        if (e.isDirectory()) { stack.push(p); return 0 }
        if (!e.isFile()) return 0
        try { return (await fs.promises.lstat(p)).size } catch { return 0 }
      }))
      for (const n of sizes) total += n
    }
  }
  counted().set(dir, { bytes: total, at: performance.now() })
  return total
}

/** Every copy under engineerRoot()/work, largest first. */
export async function listCopies(root: string = engineerRoot(), o: { maxAgeMs?: number } = {}): Promise<CopyView[]> {
  let names: string[]
  try { names = (await fs.promises.readdir(path.join(/*turbopackIgnore: true*/ root, 'work'), { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name) } catch { return [] }
  // A list that can't be read shows every copy without its change (nothing is removed from here).
  const rows = await changesWithCopies().catch(() => [])
  const out: CopyView[] = []
  for (const name of names) {
    let paths: { work: string; gitDir: string }
    try { paths = copyPaths(name, root) } catch { continue }
    const row = rows.find(r => r.copy_path === paths.work) ?? null
    out.push({
      folder: paths.work, bytes: (await folderBytes(paths.work, o)) + (await folderBytes(paths.gitDir, o)),
      changeId: row?.id ?? null, state: row?.state ?? null, words: row ? row.founder_words.split('\n')[0].slice(0, 120) : null,
    })
  }
  return out.sort((a, b) => b.bytes - a.bytes)
}

/** "1.2 GB", "340 MB", "12 KB". */
export function sizeWords(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

// ---- D116 (7b-4): old copies, and the free space on their disk --------------------------------

/** A copy with no open pull request goes once its change has not moved for this long. */
export const OLD_COPY_DAYS = 30
const DAY_MS = 86_400_000
/**
 * States whose copy is never removed by age: a run works on it or waits to (queued: a requeued run
 * carries on in its copy), or a pull request is (being) opened from it. A ready change's copy goes,
 * and the change leaves Ready in the same update (review 7b-4, S8: releaseOldCopy).
 */
export const KEEP_COPY_STATES = ['queued', 'running', 'opening', 'opened'] as const
/** Review 7b-4, S1: a folder whose name starts with the id of a change in one of these is never an orphan. */
export const NEVER_ORPHAN_STATES: ChangeState[] = ['queued', 'running', 'ready', 'opening', 'opened']
/** Said in the night's log when the changes couldn't be read in full (review 7b-4, S1). */
export const NO_REMOVAL_TONIGHT = 'MarkOS couldn’t read the AI Engineer’s changes in full, so no copy was removed tonight'
/** The change id a copy's folder name starts with (makeCopy: <change id>-<suffix>), or null. */
const changeIdOf = (name: string) => /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-/i.exec(name)?.[1].toLowerCase() ?? null

export interface OldCopy {
  /** The copy's id: its folders are copyPaths(id), never a path read from anywhere else. */
  id: string
  /** The change that names it, or null for a folder no change names. */
  changeId: string | null
}

/**
 * Copies with no open pull request, older than 30 days by the app's clock: a change's copy when
 * the change last moved (updated_at) over 30 days ago and isn't queued, running, opening or opened;
 * a folder in <root>/work that no change names, by its own modified time. A link in <root>/work is
 * never listed (nothing is followed or removed through one).
 * Review 7b-4, S1: it throws when the changes can't be read in full (every page, never a cut-off
 * list), so nothing is removed on a partial one. A folder isn't an orphan while a run works (any
 * run), or when its name starts with the id of a change that is queued, running, ready, opening or
 * opened.
 */
export async function oldCopies(root: string = engineerRoot(), at: number = nowMs()): Promise<OldCopy[]> {
  const cutoff = at - OLD_COPY_DAYS * DAY_MS
  const out: OldCopy[] = []
  const rows = await changesWithCopies()
  const live = await changeIdsIn(NEVER_ORPHAN_STATES)
  const { changeRunning } = await import('./run')
  const running = changeRunning()
  const named = new Set<string>()
  for (const row of rows) {
    const id = path.basename(row.copy_path ?? '')
    named.add(id)
    // The copy's id is its change's id and a suffix (makeCopy), under this root, or it isn't touched.
    if (!id.startsWith(`${row.id}-`)) continue
    let paths: { work: string; gitDir: string }
    try { paths = copyPaths(id, root) } catch { continue }
    if (paths.work !== row.copy_path) continue
    if ((KEEP_COPY_STATES as readonly string[]).includes(row.state)) continue
    if (!(Date.parse(row.updated_at) < cutoff)) continue
    out.push({ id, changeId: row.id })
  }
  let entries: fs.Dirent[] = []
  try { entries = await fs.promises.readdir(path.join(/*turbopackIgnore: true*/ root, 'work'), { withFileTypes: true }) } catch { /* no copies yet */ }
  for (const e of entries) {
    if (running || named.has(e.name) || !e.isDirectory()) continue
    const owner = changeIdOf(e.name)
    if (owner && live.has(owner)) continue
    try { copyPaths(e.name, root) } catch { continue }
    let st: fs.Stats
    try { st = await fs.promises.lstat(path.join(/*turbopackIgnore: true*/ root, 'work', e.name)) } catch { continue }
    if (st.isSymbolicLink() || !st.isDirectory() || !(st.mtimeMs < cutoff)) continue
    out.push({ id: e.name, changeId: null })
  }
  return out
}

/**
 * The night's "Read connections" step (D116): removes each old copy. A change's copy is let go in
 * the database first, and only while the change still names it, still isn't running, opening or
 * opened, and still hasn't moved in 30 days, so a run that claims it at the same moment keeps it.
 * removeCopy then checks both folders (lstat and the real path) before it removes anything.
 */
export async function removeOldCopies(o: { root?: string; at?: number } = {}): Promise<string> {
  const { isPaused } = await import('@/lib/company/controls')
  if (await isPaused()) return 'Paused: no copy removed'
  const root = o.root ?? engineerRoot()
  const at = o.at ?? nowMs()
  const cutoff = new Date(at - OLD_COPY_DAYS * DAY_MS).toISOString()
  const { changeRunning } = await import('./run')
  let removed = 0
  let kept = 0
  let list: OldCopy[]
  try { list = await oldCopies(root, at) } catch { return NO_REMOVAL_TONIGHT }
  for (const c of list) {
    const { work, gitDir } = copyPaths(c.id, root)
    if (c.changeId) {
      if (changeRunning() === c.changeId) continue
      if (!(await releaseOldCopy(c.changeId, work, cutoff, KEEP_COPY_STATES))) continue
    }
    try { await removeCopy({ work, gitDir }, root); removed++ } catch { kept++ }
  }
  const words = (n: number) => `${n} cop${n === 1 ? 'y' : 'ies'}`
  return removed || kept
    ? [removed ? `${words(removed)} of the AI Engineer’s over 30 days old removed` : '', kept ? `${words(kept)} couldn’t be removed (listed in Settings → AI Engineer)` : ''].filter(Boolean).join(' · ')
    : 'No copy over 30 days old'
}

/** Under this much free space on the disk that holds the copies, a run is refused (D116). */
export const MIN_FREE_BYTES = 2 * 1024 ** 3
export const LOW_DISK = 'Under 2 GB free on the disk that holds the AI Engineer’s copies.'
/** Review 7b-4, S2 and N5: a reading that fails refuses the run too, never runs blind. */
export const DISK_UNREAD = 'MarkOS couldn’t read how much space is free on the disk that holds the AI Engineer’s copies, so it didn’t start.'
export const WINDOWS_DISK_UNREAD = 'MarkOS couldn’t read how much space is free on the Windows drive that holds WSL2, so it didn’t start.'

const disk = globalThis as unknown as { __markosDiskFreeForTests?: number | null }

/**
 * Tests only: the free space freeBytes reports. Throws outside the test runner, so nothing can
 * hand a running MarkOS a reading.
 */
export function setDiskFreeForTests(bytes: number | null): void {
  if (!process.env.VITEST) throw new Error('setDiskFreeForTests is for tests only')
  disk.__markosDiskFreeForTests = bytes
}

/** The nearest folder that exists at or above `p` (the root may not exist before the first copy). */
export function nearestExisting(p: string): string {
  let at = path.resolve(/*turbopackIgnore: true*/ p)
  for (;;) {
    try { if (fs.statSync(at).isDirectory()) return at } catch { /* not there */ }
    const up = path.dirname(at)
    if (up === at) return at
    at = up
  }
}

/**
 * Bytes free (for an unprivileged user) where the copies live, or why it couldn't be read.
 * 7b-4: on Windows the copies are on the WSL2 distro's own disk, read there (`df -Pk`). Review
 * 7b-4, S2: that disk is a file on a Windows drive that grows as it fills, so the Windows drive
 * holding it is read too (windowsDriveFree), and the smaller of the two counts.
 */
export async function diskReading(root: string = engineerRoot()): Promise<{ free: number } | { problem: string }> {
  if (process.env.VITEST && typeof disk.__markosDiskFreeForTests === 'number') return { free: disk.__markosDiskFreeForTests }
  let route
  try { route = wslRoute() } catch (err) { return { problem: (err as Error).message } }
  if (route) {
    let inside: number | null = null
    try { inside = await wslFreeBytes(route.distro, toLinux(route.distro, nearestExisting(root))) } catch { inside = null }
    if (inside === null) return { problem: DISK_UNREAD }
    const host = await windowsDriveFree(route.distro)
    if (host === null) return { problem: WINDOWS_DISK_UNREAD }
    return { free: host === 'not windows' ? inside : Math.min(inside, host) }
  }
  try {
    const s = await fs.promises.statfs(nearestExisting(root))
    const free = Number(s.bavail) * Number(s.bsize)
    return Number.isFinite(free) ? { free } : { problem: DISK_UNREAD }
  } catch { return { problem: DISK_UNREAD } }
}

/** Bytes free where the copies live, or null when it can't be read. */
export async function freeBytes(root: string = engineerRoot()): Promise<number | null> {
  const r = await diskReading(root)
  return 'free' in r ? r.free : null
}

/** LOW_DISK when the disk that holds the copies has under 2 GB free; a reading that fails refuses with its own line; null otherwise. */
export async function lowDisk(root: string = engineerRoot()): Promise<string | null> {
  const r = await diskReading(root)
  if ('problem' in r) return r.problem
  return r.free < MIN_FREE_BYTES ? LOW_DISK : null
}
