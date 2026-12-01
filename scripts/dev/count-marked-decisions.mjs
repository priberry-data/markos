#!/usr/bin/env node
// Dev only, never shipped in a release note. The A13 count (SLICE4 A13, SLICE5 5a-0): how many
// of the morning brief's decisions came marked (built on a night fed by a customer's words, so no
// one-click Approve), and, since 5a-3, how many unmarked decisions a marked night still got from
// the clean decisions call.
//
// It reads the TEST database only (scripts/test-db.sh, ports 563xx) and refuses any other URL.
// The founder's live install is never read. It prints counts, never words or keys.
//   node scripts/dev/count-marked-decisions.mjs
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Counts over brief decision rows ({ night_id, tainted, source? }). Pure. */
export function countMarked(rows) {
  const nights = new Map()
  for (const r of rows) {
    const n = nights.get(r.night_id) ?? { marked: 0, clean: 0, sourced: 0 }
    if (r.tainted) n.marked++
    else n.clean++
    if (r.source) n.sourced++
    nights.set(r.night_id, n)
  }
  const all = [...nights.values()]
  const markedNights = all.filter(n => n.marked > 0)
  return {
    nights: all.length,
    decisions: rows.length,
    marked: rows.filter(r => r.tainted).length,
    unmarked: rows.filter(r => !r.tainted).length,
    withSource: rows.filter(r => r.source).length,
    markedNights: markedNights.length,
    // Nights on which every decision came marked: nothing to approve in one click.
    allMarkedNights: markedNights.filter(n => n.clean === 0).length,
    // Unmarked decisions on marked nights: only the clean decisions call can write these.
    cleanOnMarkedNights: markedNights.reduce((s, n) => s + n.clean, 0),
  }
}

/** True only for the test database's own ports. */
export const isTestDb = url => /^https?:\/\/(127\.0\.0\.1|localhost):563\d\d(\/|$)/.test(String(url ?? ''))

async function main() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
  const out = process.platform === 'darwin'
    ? execFileSync('zsh', [path.join(repo, 'scripts/test-db.sh')], { encoding: 'utf8', timeout: 240_000 })
    : execFileSync(process.execPath, [path.join(repo, 'scripts/test-db.mjs')], { encoding: 'utf8', timeout: 600_000 })
  const env = Object.fromEntries(out.split('\n').map(l => l.match(/^([A-Z_]+)="?(.*?)"?$/)).filter(Boolean).map(m => [m[1], m[2]]))
  if (!isTestDb(env.API_URL)) { console.error('Refusing: this counts the test database only.'); process.exit(1) }
  // The native test database serves PostgREST at its root; Docker's sits behind /rest/v1.
  const base = env.MARKOS_DB === 'native' ? env.API_URL : `${env.API_URL}/rest/v1`
  const res = await fetch(`${base}/decisions?kind=eq.brief&select=*`, {
    headers: { apikey: env.SERVICE_ROLE_KEY, authorization: `Bearer ${env.SERVICE_ROLE_KEY}` },
  })
  if (!res.ok) { console.error(`Couldn't read decisions (${res.status}).`); process.exit(1) }
  const rows = (await res.json()).map(r => ({ night_id: r.night_id, tainted: r.tainted, source: r.source ?? null }))
  console.log(JSON.stringify(countMarked(rows), null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
