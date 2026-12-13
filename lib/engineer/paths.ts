import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { supportDir } from '@/lib/utils/app-dirs'
import { forbiddenFolders } from '@/lib/company/outside-keys'
import { linuxEngineerRoot, readWslChoice, uncPath } from './wsl'

// Slice 7a-2 (D91): where the AI Engineer's copies live. Dark in 7a: nothing in app/, lib/engine/
// or lib/company/ imports lib/engineer (tests/engineer/dark.test.ts).
//   macOS    ~/Library/Application Support/MarkOS-engineer
//   Linux    ~/.local/share/markos-engineer ($XDG_DATA_HOME)
//   Windows  inside the WSL2 distro picked in Settings → AI Engineer (7b-4, D100), where the sandbox
//            runs: <linux home>/.local/share/markos-engineer, which MarkOS's server reaches as
//            \\wsl.localhost\<distro>\…; with no distro picked, %LOCALAPPDATA%\MarkOS-engineer (nothing
//            runs there: the runtime check and a run both need the distro)
// MARKOS_ENGINEER_HOME moves it (tests and CI). Never inside MarkOS's support folder, a product's
// repo, this code folder or a backup folder, checked on real paths (placeOk).

export function engineerRoot(env: Record<string, string | undefined> = process.env, platform: string = process.platform, home: string = os.homedir()): string {
  if (env.MARKOS_ENGINEER_HOME) return path.resolve(/*turbopackIgnore: true*/ env.MARKOS_ENGINEER_HOME)
  if (platform === 'darwin') return path.join(/*turbopackIgnore: true*/ home, 'Library', 'Application Support', 'MarkOS-engineer')
  if (platform === 'win32') {
    const picked = readWslChoice()
    if (picked) return uncPath(picked.distro, linuxEngineerRoot(picked.home), env)
    return path.join(/*turbopackIgnore: true*/ env.LOCALAPPDATA || path.join(/*turbopackIgnore: true*/ home, 'AppData', 'Local'), 'MarkOS-engineer')
  }
  return path.join(/*turbopackIgnore: true*/ env.XDG_DATA_HOME || path.join(/*turbopackIgnore: true*/ home, '.local', 'share'), 'markos-engineer')
}

/** Said when the Engineer's folder would sit somewhere it must not. */
export const ENGINEER_PLACE_REFUSED = 'The AI Engineer keeps its copies in their own folder, never inside MarkOS’s folder, a product’s code folder or a backup folder. Move it (MARKOS_ENGINEER_HOME) somewhere else first.'

const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
/** Whether two real paths name the same place (case-blind on Windows). */
export const samePath = (a: string, b: string): boolean => fold(a) === fold(b)
/**
 * The real path of a folder; while it doesn't exist yet, its nearest existing parent's real path
 * plus the rest. Review 7b-4, S9: only "not there" (ENOENT, ENOTDIR) walks up; any other error (a
 * link loop, no permission, a path \\wsl.localhost can't resolve) throws, so a guard built on it
 * fails closed instead of quietly comparing a path with itself.
 */
export function realPath(p: string): string {
  const abs = path.resolve(/*turbopackIgnore: true*/ p)
  let head = abs
  const rest: string[] = []
  for (;;) {
    try { return path.join(/*turbopackIgnore: true*/ fs.realpathSync.native(head), ...rest.reverse()) } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err
    }
    const up = path.dirname(head)
    if (up === head) return abs
    rest.push(path.basename(head))
    head = up
  }
}
/** Said when a copy's folder was removed, moved or replaced by a link (review 7b-2, B1). */
export const COPY_NOT_TRUSTED = 'The AI Engineer’s copy isn’t a plain folder in its own place any more (something removed, moved or replaced it), so MarkOS touched nothing through it.'

/**
 * Review 7b-2, B1: before code reads, writes, empties or sandboxes a copy, its work tree must be a
 * real folder (never a link or a junction, checked with lstat) whose real path is exactly
 * <real root>/work/<id>. A test that removed the copy and put a link to your home folder in its
 * place would otherwise send the restore's deletes, git's writes and the next sandbox's writable
 * folder there.
 */
export function assertCopyFolder(work: string, id: string, root: string): void {
  let st: fs.Stats
  try { st = fs.lstatSync(work) } catch { throw new Error(COPY_NOT_TRUSTED) }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(COPY_NOT_TRUSTED)
  let expected: string, real: string
  // Review 7b-4, S9: a real path that can't be read is never trusted.
  try { expected = path.join(/*turbopackIgnore: true*/ realPath(root), 'work', id); real = realPath(work) } catch { throw new Error(COPY_NOT_TRUSTED) }
  if (fold(real) !== fold(expected)) throw new Error(COPY_NOT_TRUSTED)
}

/** Whether `p` is `folder` or inside it, both already real paths. */
export function within(p: string, folder: string): boolean {
  const rel = path.relative(fold(folder), fold(p))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Whether `root` may hold the Engineer's copies: not inside (or holding) MarkOS's support folder,
 * any product's repo, this code folder or a backup folder. Real paths, so a link can't move it.
 */
export function placeOk(root: string = engineerRoot(), opts: { env?: Record<string, string | undefined>; repos?: string[] } = {}): boolean {
  const env = opts.env ?? process.env
  const r = realPath(root)
  const support = realPath(supportDir(env))
  // Either way round: the copies inside MarkOS's folder (its backups would carry them), or MarkOS's
  // folder inside the copies' (a test could reach it).
  if (within(r, support) || within(support, r)) return false
  for (const repo of opts.repos ?? []) {
    const real = realPath(repo)
    if (within(r, real) || within(real, r)) return false
  }
  return !forbiddenFolders(env).some(f => within(r, realPath(f)))
}

/** The copy's work tree and git directory for an id (code's own id, never a path from anywhere else). */
export function copyPaths(id: string, root: string = engineerRoot()): { work: string; gitDir: string } {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(id)) throw new Error('A copy id is letters, digits and dashes only.')
  return { work: path.join(/*turbopackIgnore: true*/ root, 'work', id), gitDir: path.join(/*turbopackIgnore: true*/ root, 'git', id) }
}
