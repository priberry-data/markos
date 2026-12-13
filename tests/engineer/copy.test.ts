import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { commitInCopy, diffOf, makeCopy, removeCopy, restoreAgentTree, snapshotAgentTree, writePointer, type Copy } from '@/lib/engineer/copy'
import { ENGINEER_PLACE_REFUSED, engineerRoot } from '@/lib/engineer/paths'
import { setWslForTests } from '@/lib/engineer/wsl'
import { readSource } from '../source'

// Slice 7a-2 (D91): the Engineer's copy, made by code's own git from a founder fixture repo. Mac and
// Linux; Windows runs the builder and path tests only (its copies live inside WSL2 from 7b-4).

const reason = process.platform === 'win32' ? 'Windows: the Engineer’s copies live inside WSL2 (7b-4)' : ''
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-copy-')))
const emptyConfig = path.join(tmp, 'empty-gitconfig')
fs.writeFileSync(emptyConfig, '')
/** The fixture's own git: plain, with an empty global config, as a founder's machine might run it. */
function fx(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=Founder', '-c', 'user.email=founder@example.test', ...args], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: tmp, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' } as unknown as NodeJS.ProcessEnv,
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
/** Every file under a folder, with its bytes, hashed: equal hashes mean nothing in it changed. */
function hashTree(dir: string): string {
  const h = crypto.createHash('sha256')
  const walk = (d: string) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name)
      const st = fs.lstatSync(p)
      h.update(`${path.relative(dir, p)}|${st.mode}|`)
      if (st.isDirectory()) walk(p)
      else if (st.isSymbolicLink()) h.update(fs.readlinkSync(p))
      else h.update(fs.readFileSync(p))
    }
  }
  walk(dir)
  return h.digest('hex')
}

