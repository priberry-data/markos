import fs from 'node:fs'
import path from 'node:path'
import { db } from '@/lib/db'
import { nowIso } from '@/lib/utils/clock'
import { recordEvent } from '@/lib/company/events'
import { outboxClaim, outboxSettle, outboxState } from '@/lib/company/outbox'
import { ENGINEER_KEY } from '@/lib/engine/schemas'
import { checkChange, hideKeys, KEY_WITHHELD, MAX_FILES, ODD_NAME, packageName, safeName, scanChange, type ChangeVerdict } from './checks'
import { getChange, moveChange, OPEN_UNSURE, openedFor, type ChangeRow } from './changes'
import { diffTrees, readCheckedCommit, removeCopy, showAt, type CheckedCommit, type Copy } from './copy'
import { GithubWriteError, githubWrite, PROPOSED_BRANCH, repoPath, uploadTimeoutMs, writeRepo } from './github-write'
import { assertCopyFolder, COPY_NOT_TRUSTED, copyPaths, engineerRoot } from './paths'

// Slice 7b-3 (D97, D98, D105, D114): everything MarkOS does with your write access, and the only
// caller of githubWrite (tests/company/outbox-paths.test.ts):
//   openPullRequest(changeId)   Open pull request on a ready card: a founder click, called only by
//                               app/api/engineer/[id]/route.ts behind the nonce (the same test).
//   checkWriteAccess(productId) Test on Settings → Connections → AI Engineer: write access (GETs only).
//   readPullStatuses(productId) The night's "Read connections" step and Refresh (D114, GETs only).
//
// Opening, in order:
//   1. a compare-and-set moves the change ready → opening and records the click time, so two clicks
//      never both go on;
//   2. code re-reads the checked commit from the copy's git directory: the branch must still name
//      it, its one parent must be the base, and its files are read by their ids (never the folder);
//      then the key scan runs on the final contents, the title and the body;
//   3. GitHub must have the base (GET the commit), and its tree is the base tree;
//   4. the outbox claims `pr:<id>` (kind pull_request); a claim already there (a dropped answer, or
//      MarkOS stopped mid-way) means GitHub is asked first for a pull request from this branch;
//   5. the files, the tree (GitHub's must come out as the checked commit's tree), the commit (the
//      base its one parent), the branch refs/heads/proposed/…, and a draft pull request. A 422 on
//      the draft opens a regular one whose first body line is NOT_REVIEWED_LINE.
// No answer after the first write settles the claim `unsure` and puts the change back to ready, so
// Open pull request can be clicked again. A refusal by code ends it refused, with why. The pull
// request's number is kept and its address built by code: nothing GitHub says is shown as words.

export const NO_WRITE_ACCESS = 'Connect write access for the AI Engineer in Settings → Connections first.'
export const NOT_READY_TO_OPEN = 'Only a ready change can open a pull request.'
export const ALREADY_OPENING = 'It is already being opened.'
export const ALREADY_OPEN = 'Its pull request is already open on GitHub.'
export const CHANGED_SINCE_CHECK = 'Its copy changed since it was checked, so MarkOS didn’t open a pull request. Say No, and start it again if you still want it.'
export const COPY_GONE = 'The copy isn’t on this computer, so there is nothing to open.'
export const BASE_NOT_ON_GITHUB = 'GitHub doesn’t have the commit this change starts from. Push your main branch, then open it again.'
export const NOT_THE_CHECKED_TREE = 'What GitHub built didn’t match the checked change, so MarkOS stopped before making a branch.'
export const BRANCH_TAKEN = 'A branch with this change’s name is already on GitHub and isn’t this change, so MarkOS stopped.'
/** Review 7b-3, S1 (D96): a change to MarkOS's own core opens only after "I read it" is typed. */
export const TYPE_READ_IT = 'This changes MarkOS’s own core. Read it, then type “I read it” to open its pull request.'
/** Review 7b-3, S5: the change's repo, and the one write access is connected for now, differ. */
export const otherRepo = (connected: string, mine: string) => `Write access is connected for ${connected}, but this change is for ${mine}. Connect write access for ${mine} to open it.`
export const NO_REPO = 'MarkOS couldn’t tell which GitHub repo this change is for (its folder’s origin isn’t on GitHub, and no write access was connected when it ran), so it didn’t open a pull request.'
/** Review 7b-3, N1: this click ran so long that the card was offered again, and another click took over. */
export const OPEN_OVERTAKEN = 'This click ran so long that MarkOS offered Open pull request again; the card shows where it stands now.'

