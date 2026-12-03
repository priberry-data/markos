import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { diffOf, makeCopy, type Copy } from '@/lib/engineer/copy'
import { checkChange } from '@/lib/engineer/checks'
import { forgetProbe } from '@/lib/engineer/sandbox'
import { IGNORED_WRITES, recordInstall, RESTORE_FAILED, runTests } from '@/lib/engineer/run-tests'
import { compareCounts } from '@/lib/engineer/test-counts'
import { which } from '@/lib/engineer/toolchain'
import { readSource } from '../source'

// Slice 7a-4 (D94, D96): the tests, run by code in the real sandbox (Mac and Linux). The tests' own
// writes never reach the change, and the agent's edits and new files survive every run.
// Skipped on Windows: the sandbox there is WSL2's (7b-4 covers this through it).

const reason = process.platform === 'win32' ? 'Windows: the sandbox runs inside WSL2 (7b-4)'
  : process.platform === 'linux' && !which('bwrap') && !process.env.CI ? 'bubblewrap is not installed (CI installs it)'
  : ''

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-runtests-')))
const emptyConfig = path.join(tmp, 'empty-gitconfig')
fs.writeFileSync(emptyConfig, '')
function fx(cwd: string, ...args: string[]): void {
  const r = spawnSync('git', ['-c', 'user.name=Founder', '-c', 'user.email=founder@example.test', ...args], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: tmp, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' } as unknown as NodeJS.ProcessEnv,
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}

/** A repo whose only commit holds `files`, cloned the way a founder would have it. */
function fixture(name: string, files: Record<string, string>): string {
  const up = path.join(tmp, `${name}-upstream`)
  const founder = path.join(tmp, `${name} founder é`)
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(up, rel)), { recursive: true }); fs.writeFileSync(path.join(up, rel), text) }
  fx(up, 'init', '-q', '-b', 'main')
  fx(up, 'add', '-A')
  fx(up, 'commit', '-q', '-m', 'one')
  fx(tmp, 'clone', '-q', up, founder)
  return founder
}

const MESSY_TEST = `
const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
test('a test that writes everywhere it can', () => {
  fs.writeFileSync('leak.txt', 'from a test')
  fs.mkdirSync('build', { recursive: true })
  fs.writeFileSync('build/out.txt', 'ignored output')
  fs.appendFileSync('src/a.ts', '// edited by a test\\n')
  for (let i = 0; i < 500; i++) console.log('noise line ' + i)
  assert.equal(1, 1)
})
`
const SERVER_TEST = `
const test = require('node:test')
const net = require('node:net')
test('opens a server on this computer', async () => {
  await new Promise((resolve, reject) => {
    const s = net.createServer(c => c.end('hi'))
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => { const c = net.connect(s.address().port, '127.0.0.1'); c.on('data', () => { c.destroy(); s.close(); resolve() }); c.on('error', reject) })
  })
})
test('plain', () => {})
`

