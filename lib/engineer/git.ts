import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { engineerRoot } from './paths'
import { linuxArg, toLinux, wslArgv, wslLaunch, wslRoute, wslSpawnEnv, wslTools, WslUnavailable } from './wsl'

// Slice 7a-2 (D91): the one way MarkOS runs git for the Engineer. Every call gets an empty global
// config, no system config, no prompts, LFS smudging off, an empty hooks folder and fsmonitor off,
// and a fresh environment: nothing from the server's own GIT_* (or anything else) leaks in.
// 7b-4 (D100): on Windows every call runs inside the WSL2 distro (`wsl.exe --exec env -i … git …`),
// with the same shields and environment passed as argv, and every path given as its Linux path.

export interface GitOptions {
  /** The copy's git directory and work tree, passed as --git-dir and --work-tree on every call. */
  gitDir?: string
  workTree?: string
  /** Where to run when there is no work tree (the founder's repo for a read, or the root for a clone). */
  cwd?: string
  /** A private index (snapshots use one, so the copy's own index isn't touched). */
  indexFile?: string
  input?: string
  /** Extra variables, never GIT_* except the index above. */
  timeoutMs?: number
  root?: string
  /**
   * 7b-4 (A63): your repo, when this call reads it. Inside WSL, git with an empty global config
   * refuses a repo on /mnt/c owned by another user ("dubious ownership"), so that one folder is
   * named safe for this call only (`-c safe.directory=<it>`). Unused on Mac and Linux.
   */
  trust?: string
}

export interface GitResult { stdout: string; stderr: string }

/** The empty config file and empty hooks folder every call points at, made (and emptied) here. */
export function gitShields(root: string = engineerRoot()): { config: string; hooks: string; home: string } {
  const base = path.join(/*turbopackIgnore: true*/ root, 'shield')
  const config = path.join(/*turbopackIgnore: true*/ base, 'empty-gitconfig')
  const hooks = path.join(/*turbopackIgnore: true*/ base, 'empty-hooks')
  const home = path.join(/*turbopackIgnore: true*/ base, 'home')
  fs.mkdirSync(hooks, { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  if (!fs.existsSync(config) || fs.statSync(config).size > 0) fs.writeFileSync(config, '')
  // Anything that appears in the hooks folder is removed before git can run it.
  for (const f of fs.readdirSync(hooks)) fs.rmSync(path.join(/*turbopackIgnore: true*/ hooks, f), { recursive: true, force: true })
  return { config, hooks, home }
}

/** The environment a git call gets: built from nothing, with only what git needs to run. */
export function gitEnv(shields: { config: string; home: string }, indexFile?: string, from: Record<string, string | undefined> = process.env): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {
    PATH: from.PATH ?? from.Path ?? '',
    HOME: shields.home,
    LANG: 'C',
    LC_ALL: 'C',
    GIT_CONFIG_GLOBAL: shields.config,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_OPTIONAL_LOCKS: '0',
  }
  // Windows needs these to start a process at all.
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'ComSpec', 'windir', 'TEMP', 'TMP', 'TMPDIR']) if (from[k]) env[k] = from[k]
  if (indexFile) env.GIT_INDEX_FILE = indexFile
  return env as unknown as NodeJS.ProcessEnv
}

/** The fixed options in front of every command: hooks off, fsmonitor off, no pager, no ext diff. */
export function gitPrefix(shields: { hooks: string }, o: Pick<GitOptions, 'gitDir' | 'workTree'> = {}): string[] {
  const out = ['-c', `core.hooksPath=${shields.hooks}`, '-c', 'core.fsmonitor=false', '-c', 'core.symlinks=false', '-c', 'protocol.ext.allow=never', '-c', 'core.quotePath=false', '--no-pager']
  if (o.gitDir) out.push(`--git-dir=${o.gitDir}`)
  if (o.workTree) out.push(`--work-tree=${o.workTree}`)
  return out
}

export class GitError extends Error {
  constructor(message: string, readonly stderr: string, readonly code: number | string | null) { super(message) }
}

/**
 * git's absolute path, from PATH's absolute folders only, never one of `exclude` (the folder git
 * would run in: the copy, or your repo). On Windows a bare `git` is looked up in the current folder
 * first, so a git.exe planted in a copy would run (round 1 of the 7a review); an absolute path never is.
 */
