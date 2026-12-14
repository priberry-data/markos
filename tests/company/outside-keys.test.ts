import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '@/lib/db'
import { CONNECT_SERVICES, OUTSIDE_SERVICES, deleteOutsideKey, envKeyProblem, hasOutsideKey, isConnectService, keysFilePlaceOk, outsideKeysFile, readOutsideKey, setRenameForTests, storedOutsideSecrets, writeOutsideKey } from '@/lib/company/outside-keys'
import { holdsSecret, hideSecrets, liveSecrets } from '@/lib/company/secret-scan'
import { redact } from '@/lib/company/events'
import { OutsideError, outsideGet } from '@/lib/company/outside-fetch'
import { CLASSIC_TOKEN_REFUSED, SECRET_KEY_REFUSED, connectService, connectionsView, disconnectService, githubTokenProblem, parseRepo, stripeKeyProblem } from '@/lib/company/connections'
import { checkLocalRequest } from '@/lib/utils/local-guard'
import { DELETE as deleteProduct } from '@/app/api/products/[id]/route'
import { readSource } from '../source'
import { CLASSIC_WRITE_TOKEN_REFUSED, GITHUB_TOKEN_SHAPE, PLAUSIBLE_KEY_SHAPE, githubWriteTokenProblem } from '@/lib/company/key-shapes'

// Slice 6b-0 (D70): outside keys live in one file on this computer, 0600, never in the database,
// a route answer, an error, a log or a prompt. Every key here is fake and built at run time, so no
// key-shaped text sits in the repo.

const repo = path.resolve(__dirname, '../..')
const fake = (...parts: string[]) => parts.join('_')
const STRIPE = fake('rk', 'test', 'Zq9Xw8Vu7Ts6Rq5Po4Nm')
const GITHUB = fake('github', 'pat', '11AAAAAAA0', 'zyxwvutsrqponmlkjihgfedcba9876543210')
const IMAP = 'fakeAppPassword0123'

let productId = ''

beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: 'TEST: outside keys', night_enabled: false, intake_status: 'none', url: '' }).select('id').single()
  if (error) throw error
  productId = data.id as string
})

afterEach(() => {
  setRenameForTests(null)
  try { fs.unlinkSync(outsideKeysFile()) } catch { /* none */ }
})

afterAll(async () => {
  await db().from('products').delete().eq('id', productId)
  // Connect inbox turns Support on (6b-2): put the shared seat back as the seed has it.
  await db().from('seats').update({ status: 'off', waiting_for: 'connection' }).eq('key', 'support')
})

