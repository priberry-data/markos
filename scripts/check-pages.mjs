#!/usr/bin/env node
// CI: a fresh install renders on Windows, Linux and Mac, with no browser.
//   1. On a fresh install, / answers 307 to /onboarding, and /onboarding renders its first screen.
//   2. With one product (inserted through the database's REST API with the keys the install
//      wrote to .env.local), / shows only week-one regions (data-surface, lib/ui/surfaces.ts).
//   3. Every old page redirects as lib/ui/route-map.json says.
//   4. The product, and the one ask it adds to check a thread page, are deleted again, whatever happened.
//
// It writes to the database it's pointed at, so it refuses to run outside CI unless you pass
// --yes and point it at a throwaway install (MARKOS_CHECK_URL, required outside CI and never
// port 3001, and the database keys in the environment or .env.local). Never point it at the
// copy of MarkOS you use.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

if (!process.env.CI && !process.argv.includes('--yes')) {
  console.error('check-pages writes to the database: it runs on CI, or with --yes against a throwaway install.')
  process.exit(2)
}
// Outside CI there is no default address: 3001 is where your own MarkOS answers.
if (!process.env.CI) {
  const target = process.env.MARKOS_CHECK_URL
  let port = ''
  try { port = target ? new URL(target).port || (new URL(target).protocol === 'https:' ? '443' : '80') : '' } catch { port = '' }
  if (!target || !port) {
    console.error('Outside CI, set MARKOS_CHECK_URL to the throwaway install to check (for example http://localhost:3999).')
    process.exit(2)
  }
  if (port === '3001') {
    console.error('Refusing to check port 3001: that is where your own MarkOS answers. Use a throwaway install on another port.')
    process.exit(2)
  }
}

/** .env.local, read at run time (CRLF on Windows too). Its values are never printed. */
function envLocal() {
  const out = {}
  let text = ''
  try { text = fs.readFileSync(path.join(REPO, '.env.local'), 'utf8') } catch { return out }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1')
  }
  return out
}

const file = envLocal()
const env = (k) => process.env[k] || file[k] || ''
const BASE = (process.env.MARKOS_CHECK_URL || `http://localhost:${process.env.MARKOS_PORT || 3001}`).replace(/\/+$/, '')
const DB_URL = env('NEXT_PUBLIC_SUPABASE_URL').replace(/\/+$/, '')
const KEY = env('SUPABASE_SERVICE_ROLE_KEY')
// The Docker-free database serves its REST API at the root; Supabase's under /rest/v1.
const REST = env('MARKOS_DB') === 'native' ? DB_URL : `${DB_URL}/rest/v1`

