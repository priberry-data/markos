// Founder decision 2, until the founder rules: Claude Code may open a product's
// files itself only when every secret-looking file in those folders is one its
// deny rules already cover (SECRET_FILE_GLOBS in lib/llm, which stays frozen).
// MarkOS's own rule (isSecretFile) also catches *.key and files named secret(s)
// or credential(s); where such a file exists, Claude Code gets the digest
// MarkOS reads instead, which never lists or reads secret files.
//
// The walk looks at gitignored files too: git hides them from the digest, but
// Claude Code's Read can still open them. It never follows a link, but it looks
// where each one points: the deny rules match a link by its own name, so a link
// with an innocent name to a secret, or to anywhere outside the folder, means
// the digest.
import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { isSecretFile } from '@/lib/engine/execs/repo-digest'
import { nowMs } from '@/lib/utils/clock'

const SKIP = new Set(['node_modules', '.git', '.next', '.venv', 'venv', '__pycache__', 'target', '.turbo', 'coverage'])
const MAX_ENTRIES = 20_000
const CACHE_MS = 10 * 60_000
const cache = new Map<string, { at: number; mode: Mode }>()

export type Mode = 'paths' | 'digest'

/**
 * What Claude Code's own deny rules already keep it from opening. Matched case for case, as
 * its globs are: on Linux, `**\/*.pem` doesn't match PROD.PEM, so that file isn't covered
 * (isSecretFile, which ignores case, still sends such a folder to the digest).
 */
export function coveredByDenyRules(file: string): boolean {
  const base = path.basename(file)
  return base.startsWith('.env') || base.endsWith('.pem') || /^id_(rsa|ed25519|ecdsa|dsa)/.test(base)
    || file.split(/[\\/]/).includes('.ssh')
}

/** Inside root (both real paths), not root itself. */
const within = (child: string, root: string) => {
  const r = path.relative(root, child)
  return r !== '' && !r.startsWith('..') && !path.isAbsolute(r)
}

/** A secret file the deny rules would miss. */
export function uncoveredSecret(file: string): boolean {
  return isSecretFile(file) && !coveredByDenyRules(file)
}

async function folderMode(root: string): Promise<Mode> {
  let seen = 0
  let realRoot: string
  try { realRoot = await realpath(root) } catch { return 'paths' } // gone: nothing to read
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()!
    let names: string[]
    try { names = await readdir(dir) } catch { continue } // EPERM, EACCES, gone: nothing to read there either
    for (const name of names) {
      if (++seen > MAX_ENTRIES) return 'digest' // too big to be sure: stay safe
      const full = path.join(dir, name)
      if (uncoveredSecret(full)) return 'digest'
      let st
      try { st = await lstat(full) } catch { continue }
      // Build output and dependencies aren't walked. A worktree's node_modules is often a link
      // to another checkout's node_modules: fine. A link under such a name to anything else
      // (dist -> ~/.aws) is checked like any other link.
      if (SKIP.has(name.toLowerCase())) {
        if (!st.isSymbolicLink()) continue
        const target = await realpath(full).catch(() => null)
        if (!target) continue
        const tst = await lstat(target).catch(() => null)
        if (tst?.isDirectory() && path.basename(target).toLowerCase() === name.toLowerCase() && !isSecretFile(target)) continue
      }
      if (st.isSymbolicLink()) {
        // Where it points: outside the folder, or at a secret (its name hides it from the deny rules).
        let target: string
        try { target = await realpath(full) } catch { continue } // a broken link opens nothing
        if (!within(target, realRoot) || isSecretFile(target)) return 'digest'
        continue
      }
      // Never follow links or Windows junctions: they could lead anywhere.
      if (st.isDirectory()) stack.push(full)
    }
  }
  return 'paths'
}

/** 'paths' when Claude Code may open these folders itself; 'digest' otherwise. */
export async function readPathsSafe(paths: string[]): Promise<Mode> {
  for (const root of paths) {
    const key = path.resolve(/*turbopackIgnore: true*/ root)
    const hit = cache.get(key)
    const mode = hit && nowMs() - hit.at < CACHE_MS ? hit.mode : await folderMode(key)
    cache.set(key, { at: nowMs(), mode })
    if (mode === 'digest') return 'digest'
  }
  return 'paths'
}

/** Tests only. */
export function clearReadPathsCache() {
  cache.clear()
}