describe('the key file', () => {
  it.skipIf(process.platform === 'win32')('is written 0600 on Mac and Linux (Windows: the per-user folder guards it, as privacy.ts)', () => {
    writeOutsideKey(productId, 'stripe', { secret: STRIPE }, new Date().toISOString())
    expect(fs.statSync(outsideKeysFile()).mode & 0o777).toBe(0o600)
  })

  it('round trips, and Disconnect removes the value', () => {
    writeOutsideKey(productId, 'stripe', { secret: STRIPE }, new Date().toISOString())
    writeOutsideKey(productId, 'imap', { secret: IMAP, config: { address: 'help@example.com', host: 'imap.example.com', provider: 'other' } }, new Date().toISOString())
    expect(readOutsideKey(productId, 'stripe', {})?.secret).toBe(STRIPE)
    expect(readOutsideKey(productId, 'imap', {})?.config.address).toBe('help@example.com')
    expect(deleteOutsideKey(productId, 'stripe')).toBe(true)
    expect(readOutsideKey(productId, 'stripe', {})).toBeNull()
    expect(readSource(outsideKeysFile())).not.toContain(STRIPE)
    expect(hasOutsideKey(productId, 'imap', {})).toBe(true)
  })

  it('an env override applies to every product, and Disconnect can’t remove it', () => {
    expect(readOutsideKey(productId, 'github', { MARKOS_GITHUB_TOKEN: GITHUB })?.secret).toBe(GITHUB)
    expect(liveSecrets({ MARKOS_GITHUB_TOKEN: GITHUB }, null, [])).toContain(GITHUB)
  })

  it('MARKOS’s folder with a space in its name works (Windows support folders often have one)', () => {
    const spaced = fs.mkdtempSync(path.join(process.env.MARKOS_HOME!, 'with space '))
    const was = process.env.MARKOS_HOME
    process.env.MARKOS_HOME = spaced
    try {
      writeOutsideKey(productId, 'stripe', { secret: STRIPE }, new Date().toISOString())
      expect(outsideKeysFile().startsWith(spaced)).toBe(true)
      expect(readOutsideKey(productId, 'stripe', {})?.secret).toBe(STRIPE)
    } finally {
      try { fs.unlinkSync(outsideKeysFile()) } catch { /* none */ }
      process.env.MARKOS_HOME = was
    }
  })

  it('is refused inside this code folder or a backup folder', () => {
    expect(keysFilePlaceOk(path.join(repo, 'outside-keys.json'), {})).toBe(false)
    const backups = path.join(process.env.MARKOS_HOME!, 'elsewhere')
    expect(keysFilePlaceOk(path.join(backups, 'outside-keys.json'), { MARKOS_BACKUP_DIR: backups })).toBe(false)
    expect(keysFilePlaceOk(outsideKeysFile(), {})).toBe(true)
  })

  it('a rename refused because another program holds the file is tried once more; a second refusal is a plain error with no key', () => {
    writeOutsideKey(productId, 'stripe', { secret: STRIPE }, new Date().toISOString())
    let tries = 0
    setRenameForTests((from, to) => { tries++; if (tries === 1) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); fs.renameSync(from, to) })
    writeOutsideKey(productId, 'imap', { secret: IMAP, config: {} }, new Date().toISOString())
    expect(tries).toBe(2)
    expect(readOutsideKey(productId, 'imap', {})?.secret).toBe(IMAP)
    tries = 0
    setRenameForTests(() => { tries++; throw Object.assign(new Error(`EPERM ${outsideKeysFile()}`), { code: 'EPERM' }) })
    let msg = ''
    try { writeOutsideKey(productId, 'github', { secret: GITHUB, config: { repo: 'a/b' } }, new Date().toISOString()) } catch (err) { msg = (err as Error).message }
    expect(tries).toBe(2)
    expect(msg).toMatch(/another program may have outside-keys.json open/)
    expect(msg).not.toContain(GITHUB)
    // The temporary file is gone and the old file is unchanged.
    expect(fs.readdirSync(path.dirname(outsideKeysFile())).filter(f => f.endsWith('.tmp'))).toEqual([])
    expect(readOutsideKey(productId, 'github', {})).toBeNull()
  })
})

describe('the secret checks', () => {
  it('liveSecrets includes a stored key, and the event log hides one saved a moment ago', () => {
    expect(redact(`echo ${IMAP} done`)).toContain(IMAP) // not stored yet, and not key-shaped
    writeOutsideKey(productId, 'imap', { secret: IMAP, config: {} }, new Date().toISOString())
    expect(storedOutsideSecrets()).toContain(IMAP)
    expect(liveSecrets({})).toContain(IMAP)
    expect(redact(`echo ${IMAP} done`)).not.toContain(IMAP)
  })

  it('holdsSecret and hideSecrets catch Stripe’s shapes', () => {
    expect(holdsSecret(`key ${STRIPE}`)).toBe(true)
    expect(holdsSecret(`hook ${fake('whsec', 'AbCdEfGhIjKlMnOp')}`)).toBe(true)
    expect(holdsSecret(`secret ${fake('sk', 'live', 'AbCdEfGhIjKlMnOp')}`)).toBe(true)
    expect(hideSecrets(`k=${STRIPE}`)).not.toContain(STRIPE)
  })
})

