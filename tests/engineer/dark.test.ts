import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSource } from '../source'

// Slice 7a (D99): the Engineer was dark. 7b-1 wired it in behind the seat, through three named
// files: the hire card (inbox.ts), the Approve click (decisions.ts) and the room's Try again (the
// team route). 7b-2 names the rest below, each importing only what it needs, lazily. Nothing else
// the app runs imports lib/engineer, so no other page, route, night or job can start a round.

const repo = path.resolve(__dirname, '../..')
// Relative paths always use '/', on Windows too (path.join gave 'lib\\ui\\…' there, so the
// startsWith('lib/ui/') checks below failed on Windows CI); readSource takes either.
function files(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(repo, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name)
    if (e.isDirectory()) out.push(...files(rel))
    else if (/\.(ts|tsx|mjs|js)$/.test(e.name)) out.push(rel)
  }
  return out
}

/** Everything the app can run: all of lib/ but lib/engineer itself, app/, components/, scripts/, site/ and the root files. */
function appFiles(): string[] {
  const libDirs = fs.readdirSync(path.join(repo, 'lib'), { withFileTypes: true })
    .flatMap(e => (e.isDirectory() ? (e.name === 'engineer' ? [] : files(path.posix.join('lib', e.name))) : /\.(ts|tsx|mjs|js)$/.test(e.name) ? [path.posix.join('lib', e.name)] : []))
  const top = fs.readdirSync(repo, { withFileTypes: true }).filter(e => e.isFile() && /\.(ts|tsx|mjs|js)$/.test(e.name)).map(e => e.name)
  const dirs = ['app', 'components', 'scripts', 'site'].filter(d => fs.existsSync(path.join(repo, d)))
  return [...libDirs, ...dirs.flatMap(files), ...top]
}

// 7b-2 adds the ways work reaches it and its cards: the Start route (sources: founder clicks only),
// the change's buttons and "See the change" (actions), the router and Engineering's hand-off
// (proposals: cards that wait for Start), the night's last step (run), the lease sweep, Needs you
// and the seat room (changes: reading rows and requeueing an expired lease).
const IMPORTERS: Record<string, string[]> = {
  'lib/engine/execs/inbox.ts': ['@/lib/engineer/changes', '@/lib/engineer/runtime-check'],
  'lib/company/decisions.ts': ['@/lib/engineer/preflight', '@/lib/engineer/runtime-check'],
  'app/api/team/[seat]/route.ts': ['@/lib/engineer/preflight'],
  'app/api/engineer/start/route.ts': ['@/lib/engineer/sources'],
  'app/api/engineer/[id]/route.ts': ['@/lib/engineer/actions', '@/lib/engineer/open-pr'],
  'app/(dashboard)/team/[seat]/page.tsx': ['@/lib/engineer/changes'],
  'app/(dashboard)/team/ai_engineer/change/[id]/page.tsx': ['@/lib/engineer/actions'],
  'lib/company/router.ts': ['@/lib/engineer/proposals'],
  'lib/engine/execs/tasks.ts': ['@/lib/engineer/proposals'],
  // 7b-4 (D116): the night removes copies over 30 days old with no open pull request.
  'lib/engine/execs/night.ts': ['@/lib/engineer/changes', '@/lib/engineer/copies', '@/lib/engineer/open-pr', '@/lib/engineer/run'],
  // 7b-3: write access's Test (GETs only), the pull requests' state on Refresh, and Settings → AI Engineer's copies.
  'lib/company/connections.ts': ['@/lib/engineer/open-pr'],
  'app/api/connectors/route.ts': ['@/lib/engineer/open-pr'],
  // 7b-4 (D100): Settings → AI Engineer's WSL2 distro picker (Windows).
  'lib/ui/settings-view.ts': ['@/lib/engineer/copies', '@/lib/engineer/wsl'],
  // Review 7b-4, S3: picking a distro also forgets the last probe (it was for the old one).
  'app/api/settings/engineer/route.ts': ['@/lib/engineer/sandbox', '@/lib/engineer/wsl'],
  'lib/company/leases.ts': ['@/lib/engineer/changes'],
}

describe('the Engineer is reached only through its named importers (7b-1)', () => {
  it('only the named files the app runs import lib/engineer, and only what each is allowed: all of lib/ (lib/ui and lib/utils included), app/, components/, scripts/, site/ and the root files', () => {
    const all = appFiles()
    // Round 1 of the 7a review: the scan once skipped lib/ui and lib/utils.
    for (const must of ['lib/ui', 'lib/utils', 'lib/llm', 'lib/engine', 'lib/company', 'app', 'proxy.ts']) expect(all.some(f => f === must || f.startsWith(`${must}/`)), must).toBe(true)
    const re = /(?:from\s+|import\(\s*|require\(\s*)['"]((?:@\/lib\/engineer|[./]+(?:lib\/)?engineer)(?:\/[^'"]*)?)['"]/g
    const seen: Record<string, string[]> = {}
    for (const f of all) {
      const specs = [...readSource(path.join(repo, f)).matchAll(re)].map(m => m[1])
      if (specs.length) seen[f] = [...new Set(specs)].sort()
    }
    expect(seen).toEqual(IMPORTERS)
  })

  it('each named importer loads it lazily (await import), so a page that never needs it never loads it', () => {
    for (const f of Object.keys(IMPORTERS)) {
      const src = readSource(path.join(repo, f))
      expect(src, f).not.toMatch(/from\s+['"]@\/lib\/engineer/)
    }
  })

  it('lib/engineer exists, so the check above has something to keep out', () => {
    expect(files('lib/engineer').length).toBeGreaterThan(0)
  })
})
