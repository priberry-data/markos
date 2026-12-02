// Which GitHub repo a product is (Slice 6b-3, D80): read from its product folder's `origin` remote
// with `git config --get remote.origin.url`, run with the folder as its working folder (so a path
// with spaces or a Windows junction needs no quoting), or typed by the founder at Connect.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { db } from '@/lib/db'
import { parseRepo } from '../connections'

const run = promisify(execFile)

export const TYPE_THE_REPO = 'MarkOS couldn’t read the repo from your product folder. Type it instead, as owner/name.'
export const NO_GIT = 'git isn’t installed on this computer, so MarkOS can’t read the repo from your product folder. Type it instead, as owner/name.'

/** The "owner/repo" of a folder's origin remote on GitHub, or why not. */
export async function repoFromFolder(folder: string, git = 'git'): Promise<{ repo: string | null; why: string }> {
  // A missing folder is told apart first: spawn reports it and a missing git the same way (ENOENT).
  if (!existsSync(folder)) return { repo: null, why: TYPE_THE_REPO }
  try {
    const { stdout } = await run(git, ['config', '--get', 'remote.origin.url'], { cwd: folder, timeout: 10_000, windowsHide: true })
    const repo = parseRepo(stdout.trim())
    return repo ? { repo, why: '' } : { repo: null, why: TYPE_THE_REPO }
  } catch (err) {
    return { repo: null, why: (err as NodeJS.ErrnoException).code === 'ENOENT' ? NO_GIT : TYPE_THE_REPO }
  }
}

/** The repo of the product's first code folder, or why not. */
export async function repoFromProductFolder(productId: string): Promise<{ repo: string | null; why: string }> {
  const { data } = await db().from('products').select('repo_paths').eq('id', productId).maybeSingle()
  const folder = ((data?.repo_paths ?? []) as string[])[0]
  if (!folder) return { repo: null, why: 'This product has no code folder on this computer. Type the repo instead, as owner/name.' }
  return repoFromFolder(folder)
}