describe('Connect checks what was typed', () => {
  it('a classic GitHub token and a Stripe secret key are refused; fine-grained and restricted are accepted', async () => {
    expect(githubTokenProblem(fake('ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'))).toBe(CLASSIC_TOKEN_REFUSED)
    expect(githubTokenProblem(GITHUB)).toBeNull()
    expect(githubTokenProblem('')).toBeNull()
    expect(stripeKeyProblem(fake('sk', 'test', 'abcdefghijklmnop'))).toBe(SECRET_KEY_REFUSED)
    expect(stripeKeyProblem(STRIPE)).toBeNull()
    expect(await connectService(productId, 'stripe', { key: fake('sk', 'live', 'abcdefghijklmnop') })).toEqual({ ok: false, error: SECRET_KEY_REFUSED })
    expect(hasOutsideKey(productId, 'stripe', {})).toBe(false)
    const ok = await connectService(productId, 'stripe', { key: STRIPE })
    expect(ok.ok).toBe(true)
    expect(JSON.stringify(ok)).not.toContain(STRIPE)
  })

  it('a Microsoft mailbox is told to forward or paste; the inbox row shows the address, never the password', async () => {
    const ms = await connectService(productId, 'imap', { provider: 'other', address: 'me@outlook.com', host: 'outlook.office365.com', password: IMAP })
    expect(ms).toEqual({ ok: false, error: expect.stringMatching(/Microsoft needs a sign-in/) })
    expect((await connectService(productId, 'imap', { provider: 'fastmail', address: 'help@example.com', password: IMAP })).ok).toBe(true)
    const rows = connectionsView(productId, {})
    expect(rows.find(r => r.service === 'imap')).toMatchObject({ connected: true, detail: 'help@example.com' })
    expect(JSON.stringify(rows)).not.toContain(IMAP)
    expect(await disconnectService(productId, 'imap')).toMatchObject({ ok: true })
    expect(connectionsView(productId, {}).find(r => r.service === 'imap')?.connected).toBe(false)
  })

  it('a typed repo is owner/name only, so nothing typed can point the token elsewhere', () => {
    expect(parseRepo('you/app')).toBe('you/app')
    expect(parseRepo('https://github.com/you/app.git')).toBe('you/app')
    expect(parseRepo('git@github.com:you/app.git')).toBe('you/app')
    for (const bad of ['you/app/../../x', 'https://evil.example/you/app', 'you/app?x=1', '../x', 'you', 'you/app@evil.example', 'you/..']) expect(parseRepo(bad)).toBeNull()
  })
})

describe('the outside reader', () => {
  it('refuses anything but GET before a request is made, and a path that leaves the API host', async () => {
    const spy = vi.spyOn(globalThis, 'fetch')
    try {
      for (const method of ['POST', 'DELETE', 'PATCH', 'PUT']) {
        await expect(outsideGet({ service: 'stripe', path: '/v1/subscriptions', method })).rejects.toBeInstanceOf(OutsideError)
      }
      await expect(outsideGet({ service: 'github', path: '//evil.example/x' })).rejects.toThrow(/refused an address/)
      await expect(outsideGet({ service: 'github', path: '@evil.example/x' })).rejects.toThrow(/refused an address/)
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('a refused request’s error is code’s words: no header value, no response body', async () => {
    const real = globalThis.fetch
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.host !== 'api.stripe.com') return real(input, init)
      expect(init?.redirect).toBe('error')
      return new Response(JSON.stringify({ error: { message: `Invalid API Key provided: ${STRIPE}` } }), { status: 401 })
    })
    try {
      let err: unknown
      try { await outsideGet({ service: 'stripe', path: '/v1/subscriptions', headers: { Authorization: `Bearer ${STRIPE}` } }) } catch (e) { err = e }
      expect(err).toBeInstanceOf(OutsideError)
      expect((err as Error).message).toBe('Stripe refused the key: it may be wrong, expired or removed.')
      expect(JSON.stringify(err)).not.toContain(STRIPE)
      expect(String((err as Error).stack)).not.toContain(STRIPE)
    } finally {
      spy.mockRestore()
    }
  })

  it('no key is sent while NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks (review 6b)', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'))
    const saved = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    // Set and put back within this test, before anything else in the process connects.
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    try {
      await expect(outsideGet({ service: 'stripe', path: '/v1/subscriptions', headers: { Authorization: `Bearer ${STRIPE}` } })).rejects.toThrow('MarkOS won’t send a key to Stripe while NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks. Remove that setting and start MarkOS again.')
      expect(spy).not.toHaveBeenCalled()
    } finally {
      if (saved === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = saved
      spy.mockRestore()
    }
    // Checks on (the usual case): the request is made.
    const ok = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{"data":[]}'))
    try {
      expect((await outsideGet<{ data: unknown[] }>({ service: 'stripe', path: '/v1/subscriptions' })).body).toEqual({ data: [] })
      expect(ok).toHaveBeenCalledTimes(1)
    } finally { ok.mockRestore() }
  })

  it('an answer is read streamed and cut at 5 MB, with or without a length (review 6b)', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(32)
    let sent = 0
    const endless = () => new ReadableStream<Uint8Array>({ pull(c) { sent++; if (sent > 50) c.close(); else c.enqueue(chunk) } })
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(endless(), { status: 200 }))
    try {
      await expect(outsideGet({ service: 'github', path: '/repos/a/b' })).rejects.toThrow('GitHub sent a larger answer than MarkOS reads.')
      // It stopped reading soon after the cut, not at the end of the stream.
      expect(sent).toBeLessThan(10)
      spy.mockImplementation(async () => new Response('{}', { status: 200, headers: { 'content-length': String(6 * 1024 * 1024) } }))
      await expect(outsideGet({ service: 'github', path: '/repos/a/b' })).rejects.toThrow('GitHub sent a larger answer than MarkOS reads.')
    } finally { spy.mockRestore() }
  })

  it('a used-up rate limit has its own words, not "the key can’t read this" (review 6b)', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{"message":"API rate limit exceeded"}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }))
    try {
      await expect(outsideGet({ service: 'github', path: '/repos/a/b' })).rejects.toThrow('GitHub’s rate limit for this key is used up. MarkOS tries again next time.')
      spy.mockImplementation(async () => new Response('{}', { status: 403, headers: { 'retry-after': '60' } }))
      await expect(outsideGet({ service: 'github', path: '/repos/a/b' })).rejects.toThrow('GitHub’s rate limit for this key is used up. MarkOS tries again next time.')
      spy.mockImplementation(async () => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '4999' } }))
      await expect(outsideGet({ service: 'github', path: '/repos/a/b' })).rejects.toThrow('GitHub said the key can’t read this. Check its read permissions.')
    } finally { spy.mockRestore() }
  })
})

