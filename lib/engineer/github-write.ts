import { readOutsideKey } from '@/lib/company/outside-keys'

// Slice 7b-3 (D97): the AI Engineer's only way out. Every request MarkOS may send with your write
// access is a row of WRITE_REQUESTS below, a frozen table (tests/engineer/github-write.test.ts
// reads it row by row). Anything else throws before a request is made:
//   - a method other than GET or POST (so no PUT, PATCH or DELETE: no ref is ever updated or
//     deleted, and no file is written through the contents API);
//   - any path with a `merge` segment (no merge is ever requested);
//   - another owner or repo than the one you connected for this product;
//   - a ref outside `refs/heads/proposed/…`, a pull request from another head, or a body with a
//     field the row doesn't name.
// Like outside-fetch.ts (which stays GET-only and unchanged): only https://api.github.com, no
// redirects followed (and a 3xx answer refused), a 20-second limit, at most 5 MB read from an
// answer, and never while NODE_TLS_REJECT_UNAUTHORIZED=0. Every error is built by code from the
// status, never from the request, its headers (which carry the token) or GitHub's answer.
//
// The token is read here, from outside-keys.json, and set in one Authorization header. No caller
// ever holds it. The only caller is lib/engineer/open-pr.ts (tests/company/outbox-paths.test.ts).

export const GITHUB_API_HOST = 'api.github.com'
export const WRITE_TIMEOUT_MS = 20_000
/** Review 7b-3, S6: an upload's limit grows with its size (a second for every 50 KB), up to 5 minutes. */
export const uploadTimeoutMs = (bytes: number) => Math.min(5 * 60_000, WRITE_TIMEOUT_MS + Math.ceil(Math.max(0, bytes) / 50_000) * 1000)
export const WRITE_MAX_BYTES = 5 * 1024 * 1024

/** A branch MarkOS makes: proposed/<yyyymmdd>-<6 hex> (lib/engineer/copy.ts). */
export const PROPOSED_BRANCH = /^proposed\/\d{8}-[0-9a-f]{6}$/
const SHA = /^[0-9a-f]{40}$/
const BRANCH = /^(?!.*\.\.)[A-Za-z0-9._-]{1,100}(?:\/[A-Za-z0-9._-]{1,100}){0,5}$/

type Body = Record<string, unknown>
const isObj = (v: unknown): v is Body => typeof v === 'object' && v !== null && !Array.isArray(v)
const onlyKeys = (b: Body, keys: string[]) => Object.keys(b).every(k => keys.includes(k))

export interface WriteRow {
  /** What the request is, in plain words. */
  name: string
  method: 'GET' | 'POST'
  /** The path after /repos/<owner>/<repo>, with its own placeholders: {branch}, {sha}, {proposed}, {number}. */
  path: string
  /** The query names a GET may carry (none when absent). */
  query?: readonly string[]
  /** Why a body (or a query) is refused, or null. */
  check?: (body: Body, ctx: { owner: string }) => string | null
}

