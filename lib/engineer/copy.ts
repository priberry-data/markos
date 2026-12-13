import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { db } from '@/lib/db'
import { now } from '@/lib/utils/clock'
import { safeName, workflowTriggers } from './checks'
import { git, gitBytes, gitShields } from './git'
import { assertCopyFolder, copyPaths, engineerRoot, ENGINEER_PLACE_REFUSED, placeOk, realPath, samePath, within } from './paths'
import { forTools, toLinux, wslRemoveFolders, wslRoute } from './wsl'

// Slice 7a-2 (D91, D94): the Engineer's own copy of a product's repo, made by code's own git.
// - The git directory is its own, under <engineerRoot>/git/<id>, outside the work tree; the work
//   tree's `.git` is a one-line pointer that code rewrites before every git command, and every
//   command also names --git-dir and --work-tree. Nothing the agent or a test writes in the work
//   tree (a planted `.git`, `.gitattributes`, config) reaches the git MarkOS runs.
// - No hardlinks (a test can't rewrite your objects through a shared inode), no symlinks (a link
//   becomes a plain file), no hooks, no origin, LFS not fetched.
// - The base is what `refs/remotes/origin/<default>` names in your repo, fetched by sha, because a
//   plain clone copies your local branches, which may be behind what you last fetched.
// Your repo is only read: its `.git` is byte-identical before and after (tests/engineer/copy.test.ts).
// 7b-4 (D100): on Windows the copy lives inside the WSL2 distro and git runs there (./git.ts); the
// pointer names the git directory's Linux path, and removal runs inside the distro too.

export interface Copy {
  id: string
  /** The work tree: what the agent edits and the tests run in. */
  work: string
  /** The git directory, outside the work tree; never bound into a sandbox. */
  gitDir: string
  /** The founder's repo it came from (read only). */
  repo: string
  /** The commit it starts from: the founder's origin/<default>. */
  base: string
  branch: string
  /** The Engineer's folder it lives in (its shields: the empty config and hooks folder). */
  root: string
}

export const MAX_REPO_BYTES = 2 * 1024 ** 3
export const TOO_BIG = 'This repo is too big for the Engineer for now (over 2 GB on disk).'
export const NO_ORIGIN = 'The Engineer starts from what GitHub has, and this repo has no origin branch to start from.'
export const NOT_A_REPO = 'That folder isn’t a git repository on this computer.'
/** The fixed identity of the local commit (never pushed; 7b-3 rebuilds the commit on GitHub). */
const IDENTITY = ['-c', 'user.name=MarkOS-local', '-c', 'user.email=local@invalid']

const sh = async (args: string[], c: Pick<Copy, 'gitDir' | 'work' | 'root'>, extra: { indexFile?: string; input?: string; trust?: string } = {}) => {
  // Review 7b-2, B1: git's work tree (and the pointer written into it) only ever the copy itself.
  assertCopyFolder(c.work, path.basename(c.work), c.root)
  writePointer(c)
  return (await git(args, { gitDir: c.gitDir, workTree: c.work, root: c.root, ...extra })).stdout
}

/**
 * The work tree's `.git` pointer, rewritten by code before every git command it runs (inside WSL: its
 * Linux path). Whatever is there goes first, a plain file too: on Windows a file git marked hidden
 * (Git for Windows hides every `.git` it writes, core.hideDotFiles) or read-only can't be opened for
 * writing (EPERM), but it can be removed (CI windows-latest, run 49112624729: inferred, see
 * departures-7b 160). A fresh file is then written in its place.
 */
export function writePointer(c: Pick<Copy, 'gitDir' | 'work'>): void {
  const p = path.join(/*turbopackIgnore: true*/ c.work, '.git')
  try {
    fs.lstatSync(p)
    fs.rmSync(p, { recursive: true, force: true })
  } catch { /* not there */ }
  fs.writeFileSync(p, `gitdir: ${forTools(c.gitDir)}\n`)
}

