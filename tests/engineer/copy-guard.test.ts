import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { restoreAgentTree, type Copy } from '@/lib/engineer/copy'
import { assertCopyFolder, COPY_NOT_TRUSTED, realPath } from '@/lib/engineer/paths'
import { runPlace } from '@/lib/engineer/sandbox'
import { profileFor } from '@/lib/engineer/sandbox-mac'
import { readSource } from '../source'

// Review 7b-2, B1: a test that removes the Engineer's copy and leaves a link to your home folder in
// its place must not make MarkOS empty, write or sandbox that folder. Two walls:
//   - on a Mac, the sandbox profile denies writing the copy folder itself (the real sandbox-exec,
//     darwin only), so it can't be removed, renamed or replaced, while what is inside stays writable;
//   - on every OS, code checks the copy with lstat and its real path before the restore empties
//     it, before git runs in it, and before a sandbox is given it (assertCopyFolder).
// "Your home folder" here is always a fresh temp folder with a file in it, never the real one.

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-guard-')))
const root = path.join(tmp, 'engineer')
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

let n = 0
/** A stand-in for your home folder: a temp folder holding a file and a folder. */
function fakeHome(): string {
  const home = path.join(tmp, `home-${++n}`)
  fs.mkdirSync(path.join(home, 'Documents'), { recursive: true })
  fs.writeFileSync(path.join(home, 'sentinel.txt'), 'keep me\n')
  fs.writeFileSync(path.join(home, 'Documents', 'notes.txt'), 'keep me too\n')
  return home
}
const intact = (home: string) => fs.existsSync(path.join(home, 'sentinel.txt')) && fs.existsSync(path.join(home, 'Documents', 'notes.txt'))
/** A folder link: a junction on Windows (no admin rights needed), a symlink elsewhere. */
const linkFolder = (target: string, at: string) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')

/** A copy's folders under the Engineer's root, as makeCopy lays them out. */
function copyAt(id: string): Copy {
  const work = path.join(root, 'work', id)
  const gitDir = path.join(root, 'git', id)
  fs.mkdirSync(path.dirname(work), { recursive: true })
  fs.mkdirSync(gitDir, { recursive: true })
  return { id, work, gitDir, repo: '', root, base: '0'.repeat(40), branch: 'proposed/x' }
}

describe('the copy guard (lstat and the real path), on every OS', () => {
  it('the restore empties nothing when the copy was replaced by a link to your home folder', async () => {
    const c = copyAt('guard-restore')
    const home = fakeHome()
    linkFolder(home, c.work)
    // The empty tree: what the restore would write out if it got that far.
    await expect(restoreAgentTree(c, '4b825dc642cb6eb9a060e54bf8d69288fbee4904')).rejects.toThrow(COPY_NOT_TRUSTED)
    expect(intact(home)).toBe(true)
    expect(fs.existsSync(path.join(home, '.git'))).toBe(false)
  })

  it('the next sandbox is never given a link’s target as its writable folder', () => {
    const c = copyAt('guard-place')
    const home = fakeHome()
    linkFolder(home, c.work)
    expect(() => runPlace(c, root, 'test', { fresh: true })).toThrow(COPY_NOT_TRUSTED)
    expect(intact(home)).toBe(true)
  })

  it('a copy in its own place passes; a missing one, a file, or one whose real path is elsewhere does not', () => {
    const ok = copyAt('guard-ok')
    fs.mkdirSync(ok.work, { recursive: true })
    expect(() => assertCopyFolder(ok.work, ok.id, root)).not.toThrow()
    expect(realPath(runPlace(ok, root, 'test').work)).toBe(realPath(ok.work))
    // Missing.
    expect(() => assertCopyFolder(path.join(root, 'work', 'guard-none'), 'guard-none', root)).toThrow(COPY_NOT_TRUSTED)
    // A file in its place.
    const file = copyAt('guard-file')
    fs.writeFileSync(file.work, 'not a folder')
    expect(() => assertCopyFolder(file.work, file.id, root)).toThrow(COPY_NOT_TRUSTED)
    // Named as another copy's id: its real path isn't <root>/work/<id>.
    expect(() => assertCopyFolder(ok.work, 'guard-other', root)).toThrow(COPY_NOT_TRUSTED)
    // Under another root (the Engineer's folder itself reached through a link).
    const elsewhere = path.join(tmp, 'elsewhere')
    fs.mkdirSync(path.join(elsewhere, 'work', 'guard-x'), { recursive: true })
    expect(() => assertCopyFolder(path.join(elsewhere, 'work', 'guard-x'), 'guard-x', root)).toThrow(COPY_NOT_TRUSTED)
  })

  // Review 7b-4, S9: only "not there yet" walks up to the nearest folder that exists; any other
  // error fails closed, so a guard built on realPath never quietly compares a path with itself.
  it.skipIf(process.platform === 'win32')('realPath walks up only past what isn’t there; a link loop (ELOOP) throws instead', () => {
    expect(realPath(path.join(tmp, 'not', 'made', 'yet'))).toBe(path.join(tmp, 'not', 'made', 'yet'))
    const loop = path.join(tmp, 'loop')
    fs.symlinkSync(loop, loop)
    expect(() => realPath(path.join(loop, 'work', 'x'))).toThrow(/ELOOP|too many/i)
    expect(() => assertCopyFolder(path.join(loop, 'work', 'x'), 'x', loop)).toThrow(COPY_NOT_TRUSTED)
  })
})