/** The request list (D97). Frozen below: a test reads every row, and nothing adds one at run time. */
const ROWS: WriteRow[] = [
  { name: 'the repo', method: 'GET', path: '' },
  { name: 'the default branch', method: 'GET', path: '/branches/{branch}' },
  { name: 'a commit (the base is on GitHub)', method: 'GET', path: '/git/commits/{sha}' },
  { name: 'a proposed branch MarkOS made (a retry after no answer)', method: 'GET', path: '/git/ref/heads/proposed/{proposed}' },
  {
    name: 'a file', method: 'POST', path: '/git/blobs',
    check: b => (onlyKeys(b, ['content', 'encoding']) && typeof b.content === 'string' && b.encoding === 'base64' ? null : 'a file is its bytes, base64'),
  },
  {
    name: 'the tree', method: 'POST', path: '/git/trees',
    check: b => {
      if (!onlyKeys(b, ['base_tree', 'tree']) || typeof b.base_tree !== 'string' || !SHA.test(b.base_tree)) return 'a tree starts from the base tree'
      if (!Array.isArray(b.tree) || b.tree.length === 0 || b.tree.length > 50) return 'a tree lists the changed files'
      for (const e of b.tree) {
        if (!isObj(e) || !onlyKeys(e, ['path', 'mode', 'type', 'sha'])) return 'a tree entry is a path, a mode, a type and a file'
        if (typeof e.path !== 'string' || !e.path || e.path.startsWith('/') || e.path.split('/').some(s => s === '' || s === '.' || s === '..' || s === '.git')) return 'a tree entry’s path is a plain path'
        if (e.mode !== '100644' && e.mode !== '100755') return 'a tree entry is a plain file'
        if (e.type !== 'blob') return 'a tree entry is a file'
        if (e.sha !== null && (typeof e.sha !== 'string' || !SHA.test(e.sha))) return 'a tree entry names its file by sha, or null to remove it'
      }
      return null
    },
  },
  {
    name: 'the commit', method: 'POST', path: '/git/commits',
    check: b => (onlyKeys(b, ['message', 'tree', 'parents']) && typeof b.message === 'string' && typeof b.tree === 'string' && SHA.test(b.tree)
      && Array.isArray(b.parents) && b.parents.length === 1 && typeof b.parents[0] === 'string' && SHA.test(b.parents[0]) ? null : 'a commit has a message, a tree and the base as its one parent'),
  },
  {
    name: 'the proposed branch', method: 'POST', path: '/git/refs',
    check: b => (onlyKeys(b, ['ref', 'sha']) && typeof b.ref === 'string' && /^refs\/heads\/proposed\/\d{8}-[0-9a-f]{6}$/.test(b.ref) && typeof b.sha === 'string' && SHA.test(b.sha)
      ? null : 'only refs/heads/proposed/… is ever created'),
  },
  {
    name: 'the pull request', method: 'POST', path: '/pulls',
    check: b => (onlyKeys(b, ['title', 'head', 'base', 'body', 'draft']) && typeof b.title === 'string' && b.title.length > 0 && b.title.length <= 256
      && typeof b.head === 'string' && PROPOSED_BRANCH.test(b.head) && typeof b.base === 'string' && BRANCH.test(b.base)
      && typeof b.body === 'string' && typeof b.draft === 'boolean' ? null : 'a pull request is from a proposed branch, with a title and a body'),
  },
  {
    name: 'pull requests from a proposed branch', method: 'GET', path: '/pulls', query: ['head', 'state'],
    check: (q, { owner }) => (typeof q.head === 'string' && q.head.startsWith(`${owner}:`) && PROPOSED_BRANCH.test(q.head.slice(owner.length + 1))
      && (q.state === undefined || q.state === 'all' || q.state === 'open') ? null : 'pull requests are looked up by a proposed branch'),
  },
  { name: 'a pull request', method: 'GET', path: '/pulls/{number}' },
]
export const WRITE_REQUESTS: readonly Readonly<WriteRow>[] = Object.freeze(ROWS.map(r => Object.freeze({ ...r, ...(r.query ? { query: Object.freeze([...r.query]) } : {}) })))

const PLACEHOLDERS: Record<string, string> = {
  '{branch}': BRANCH.source.slice(1, -1),
  '{sha}': '[0-9a-f]{40}',
  '{proposed}': '\\d{8}-[0-9a-f]{6}',
  '{number}': '[1-9][0-9]{0,9}',
}
const rowRe = (row: WriteRow) => new RegExp(`^${row.path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{(\w+)\\?\}/g, (_, k: string) => `(?:${PLACEHOLDERS[`{${k}}`]})`)}$`)

/** A request for githubWrite: the full path (/repos/<owner>/<repo>/…), built by code. */
export interface WriteRequest {
  method: string
  path: string
  query?: Record<string, string>
  body?: unknown
  /** Review 7b-3, S6: a longer limit for an upload (uploadTimeoutMs), never more than 5 minutes. */
  timeoutMs?: number
}

/** The plain refusal for a request MarkOS doesn't send. */
export const NOT_LISTED = 'MarkOS refused a GitHub request that isn’t on its list, before sending it.'

/**
 * Why a request is refused, or null when it is a row of the table for this repo. Pure: the
 * method, the path, the query and the body are all checked, before any request is made.
 */