/** Bytes on disk under a folder, stopping once past `cap` (links not followed). */
export function sizeOf(dir: string, cap = MAX_REPO_BYTES): number {
  let total = 0
  const stack = [dir]
  while (stack.length && total <= cap) {
    const d = stack.pop()!
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      const p = path.join(/*turbopackIgnore: true*/ d, e.name)
      if (e.isDirectory()) stack.push(p)
      else if (e.isFile()) { try { total += fs.lstatSync(p).size } catch { /* gone */ } }
    }
  }
  return total
}

/** Your repo's origin/<default> commit, read with code's git (a read: no hook or filter runs). */
export async function baseOf(repo: string, root: string = engineerRoot()): Promise<{ sha: string; ref: string }> {
  const read = async (args: string[]) => (await git(args, { cwd: repo, root, trust: repo })).stdout.trim()
  let ref = ''
  try { ref = await read(['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']) } catch { /* no origin HEAD */ }
  const tries = ref ? [ref] : ['refs/remotes/origin/main', 'refs/remotes/origin/master']
  for (const r of tries) {
    try { return { sha: await read(['rev-parse', '--verify', '-q', `${r}^{commit}`]), ref: r } } catch { /* next */ }
  }
  throw new Error(NO_ORIGIN)
}

const today = (d = now()) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`

/**
 * A fresh copy of a product's repo for one item (D91). `repo` defaults to the product's first repo
 * folder. The copy is kept until its pull request is merged or closed, or you click No (7b).
 */
export async function makeCopy(productId: string, itemId: string, opts: { repo?: string; root?: string; now?: Date } = {}): Promise<Copy> {
  const root = opts.root ?? engineerRoot()
  let repo = opts.repo
  if (!repo) {
    const { data, error } = await db().from('products').select('repo_paths').eq('id', productId).single()
    if (error) throw error
    repo = (data.repo_paths as string[])[0]
    if (!repo) throw new Error(NOT_A_REPO)
  }
  repo = realPath(repo)
  if (!fs.existsSync(path.join(/*turbopackIgnore: true*/ repo, '.git'))) throw new Error(NOT_A_REPO)
  if (!placeOk(root, { repos: [repo] })) throw new Error(ENGINEER_PLACE_REFUSED)
  if (sizeOf(repo) > MAX_REPO_BYTES) throw new Error(TOO_BIG)
  const { sha } = await baseOf(repo, root)

  const id = `${itemId.replace(/[^A-Za-z0-9-]/g, '').slice(0, 40) || 'item'}-${crypto.randomBytes(3).toString('hex')}`
  const { work, gitDir } = copyPaths(id, root)
  fs.mkdirSync(path.dirname(work), { recursive: true })
  fs.mkdirSync(path.dirname(gitDir), { recursive: true })
  const { hooks } = gitShields(root)
  await git(['clone', '--no-hardlinks', '--no-checkout', '--no-recurse-submodules', `--separate-git-dir=${gitDir}`,
    '-c', 'core.symlinks=false', '-c', `core.hooksPath=${hooks}`, '-c', 'core.fsmonitor=false', '--', repo, work], { cwd: root, root, trust: repo })
  const c: Copy = { id, work, gitDir, repo, root, base: sha, branch: `proposed/${today(opts.now)}-${crypto.randomBytes(3).toString('hex')}` }
  // The base by sha, then no origin: nothing in the copy points back at your repo or the network.
  await sh(['fetch', '--no-tags', '--no-recurse-submodules', '--quiet', repo, sha], c, { trust: repo })
  await sh(['remote', 'remove', 'origin'], c)
  await sh(['checkout', '--quiet', '-b', c.branch, sha], c)
  return c
}

export interface CopyDiff {
  nameStatus: string; numstat: string; patch: string; tree: string
  /** `--raw -z`: modes and statuses, for code's checks (./checks.ts). */
  raw: string
  /** Each changed package.json, before and after (null where it didn't exist). */
  manifests: Array<{ path: string; before: string | null; after: string | null }>
  /** Sizes of the changed binary files. */
  binarySizes: Record<string, number>
  /** Review 7b-3, S6: the size of every file the change adds or changes, text included. */
  sizes: Record<string, number>
}

/** A file's text at a commit or tree, or null when it isn't there. */
export async function showAt(c: Copy, rev: string, file: string): Promise<string | null> {
  try { return await sh(['show', `${rev}:${file}`], c) } catch { return null }
}

/** What changed from the base, read by code: name-status, numstat, raw entries and the unified diff. */
export async function diffOf(c: Copy, o: { indexFile?: string } = {}): Promise<CopyDiff> {
  return diffTrees(c, c.base, await snapshotAgentTree(c, o))
}

/**
 * Review 7b-3, S2 (D104): the base's GitHub Actions workflows that a pull request or a push to its
 * branch starts, read from the git directory (never the folder). Names are shown escaped, at most 20.
 */
export async function baseWorkflows(c: Copy): Promise<Array<{ path: string; target: boolean }>> {
  let names: string[]
  try { names = (await sh(['ls-tree', '-z', '--name-only', `${c.base}:.github/workflows`], c)).split('\0').filter(n => /\.ya?ml$/i.test(n)) } catch { return [] }
  const out: Array<{ path: string; target: boolean }> = []
  for (const n of names.sort().slice(0, 20)) {
    const text = await showAt(c, c.base, `.github/workflows/${n}`)
    if (text === null) continue
    const t = workflowTriggers(text)
    if (t.pr || t.push || t.target) out.push({ path: safeName(`.github/workflows/${n}`), target: t.target })
  }
  return out
}

/**
 * Review 7b-3, B1: what changed between two trees (or commits) already in the copy's git directory.
 * Nothing is read from the work tree, so the tree it reports is exactly the one it read.
 */
export async function diffTrees(c: Copy, from: string, to: string): Promise<CopyDiff> {
  const tree = (await sh(['rev-parse', '--verify', `${to}^{tree}`], c)).trim()
  const base = ['diff-tree', '-r', '--no-ext-diff', '--no-textconv', '--no-color', '-M', from, tree]
  const [nameStatus, numstat, patch, raw] = await Promise.all([
    sh([...base, '--name-status'], c), sh([...base, '--numstat'], c), sh([...base, '-p'], c), sh([...base, '--raw', '-z'], c),
  ])
  const changed = raw.split('\0').filter(p => p && !p.startsWith(':'))
  const manifests = await Promise.all([...new Set(changed.filter(p => p === 'package.json' || p.endsWith('/package.json')))].map(async p => ({
    path: p, before: await showAt(c, from, p), after: await showAt(c, tree, p),
  })))
  // Every added or changed file's size, from its blob id (one git call; nothing is read into memory).
  const sizes: Record<string, number> = {}
  const parts = raw.split('\0')
  const wanted: Array<{ path: string; sha: string }> = []
  for (let i = 0; i < parts.length; i++) {
    const m = /^:\d{6} (\d{6}) [0-9a-f]{40} ([0-9a-f]{40}) ([A-Z])/.exec(parts[i])
    if (!m) continue
    const renamed = /^[RC]/.test(m[3])
    const file = parts[i + (renamed ? 2 : 1)]
    i += renamed ? 2 : 1
    if (m[3] !== 'D' && file && !/^0{40}$/.test(m[2])) wanted.push({ path: file, sha: m[2] })
  }
  if (wanted.length) {
    const out = (await sh(['cat-file', '--batch-check=%(objectname) %(objectsize)'], c, { input: wanted.map(w => w.sha).join('\n') + '\n' })).split('\n')
    wanted.forEach((w, i) => { const n = Number(out[i]?.split(' ')[1]); if (Number.isFinite(n)) sizes[w.path] = n })
  }
  const binarySizes: Record<string, number> = {}
  for (const line of numstat.split('\n')) {
    const m = line.match(/^-\t-\t(.+)$/)
    if (m && m[1] in sizes) binarySizes[m[1]] = sizes[m[1]]
  }
  return { nameStatus, numstat, patch, tree, raw, manifests, binarySizes, sizes }
}

/**
 * The local commit on the copy's branch (no hooks can run: commit-tree has none). Review 7b-3, B1:
 * the run passes the tree code checked, so the commit is exactly that tree, whatever was written in
 * the folder since; with no tree it takes the agent's tree as it stands.
 */
export async function commitInCopy(c: Copy, message: string, checkedTree?: string): Promise<string> {
  const tree = checkedTree ?? await snapshotAgentTree(c)
  const commit = (await sh([...IDENTITY, 'commit-tree', tree, '-p', c.base, '-F', '-'], c, { input: message })).trim()
  await sh(['update-ref', `refs/heads/${c.branch}`, commit], c)
  await sh(['read-tree', tree], c)
  return commit
}

export const agentIndex = (c: Pick<Copy, 'gitDir'>) => path.join(/*turbopackIgnore: true*/ c.gitDir, 'markos-agent-index')

/** The agent's tree as it stands (D94): `add -A` into a private index, then `write-tree`. */
export async function snapshotAgentTree(c: Copy, o: { indexFile?: string } = {}): Promise<string> {
  // A viewer ("See the change") passes its own index, so it never touches the run's (review 7b-2, S5).
  const indexFile = o.indexFile ?? agentIndex(c)
  fs.rmSync(indexFile, { force: true })
  // Start from the base's entries: with core.symlinks=false a link in your repo is a plain file in
  // the copy, and git keeps its recorded type only when the index already holds it (otherwise every
  // link would read as a type change the agent never made).
  await sh(['read-tree', c.base], c, { indexFile })
  await sh(['add', '-A', '--', '.'], c, { indexFile })
  return (await sh(['write-tree'], c, { indexFile })).trim()
}

/** Every file path in a tree (what `git ls-tree -r` lists), as git wrote it. */
export async function treeFiles(c: Copy, tree: string): Promise<string[]> {
  return (await sh(['ls-tree', '-r', '-z', '--name-only', '--full-tree', tree], c)).split('\0').filter(Boolean)
}

/** Whether a top-level entry is the install's own node_modules (a real folder, never a link). */
const keepAtTop = (work: string, name: string) => {
  if (name !== 'node_modules') return false
  try { return fs.lstatSync(path.join(/*turbopackIgnore: true*/ work, name)).isDirectory() } catch { return false }
}

/**
 * The work tree back to exactly `tree` (D94), after a test run: everything a test left (files,
 * links, folders, ignored files) goes, except the install's top-level node_modules, then the tree
 * is written out from the git directory and the pointer rewritten. The agent's edits survive.
 */
export async function restoreAgentTree(c: Copy, tree: string): Promise<void> {
  // Review 7b-2, B1: never empty a folder that isn't the copy (a test could have put a link there).
  assertCopyFolder(c.work, c.id, c.root)
  for (const name of fs.readdirSync(c.work)) {
    if (name === '.git' || keepAtTop(c.work, name)) continue
    fs.rmSync(path.join(/*turbopackIgnore: true*/ c.work, name), { recursive: true, force: true })
  }
  const indexFile = agentIndex(c)
  await sh(['read-tree', tree], c, { indexFile })
  await sh(['checkout-index', '-a', '-f'], c, { indexFile })
  writePointer(c)
}

export const NOT_A_COPY = 'That folder isn’t one of the Engineer’s copies, so it wasn’t removed.'

/**
 * Removes a copy and its git directory; refuses anything else. D116 (7b-4), as review 7b-2's B1
 * guard: the work tree must be exactly <real root>/work/<id> and the git directory exactly
 * <real root>/git/<id>, by their real paths (so never the root, its parent, or where a link leads),
 * and each must be a plain folder, checked with lstat (never a link or a junction). One that is
 * already gone is skipped. Every check passes before anything is removed.
 */
export async function removeCopy(c: Pick<Copy, 'work' | 'gitDir'>, root: string = engineerRoot()): Promise<void> {
  const ids = [path.basename(c.work), path.basename(c.gitDir)]
  if (!ids.every(id => /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(id))) throw new Error(NOT_A_COPY)
  // 7b-4: inside WSL2 the folders are checked where they live (stat and realpath inside the distro,
  // which never follow a link) and removed there; a link seen through \\wsl.localhost isn't trusted.
  // Review 7b-4, S7: one async wsl.exe call, so the server keeps serving while it runs.
  const route = wslRoute()
  if (route) {
    const L = (p: string) => toLinux(route.distro, p)
    if (!(await wslRemoveFolders(route.distro, L(root), L(c.work), L(c.gitDir)))) throw new Error(NOT_A_COPY)
    return
  }
  // Review 7b-4, S9: a real path that can't be read means nothing is removed.
  const real = (p: string) => { try { return realPath(p) } catch { throw new Error(NOT_A_COPY) } }
  const r = real(root)
  const there: string[] = []
  for (const [p, under] of [[c.work, 'work'], [c.gitDir, 'git']] as const) {
    const expected = path.join(/*turbopackIgnore: true*/ r, under, path.basename(p))
    if (!within(real(p), r) || !samePath(real(p), expected)) throw new Error(NOT_A_COPY)
    let st: fs.Stats
    try { st = fs.lstatSync(p) } catch { continue }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(NOT_A_COPY)
    there.push(p)
  }
  for (const p of there) fs.rmSync(p, { recursive: true, force: true })
}

/** One file a checked commit changed: its bytes, or null when the commit removes it. */
export interface CommitFile { path: string; mode: '100644' | '100755'; content: Buffer | null }

export interface CheckedCommit {
  /** What the copy's branch names now (null when it is gone). */
  branchAt: string | null
  /** The commit's parents. */
  parents: string[]
  /** The commit's tree: what GitHub's tree must come out as. */
  tree: string
  files: CommitFile[]
  /** An entry that isn't a plain file (a link or a submodule): code's checks refuse those, so this refuses too. */
  odd: string | null
}

/**
 * Slice 7b-3 (D97): what a checked commit changed from the base, read from the copy's git
 * directory by the commit's own ids, never from the work tree: whatever a test or the agent wrote
 * in the folder after the check, these are the bytes that were checked. Renames read as a removal
 * and an addition. On Windows (7b-4) the same commands run inside WSL.
 */
export async function readCheckedCommit(c: Copy, commit: string): Promise<CheckedCommit> {
  let branchAt: string | null = null
  try { branchAt = (await sh(['rev-parse', '--verify', '-q', `refs/heads/${c.branch}`], c)).trim() || null } catch { branchAt = null }
  const [self, ...parents] = (await sh(['rev-list', '--parents', '-n', '1', `${commit}^{commit}`], c)).trim().split(/\s+/)
  if (self !== commit) throw new Error('That commit isn’t in the copy.')
  const tree = (await sh(['rev-parse', '--verify', `${commit}^{tree}`], c)).trim()
  const raw = await sh(['diff-tree', '-r', '--no-renames', '--no-ext-diff', '--no-textconv', '--raw', '-z', c.base, commit], c)
  const parts = raw.split('\0')
  const files: CommitFile[] = []
  let odd: string | null = null
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const head = parts[i]
    const file = parts[i + 1]
    const m = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([A-Z])/.exec(head)
    if (!m || !file) break
    const [, , newMode, , newSha, status] = m
    if (status === 'D') { files.push({ path: file, mode: '100644', content: null }); continue }
    if (newMode !== '100644' && newMode !== '100755') { odd = file; continue }
    assertCopyFolder(c.work, path.basename(c.work), c.root)
    writePointer(c)
    const content = await gitBytes(['cat-file', 'blob', newSha], { gitDir: c.gitDir, workTree: c.work, root: c.root })
    files.push({ path: file, mode: newMode, content })
  }
  return { branchAt, parents, tree, files, odd }
}