describe.skipIf(process.platform !== 'darwin')('on a Mac, a test can’t remove, rename or replace the copy (real sandbox-exec)', () => {
  it('rmdir and mv on the copy (and its temp) are refused, so no link can take its place; writing inside it still works', () => {
    const c = copyAt('guard-mac')
    fs.mkdirSync(c.work, { recursive: true })
    fs.writeFileSync(path.join(c.work, 'index.js'), '1\n')
    const run = path.join(root, 'run', c.id, 'test')
    for (const d of ['tmp', 'home']) fs.mkdirSync(path.join(run, d), { recursive: true })
    const home = fakeHome()
    const profile = profileFor({
      phase: 'test', copy: realPath(c.work), tmp: realPath(path.join(run, 'tmp')), home: realPath(path.join(run, 'home')),
      userHomes: [realPath(home)], deniedTrees: [realPath(root)], hidden: [realPath(c.gitDir)], toolchain: [],
    })
    const script = [
      'rm -rf "$W"/* 2>/dev/null',
      'rmdir "$W" 2>/dev/null; echo "rmdir=$?"',
      'mv "$W" "$W.moved" 2>/dev/null; echo "mv=$?"',
      // With the folder still there, a link can only land inside it, never in its place.
      'ln -s "$FAKE" "$W" 2>/dev/null; echo "ln=$?"',
      'rmdir "$T" 2>/dev/null; echo "rmdir-tmp=$?"',
      'echo inside > "$W/after.txt"; echo "write=$?"',
    ].join('\n')
    const r = spawnSync('/usr/bin/sandbox-exec', ['-p', profile, '/bin/sh', '-c', script], {
      cwd: realPath(path.join(run, 'tmp')), encoding: 'utf8', timeout: 30_000,
      env: { PATH: '/usr/bin:/bin', W: realPath(c.work), T: realPath(path.join(run, 'tmp')), FAKE: realPath(home) } as unknown as NodeJS.ProcessEnv,
    })
    expect(r.status, r.stderr).toBe(0)
    const st = fs.lstatSync(c.work)
    expect(st.isSymbolicLink()).toBe(false)
    expect(st.isDirectory()).toBe(true)
    expect(fs.existsSync(`${c.work}.moved`)).toBe(false)
    expect(fs.lstatSync(path.join(run, 'tmp')).isDirectory()).toBe(true)
    expect(r.stdout).toMatch(/^rmdir=[1-9]/m)
    expect(r.stdout).toMatch(/^mv=[1-9]/m)
    expect(fs.lstatSync(path.join(c.work, path.basename(home))).isSymbolicLink()).toBe(true)
    expect(r.stdout).toMatch(/^rmdir-tmp=[1-9]/m)
    // What is inside stays the test's to write (and the rm above did empty it).
    expect(r.stdout).toMatch(/^write=0$/m)
    expect(readSource(path.join(c.work, 'after.txt'))).toBe('inside\n')
    expect(intact(home)).toBe(true)
  })
})
