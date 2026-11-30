// Which app/ page file answers a path, the way the router picks one: an exact folder
// first, then a [dynamic] one; route groups like (dashboard) don't count in the URL.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const repo = resolve(__dirname, '../..')
const app = join(repo, 'app')

function dirs(d: string): string[] {
  return readdirSync(d).filter(f => statSync(join(d, f)).isDirectory())
}

function find(dir: string, segs: string[]): string | null {
  // A route group is transparent: try every one at each level.
  if (segs.length === 0) {
    if (existsSync(join(dir, 'page.tsx'))) return join(dir, 'page.tsx')
  } else {
    const [s, ...rest] = segs
    const exact = s.startsWith(':') ? null : join(dir, s)
    if (exact && existsSync(exact)) { const f = find(exact, rest); if (f) return f }
    for (const d of dirs(dir).filter(x => /^\[[^.\]]+\]$/.test(x))) { const f = find(join(dir, d), rest); if (f) return f }
  }
  for (const g of dirs(dir).filter(x => /^\(.+\)$/.test(x))) { const f = find(join(dir, g), segs); if (f) return f }
  return null
}

/** The page file for a path such as /team/cmo/content or /meetings/:id, or null. */
export function pageFileFor(path: string): string | null {
  const clean = path.split(/[?#]/)[0]
  return find(app, clean.split('/').filter(Boolean))
}

/**
 * Files outside the rebuilt folders that the new screens render: the dashboard layout and its
 * safety controls, Today's Run now / Stop and the ask page's refresher (brief-client), and Review
 * with its cards. The look and glossary tests cover them too.
 */
export const RENDERED_ELSEWHERE = [
  'app/(dashboard)/layout.tsx',
  'components/company/safety.tsx',
  'components/execs/brief-client.tsx',
  'app/(dashboard)/review/page.tsx',
  'components/engine/content-piece.tsx',
  'components/engine/outreach-card.tsx',
  'components/engine/bulk-approve-button.tsx',
  'components/engine/run-watcher.tsx',
]
