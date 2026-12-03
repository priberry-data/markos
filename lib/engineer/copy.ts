import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { db } from '@/lib/db'
import { now } from '@/lib/utils/clock'
import { git, gitShields } from './git'
import { copyPaths, engineerRoot, ENGINEER_PLACE_REFUSED, placeOk, realPath, within } from './paths'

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

const sh = async (args: string[], c: Pick<Copy, 'gitDir' | 'work' | 'root'>, extra: { indexFile?: string; input?: string } = {}) => {
  writePointer(c)
  return (await git(args, { gitDir: c.gitDir, workTree: c.work, root: c.root, ...extra })).stdout
}

/** The work tree's `.git` pointer, rewritten by code before every git command it runs. */
export function writePointer(c: Pick<Copy, 'gitDir' | 'work'>): void {
  const p = path.join(/*turbopackIgnore: true*/ c.work, '.git')
  try {
    const st = fs.lstatSync(p)
    if (!st.isFile() || st.nlink > 1) fs.rmSync(p, { recursive: true, force: true })
  } catch { /* not there */ }
  fs.writeFileSync(p, `gitdir: ${c.gitDir}\n`)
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
  const read = async (args: string[]) => (await git(args, { cwd: repo, root })).stdout.trim()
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
    '-c', 'core.symlinks=false', '-c', `core.hooksPath=${hooks}`, '-c', 'core.fsmonitor=false', '--', repo, work], { cwd: root, root })
  const c: Copy = { id, work, gitDir, repo, root, base: sha, branch: `proposed/${today(opts.now)}-${crypto.randomBytes(3).toString('hex')}` }
  // The base by sha, then no origin: nothing in the copy points back at your repo or the network.
  await sh(['fetch', '--no-tags', '--no-recurse-submodules', '--quiet', repo, sha], c)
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
}

/** A file's text at a commit or tree, or null when it isn't there. */
export async function showAt(c: Copy, rev: string, file: string): Promise<string | null> {
  try { return await sh(['show', `${rev}:${file}`], c) } catch { return null }
}

/** What changed from the base, read by code: name-status, numstat, raw entries and the unified diff. */
export async function diffOf(c: Copy): Promise<CopyDiff> {
  const tree = await snapshotAgentTree(c)
  const base = ['diff-tree', '-r', '--no-ext-diff', '--no-textconv', '--no-color', '-M', c.base, tree]
  const [nameStatus, numstat, patch, raw] = await Promise.all([
    sh([...base, '--name-status'], c), sh([...base, '--numstat'], c), sh([...base, '-p'], c), sh([...base, '--raw', '-z'], c),
  ])
  const changed = raw.split('\0').filter(p => p && !p.startsWith(':'))
  const manifests = await Promise.all([...new Set(changed.filter(p => p === 'package.json' || p.endsWith('/package.json')))].map(async p => ({
    path: p, before: await showAt(c, c.base, p), after: await showAt(c, tree, p),
  })))
  const binarySizes: Record<string, number> = {}
  for (const line of numstat.split('\n')) {
    const m = line.match(/^-\t-\t(.+)$/)
    if (!m) continue
    try { binarySizes[m[1]] = Number((await sh(['cat-file', '-s', `${tree}:${m[1]}`], c)).trim()) } catch { /* deleted */ }
  }
  return { nameStatus, numstat, patch, tree, raw, manifests, binarySizes }
}

/** The local commit of the agent's tree on the copy's branch (no hooks can run: commit-tree has none). */
export async function commitInCopy(c: Copy, message: string): Promise<string> {
  const tree = await snapshotAgentTree(c)
  const commit = (await sh([...IDENTITY, 'commit-tree', tree, '-p', c.base, '-F', '-'], c, { input: message })).trim()
  await sh(['update-ref', `refs/heads/${c.branch}`, commit], c)
  await sh(['read-tree', tree], c)
  return commit
}

const agentIndex = (c: Pick<Copy, 'gitDir'>) => path.join(/*turbopackIgnore: true*/ c.gitDir, 'markos-agent-index')

/** The agent's tree as it stands (D94): `add -A` into a private index, then `write-tree`. */
export async function snapshotAgentTree(c: Copy): Promise<string> {
  const indexFile = agentIndex(c)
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
  for (const name of fs.readdirSync(c.work)) {
    if (name === '.git' || keepAtTop(c.work, name)) continue
    fs.rmSync(path.join(/*turbopackIgnore: true*/ c.work, name), { recursive: true, force: true })
  }
  const indexFile = agentIndex(c)
  await sh(['read-tree', tree], c, { indexFile })
  await sh(['checkout-index', '-a', '-f'], c, { indexFile })
  writePointer(c)
}

/** Removes a copy and its git directory; refuses anything not strictly inside engineerRoot(). */
export function removeCopy(c: Pick<Copy, 'work' | 'gitDir'>, root: string = engineerRoot()): void {
  const r = realPath(root)
  for (const p of [c.work, c.gitDir]) {
    // Exactly <root>/work/<id> or <root>/git/<id>: never the root, its parent, or anything else.
    const real = realPath(p)
    const parent = path.dirname(real)
    if (!within(real, r) || (parent !== path.join(/*turbopackIgnore: true*/ r, 'work') && parent !== path.join(/*turbopackIgnore: true*/ r, 'git'))) {
      throw new Error('That folder isn’t one of the Engineer’s copies, so it wasn’t removed.')
    }
  }
  for (const p of [c.work, c.gitDir]) fs.rmSync(p, { recursive: true, force: true })
}
