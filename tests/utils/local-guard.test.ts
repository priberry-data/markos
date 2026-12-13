import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkLocalRequest, readLocalToken, type LocalRequest } from '@/lib/utils/local-guard'
import { readSource } from '../source'

// No database and no server: the guard is a pure decision on the request's headers.
const TOKEN = 'a'.repeat(64)
const NONCE = 'b'.repeat(64)
const req = (over: Partial<LocalRequest>): LocalRequest => ({
  method: 'POST',
  host: 'localhost:3001',
  origin: null,
  secFetchSite: null,
  token: null,
  ...over,
})

describe('local guard', () => {
  afterEach(() => {
    delete process.env.MARKOS_LOCAL_TOKEN
  })

  it('lets the MarkOS window change things (same-origin requests with this boot\'s nonce)', () => {
    expect(checkLocalRequest(req({ origin: 'http://localhost:3001', secFetchSite: 'same-origin', nonce: NONCE }), TOKEN, NONCE).ok).toBe(true)
    expect(checkLocalRequest(req({ host: '127.0.0.1:3001', origin: 'http://127.0.0.1:3001', nonce: NONCE }), TOKEN, NONCE).ok).toBe(true)
  })

  it('a forged Origin alone cannot approve anything', () => {
    const forged = req({ origin: 'http://localhost:3001', secFetchSite: 'same-origin', path: '/api/items/content/1' })
    expect(checkLocalRequest(forged, TOKEN, NONCE).ok).toBe(false)
    // An old nonce from before a restart is refused and marked stale, so the window can retry.
    const old = checkLocalRequest({ ...forged, nonce: 'c'.repeat(64) }, TOKEN, NONCE)
    expect(old.ok).toBe(false)
    expect(!old.ok && old.code).toBe('stale')
    // Wrong length, and no nonce configured, never pass.
    expect(checkLocalRequest({ ...forged, nonce: 'b' }, TOKEN, NONCE).ok).toBe(false)
    expect(checkLocalRequest({ ...forged, nonce: NONCE }, TOKEN, null).ok).toBe(false)
  })

  it('the local token opens only the night shift and opening MarkOS on the post check\'s server', () => {
    expect(checkLocalRequest(req({ token: TOKEN, path: '/api/night' }), TOKEN, NONCE).ok).toBe(true)
    expect(checkLocalRequest(req({ token: TOKEN, path: '/api/opened' }), TOKEN, NONCE).ok).toBe(true)
    expect(checkLocalRequest(req({ token: 'wrong', path: '/api/opened' }), TOKEN, NONCE).ok).toBe(false)
    expect(checkLocalRequest(req({ origin: 'https://evil.example', token: TOKEN, path: '/api/opened' }), TOKEN, NONCE).ok).toBe(false)
    expect(checkLocalRequest(req({ token: TOKEN, path: '/api/items/content/1' }), TOKEN, NONCE).ok).toBe(false)
    expect(checkLocalRequest(req({ token: TOKEN, path: '/api/social/post' }), TOKEN, NONCE).ok).toBe(false)
    expect(checkLocalRequest(req({ origin: 'http://localhost:3001', token: TOKEN, path: '/api/outreach/1/send' }), TOKEN, NONCE).ok).toBe(false)
  })

  it('Open pull request (7b-3, D97) is a founder click: without this boot’s nonce it is refused, and the local token doesn’t open it', () => {
    const openPr = req({ origin: 'http://localhost:3001', secFetchSite: 'same-origin', path: '/api/engineer/00000000-0000-4000-8000-000000000001' })
    expect(checkLocalRequest(openPr, TOKEN, NONCE).ok).toBe(false)
    expect(checkLocalRequest({ ...openPr, nonce: 'c'.repeat(64) }, TOKEN, NONCE).ok).toBe(false)
    expect(checkLocalRequest(req({ token: TOKEN, path: '/api/engineer/00000000-0000-4000-8000-000000000001' }), TOKEN, NONCE).ok).toBe(false)
    expect(checkLocalRequest({ ...openPr, nonce: NONCE }, TOKEN, NONCE).ok).toBe(true)
    // Settings → Connections (write access) and Settings → AI Engineer likewise.
    for (const p of ['/api/settings/connections/github_write', '/api/settings/engineer']) {
      expect(checkLocalRequest(req({ origin: 'http://localhost:3001', secFetchSite: 'same-origin', path: p }), TOKEN, NONCE).ok, p).toBe(false)
      expect(checkLocalRequest(req({ token: TOKEN, path: p }), TOKEN, NONCE).ok, p).toBe(false)
    }
  })

  it('refuses changes posted from another website', () => {
    expect(checkLocalRequest(req({ origin: 'https://evil.example' }), TOKEN).ok).toBe(false)
    // A page served by another program on this computer is another website too: same name, other port.
    expect(checkLocalRequest(req({ origin: 'http://localhost:5173' }), TOKEN).ok).toBe(false)
    expect(checkLocalRequest(req({ host: '127.0.0.1:3001', origin: 'http://127.0.0.1:8080' }), TOKEN).ok).toBe(false)
    expect(checkLocalRequest(req({ origin: 'http://localhost' }), TOKEN).ok).toBe(false)
    expect(checkLocalRequest(req({ origin: 'http://127.0.0.1:3001' }), TOKEN).ok).toBe(false) // the window at localhost never sends this
    // A form posted cross-site with the Origin stripped is still marked by the browser.
    expect(checkLocalRequest(req({ secFetchSite: 'cross-site' }), TOKEN).ok).toBe(false)
    expect(checkLocalRequest(req({ secFetchSite: 'same-site' }), TOKEN).ok).toBe(false)
  })

  it('refuses requests addressed to another name (DNS rebinding), even reads', () => {
    expect(checkLocalRequest(req({ method: 'GET', host: 'rebind.attacker.example:3001' }), TOKEN).ok).toBe(false)
    expect(checkLocalRequest(req({ method: 'GET', host: null }), TOKEN).ok).toBe(false)
  })

  it('needs the local token for changes from scripts (no Origin)', () => {
    expect(checkLocalRequest(req({}), TOKEN).ok).toBe(false)
    expect(checkLocalRequest(req({ token: 'wrong' }), TOKEN).ok).toBe(false)
    expect(checkLocalRequest(req({ token: TOKEN, path: '/api/night' }), TOKEN).ok).toBe(true)
    // No token configured means no script access at all, never open access.
    expect(checkLocalRequest(req({ token: TOKEN, path: '/api/night' }), null).ok).toBe(false)
  })

  it('leaves local reads open', () => {
    expect(checkLocalRequest(req({ method: 'GET' }), TOKEN).ok).toBe(true)
    expect(checkLocalRequest(req({ method: 'HEAD', host: '[::1]:3001' }), TOKEN).ok).toBe(true)
  })

  it('reads the token from MARKOS_LOCAL_TOKEN before the file', () => {
    process.env.MARKOS_LOCAL_TOKEN = ' t0k3n '
    expect(readLocalToken()).toBe('t0k3n')
  })
})

describe('every way to start the server binds this computer only', () => {
  // The guard trusts the Host header, which a program on another device can set itself: only the
  // 127.0.0.1 bind keeps the local network out (see lib/utils/local-guard.ts).
  const root = path.resolve(__dirname, '../..')
  it('package.json dev and start', () => {
    const scripts = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts as Record<string, string>
    const servers = Object.values(scripts).filter(s => /\bnext (dev|start)\b/.test(s))
    expect(servers.length).toBeGreaterThan(0)
    for (const s of servers) expect(s).toMatch(/-H 127\.0\.0\.1\b/)
  })
  it('the README and the start scripts', () => {
    const files = ['README.md', 'scripts/lib-start.sh', 'scripts/markos.mjs']
    for (const f of files) {
      const lines = readSource(path.join(root, f)).split('\n').filter(l => /next\S*,? ['"]?(dev|start)\b/i.test(l) && !l.trim().startsWith('#') && !l.trim().startsWith('//'))
      expect(lines.length, f).toBeGreaterThan(0)
      for (const l of lines) expect(l, `${f}: ${l}`).toMatch(/127\.0\.0\.1/)
    }
  })
})
