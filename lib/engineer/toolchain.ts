import fs from 'node:fs'
import path from 'node:path'

// Slice 7a-2 (D94): the real folders of `node` and of the package manager the copy's lockfile names.
// They become read-only binds on Linux and read allows on Mac; nothing else under your home folder
// is readable inside the sandbox.

export type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun'

/** The lockfile that names the package manager, in this order; no lockfile means no install. */
export const LOCKFILES: Array<[string, Manager]> = [
  ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'], ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'],
]

/** The only install commands (D94 phase A): your committed lockfile, scripts off. */
export const INSTALL_COMMANDS: Record<Manager, string[]> = {
  npm: ['ci', '--ignore-scripts'],
  pnpm: ['install', '--frozen-lockfile', '--ignore-scripts'],
  yarn: ['install', '--immutable', '--mode=skip-build'],
  bun: ['install', '--frozen-lockfile', '--ignore-scripts'],
}

export function managerOf(work: string): Manager | null {
  for (const [file, m] of LOCKFILES) if (fs.existsSync(path.join(/*turbopackIgnore: true*/ work, file))) return m
  return null
}

/** The first match for a program on PATH (as found, links not resolved), or null. */
export function which(name: string, envPath: string = process.env.PATH ?? ''): string | null {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : ['']
  for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = path.join(/*turbopackIgnore: true*/ dir, name + ext)
      try { if (fs.statSync(p).isFile()) return p } catch { /* next */ }
    }
  }
  return null
}

/**
 * The folder a package manager's own files live in: for a JavaScript one, its package folder
 * (`…/node_modules/npm` for `…/node_modules/npm/bin/npm-cli.js`); otherwise the binary's folder.
 * Never the whole install prefix (round 1 of the 7a review: node at ~/bin/node made the prefix
 * your home folder, and the profile re-allowed all of it).
 */
export function packageDirOf(binary: string): string {
  const parts = binary.split(path.sep)
  const at = parts.lastIndexOf('node_modules')
  if (at >= 0 && at + 1 < parts.length - 1) {
    const scoped = parts[at + 1].startsWith('@') && at + 2 < parts.length - 1
    return parts.slice(0, at + (scoped ? 3 : 2)).join(path.sep) || path.sep
  }
  return path.dirname(binary)
}

export interface Toolchain {
  node: string
  manager: Manager | null
  managerPath: string | null
  /** Folders the sandbox may read (and, on Linux, binds read-only): the exact folders, deduplicated. */
  readDirs: string[]
  /** The PATH inside the sandbox: the toolchain's bin folders, then the system's. */
  path: string
}

/**
 * Node's folder and the package managers' (the copy's lockfile's, or `managers` for the probe,
 * which checks every one on PATH at once): the binary's own folder, the folder it was found in
 * (often a link farm such as /usr/local/bin) and the manager's package folder.
 */
export function toolchainFor(work: string, env: Record<string, string | undefined> = process.env, o: { managers?: Manager[] } = {}): Toolchain {
  const node = fs.realpathSync(process.execPath)
  const manager = managerOf(work)
  const dirs = new Set<string>([path.dirname(node)])
  const bins = new Set<string>([path.dirname(node)])
  let managerPath: string | null = null
  for (const m of o.managers ?? (manager ? [manager] : [])) {
    const found = which(m, env.PATH ?? '')
    if (!found) continue
    const real = fs.realpathSync(found)
    if (m === manager) managerPath = real
    dirs.add(path.dirname(found)); dirs.add(path.dirname(real)); dirs.add(packageDirOf(real))
    bins.add(path.dirname(found))
  }
  return {
    node, manager, managerPath,
    readDirs: [...dirs],
    path: [...bins, '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
  }
}

/** Whether `a` is `b` or a folder that holds it (real paths). */
const holdsPath = (a: string, b: string) => { const rel = path.relative(a, b); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) }

/**
 * Refuses a folder the sandbox would read (a toolchain folder, the claude binary's) that is your
 * home folder or holds it, or that holds (or sits inside) MarkOS's folder, the Engineer's git or
 * shield folders or the Engineer's own folder, or the root of the disk. Said in plain words.
 */
export function refuseUnsafeReadDirs(dirs: string[], o: { userHomes: string[]; secret: string[] }): void {
  for (const d of dirs) {
    if (path.dirname(d) === d) throw new Error(`The toolchain folder ${d} is the whole disk, so it can't be shared with the sandbox.`)
    if (o.userHomes.some(h => holdsPath(d, h))) throw new Error(`The toolchain folder ${d} is (or holds) your home folder, so it can't be shared with the sandbox.`)
    if (o.secret.some(s => holdsPath(d, s) || holdsPath(s, d))) throw new Error(`The toolchain folder ${d} would expose MarkOS's or the Engineer's own folder, so it can't be shared with the sandbox.`)
  }
}
