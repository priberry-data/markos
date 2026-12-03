import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { supportDir } from '@/lib/utils/app-dirs'
import { forbiddenFolders } from '@/lib/company/outside-keys'

// Slice 7a-2 (D91): where the AI Engineer's copies live. Dark in 7a: nothing in app/, lib/engine/
// or lib/company/ imports lib/engineer (tests/engineer/dark.test.ts).
//   macOS    ~/Library/Application Support/MarkOS-engineer
//   Linux    ~/.local/share/markos-engineer ($XDG_DATA_HOME)
//   Windows  %LOCALAPPDATA%\MarkOS-engineer for now; 7b-4 (D100) moves the Windows path inside the
//            WSL distro, where the sandbox runs
// MARKOS_ENGINEER_HOME moves it (tests and CI). Never inside MarkOS's support folder, a product's
// repo, this code folder or a backup folder, checked on real paths (placeOk).

export function engineerRoot(env: Record<string, string | undefined> = process.env, platform: string = process.platform, home: string = os.homedir()): string {
  if (env.MARKOS_ENGINEER_HOME) return path.resolve(/*turbopackIgnore: true*/ env.MARKOS_ENGINEER_HOME)
  if (platform === 'darwin') return path.join(/*turbopackIgnore: true*/ home, 'Library', 'Application Support', 'MarkOS-engineer')
  if (platform === 'win32') return path.join(/*turbopackIgnore: true*/ env.LOCALAPPDATA || path.join(/*turbopackIgnore: true*/ home, 'AppData', 'Local'), 'MarkOS-engineer')
  return path.join(/*turbopackIgnore: true*/ env.XDG_DATA_HOME || path.join(/*turbopackIgnore: true*/ home, '.local', 'share'), 'markos-engineer')
}

/** Said when the Engineer's folder would sit somewhere it must not. */
export const ENGINEER_PLACE_REFUSED = 'The AI Engineer keeps its copies in their own folder, never inside MarkOS’s folder, a product’s code folder or a backup folder. Move it (MARKOS_ENGINEER_HOME) somewhere else first.'

const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
/** The real path of a folder; while it doesn't exist yet, its nearest existing parent's real path plus the rest. */
export function realPath(p: string): string {
  const abs = path.resolve(/*turbopackIgnore: true*/ p)
  let head = abs
  const rest: string[] = []
  for (;;) {
    try { return path.join(/*turbopackIgnore: true*/ fs.realpathSync.native(head), ...rest.reverse()) } catch { /* not there yet */ }
    const up = path.dirname(head)
    if (up === head) return abs
    rest.push(path.basename(head))
    head = up
  }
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
