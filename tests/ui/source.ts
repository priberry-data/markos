// Source files under some folders, for tests that read the code itself.
import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { repo } from './pages'
import { readSource } from '../source'

export function sourceFiles(...dirs: string[]): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (statSync(p).isDirectory()) { if (f !== 'node_modules' && f !== '.next') walk(p) }
      else if (/\.(ts|tsx)$/.test(f)) out.push(p)
    }
  }
  for (const d of dirs) walk(join(repo, d))
  return out
}

/** Repo-relative, always with forward slashes (Windows CI too). */
export const rel = (p: string) => relative(repo, p).split('\\').join('/')
export const read = (p: string) => readSource(p)