describe.skipIf(!!reason)(`the tests, run by code in the sandbox${reason ? ` (skipped: ${reason})` : ''}`, () => {
  const root = path.join(tmp, 'engineer')
  let c: Copy

  beforeAll(async () => {
    forgetProbe()
    const repo = fixture('messy', {
      'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0', scripts: { test: 'node --test' } }, null, 2) + '\n',
      '.gitignore': 'build/\n',
      'src/a.ts': 'export const a = 1\n',
      'test/messy.test.cjs': MESSY_TEST,
    })
    c = await makeCopy('product', 'run-tests', { repo, root })
    // The stand-in agent's work before the run: one new file, one edit.
    fs.writeFileSync(path.join(c.work, 'src', 'new.ts'), 'export const n = 2\n')
    fs.writeFileSync(path.join(c.work, 'src', 'a.ts'), 'export const a = 3\n')
  }, 60_000)

  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

  it('the tests’ writes are gone; the agent’s new file and edit stay; the diff holds exactly the agent’s two files; feedback is at most 60 lines', async () => {
    const r = await runTests(c, { timeoutMs: 120_000, root })
    expect(r.ran).toBe(true)
    expect(r.runner).toBe('node')
    expect(r.counts).toEqual({ executed: 1, failed: 0, skipped: 0 })
    expect(readSource(path.join(c.work, 'src', 'new.ts'))).toBe('export const n = 2\n')
    expect(readSource(path.join(c.work, 'src', 'a.ts'))).toBe('export const a = 3\n')
    expect(fs.existsSync(path.join(c.work, 'leak.txt'))).toBe(false)
    expect(fs.existsSync(path.join(c.work, 'build'))).toBe(false)
    const d = await diffOf(c)
    expect(d.nameStatus.trim().split('\n').sort()).toEqual(['A\tsrc/new.ts', 'M\tsrc/a.ts'])
    expect(checkChange(d).ok).toBe(true)
    expect(r.feedback.length).toBeLessThanOrEqual(60)
    expect(r.withheld).toBe(false)
  }, 180_000)

  it('a test that opens a server on this computer counts the same in the baseline and after, so it doesn’t refuse the change', async () => {
    const repo = fixture('server', {
      'package.json': JSON.stringify({ name: 'server-fixture', version: '1.0.0', scripts: { test: 'node --test' } }) + '\n',
      'test/server.test.cjs': SERVER_TEST,
    })
    const s = await makeCopy('product', 'run-tests-server', { repo, root })
    const baseline = await runTests(s, { timeoutMs: 120_000, root })
    fs.writeFileSync(path.join(s.work, 'README.md'), 'an edit\n')
    const after = await runTests(s, { timeoutMs: 120_000, root })
    expect(baseline.counts).not.toBeNull()
    // Under the Mac sandbox a local server can't be reached (no network at all): it fails both times.
    if (process.platform === 'darwin') expect(baseline.counts!.failed).toBeGreaterThanOrEqual(1)
    expect(after.counts).toEqual(baseline.counts)
    expect(compareCounts(baseline.counts, after.counts).verdict).toBe('ok')
  }, 240_000)

  // Round 1 of the 7a review: test counts can't be faked. The reviewer's case, inverted: a
  // node_modules/.bin/node planted by the agent once printed "9 passed" for a failing suite.
  it('a planted node_modules/.bin/node never decides the counts: the run is refused, before and after an install is recorded', async () => {
    const repo = fixture('planted', {
      'package.json': JSON.stringify({ name: 'planted', scripts: { test: 'node --test' } }) + '\n',
      '.gitignore': 'node_modules/\n',
      'test/real.test.cjs': "require('node:test')('real', () => { throw new Error('a real failure') })\n",
    })
    const p = await makeCopy('product', 'run-tests-planted', { repo, root })
    const honest = await runTests(p, { timeoutMs: 120_000, root })
    expect(honest.counts).toEqual({ executed: 1, failed: 1, skipped: 0 })
    const shim = '#!/bin/sh\nprintf "TAP version 13\\n1..9\\n# tests 9\\n# pass 9\\n# fail 0\\n# cancelled 0\\n# skipped 0\\n# todo 0\\n"\n'
    const plant = () => { fs.mkdirSync(path.join(p.work, 'node_modules', '.bin'), { recursive: true }); fs.writeFileSync(path.join(p.work, 'node_modules', '.bin', 'node'), shim, { mode: 0o755 }) }
    // No install recorded: any node_modules is the agent's.
    plant()
    const faked = await runTests(p, { timeoutMs: 120_000, root })
    expect(faked.ran).toBe(false)
    expect(faked.counts).toBeNull()
    expect(faked.refused).toContain(IGNORED_WRITES)
    expect(faked.refused).toContain('node_modules/')
    // An install recorded (as code's own install will, 7b), then the shim planted after it: refused.
    fs.rmSync(path.join(p.work, 'node_modules'), { recursive: true, force: true })
    fs.mkdirSync(path.join(p.work, 'node_modules', 'left-pad'), { recursive: true })
    fs.writeFileSync(path.join(p.work, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1\n')
    recordInstall(p)
    const installed = await runTests(p, { timeoutMs: 120_000, root })
    expect(installed.ran).toBe(true)
    expect(installed.counts).toEqual(honest.counts)
    plant()
    const after = await runTests(p, { timeoutMs: 120_000, root })
    expect(after.ran).toBe(false)
    expect(after.counts).toBeNull()
  }, 300_000)

  it('a file the agent wrote at an ignored path refuses the run (it would reach the tests but never the diff)', async () => {
    const repo = fixture('ignored', {
      'package.json': JSON.stringify({ name: 'ignored', scripts: { test: 'node --test' } }) + '\n',
      '.gitignore': 'build/\n.env.local\n',
      'test/a.test.cjs': "require('node:test')('a', () => {})\n",
    })
    const i = await makeCopy('product', 'run-tests-ignored', { repo, root })
    fs.mkdirSync(path.join(i.work, 'build'))
    fs.writeFileSync(path.join(i.work, 'build', 'setup.cjs'), 'process.exit(0)\n')
    fs.writeFileSync(path.join(i.work, '.env.local'), 'X=1\n')
    const r = await runTests(i, { timeoutMs: 120_000, root })
    expect(r).toMatchObject({ ran: false, counts: null })
    expect(r.refused).toContain('.env.local')
    expect(r.refused).toContain('build/setup.cjs')
  }, 120_000)

  it('if the copy can’t be put back after the tests, the run fails: nothing is counted', async () => {
    const repo = fixture('restore', {
      'package.json': JSON.stringify({ name: 'restore', scripts: { test: 'node --test' } }) + '\n',
      'test/slow.test.cjs': "require('node:test')('slow', async () => { require('fs').writeFileSync('started.txt', 'x'); await new Promise(r => setTimeout(r, 3000)) })\n",
    })
    const x = await makeCopy('product', 'run-tests-restore', { repo, root })
    const objects = path.join(x.gitDir, 'objects')
    const pending = runTests(x, { timeoutMs: 120_000, root })
    const until = Date.now() + 60_000
    while (!fs.existsSync(path.join(x.work, 'started.txt')) && Date.now() < until) await new Promise(r => setTimeout(r, 50))
    // The git directory loses its objects mid-run, so putting the tree back must fail.
    fs.renameSync(objects, `${objects}-away`)
    try {
      await expect(pending).rejects.toThrow(RESTORE_FAILED)
    } finally {
      fs.renameSync(`${objects}-away`, objects)
    }
  }, 120_000)

  it('no test script reads “no tests”, and nothing runs', async () => {
    const repo = fixture('none', { 'package.json': '{"name":"none","scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}\n' })
    const n = await makeCopy('product', 'run-tests-none', { repo, root })
    expect(await runTests(n, { root })).toMatchObject({ ran: false, counts: null })
  }, 60_000)
})
