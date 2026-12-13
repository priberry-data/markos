import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { deleteOutsideKey, writeOutsideKey } from '@/lib/company/outside-keys'
import { GithubWriteError, githubWrite, NOT_LISTED, WRITE_REQUESTS, writeRequestProblem, type WriteRequest } from '@/lib/engineer/github-write'

// Slice 7b-3 (D97): the AI Engineer's only way out is the frozen request table in
// lib/engineer/github-write.ts. Every row is read here; everything else is refused before fetch.
// No database, no git, no network: fetch is stubbed for api.github.com only (CLAUDE.md: match on the
// host and pass the rest through). Runs on every OS.

const PRODUCT = 'TEST-github-write-product'
const REPO = 'acme/app'
// A fake token, built at run time so no scanner mistakes it for a real one.
const TOKEN = ['github', 'pat', '11WRITEFAKE0', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')
const SHA = 'a'.repeat(40)
const SHA2 = 'b'.repeat(40)
const realFetch = globalThis.fetch
let sent: Array<{ url: string; method: string; headers: Record<string, string>; body: string | null; redirect: string | undefined }> = []

function stub(answer: (url: URL, method: string) => Response = () => new Response('{}', { status: 200 })) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    if (url.hostname !== 'api.github.com') return realFetch(input, init)
    sent.push({ url: url.toString(), method: String(init?.method), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: typeof init?.body === 'string' ? init.body : null, redirect: init?.redirect })
    return answer(url, String(init?.method))
  })
}

/** One valid request per row of the table, built as open-pr.ts builds them. */
const VALID: Record<string, WriteRequest> = {
  'GET ': { method: 'GET', path: `/repos/${REPO}` },
  'GET /branches/{branch}': { method: 'GET', path: `/repos/${REPO}/branches/main` },
  'GET /git/commits/{sha}': { method: 'GET', path: `/repos/${REPO}/git/commits/${SHA}` },
  'GET /git/ref/heads/proposed/{proposed}': { method: 'GET', path: `/repos/${REPO}/git/ref/heads/proposed/20270102-abc123` },
  'POST /git/blobs': { method: 'POST', path: `/repos/${REPO}/git/blobs`, body: { content: Buffer.from('hi').toString('base64'), encoding: 'base64' } },
  'POST /git/trees': { method: 'POST', path: `/repos/${REPO}/git/trees`, body: { base_tree: SHA, tree: [{ path: 'src/a.js', mode: '100644', type: 'blob', sha: SHA2 }, { path: 'old.js', mode: '100644', type: 'blob', sha: null }] } },
  'POST /git/commits': { method: 'POST', path: `/repos/${REPO}/git/commits`, body: { message: 'Fix the total', tree: SHA, parents: [SHA2] } },
  'POST /git/refs': { method: 'POST', path: `/repos/${REPO}/git/refs`, body: { ref: 'refs/heads/proposed/20270102-abc123', sha: SHA } },
  'POST /pulls': { method: 'POST', path: `/repos/${REPO}/pulls`, body: { title: 'Fix the total', head: 'proposed/20270102-abc123', base: 'main', body: 'Files changed:', draft: true } },
  'GET /pulls': { method: 'GET', path: `/repos/${REPO}/pulls`, query: { head: 'acme:proposed/20270102-abc123', state: 'all' } },
  'GET /pulls/{number}': { method: 'GET', path: `/repos/${REPO}/pulls/12` },
}

beforeAll(() => {
  writeOutsideKey(PRODUCT, 'github_write', { secret: TOKEN, config: { repo: REPO } }, new Date().toISOString())
})
afterEach(() => { vi.unstubAllGlobals(); sent = [] })
afterAll(() => { deleteOutsideKey(PRODUCT, 'github_write') })