export function writeRequestProblem(repo: string, req: WriteRequest): string | null {
  const method = String(req.method ?? '').toUpperCase()
  if (method !== 'GET' && method !== 'POST') return `a ${method || 'blank'} request is never sent (nothing is updated or deleted)`
  if (typeof req.path !== 'string' || /[\s\\?#%]/.test(req.path) || req.path.includes('//')) return 'that address isn’t one MarkOS builds'
  if (req.path.split('/').some(s => s.toLowerCase() === 'merge' || s.toLowerCase() === 'merges')) return 'no merge is ever requested'
  const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(req.path)
  if (!m) return 'that address isn’t one MarkOS builds'
  if (`${m[1]}/${m[2]}`.toLowerCase() !== repo.toLowerCase()) return 'only the repo you connected for this product'
  const rest = m[3] ?? ''
  const row = WRITE_REQUESTS.find(r => r.method === method && rowRe(r).test(rest))
  if (!row) return 'that request isn’t on the list'
  const query = req.query ?? {}
  if (Object.keys(query).some(k => !(row.query ?? []).includes(k))) return 'that request carries something it shouldn’t'
  if (method === 'GET') {
    if (req.body !== undefined) return 'a read carries no body'
    return row.check ? row.check(query, { owner: m[1] }) : null
  }
  if (!isObj(req.body)) return 'a write carries a body'
  return row.check ? row.check(req.body, { owner: m[1] }) : null
}

/** A refused or failed GitHub request. Its message is code's own words; `status` is GitHub's (0: no answer). */
export class GithubWriteError extends Error {
  override name = 'GithubWriteError'
  constructor(readonly status: number, message: string, readonly refused = false) { super(message) }
}

/** The plain words for a status, by code. */
export function writeErrorText(status: number): string {
  if (status === 401) return 'GitHub refused the write access: the token may be wrong, expired or removed.'
  if (status === 403) return 'GitHub said this write access can’t do that. It needs Contents and Pull requests: Read and write, for this repo.'
  if (status === 404) return 'GitHub couldn’t find it. Check the repo, and that the write access is for it.'
  if (status === 409 || status === 422) return `GitHub refused the request (${status}).`
  if (status === 429) return 'GitHub asked MarkOS to slow down. Try again in a few minutes.'
  if (status >= 300 && status < 400) return 'GitHub answered with a redirect, and MarkOS doesn’t follow one with your write access.'
  if (status >= 500) return `GitHub had a problem on its side (${status}).`
  if (status === 0) return 'MarkOS couldn’t reach GitHub, or no answer came back.'
  return `GitHub answered ${status}.`
}

/** The repo (owner/name) write access was connected for, or null. Never the token. */
export function writeRepo(productId: string): string | null {
  const k = readOutsideKey(productId, 'github_write')
  return k?.secret && k.config.repo ? k.config.repo : null
}

/**
 * One request with this product's write access. Refused before sending unless it is a row of the
 * table, for the repo you connected. Returns the parsed answer; throws GithubWriteError otherwise.
 */
export async function githubWrite<T = unknown>(productId: string, req: WriteRequest): Promise<{ status: number; body: T }> {
  const key = readOutsideKey(productId, 'github_write')
  const repo = key?.config.repo ?? ''
  if (!key?.secret || !repo) throw new GithubWriteError(0, 'Write access for the AI Engineer isn’t connected for this product.', true)
  const problem = writeRequestProblem(repo, req)
  if (problem) throw new GithubWriteError(0, `${NOT_LISTED} (${problem})`, true)
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new GithubWriteError(0, 'MarkOS won’t send your write access while NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks. Remove that setting and start MarkOS again.', true)
  const url = new URL(`https://${GITHUB_API_HOST}${req.path}`)
  for (const [k, v] of Object.entries(req.query ?? {})) url.searchParams.set(k, v)
  if (url.host !== GITHUB_API_HOST || url.protocol !== 'https:') throw new GithubWriteError(0, NOT_LISTED, true)
  const method = req.method.toUpperCase()
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'MarkOS',
    Authorization: `Bearer ${key.secret}`,
  }
  if (method === 'POST') headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(url, {
      method, headers, redirect: 'error', signal: AbortSignal.timeout(Math.min(5 * 60_000, Math.max(WRITE_TIMEOUT_MS, req.timeoutMs ?? WRITE_TIMEOUT_MS))),
      ...(method === 'POST' ? { body: JSON.stringify(req.body) } : {}),
    })
  } catch {
    // A timeout, a refused redirect, no network or a certificate problem: never the error's own text.
    throw new GithubWriteError(0, writeErrorText(0))
  }
  if (res.status < 200 || res.status >= 300) {
    await res.body?.cancel().catch(() => undefined)
    throw new GithubWriteError(res.status, writeErrorText(res.status))
  }
  const tooBig = () => new GithubWriteError(res.status, 'GitHub sent a larger answer than MarkOS reads.')
  if (Number(res.headers.get('content-length') ?? 0) > WRITE_MAX_BYTES) {
    await res.body?.cancel().catch(() => undefined)
    throw tooBig()
  }
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    const reader = res.body?.getReader()
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > WRITE_MAX_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw tooBig()
      }
      chunks.push(value)
    }
  } catch (err) {
    if (err instanceof GithubWriteError) throw err
    throw new GithubWriteError(0, writeErrorText(0))
  }
  try {
    return { status: res.status, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as T }
  } catch {
    throw new GithubWriteError(res.status, 'GitHub sent an answer MarkOS couldn’t read.')
  }
}

/** /repos/<owner>/<repo><rest>: the one shape of path githubWrite takes. */
export const repoPath = (repo: string, rest = '') => `/repos/${repo}${rest}`