const surfaces = JSON.parse(fs.readFileSync(path.join(REPO, 'lib/ui/surfaces.ts'), 'utf8')
  .match(/WEEK_ONE = (\[[^\]]+\])/)[1].replace(/'/g, '"'))
const routes = JSON.parse(fs.readFileSync(path.join(REPO, 'lib/ui/route-map.json'), 'utf8')).pages

let failed = 0
const fail = (msg) => { failed++; console.error(`FAIL ${msg}`) }
const ok = (msg) => console.log(`ok   ${msg}`)

const page = (p) => fetch(BASE + p, { redirect: 'manual' })
const rest = (p, init = {}) => fetch(`${REST}${p}`, {
  ...init,
  headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation', ...(init.headers || {}) },
})

async function main() {
  if (!DB_URL || !KEY) throw new Error('No database keys: run this after `markos install`.')

  const { count } = await rest('/products?select=id', { headers: { Prefer: 'count=exact' } }).then(async r => {
    if (!r.ok) throw new Error(`The database answered ${r.status}`)
    return { count: (await r.json()).length }
  })
  if (count > 0) throw new Error('This install already has products: run check-pages only on a fresh install.')

  // 1. Fresh install.
  const first = await page('/')
  const loc = first.headers.get('location') || ''
  if (first.status === 307 && new URL(loc, BASE).pathname === '/onboarding') ok('/ on a fresh install goes to /onboarding')
  else fail(`/ on a fresh install answered ${first.status} ${loc}`)
  // Onboarding's first screen (Slice 5b-3) renders on a fresh install. A read only: no clicks.
  {
    const r = await page('/onboarding')
    const h = await r.text()
    if (r.status !== 200) fail(`/onboarding answered ${r.status}`)
    else if (!h.includes('Your AI') || !h.includes('What are you building?')) fail('/onboarding is missing its first screen')
    else ok('/onboarding shows its first screen')
  }

  // 2. One product.
  const made = await rest('/products', { method: 'POST', body: JSON.stringify({ name: 'CI check product', url: 'https://example.com', intake_status: 'confirmed', night_enabled: false }) })
  if (!made.ok) throw new Error(`Could not add the test product: ${made.status} ${await made.text()}`)
  const [product] = await made.json()
  try {
    const res = await page('/')
    const html = await res.text()
    if (res.status !== 200) fail(`/ with one product answered ${res.status}`)
    const got = [...new Set([...html.matchAll(/data-surface="([^"]+)"/g)].map(m => m[1]))]
    const extra = got.filter(s => !surfaces.includes(s))
    if (extra.length) fail(`/ shows regions outside week one: ${extra.join(', ')}`)
    for (const need of ['nav', 'ask-bar', 'status-line', 'needs-you', 'overnight', 'your-asks', 'stop-controls']) {
      if (!got.includes(need)) fail(`/ is missing the ${need} region`)
    }
    if (!extra.length) ok(`/ shows week-one regions only: ${got.join(', ')}`)

    for (const p of ['/team', '/team/more', '/team/add', '/team/cmo', '/what-happened', '/what-happened/week', '/asks', '/review', '/settings', '/settings/product', '/settings/goals']) {
      const r = await page(p)
      const h = await r.text()
      if (r.status !== 200) { fail(`${p} answered ${r.status}`); continue }
      if (p === '/team') {
        const extraTeam = [...h.matchAll(/data-surface="([^"]+)"/g)].map(m => m[1]).filter(s => !surfaces.includes(s))
        if (extraTeam.length) fail(`/team shows regions outside week one: ${[...new Set(extraTeam)].join(', ')}`)
        for (const need of ['nav', 'ask-bar', 'team-working', 'team-more']) {
          if (!h.includes(`data-surface="${need}"`)) fail(`/team is missing the ${need} region`)
        }
      }
      if (p === '/settings') {
        // Settings in one place, in the design's order (lib/ui/settings.ts SETTINGS_SECTIONS).
        const ids = ['your-ai', 'night-shift', 'connections', 'spend', 'away', 'backups', 'privacy', 'product', 'advanced']
        const at = ids.map(id => h.indexOf(`<section id="${id}"`))
        if (at.some(i => i < 0)) fail(`/settings is missing sections: ${ids.filter((_, i) => at[i] < 0).join(', ')}`)
        else if (at.some((v, i) => i > 0 && v < at[i - 1])) fail('/settings shows its sections out of order')
      }
      ok(`${p} answers 200`)
    }

    // One ask's thread page (Slice 3a-5): it renders, oldest first, with the Reply under it.
    {
      const made = await rest('/directives', { method: 'POST', body: JSON.stringify({ text: 'CI check ask', origin: 'founder', status: 'answered', answer: 'CI check answer', routing: { understanding: 'CI check understood' } }) })
      if (!made.ok) fail(`Could not add the test ask: ${made.status}`)
      else {
        const [ask] = await made.json()
        try {
          const r = await page(`/asks/${ask.id}`)
          const h = await r.text()
          if (r.status !== 200) fail(`/asks/<id> answered ${r.status}`)
          else if (!h.includes('CI check ask') || !h.includes('CI check answer') || !/in this thread/.test(h)) fail('/asks/<id> is missing the ask, its answer or the Reply')
          else ok('/asks/<id> shows the thread and its Reply')
        } finally {
          const del = await rest(`/directives?id=eq.${ask.id}`, { method: 'DELETE' })
          if (!del.ok) fail(`Could not delete the test ask: ${del.status}`)
        }
      }
    }

    // With one product, its settings live in Settings (design §9): /products hands over to them.
    {
      const res = await page('/products')
      const where = res.headers.get('location') ? new URL(res.headers.get('location'), BASE).pathname : ''
      if (res.status !== 307 || where !== '/settings/product') fail(`/products with one product answered ${res.status} ${where} (want 307 /settings/product)`)
      else ok('/products with one product opens Settings > Your product')
    }

    // A product's tabs (Slice 6a-4, the route map's kept /products/:id/* pages): with one product
    // each sends you where its view lives; with two, each answers for the second product.
    {
      const tabs = routes.filter(x => x.kind === 'kept' && /^\/products\/:id\/(?!edit$)/.test(x.path)).map(x => x.path)
      for (const t of tabs) {
        const res = await page(t.replace(':id', product.id))
        if (res.status !== 307) fail(`${t} with one product answered ${res.status} (want 307)`)
      }
      const second = await rest('/products', { method: 'POST', body: JSON.stringify({ name: 'CI check product 2', url: 'https://example.org', intake_status: 'confirmed', night_enabled: false }) })
      if (!second.ok) fail(`Could not add the second test product: ${second.status}`)
      else {
        const [two] = await second.json()
        try {
          for (const t of tabs) {
            const p = t.replace(':id', two.id)
            const r = await page(p)
            const h = await r.text()
            if (r.status !== 200) fail(`${p} with two products answered ${r.status}`)
            else if (!h.includes('CI check product 2') || !h.includes('aria-label="This product"')) fail(`${p} is missing the product's name or its tabs`)
          }
          ok(`${tabs.length} product tabs redirect with one product and answer with two`)
        } finally {
          const del = await rest(`/products?id=eq.${two.id}`, { method: 'DELETE' })
          if (!del.ok) fail(`Could not delete the second test product: ${del.status}`)
        }
      }
    }

    // 3. Every old page redirects, once, to where the route map says.
    for (const r of routes.filter(x => x.kind === 'redirect')) {
      const from = r.path.replace(':seat', 'cmo').replace(':id', '00000000-0000-0000-0000-000000000000')
      const to = r.to.replace(':seat', 'cmo')
      const res = await page(from)
      const where = res.headers.get('location') ? new URL(res.headers.get('location'), BASE) : null
      if (res.status !== 307 || where?.pathname !== to) fail(`${from} answered ${res.status} ${where?.pathname ?? ''} (want 307 ${to})`)
    }
    ok(`${routes.filter(x => x.kind === 'redirect').length} old pages redirect as the route map says`)

    // A retired seat's page goes to the seat that took over (Slice 3b-4: Myra's calendar seat;
    // 3b-5: the COO).
    for (const seat of ['ea', 'coo']) {
      const res = await page(`/team/${seat}`)
      const where = res.headers.get('location') ? new URL(res.headers.get('location'), BASE).pathname : ''
      if (![307, 308].includes(res.status) || where !== '/team/chief_of_staff') fail(`/team/${seat} answered ${res.status} ${where} (want a redirect to /team/chief_of_staff)`)
      else ok(`/team/${seat} goes to the Chief of Staff`)
    }
  } finally {
    // 4. Leave the install as it was.
    const del = await rest(`/products?id=eq.${product.id}`, { method: 'DELETE' })
    if (!del.ok) fail(`Could not delete the test product: ${del.status}`)
  }
}

main().then(() => {
  if (failed) { console.error(`${failed} check(s) failed`); process.exit(1) }
  console.log('All page checks passed')
}, (err) => { console.error(err.message); process.exit(1) })