describe('the request table (D97)', () => {
  it('is frozen, and lists exactly these requests: no PUT, PATCH or DELETE, no merge, no contents', () => {
    expect(Object.isFrozen(WRITE_REQUESTS)).toBe(true)
    for (const r of WRITE_REQUESTS) expect(Object.isFrozen(r), r.name).toBe(true)
    expect(WRITE_REQUESTS.map(r => `${r.method} ${r.path}`).sort()).toEqual(Object.keys(VALID).sort())
    expect(WRITE_REQUESTS.every(r => r.method === 'GET' || r.method === 'POST')).toBe(true)
    expect(WRITE_REQUESTS.some(r => /merge|contents/.test(r.path))).toBe(false)
    expect(() => { (WRITE_REQUESTS as unknown as WriteRequest[]).push({ method: 'PUT', path: '/x' }) }).toThrow()
  })

  it('every row: a request built as open-pr.ts builds it passes, and goes out once, to api.github.com, with the token only in the Authorization header and redirects refused', async () => {
    stub(() => new Response(JSON.stringify({ ok: 1 }), { status: 200 }))
    for (const row of WRITE_REQUESTS) {
      const req = VALID[`${row.method} ${row.path}`]
      expect(writeRequestProblem(REPO, req), row.name).toBeNull()
      const r = await githubWrite(PRODUCT, req)
      expect(r.body, row.name).toEqual({ ok: 1 })
    }
    expect(sent).toHaveLength(WRITE_REQUESTS.length)
    for (const s of sent) {
      expect(new URL(s.url).host).toBe('api.github.com')
      expect(s.redirect).toBe('error')
      expect(s.headers.authorization).toBe(`Bearer ${TOKEN}`)
      expect(s.url).not.toContain(TOKEN)
      expect(s.body ?? '').not.toContain(TOKEN)
      expect(Object.entries(s.headers).filter(([k, v]) => k !== 'authorization' && v.includes(TOKEN))).toEqual([])
    }
  })

  it('DELETE, PATCH, PUT and any merge are refused before fetch', async () => {
    stub()
    const bad: WriteRequest[] = [
      { method: 'DELETE', path: `/repos/${REPO}/git/refs/heads/main` },
      { method: 'PATCH', path: `/repos/${REPO}/git/refs/heads/main`, body: { sha: SHA, force: true } },
      { method: 'PATCH', path: `/repos/${REPO}/git/refs/heads/proposed/20270102-abc123`, body: { sha: SHA } },
      { method: 'PUT', path: `/repos/${REPO}/contents/src/a.js`, body: { message: 'x', content: 'eA==' } },
      { method: 'PUT', path: `/repos/${REPO}/pulls/12/merge`, body: {} },
      { method: 'POST', path: `/repos/${REPO}/merges`, body: { base: 'main', head: 'proposed/20270102-abc123' } },
      { method: 'GET', path: `/repos/${REPO}/pulls/12/merge` },
      { method: 'POST', path: `/repos/${REPO}/pulls/12/merge`, body: {} },
      { method: 'GET', path: `/repos/${REPO}/contents/src/a.js` },
    ]
    for (const req of bad) {
      expect(writeRequestProblem(REPO, req), `${req.method} ${req.path}`).not.toBeNull()
      await expect(githubWrite(PRODUCT, req), `${req.method} ${req.path}`).rejects.toThrow(NOT_LISTED)
    }
    expect(sent).toEqual([])
  })

  it('only refs/heads/proposed/… is ever created, and a pull request comes only from one', async () => {
    stub()
    const refs = ['refs/heads/main', 'refs/tags/v1', 'refs/heads/proposed/../main', 'refs/heads/proposed/20270102-abc123/x', 'refs/heads/proposedx', 'refs/heads/proposed/']
    for (const ref of refs) {
      const req = { method: 'POST', path: `/repos/${REPO}/git/refs`, body: { ref, sha: SHA } }
      expect(writeRequestProblem(REPO, req), ref).not.toBeNull()
      await expect(githubWrite(PRODUCT, req)).rejects.toThrow(NOT_LISTED)
    }
    for (const body of [
      { title: 'x', head: 'main', base: 'main', body: '', draft: true },
      { title: 'x', head: 'acme:proposed/20270102-abc123', base: 'main', body: '', draft: true },
      { title: 'x', head: 'proposed/20270102-abc123', base: 'main', body: '', draft: true, maintainer_can_modify: true },
      { title: '', head: 'proposed/20270102-abc123', base: 'main', body: '', draft: true },
    ]) await expect(githubWrite(PRODUCT, { method: 'POST', path: `/repos/${REPO}/pulls`, body })).rejects.toThrow(NOT_LISTED)
    // A tree entry that isn't a plain file, or a path out of the repo; a commit with two parents.
    for (const tree of [[{ path: 'x', mode: '120000', type: 'blob', sha: SHA }], [{ path: '../x', mode: '100644', type: 'blob', sha: SHA }], [{ path: '.git/config', mode: '100644', type: 'blob', sha: SHA }], [{ path: 'm', mode: '160000', type: 'commit', sha: SHA }]]) {
      await expect(githubWrite(PRODUCT, { method: 'POST', path: `/repos/${REPO}/git/trees`, body: { base_tree: SHA, tree } })).rejects.toThrow(NOT_LISTED)
    }
    await expect(githubWrite(PRODUCT, { method: 'POST', path: `/repos/${REPO}/git/commits`, body: { message: 'm', tree: SHA, parents: [SHA, SHA2] } })).rejects.toThrow(NOT_LISTED)
    await expect(githubWrite(PRODUCT, { method: 'POST', path: `/repos/${REPO}/git/commits`, body: { message: 'm', tree: SHA, parents: [SHA], author: { name: 'x', email: 'y' } } })).rejects.toThrow(NOT_LISTED)
    expect(sent).toEqual([])
  })

  it('a different owner or repo is refused before fetch, and so is an address MarkOS doesn’t build', async () => {
    stub()
    for (const path of [`/repos/acme/other/git/blobs`, `/repos/someone/app/git/blobs`, `/repos/acme/app/../other/git/blobs`, `//evil.example/repos/acme/app/git/blobs`, `/repos/acme/app/git/blobs?x=1`, `/repos/acme/app/git/blobs#x`, `/repos/acme%2fother/git/blobs`, `/user/repos`]) {
      await expect(githubWrite(PRODUCT, { method: 'POST', path, body: { content: 'aGk=', encoding: 'base64' } }), path).rejects.toThrow(NOT_LISTED)
    }
    await expect(githubWrite(PRODUCT, { method: 'GET', path: `/repos/${REPO}/pulls`, query: { head: 'someone:proposed/20270102-abc123' } })).rejects.toThrow(NOT_LISTED)
    await expect(githubWrite(PRODUCT, { method: 'GET', path: `/repos/${REPO}/pulls`, query: { head: 'acme:main' } })).rejects.toThrow(NOT_LISTED)
    await expect(githubWrite(PRODUCT, { method: 'GET', path: `/repos/${REPO}`, query: { per_page: '100' } })).rejects.toThrow(NOT_LISTED)
    // The repo is the one connected for this product: another product has none.
    await expect(githubWrite('TEST-no-such-product', VALID['GET '])).rejects.toThrow(/isn’t connected/)
    expect(sent).toEqual([])
  })

  it('a redirect is refused: fetch is told not to follow one, and a 3xx answer is an error with no second request', async () => {
    stub(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } }))
    let err: unknown
    try { await githubWrite(PRODUCT, VALID['POST /git/blobs']) } catch (e) { err = e }
    expect(err).toBeInstanceOf(GithubWriteError)
    expect((err as GithubWriteError).status).toBe(302)
    expect((err as Error).message).toBe('GitHub answered with a redirect, and MarkOS doesn’t follow one with your write access.')
    expect(sent).toHaveLength(1)
    expect(sent[0].redirect).toBe('error')
  })

  it('an error is code’s words: never the token, the request or GitHub’s answer, even when the failure carries them', async () => {
    stub(() => new Response(JSON.stringify({ message: `Bad credentials ${TOKEN}` }), { status: 401 }))
    let err: unknown
    try { await githubWrite(PRODUCT, VALID['GET ']) } catch (e) { err = e }
    expect((err as Error).message).toBe('GitHub refused the write access: the token may be wrong, expired or removed.')
    vi.unstubAllGlobals()
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      if (url.hostname !== 'api.github.com') return realFetch(input, init)
      throw new Error(`connect failed with ${JSON.stringify(init?.headers)}`)
    })
    try { await githubWrite(PRODUCT, VALID['GET ']) } catch (e) { err = e }
    expect(err).toBeInstanceOf(GithubWriteError)
    expect((err as GithubWriteError).status).toBe(0)
    for (const text of [(err as Error).message, String((err as Error).stack), JSON.stringify(err)]) expect(text).not.toContain(TOKEN)
  })

  it('nothing is sent while NODE_TLS_REJECT_UNAUTHORIZED=0', async () => {
    stub()
    const saved = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    try {
      await expect(githubWrite(PRODUCT, VALID['GET '])).rejects.toThrow(/NODE_TLS_REJECT_UNAUTHORIZED=0/)
    } finally {
      if (saved === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = saved
    }
    expect(sent).toEqual([])
  })
})