export function gitBinary(exclude: string[] = [], env: Record<string, string | undefined> = process.env, platform: string = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix
  const fold = (s: string) => { const r = p.resolve(s).replace(/[\\/]+$/, ''); return platform === 'win32' ? r.toLowerCase() : r }
  const skip = new Set(exclude.filter(Boolean).map(fold))
  const name = platform === 'win32' ? 'git.exe' : 'git'
  for (const dir of (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':')) {
    if (!dir || !p.isAbsolute(dir) || skip.has(fold(dir))) continue
    const file = p.join(dir, name)
    try { if (fs.statSync(file).isFile()) return file } catch { /* next */ }
  }
  throw new GitError('git is not installed on this computer (or not on PATH).', '', 'ENOENT')
}

/** How one git call is started: the host's git natively, or `wsl.exe … env -i … git …` inside WSL2. */
interface GitLaunch { file: string; argv: string[]; cwd: string; env: NodeJS.ProcessEnv }

async function gitLaunch(args: string[], o: GitOptions): Promise<GitLaunch> {
  const shields = gitShields(o.root)
  const route = wslRoute()
  if (!route) {
    const argv = [...gitPrefix(shields, o), ...args]
    const cwd = o.cwd ?? o.workTree ?? shields.home
    return { file: gitBinary([cwd, o.workTree ?? '', o.cwd ?? '']), argv, cwd, env: gitEnv(shields, o.indexFile) }
  }
  const L = (p: string) => toLinux(route.distro, p)
  const tools = await wslTools(route.distro)
  if (!tools.paths.git) throw new GitError('git isn’t installed inside WSL.', '', 'ENOENT')
  const env = Object.entries(gitEnv({ config: L(shields.config), home: L(shields.home) }, o.indexFile ? L(o.indexFile) : undefined, { PATH: '/usr/bin:/bin' }))
    .map(([k, v]) => `${k}=${v}`)
  const prefix = gitPrefix({ hooks: L(shields.hooks) }, { gitDir: o.gitDir ? L(o.gitDir) : undefined, workTree: o.workTree ? L(o.workTree) : undefined })
  const trust = o.trust ? ['-c', `safe.directory=${L(o.trust)}`] : []
  const inner = ['/usr/bin/env', '-i', ...env, tools.paths.git, ...trust, ...prefix, ...args.map(a => linuxArg(route.distro, a))]
  const run = wslLaunch(wslArgv(route.distro, L(o.cwd ?? o.workTree ?? shields.home), inner))
  return { file: run.file, argv: run.args, cwd: os.tmpdir(), env: wslSpawnEnv() as NodeJS.ProcessEnv }
}

/** Runs one git command for the Engineer. */
export async function git(args: string[], o: GitOptions = {}): Promise<GitResult> {
  let run: GitLaunch
  try { run = await gitLaunch(args, o) } catch (err) { throw err instanceof WslUnavailable ? new GitError(err.message, '', 'ENOENT') : err }
  return new Promise((resolve, reject) => {
    const child = execFile(run.file, run.argv, {
      cwd: run.cwd,
      env: run.env,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      timeout: o.timeoutMs ?? 120_000,
      windowsHide: true,
    }, (err, stdout, stderr) => {
      if (err) {
        const e = err as NodeJS.ErrnoException & { code?: number | string }
        reject(new GitError(`git ${args[0]} failed: ${String(stderr).trim().split('\n').slice(-3).join(' ') || e.message}`, String(stderr), e.code ?? null))
      } else resolve({ stdout: String(stdout), stderr: String(stderr) })
    })
    if (o.input !== undefined) child.stdin?.end(o.input)
    else child.stdin?.end()
  })
}

/**
 * Slice 7b-3: one git command whose output is bytes (a file's contents, binary included), with the
 * same shields, environment and git binary as git() above (inside WSL2 on Windows, 7b-4).
 */
export async function gitBytes(args: string[], o: GitOptions = {}): Promise<Buffer> {
  let run: GitLaunch
  try { run = await gitLaunch(args, o) } catch (err) { throw err instanceof WslUnavailable ? new GitError(err.message, '', 'ENOENT') : err }
  return new Promise((resolve, reject) => {
    const child = execFile(run.file, run.argv, {
      cwd: run.cwd, env: run.env, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: o.timeoutMs ?? 120_000, windowsHide: true,
    }, (err, stdout, stderr) => {
      if (err) {
        const e = err as NodeJS.ErrnoException & { code?: number | string }
        reject(new GitError(`git ${args[0]} failed: ${String(stderr).trim().split('\n').slice(-3).join(' ') || e.message}`, String(stderr), e.code ?? null))
      } else resolve(stdout as Buffer)
    })
    child.stdin?.end()
  })
}