describe.skipIf(!!reason)(`the Engineer’s copy${reason ? ` (skipped: ${reason})` : ''}`, () => {
  const upstream = path.join(tmp, 'upstream')
  const founder = path.join(tmp, 'my app é')
  const root = path.join(tmp, 'engineer home é')
  const saved = process.env.MARKOS_ENGINEER_HOME
  let originMain = ''
  let c: Copy
  let before = ''

  beforeAll(async () => {
    process.env.MARKOS_ENGINEER_HOME = root
    fs.mkdirSync(upstream)
    fx(upstream, 'init', '-q', '-b', 'main')
    fs.writeFileSync(path.join(upstream, 'README.md'), 'hello\n')
    fs.writeFileSync(path.join(upstream, '.gitignore'), 'node_modules/\n')
    fs.symlinkSync('/etc/hosts', path.join(upstream, 'link-out'))
    fx(upstream, 'add', '-A')
    fx(upstream, 'commit', '-q', '-m', 'one')
    fx(upstream, 'clone', '-q', upstream, founder)
    for (const n of ['two', 'three']) {
      fs.writeFileSync(path.join(upstream, `${n}.txt`), `${n}\n`)
      fx(upstream, 'add', '-A')
      fx(upstream, 'commit', '-q', '-m', n)
    }
    // The founder fetched (origin/main is at "three") but their local main is two commits behind.
    fx(founder, 'fetch', '-q', 'origin')
    originMain = fx(founder, 'rev-parse', 'refs/remotes/origin/main')
    expect(fx(founder, 'rev-parse', 'HEAD')).not.toBe(originMain)
    // A hook in the founder's repo that would leave a mark if anything ran it.
    fs.writeFileSync(path.join(founder, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch "${path.join(tmp, 'HOOK-RAN')}"\n`, { mode: 0o755 })
    before = hashTree(path.join(founder, '.git'))
    c = await makeCopy('product', 'item-1', { repo: founder })
  }, 60_000)

  afterAll(() => {
    if (saved === undefined) delete process.env.MARKOS_ENGINEER_HOME
    else process.env.MARKOS_ENGINEER_HOME = saved
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('lives under <engineerRoot>/work and /git (a path with a space and “é”), its git directory outside the work tree', () => {
    expect(engineerRoot()).toBe(root)
    expect(path.dirname(c.work)).toBe(path.join(root, 'work'))
    expect(path.dirname(c.gitDir)).toBe(path.join(root, 'git'))
    expect(readSource(path.join(c.work, '.git'))).toBe(`gitdir: ${c.gitDir}\n`)
    expect(fs.statSync(path.join(c.work, '.git')).isFile()).toBe(true)
  })

  it('starts from your origin/main (fetched by sha), not your local branch that is behind', async () => {
    expect(c.base).toBe(originMain)
    expect(fs.existsSync(path.join(c.work, 'three.txt'))).toBe(true)
    expect(c.branch).toMatch(/^proposed\/\d{8}-[0-9a-f]{6}$/)
  })

  it('shares no objects, config or hooks with your repo: no hardlinks, no alternates, no origin, hooks to the empty folder', () => {
    expect(fs.existsSync(path.join(c.gitDir, 'objects', 'info', 'alternates'))).toBe(false)
    const objects = path.join(c.gitDir, 'objects')
    const files: string[] = []
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p) } }
    walk(objects)
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) expect(fs.statSync(f).nlink, f).toBe(1)
    const config = readSource(path.join(c.gitDir, 'config'))
    expect(config).not.toContain('[remote "origin"]')
    expect(config).not.toContain(founder)
    // git writes a key given at clone time in lower case (hookspath).
    expect(config).toMatch(new RegExp(`hooksPath = ${path.join(root, 'shield', 'empty-hooks').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'))
    expect(config).toMatch(/symlinks = false/)
    expect(fs.readdirSync(path.join(root, 'shield', 'empty-hooks'))).toEqual([])
  })

  it('a symlink in your repo is a plain file in the copy', () => {
    const st = fs.lstatSync(path.join(c.work, 'link-out'))
    expect(st.isSymbolicLink()).toBe(false)
    expect(st.isFile()).toBe(true)
    expect(readSource(path.join(c.work, 'link-out'))).toBe('/etc/hosts')
  })

  it('the agent’s edits: a diff read by code, a test’s writes thrown away, and the local commit', async () => {
    fs.writeFileSync(path.join(c.work, 'README.md'), 'hello, edited\n')
    fs.writeFileSync(path.join(c.work, 'new.txt'), 'made by the agent\n')
    const tree = await snapshotAgentTree(c)
    const d = await diffOf(c)
    expect(d.tree).toBe(tree)
    expect(d.nameStatus.trim().split('\n').sort()).toEqual(['A\tnew.txt', 'M\tREADME.md'])
    expect(d.numstat).toMatch(/^1\t1\tREADME\.md$/m)
    expect(d.patch).toContain('+hello, edited')
    // A "test run" leaves junk, deletes a file, plants a link and a new .git; node_modules is the install's.
    fs.mkdirSync(path.join(c.work, 'node_modules', 'x'), { recursive: true })
    fs.writeFileSync(path.join(c.work, 'node_modules', 'x', 'index.js'), '1')
    fs.writeFileSync(path.join(c.work, 'junk.log'), 'junk')
    fs.rmSync(path.join(c.work, 'new.txt'))
    fs.symlinkSync('/etc', path.join(c.work, 'escape'))
    fs.rmSync(path.join(c.work, '.git'))
    fs.mkdirSync(path.join(c.work, '.git'))
    await restoreAgentTree(c, tree)
    expect(readSource(path.join(c.work, 'README.md'))).toBe('hello, edited\n')
    expect(readSource(path.join(c.work, 'new.txt'))).toBe('made by the agent\n')
    expect(fs.existsSync(path.join(c.work, 'junk.log'))).toBe(false)
    expect(fs.existsSync(path.join(c.work, 'escape'))).toBe(false)
    expect(fs.existsSync(path.join(c.work, 'node_modules', 'x', 'index.js'))).toBe(true)
    expect(readSource(path.join(c.work, '.git'))).toBe(`gitdir: ${c.gitDir}\n`)
    const commit = await commitInCopy(c, 'TEST: the agent’s change')
    expect(commit).toMatch(/^[0-9a-f]{40}$/)
  })

  it('your repo’s .git is byte-identical after the copy, the diff, the commit and the removal, and its hook never ran', async () => {
    await removeCopy(c)
    expect(fs.existsSync(c.work)).toBe(false)
    expect(fs.existsSync(c.gitDir)).toBe(false)
    expect(hashTree(path.join(founder, '.git'))).toBe(before)
    expect(fs.existsSync(path.join(tmp, 'HOOK-RAN'))).toBe(false)
  })

  it('removeCopy refuses engineerRoot()/.., the root itself, and anything not one of its copies', async () => {
    await expect(removeCopy({ work: path.join(root, '..'), gitDir: path.join(root, 'git', 'x') })).rejects.toThrow(/isn’t one of the Engineer’s copies/)
    await expect(removeCopy({ work: root, gitDir: path.join(root, 'git', 'x') })).rejects.toThrow()
    await expect(removeCopy({ work: path.join(root, 'work'), gitDir: path.join(root, 'git', 'x') })).rejects.toThrow()
    await expect(removeCopy({ work: path.join(root, 'work', 'a', 'b'), gitDir: path.join(root, 'git', 'x') })).rejects.toThrow()
    expect(fs.existsSync(tmp)).toBe(true)
  })

  it('the copy never lands inside MarkOS’s folder, checked on real paths (a linked MARKOS_HOME included)', async () => {
    const realSupport = path.join(tmp, 'support real')
    fs.mkdirSync(realSupport)
    const link = path.join(tmp, 'support link')
    fs.symlinkSync(realSupport, link)
    const savedHome = process.env.MARKOS_HOME
    process.env.MARKOS_HOME = link
    try {
      await expect(makeCopy('product', 'item-2', { repo: founder, root: path.join(realSupport, 'engineer') })).rejects.toThrow(ENGINEER_PLACE_REFUSED)
      await expect(makeCopy('product', 'item-3', { repo: founder, root: path.join(founder, 'engineer') })).rejects.toThrow(ENGINEER_PLACE_REFUSED)
    } finally {
      process.env.MARKOS_HOME = savedHome
    }
    expect(fs.existsSync(path.join(realSupport, 'engineer'))).toBe(false)
  })
})

// Review 7b sign-in, item 8 (b): windows-latest, run 49112624729, got EPERM opening a path in the
// stand-in distro's work folder. Inferred cause: Git for Windows marks the `.git` file it writes
// (clone --separate-git-dir) hidden, and Windows refuses to open a hidden file for overwriting
// (CREATE_ALWAYS: ERROR_ACCESS_DENIED, which Node reports as EPERM). writePointer removes it first.
describe('the .git pointer (writePointer)', () => {
  it('replaces a .git that is there, a hidden or read-only one on Windows too, and a folder', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-pointer-')))
    try {
      // On Windows the pointer names the git folder by its WSL path, so a distro must be picked:
      // the test seam stands in for the one in Settings (no WSL needed to write a file).
      if (process.platform === 'win32') setWslForTests({ distro: 'Ubuntu', home: '/home/tester' })
      const c = { work: path.join(dir, 'work'), gitDir: path.join(dir, 'git') }
      fs.mkdirSync(c.work)
      const p = path.join(c.work, '.git')
      fs.writeFileSync(p, 'gitdir: /somewhere/else\n')
      if (process.platform === 'win32') expect(spawnSync('attrib', ['+h', '+r', p]).status).toBe(0)
      else fs.chmodSync(p, 0o444)
      writePointer(c)
      expect(readSource(p)).toMatch(/^gitdir: .*git\n$/)
      expect(readSource(p)).not.toContain('somewhere')
      fs.rmSync(p)
      fs.mkdirSync(path.join(p, 'objects'), { recursive: true })
      writePointer(c)
      expect(fs.lstatSync(p).isFile()).toBe(true)
    } finally {
      if (process.platform === 'win32') setWslForTests(null)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