/** Whether the words typed are "I read it" (case, quotes and spaces aside). */
export const typedReadIt = (t: unknown) => typeof t === 'string' && t.replace(/[“”"'‘’.]/g, '').replace(/\s+/g, ' ').trim().toLowerCase() === 'i read it'

/** The first body line of a regular (not draft) pull request (D97). Names no product. */
export const NOT_REVIEWED_LINE = 'Not reviewed yet: please review before merging.'
/** The opt-in line (D98), only when you ticked it in Settings → AI Engineer. */
export const SAYS_AI_LINE = 'Prepared by an AI: the AI Engineer in MarkOS, using Claude Code. Read it before merging.'

export type OpenResult = { ok: true; number: number; url: string; found: boolean } | { ok: false; reason: string }

/** A refusal by code after the click: the change ends refused with this reason. */
class Refusal extends Error {}

// ---- what the pull request says (D98) -----------------------------------------------------------

const TITLE_MAX = 72

/** Your first sentence, cleaned, at most 72 characters, keys hidden. A suggestion's (code's fixed words) names its files instead. */
export function prTitle(c: Pick<ChangeRow, 'source' | 'founder_words' | 'files'>): string {
  const files = (c.files ?? []).map(f => safeName(hideKeys(f)))
  if (c.source === 'suggestion') return files.length ? `Change ${files[0]}${files.length > 1 ? ` and ${files.length - 1} more file${files.length > 2 ? 's' : ''}` : ''}`.slice(0, TITLE_MAX) : 'Proposed change'
  const line = c.founder_words.split('\n').map(l => l.trim()).find(Boolean) ?? ''
  const sentence = (line.split(/(?<=[.!?])\s+/)[0] ?? '')
    .replace(new RegExp(ODD_NAME.source, 'g'), ' ')
    .replace(/\s+/g, ' ').trim().replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '').trim()
  let title = hideKeys(sentence)
  if (title.length > TITLE_MAX) {
    const cut = title.slice(0, TITLE_MAX - 1)
    const space = cut.lastIndexOf(' ')
    title = `${(space > 30 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…`
  }
  return title ? title[0].toUpperCase() + title.slice(1) : 'Proposed change'
}

const countsText = (t: { executed: number; failed: number } | null | undefined) => (t ? `${t.executed} run, ${t.failed} failed` : 'not counted')

/**
 * Review 7b-3, S3: a file name as a markdown code span, so nothing in it renders (no @-mention, link
 * or heading): fenced by one more backtick than its longest run, padded when it starts or ends with
 * one. Control and direction characters are written out (safeName); code's checks refuse them anyway.
 */
export function codeSpan(name: string): string {
  const text = safeName(name)
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(r => r.length))
  const fence = '`'.repeat(longest + 1)
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${text}${pad}${fence}`
}

/** Model text quoted in the body: keys hidden, control characters out, every line a quote. */
const quoted = (text: string) => hideKeys(text.trim()).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ').split('\n').map(l => `> ${l}`)

/**
 * The body: the files, the test counts before and after, and the automated review's line; the
 * Engineer's note and Engineering's points only when ticked. Review 7b-3, S4 (the coordinator's
 * ruling): "Automated review: no concerns." or "Automated review notes:", with the opt-in on or off.
 */
export function prBody(c: Pick<ChangeRow, 'files' | 'tests' | 'review' | 'note'>, o: { saysAi: boolean; includeNote: boolean; notDraft?: boolean }): string {
  const points = (c.review?.points ?? []).filter(p => p.trim())
  const review = !c.review || c.review.verdict === 'not_reviewed' ? ['Automated review: not run.']
    : c.review.verdict === 'no_concerns' ? ['Automated review: no concerns.']
    : o.includeNote && points.length ? ['Automated review notes:', '', ...points.flatMap((p, i) => [...(i ? ['>'] : []), ...quoted(p)])]
    : ['Automated review: concerns.']
  const lines = [
    ...(o.notDraft ? [NOT_REVIEWED_LINE, ''] : []),
    ...(o.saysAi ? [SAYS_AI_LINE, ''] : []),
    'Files changed:',
    ...(c.files ?? []).map(f => `- ${codeSpan(hideKeys(f))}`),
    '',
    `Tests after: ${countsText(c.tests?.after)}. Before: ${countsText(c.tests?.baseline)}.`,
    ...review,
  ]
  if (o.includeNote && c.note?.trim()) lines.push('', 'Notes:', '', ...quoted(c.note))
  return lines.join('\n')
}

/** Settings → AI Engineer: "Say in each pull request that an AI prepared it" (off unless ticked). */
export async function engineerSaysAi(): Promise<boolean> {
  const { data } = await db().from('profiles').select('engineer_says_ai').eq('id', 1).maybeSingle()
  return data?.engineer_says_ai === true
}

// ---- GitHub's answers: only checked numbers, shas and states are kept ---------------------------

const SHA = /^[0-9a-f]{40}$/
const shaOf = (v: unknown): string => {
  if (typeof v === 'string' && SHA.test(v)) return v
  throw new GithubWriteError(0, 'GitHub sent an answer MarkOS couldn’t read.')
}
const numberOf = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 1e10 ? v : null)
const branchOf = (v: unknown): string | null => (typeof v === 'string' && /^(?!.*\.\.)[A-Za-z0-9._-]{1,100}(?:\/[A-Za-z0-9._-]{1,100}){0,5}$/.test(v) ? v : null)
export const pullUrl = (repo: string, n: number) => `https://github.com/${repo}/pull/${n}`

/** The copy a row points at, as a Copy (its id is this change's and a suffix), or null when it isn't there. */
function copyOfRow(c: ChangeRow, root: string): Copy | null {
  if (!c.copy_path || !c.base_sha || !c.branch || !PROPOSED_BRANCH.test(c.branch)) return null
  const id = path.basename(c.copy_path)
  if (!id.startsWith(`${c.id}-`)) return null
  const { work, gitDir } = copyPaths(id, root)
  if (work !== c.copy_path) return null
  try { fs.lstatSync(work); fs.lstatSync(gitDir) } catch { return null }
  return { id, work, gitDir, repo: '', root, base: c.base_sha, branch: c.branch }
}

/** An OPEN pull request from this branch, or null (review 7b-3, N2: a closed one is never taken as this click's). */
async function pullFromBranch(productId: string, repo: string, branch: string): Promise<number | null> {
  const owner = repo.split('/')[0]
  const { body } = await githubWrite<unknown>(productId, { method: 'GET', path: repoPath(repo, '/pulls'), query: { head: `${owner}:${branch}`, state: 'open' } })
  if (!Array.isArray(body)) return null
  for (const p of body as Array<{ number?: unknown; head?: { ref?: unknown } }>) {
    const n = numberOf(p?.number)
    if (n && p?.head?.ref === branch) return n
  }
  return null
}

// ---- Open pull request ---------------------------------------------------------------------------

/**
 * Open pull request on a ready card. A FOUNDER-CLICK HANDLER: called only from
 * app/api/engineer/[id]/route.ts (action open-pr), behind the window's nonce.
 */
export async function openPullRequest(changeId: string, o: { includeNote?: boolean; root?: string; readIt?: unknown } = {}): Promise<OpenResult> {
  const root = o.root ?? engineerRoot()
  const c = await getChange(changeId)
  if (!c) return { ok: false, reason: 'That change isn’t here.' }
  if (c.state === 'opening') return { ok: false, reason: ALREADY_OPENING }
  if (c.state === 'opened' || c.state === 'merged' || c.state === 'closed') return { ok: false, reason: ALREADY_OPEN }
  if (c.state !== 'ready') return { ok: false, reason: NOT_READY_TO_OPEN }
  const connected = c.product_id ? writeRepo(c.product_id) : null
  if (!c.product_id || !connected) return { ok: false, reason: NO_WRITE_ACCESS }
  const productId = c.product_id
  // Review 7b-3, S5: only the repo the change was made from, whatever write access names now.
  if (!c.repo) return { ok: false, reason: NO_REPO }
  if (c.repo.toLowerCase() !== connected.toLowerCase()) return { ok: false, reason: otherRepo(connected, c.repo) }
  const repo = connected
  // Review 7b-3, S1 (D96): a change to MarkOS's own core needs "I read it" typed, checked here.
  if (c.flags?.red_banner && !typedReadIt(o.readIt)) return { ok: false, reason: TYPE_READ_IT }

  // 1. The compare-and-set: only one click goes on. Its time fences every later move (N1).
  const clickAt = nowIso()
  if (!(await moveChange(c.id, 'ready', 'opening', { open_click_at: clickAt }))) return { ok: false, reason: ALREADY_OPENING }
  const fence = { open_click_at: clickAt }

  const key = `pr:${c.id}`
  let claimed = false
  /** Set once the proposed branch is on GitHub (S7): a card that ends without a pull request names it. */
  let branchMade: string | null = null
  const left = () => (branchMade ? { branch_left: branchMade } : {})
  /**
   * Review 7b-3, N1: every move out of `opening` is fenced on this click's time, so a click the
   * lease sweep already gave up on (MarkOS asleep mid-way) changes nothing once another click took
   * over; and the outbox is settled only when the move won, never over the newer click's claim.
   */
  const back = async (line: string, unsure = false, settle?: 'failed' | 'unsure') => {
    const flags = { ...(c.flags ?? {}), open_error: line, ...(unsure ? { pr_unsure: true } : {}), ...left() }
    if (!(await moveChange(c.id, 'opening', 'ready', { flags }, fence))) return { ok: false as const, reason: OPEN_OVERTAKEN }
    if (settle === 'unsure') await outboxSettle(key, 'unsure')
    else if (settle === 'failed') await outboxSettle(key, 'failed')
    return { ok: false as const, reason: line }
  }
  const refuse = async (line: string, extra: Record<string, unknown> = {}, settle?: 'failed') => {
    const flags = branchMade ? { ...(c.flags ?? {}), ...((extra.flags as object) ?? {}), ...left() } : undefined
    if (!(await moveChange(c.id, 'opening', 'refused', { refused_reason: hideKeys(line), ...extra, ...(flags ? { flags } : {}) }, fence))) return { ok: false as const, reason: OPEN_OVERTAKEN }
    if (settle) await outboxSettle(key, settle)
    return { ok: false as const, reason: line }
  }
  const done = async (n: number, found: boolean): Promise<OpenResult> => {
    const url = pullUrl(repo, n)
    const flags = { ...(c.flags ?? {}) }
    delete flags.open_error
    delete flags.pr_unsure
    delete flags.branch_left
    // A pull request is open on GitHub, whichever click ends up recording it: sent is true either way.
    await outboxSettle(key, 'sent')
    if (!(await moveChange(c.id, 'opening', 'opened', { pr_number: n, pr_url: url, flags }, fence))) return { ok: false, reason: OPEN_OVERTAKEN }
    await recordEvent({ kind: 'founder', seat: ENGINEER_KEY, data: { engineer: 'pull_request', change: c.id, number: n, found } })
    return { ok: true, number: n, url, found }
  }

  try {
    // 2. The checked commit, read again from the copy's git directory.
    const copy = copyOfRow(c, root)
    if (!copy) return await refuse(COPY_GONE)
    assertCopyFolder(copy.work, copy.id, root)
    // Review 7b-3, B1: the commit must be exactly the tree code checked (a change with no checked
    // tree stored is refused, never let through), and code's checks run again over base..commit
    // before a byte is read: protected paths, modes, sizes, names and what package.json runs.
    if (!c.commit_sha || !SHA.test(c.commit_sha) || !c.checked_tree || !SHA.test(c.checked_tree)) return await refuse(CHANGED_SINCE_CHECK)
    let checked: ChangeVerdict
    try {
      const diff = await diffTrees(copy, copy.base, c.commit_sha)
      if (diff.tree !== c.checked_tree) return await refuse(CHANGED_SINCE_CHECK)
      checked = checkChange(diff, { productPackageName: packageName(await showAt(copy, copy.base, 'package.json')) })
    } catch (err) {
      if ((err as Error).message === COPY_NOT_TRUSTED) return await refuse(COPY_NOT_TRUSTED)
      return await refuse(CHANGED_SINCE_CHECK)
    }
    if (!checked.ok) return await refuse(checked.refused ?? 'Code refused the change.')
    if (checked.redBanner && !typedReadIt(o.readIt)) return await back(TYPE_READ_IT)
    let read: CheckedCommit
    try { read = await readCheckedCommit(copy, c.commit_sha) } catch (err) {
      if ((err as Error).message === COPY_NOT_TRUSTED) return await refuse(COPY_NOT_TRUSTED)
      return await refuse(CHANGED_SINCE_CHECK)
    }
    if (read.tree !== c.checked_tree || read.branchAt !== c.commit_sha || read.parents.length !== 1 || read.parents[0] !== copy.base || read.odd) return await refuse(CHANGED_SINCE_CHECK)
    if (!read.files.length || read.files.length > MAX_FILES) return await refuse(CHANGED_SINCE_CHECK)
    // The title and the body name the files actually sent (B1), never the list stored at check time.
    const sent = { ...c, files: read.files.map(f => f.path) }
    const saysAi = await engineerSaysAi()
    const title = prTitle(sent)
    const body = prBody(sent, { saysAi, includeNote: o.includeNote === true })
    const texts = [title, body, ...read.files.flatMap(f => [f.path, f.content ? f.content.toString('utf8') : ''])]
    if (!scanChange(texts).ok) return await refuse(KEY_WITHHELD, { flags: { ...(c.flags ?? {}), withheld: true } })

    // 3. GitHub has the base.
    const { body: repoBody } = await githubWrite<{ default_branch?: unknown }>(productId, { method: 'GET', path: repoPath(repo) })
    const target = branchOf(repoBody?.default_branch)
    if (!target) return await back('GitHub didn’t say which branch is the repo’s main one.')
    let baseTree: string
    try {
      const { body: baseBody } = await githubWrite<{ sha?: unknown; tree?: { sha?: unknown } }>(productId, { method: 'GET', path: repoPath(repo, `/git/commits/${copy.base}`) })
      if (baseBody?.sha !== copy.base) return await back(BASE_NOT_ON_GITHUB)
      baseTree = shaOf(baseBody?.tree?.sha)
    } catch (err) {
      if (err instanceof GithubWriteError && (err.status === 404 || err.status === 422)) return await back(BASE_NOT_ON_GITHUB)
      throw err
    }

    // 4. The outbox: a claim already there means GitHub is asked first.
    let before: string | null
    try { before = await outboxState(key) } catch { before = 'unsure' }
    if (before || c.flags?.pr_unsure) {
      const n = await pullFromBranch(productId, repo, copy.branch)
      if (n) { await outboxClaim(key, 'pull_request', c.id, `github.com/${repo}`); return await done(n, true) }
    }
    await outboxClaim(key, 'pull_request', c.id, `github.com/${repo}`)
    claimed = true

    // 5. The files, the tree, the commit, the branch and the pull request.
    const entries: Array<{ path: string; mode: string; type: 'blob'; sha: string | null }> = []
    for (const f of read.files) {
      if (!f.content) { entries.push({ path: f.path, mode: f.mode, type: 'blob', sha: null }); continue }
      const content = f.content.toString('base64')
      // Review 7b-3, S6: a larger file gets longer to upload than the 20 seconds a small request has.
      const { body: blob } = await githubWrite<{ sha?: unknown }>(productId, { method: 'POST', path: repoPath(repo, '/git/blobs'), body: { content, encoding: 'base64' }, timeoutMs: uploadTimeoutMs(content.length) })
      entries.push({ path: f.path, mode: f.mode, type: 'blob', sha: shaOf(blob?.sha) })
    }
    const { body: treeBody } = await githubWrite<{ sha?: unknown }>(productId, { method: 'POST', path: repoPath(repo, '/git/trees'), body: { base_tree: baseTree, tree: entries } })
    if (shaOf(treeBody?.sha) !== read.tree) throw new Refusal(NOT_THE_CHECKED_TREE)
    const message = saysAi ? `${title}\n\n${SAYS_AI_LINE}` : title
    const { body: commitBody } = await githubWrite<{ sha?: unknown }>(productId, { method: 'POST', path: repoPath(repo, '/git/commits'), body: { message, tree: read.tree, parents: [copy.base] } })
    const commit = shaOf(commitBody?.sha)
    try {
      await githubWrite(productId, { method: 'POST', path: repoPath(repo, '/git/refs'), body: { ref: `refs/heads/${copy.branch}`, sha: commit } })
      branchMade = copy.branch
    } catch (err) {
      // The branch is there already (an earlier click made it, then no answer came back): it is used
      // only when it holds exactly the checked change on the base. Nothing is ever updated.
      if (!(err instanceof GithubWriteError) || err.status !== 422) throw err
      const { body: ref } = await githubWrite<{ object?: { sha?: unknown } }>(productId, { method: 'GET', path: repoPath(repo, `/git/ref/heads/${copy.branch}`) })
      const at = shaOf(ref?.object?.sha)
      const { body: there } = await githubWrite<{ tree?: { sha?: unknown }; parents?: Array<{ sha?: unknown }> }>(productId, { method: 'GET', path: repoPath(repo, `/git/commits/${at}`) })
      if (there?.tree?.sha !== read.tree || there?.parents?.length !== 1 || there.parents[0]?.sha !== copy.base) throw new Refusal(BRANCH_TAKEN)
      branchMade = copy.branch
    }
    let opened: { number?: unknown }
    try {
      opened = (await githubWrite<{ number?: unknown }>(productId, { method: 'POST', path: repoPath(repo, '/pulls'), body: { title, head: copy.branch, base: target, body, draft: true } })).body
    } catch (err) {
      if (!(err instanceof GithubWriteError) || err.status !== 422) throw err
      // A 422: one is already open from this branch, or the repo's plan has no drafts (A54).
      const n = await pullFromBranch(productId, repo, copy.branch)
      if (n) return await done(n, true)
      const notDraft = prBody(sent, { saysAi, includeNote: o.includeNote === true, notDraft: true })
      opened = (await githubWrite<{ number?: unknown }>(productId, { method: 'POST', path: repoPath(repo, '/pulls'), body: { title, head: copy.branch, base: target, body: notDraft, draft: false } })).body
    }
    const n = numberOf(opened?.number)
    if (!n) throw new GithubWriteError(0, 'GitHub sent an answer MarkOS couldn’t read.')
    return await done(n, false)
  } catch (err) {
    if (err instanceof Refusal) return await refuse(err.message, {}, claimed ? 'failed' : undefined)
    if (err instanceof GithubWriteError) {
      // No answer (or GitHub's own trouble) once something was sent: it may have gone through.
      if (claimed && (err.status === 0 || err.status >= 500) && !err.refused) return await back(OPEN_UNSURE, true, 'unsure')
      return await back(err.message, false, claimed ? 'failed' : undefined)
    }
    return await back(claimed ? OPEN_UNSURE : 'MarkOS couldn’t read its copy of the change. Try again.', claimed, claimed ? 'unsure' : undefined)
  }
}

// ---- Test on Settings (D105) and the status read (D114): GETs only -------------------------------

export type AccessResult = { ok: true; text: string } | { ok: false; error: string }

/** Test for write access: can MarkOS see the repo and its main branch? Says what it couldn't check (A54). */
export async function checkWriteAccess(productId: string): Promise<AccessResult> {
  const repo = writeRepo(productId)
  if (!repo) return { ok: false, error: 'Write access for the AI Engineer isn’t connected.' }
  try {
    const { body } = await githubWrite<{ default_branch?: unknown; permissions?: { push?: unknown } }>(productId, { method: 'GET', path: repoPath(repo) })
    const main = branchOf(body?.default_branch)
    if (!main) return { ok: false, error: 'GitHub didn’t say which branch is the repo’s main one.' }
    // GitHub shows the account's permissions here. Where it says no push, this can't write.
    if (body?.permissions && body.permissions.push === false) return { ok: false, error: `This can’t write to ${repo}. Make it with Contents: Read and write, and Pull requests: Read and write.` }
    await githubWrite(productId, { method: 'GET', path: repoPath(repo, `/branches/${main}`) })
    return { ok: true, text: `MarkOS can see ${repo} and its ${main} branch. Where your GitHub plan allows, protect ${main} so no token can push to it. GitHub doesn’t show MarkOS which other repos this reaches, so make it for this one repo only.` }
  } catch (err) {
    return { ok: false, error: err instanceof GithubWriteError ? err.message : 'MarkOS couldn’t reach GitHub.' }
  }
}

/**
 * D114: each opened pull request's state, read with the write access (GET pulls/<n>). Merged or
 * closed removes the copy and ends the change. Nothing while Paused. Returns code's own lines.
 */
export async function readPullStatuses(productId: string, o: { root?: string } = {}): Promise<string[]> {
  const { isPaused } = await import('@/lib/company/controls')
  if (await isPaused()) return []
  const repo = writeRepo(productId)
  if (!repo) return []
  const root = o.root ?? engineerRoot()
  const out: string[] = []
  // Review 7b-3, N3: this product's opened changes only, so no product's are crowded out by another's.
  for (const c of (await openedFor(productId, 50)).filter(x => x.pr_number)) {
    // Review 7b-3, S5: read only on the repo the pull request was opened on, never today's other one.
    if (!c.repo || c.repo.toLowerCase() !== repo.toLowerCase()) { out.push(`Pull request #${c.pr_number}: not read · write access is now for ${repo}, not ${c.repo ?? 'its repo'}`); continue }
    try {
      const { body } = await githubWrite<{ state?: unknown; merged?: unknown; merged_at?: unknown }>(productId, { method: 'GET', path: repoPath(repo, `/pulls/${c.pr_number}`) })
      const merged = body?.merged === true || (typeof body?.merged_at === 'string' && body.merged_at.length > 0)
      const to = merged ? 'merged' : body?.state === 'closed' ? 'closed' : null
      if (!to) { out.push(`Pull request #${c.pr_number}: open`); continue }
      if (await moveChange(c.id, 'opened', to, { copy_path: null })) {
        const copy = copyOfRow(c, root)
        if (copy) { try { await removeCopy(copy, root) } catch { /* listed in Settings → AI Engineer */ } }
      }
      out.push(`Pull request #${c.pr_number}: ${to}`)
    } catch (err) {
      out.push(`Pull request #${c.pr_number}: couldn’t read · ${err instanceof GithubWriteError ? err.message : 'MarkOS couldn’t reach GitHub.'}`)
    }
  }
  return out
}