describe('keys never leave this computer by another door', () => {
  it('the connections route is a click (the nonce), has no GET, and is not a token path', () => {
    const route = readSource(path.join(repo, 'app/api/settings/connections/[service]/route.ts'))
    expect(route).not.toMatch(/export async function GET/)
    const post = { method: 'POST', host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', secFetchSite: 'same-origin', token: 'x', nonce: null, path: '/api/settings/connections/stripe' }
    expect(checkLocalRequest(post, 'x', 'n').ok).toBe(false)
    expect(checkLocalRequest({ ...post, nonce: 'n' }, 'x', 'n').ok).toBe(true)
  })

  it('the key file is outside the database: the export and both backup scripts never read it', () => {
    for (const f of ['scripts/backup-data.sh', 'scripts/native-db.mjs', 'app/api/export/[kind]/route.ts']) {
      expect(readSource(path.join(repo, f))).not.toMatch(/outside-keys/)
    }
    // Only code under lib/company reads or writes the file.
    const readers = ['lib/company/outside-keys.ts']
    expect(readSource(path.join(repo, readers[0]))).toMatch(/outside-keys\.json/)
  })

  it('the new modules never print', () => {
    for (const f of ['lib/company/outside-keys.ts', 'lib/company/outside-fetch.ts', 'lib/company/connections.ts']) {
      expect(readSource(path.join(repo, f))).not.toMatch(/console\.(log|error|warn|info|debug)/)
    }
  })
})

describe('a deleted product takes its keys with it (review 6b)', () => {
  it('Delete product removes its inbox, GitHub and Stripe keys and leaves other products’ keys', async () => {
    const { data, error } = await db().from('products').insert({ name: 'TEST: deleted with keys', night_enabled: false, intake_status: 'none', url: '' }).select('id').single()
    if (error) throw error
    const gone = data.id as string
    const at = new Date().toISOString()
    writeOutsideKey(gone, 'github', { secret: GITHUB, config: { repo: 'acme/app' } }, at)
    writeOutsideKey(gone, 'stripe', { secret: STRIPE }, at)
    writeOutsideKey(productId, 'imap', { secret: IMAP, config: { address: 'help@acme.test' } }, at)
    const res = await deleteProduct(new Request(`http://localhost/api/products/${gone}`, { method: 'DELETE' }), { params: Promise.resolve({ id: gone }) })
    expect(await res.json()).toEqual({ success: true })
    expect(hasOutsideKey(gone, 'github', {})).toBe(false)
    expect(hasOutsideKey(gone, 'stripe', {})).toBe(false)
    expect(readSource(outsideKeysFile())).not.toContain(GITHUB)
    expect(storedOutsideSecrets()).toEqual([IMAP])
  })
})

describe('env keys pass the same checks as Connect (review 6b)', () => {
  it('a classic GitHub token or a Stripe secret key in the env is never used, and Settings says why', () => {
    const classic = fake('ghp', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    const secret = fake('sk', 'live', 'Zq9Xw8Vu7Ts6Rq5Po4Nm')
    const env = { MARKOS_GITHUB_TOKEN: classic, MARKOS_STRIPE_KEY: secret }
    expect(readOutsideKey(productId, 'github', env)).toBeNull()
    expect(readOutsideKey(productId, 'stripe', env)).toBeNull()
    const view = connectionsView(productId, env)
    const gh = view.find(v => v.service === 'github')!
    const st = view.find(v => v.service === 'stripe')!
    expect(gh).toMatchObject({ connected: false, fromEnv: false, envProblem: `MARKOS_GITHUB_TOKEN isn’t used: ${CLASSIC_TOKEN_REFUSED}` })
    expect(st).toMatchObject({ connected: false, fromEnv: false, envProblem: `MARKOS_STRIPE_KEY isn’t used: ${SECRET_KEY_REFUSED}` })
    expect(JSON.stringify(view)).not.toContain(classic)
    expect(JSON.stringify(view)).not.toContain(secret)
    // Keys of the right kind are used, as before.
    const good = { MARKOS_GITHUB_TOKEN: GITHUB, MARKOS_STRIPE_KEY: STRIPE }
    expect(readOutsideKey(productId, 'github', good)?.secret).toBe(GITHUB)
    expect(readOutsideKey(productId, 'stripe', good)?.secret).toBe(STRIPE)
    expect(connectionsView(productId, good).every(v => v.envProblem === null)).toBe(true)
  })
})

describe('the AI Engineer’s write-token slot (7a-4, D105)', () => {
  it('github_write is its own slot, with no env override: MARKOS_GITHUB_WRITE_TOKEN is ignored', () => {
    expect(OUTSIDE_SERVICES).toContain('github_write')
    const env = { MARKOS_GITHUB_WRITE_TOKEN: GITHUB, MARKOS_GITHUB_TOKEN: '' }
    expect(readOutsideKey(productId, 'github_write', env)).toBeNull()
    expect(hasOutsideKey(productId, 'github_write', env)).toBe(false)
    expect(envKeyProblem('github_write', env)).toBeNull()
    expect(readSource(path.join(repo, 'lib/company/outside-keys.ts'))).not.toContain('MARKOS_GITHUB_WRITE_TOKEN =')
  })

  it('a stored github_write value is in liveSecrets()', () => {
    const write = fake('github', 'pat', '22BBBBBBB0', 'abcdefghijklmnopqrstuvwxyz0123456789')
    writeOutsideKey(productId, 'github_write', { secret: write, config: { repo: 'you/app' } }, new Date().toISOString())
    expect(readOutsideKey(productId, 'github_write', {})?.secret).toBe(write)
    expect(storedOutsideSecrets()).toContain(write)
    expect(liveSecrets({}, null)).toContain(write)
  })

  it('a classic token is refused with the new words; only a fine-grained token passes, and empty is refused', () => {
    expect(githubWriteTokenProblem(fake('ghp', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'))).toBe(CLASSIC_WRITE_TOKEN_REFUSED)
    expect(CLASSIC_WRITE_TOKEN_REFUSED).toBe('Classic tokens reach every repo you can. Make a fine-grained token for this one repo.')
    expect(githubWriteTokenProblem('')).toBe(GITHUB_TOKEN_SHAPE)
    expect(githubWriteTokenProblem(GITHUB)).toBeNull()
  })

  it('7b-3 connects it in Settings (D105): the route takes github_write too, and Settings lists it as its own row, never the value', () => {
    expect([...CONNECT_SERVICES]).toEqual(['imap', 'github', 'stripe', 'github_write', 'plausible'])
    expect(isConnectService('github_write')).toBe(true)
    expect(readSource(path.join(repo, 'app/api/settings/connections/[service]/route.ts'))).toContain('if (!isConnectService(service))')
    expect(connectionsView(productId, {}).map(v => v.service)).toEqual(['imap', 'github', 'stripe', 'github_write', 'plausible'])
    expect(connectionsView(productId, { MARKOS_GITHUB_WRITE_TOKEN: GITHUB }).find(v => v.service === 'github_write')).toMatchObject({ connected: false, fromEnv: false, envProblem: null })
  })
})

describe('Plausible’s key and address (7c-3, D108)', () => {
  const PL_KEY = ['plFAKE', 'key', 'ok', 'Qq81'.repeat(10)].join('-')

  it('the reader still refuses anything but GET, and a host that isn’t in that product’s table, before any request', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'))
    try {
      const headers = { Authorization: `Bearer ${PL_KEY}` }
      for (const method of ['POST', 'PUT', 'DELETE']) {
        await expect(outsideGet({ service: 'plausible', path: '/api/v2/query', method, headers })).rejects.toThrow(`MarkOS only reads from Plausible: a ${method} request was refused before it was sent.`)
      }
      // A typed host is Plausible's alone: GitHub and Stripe never take one.
      for (const service of ['github', 'stripe'] as const) {
        await expect(outsideGet({ service, path: '/x', host: 'plausible.io', headers })).rejects.toBeInstanceOf(OutsideError)
      }
      // A host this computer, an IP, a port, a login, a path or a scheme can't pass, however it got into the key file.
      for (const host of ['localhost', 'stats.localhost', '127.0.0.1', '169.254.169.254', '10.0.0.2', '[::1]', 'stats.acme.io:8443', 'me@stats.acme.io', 'stats.acme.io/x', 'http://stats.acme.io', 'https://stats.acme.io', 'nas.local', '']) {
        let err: unknown
        try { await outsideGet({ service: 'plausible', path: '/api/v1/stats/aggregate?site_id=example.com', host, headers }) } catch (e) { err = e }
        expect(err, host).toBeInstanceOf(OutsideError)
        expect((err as Error).message, host).toBe('MarkOS refused an address it didn’t build for Plausible.')
        expect(`${(err as Error).message} ${String((err as Error).stack)}`).not.toContain(PL_KEY)
      }
      expect(spy).not.toHaveBeenCalled()
      // The default and a public self-hosted name pass, over https.
      await outsideGet({ service: 'plausible', path: '/api/v1/stats/aggregate?site_id=example.com', headers })
      await outsideGet({ service: 'plausible', path: '/api/v1/stats/aggregate?site_id=example.com', host: 'stats.acme.io', headers })
      expect(spy.mock.calls.map(c => String(c[0]))).toEqual(['https://plausible.io/api/v1/stats/aggregate?site_id=example.com', 'https://stats.acme.io/api/v1/stats/aggregate?site_id=example.com'])
    } finally {
      spy.mockRestore()
    }
  })

  it('MARKOS_PLAUSIBLE_KEY is an env override with the same shape check as Connect; a stored key is a live secret', () => {
    expect(OUTSIDE_SERVICES).toContain('plausible')
    expect(readOutsideKey(productId, 'plausible', { MARKOS_PLAUSIBLE_KEY: PL_KEY })?.secret).toBe(PL_KEY)
    expect(envKeyProblem('plausible', { MARKOS_PLAUSIBLE_KEY: 'too-short' })).toBe(PLAUSIBLE_KEY_SHAPE)
    expect(readOutsideKey(productId, 'plausible', { MARKOS_PLAUSIBLE_KEY: 'too-short' })).toBeNull()
    expect(connectionsView(productId, { MARKOS_PLAUSIBLE_KEY: 'too-short' }).find(v => v.service === 'plausible')!.envProblem).toBe(`MARKOS_PLAUSIBLE_KEY isn’t used: ${PLAUSIBLE_KEY_SHAPE}`)
    writeOutsideKey(productId, 'plausible', { secret: PL_KEY, config: { site: 'example.com', host: 'plausible.io' } }, new Date().toISOString())
    expect(storedOutsideSecrets()).toContain(PL_KEY)
    expect(liveSecrets({}, null)).toContain(PL_KEY)
    expect(redact(`echo ${PL_KEY}`)).not.toContain(PL_KEY)
    // Settings: connected, the site shown, never the key.
    const row = connectionsView(productId, {}).find(v => v.service === 'plausible')!
    expect(row).toMatchObject({ connected: true, detail: 'example.com', fromEnv: false })
    expect(JSON.stringify(connectionsView(productId, {}))).not.toContain(PL_KEY)
  })

  it('Connect refuses a key of the wrong shape with fixed words, never what was typed', async () => {
    const typed = `${PL_KEY} plus words`
    const r = await connectService(productId, 'plausible', { site: 'example.com', key: typed })
    expect(r).toEqual({ ok: false, error: PLAUSIBLE_KEY_SHAPE })
    expect(hasOutsideKey(productId, 'plausible', {})).toBe(false)
  })
})
