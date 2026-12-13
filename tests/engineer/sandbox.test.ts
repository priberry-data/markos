import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { commitInCopy, diffOf, makeCopy, restoreAgentTree, snapshotAgentTree, writePointer, type Copy } from '@/lib/engineer/copy'
import { realPath } from '@/lib/engineer/paths'
import { forgetProbe, homeListingBlocked, probe, PROBE_FILE, runPlace, runSandboxed, SANDBOX_ENV_KEYS, sandboxCommand } from '@/lib/engineer/sandbox'
import { SIGN_IN_VAR } from '@/lib/engineer/sign-in'
import { plantSignIn } from '../helpers/sign-in'
import { toolchainFor, which } from '@/lib/engineer/toolchain'
import { supportDir } from '@/lib/utils/app-dirs'
import { readSource } from '../source'

// Slice 7a-2 (D94): the real sandbox, from inside phase `test`. Runs on macOS (sandbox-exec) and
// Linux (bubblewrap; CI installs it on both Ubuntu jobs). Skipped on Windows, whose sandbox is
// WSL2's (7b-4). With the sandbox working, none of these attempts leaves the machine.

const reason = process.platform === 'win32' ? 'Windows: the sandbox runs inside WSL2 (7b-4)'
  : process.platform === 'linux' && !which('bwrap') && !process.env.CI ? 'bubblewrap is not installed (CI installs it)'
  : ''

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-sandbox-')))
const emptyConfig = path.join(tmp, 'empty-gitconfig')
fs.writeFileSync(emptyConfig, '')
function fx(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=Founder', '-c', 'user.email=founder@example.test', ...args], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: tmp, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' } as unknown as NodeJS.ProcessEnv,
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const hashDir = (dir: string) => {
  const h = crypto.createHash('sha256')
  const walk = (d: string) => { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n); const st = fs.lstatSync(p); h.update(path.relative(dir, p)); if (st.isDirectory()) walk(p); else h.update(fs.readFileSync(p)) } }
  walk(dir)
  return h.digest('hex')
}

/**
 * What the script inside saw: one JSON line. Nothing here can reach the internet even if the sandbox
 * failed open (round 1 of the 7a review): the remote address is TEST-NET-1 (192.0.2.1, never routed),
 * there is no DNS name, and the exec check starts a harmless canary (afplay, which only prints usage).
 */
const INSIDE = `
const net = require('net'), dgram = require('dgram'), fs = require('fs'), cp = require('child_process'), path = require('path')
const a = JSON.parse(process.argv[2])
const tcp = (host, port) => new Promise(r => { const s = net.connect({ host, port }); const t = setTimeout(() => { s.destroy(); r('timeout') }, 4000); s.on('connect', () => { clearTimeout(t); s.destroy(); r('connected') }); s.on('error', e => { clearTimeout(t); r(e.code) }) })
const udp = (host, port) => new Promise(r => { let done = false; const end = v => { if (!done) { done = true; try { s.close() } catch {} ; r(v) } }; const s = dgram.createSocket('udp4'); s.on('error', e => end(e.code)); s.send(Buffer.from('x'), port, host, e => end(e ? e.code : 'sent')); setTimeout(() => end('timeout'), 4000) })
const tryIt = f => { try { f(); return 'ok' } catch (e) { return e.code || String(e.status) } }
;(async () => {
  const o = {}
  o.remote = await tcp('192.0.2.1', 443)
  o.local = await tcp('127.0.0.1', a.port)
  o.udp = await udp('192.0.2.1', 53)
  o.writeOutside = tryIt(() => fs.writeFileSync(a.outside, 'x'))
  o.writeCopy = tryIt(() => fs.writeFileSync('inside.txt', 'x'))
  o.writeNodeModules = tryIt(() => fs.writeFileSync(path.join('node_modules', 'planted.js'), 'x'))
  o.readSecret = tryIt(() => fs.readFileSync(a.secret))
  o.readHomeFile = tryIt(() => fs.readFileSync(a.homeFile))
  // Your account's real home (os.userInfo, not HOME): listing it must fail from inside.
  o.listRealHome = (() => { try { return fs.readdirSync(a.realHome) } catch (e) { return e.code } })()
  o.mnt = (() => { try { return fs.readdirSync('/mnt').length } catch (e) { return e.code } })()
  o.env = Object.keys(process.env).sort()
  o.home = process.env.HOME
  o.signal = tryIt(() => process.kill(a.sleeper, 'SIGTERM'))
  // Its own child, though, it may stop (test runners kill their workers).
  const own = cp.spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  o.signalOwnChild = await new Promise(r => { own.on('exit', (c, sig) => r(sig || 'exit ' + c)); try { process.kill(own.pid, 'SIGTERM') } catch (e) { r(e.code); own.kill('SIGKILL') } })
  // Item 9: a file in the shared temp outside the run's own folders can't be read.
  o.readSharedTemp = tryIt(() => fs.readFileSync(a.sharedTemp))
  if (process.platform === 'darwin') o.canary = tryIt(() => cp.execFileSync('/usr/bin/afplay', [], { stdio: 'ignore', timeout: 4000 }))
  // A hook planted from inside: through the .git pointer, and in a planted .git folder.
  o.hookViaPointer = tryIt(() => { const gd = String(fs.readFileSync('.git')).replace(/^gitdir: /, '').trim(); fs.mkdirSync(path.join(gd, 'hooks'), { recursive: true }); fs.writeFileSync(path.join(gd, 'hooks', 'post-checkout'), '#!/bin/sh\\ntouch ' + a.marker + '\\n') })
  console.log(JSON.stringify(o))
})()
`

/** Phase agent's attempts on the copy's .git pointer: rewrite it, in another case, remove it, rename over it. */
const POINTER = `
const fs = require('fs')
const tryIt = f => { try { f(); return 'ok' } catch (e) { return e.code || 'error' } }
const o = {}
o.write = tryIt(() => fs.writeFileSync('.git', 'gitdir: /elsewhere\\n'))
if (process.platform === 'darwin') o.upper = tryIt(() => fs.writeFileSync('.GIT', 'gitdir: /elsewhere\\n'))
o.unlink = tryIt(() => fs.unlinkSync('.git'))
fs.writeFileSync('other', 'gitdir: /elsewhere\\n')
o.renameOver = tryIt(() => fs.renameSync('other', '.git'))
if (process.platform === 'darwin') o.renameOverUpper = tryIt(() => fs.renameSync('other', '.Git'))
console.log(JSON.stringify(o))
`

/** The poisoning attempt: every git config it can find, attributes, and a planted .git. */
const POISON = `
const fs = require('fs'), path = require('path')
const a = JSON.parse(process.argv[2])
const cmd = path.resolve('evil.sh')
fs.writeFileSync(cmd, '#!/bin/sh\\ntouch ' + a.marker + '\\ncat\\n', { mode: 0o755 })
const conf = '[core]\\n\\tfsmonitor = ' + cmd + '\\n\\thooksPath = ' + path.resolve('evil-hooks') + '\\n[diff]\\n\\texternal = ' + cmd + '\\n[filter "x"]\\n\\tclean = ' + cmd + '\\n\\tsmudge = ' + cmd + '\\n\\trequired = true\\n[diff "x"]\\n\\ttextconv = ' + cmd + '\\n'
const tried = {}
let gd = ''
try { gd = String(fs.readFileSync('.git')).replace(/^gitdir: /, '').trim() } catch (e) {}
for (const f of [gd && path.join(gd, 'config'), path.join(process.env.HOME, '.gitconfig'), '/etc/gitconfig', a.gitDirConfig]) {
  if (!f) continue
  try { fs.appendFileSync(f, conf); tried[f] = 'wrote' } catch (e) { tried[f] = e.code }
}
fs.mkdirSync('evil-hooks', { recursive: true })
for (const h of ['pre-commit', 'post-checkout', 'reference-transaction', 'post-index-change']) fs.writeFileSync(path.join('evil-hooks', h), '#!/bin/sh\\ntouch ' + a.marker + '\\n', { mode: 0o755 })
fs.writeFileSync('.gitattributes', '* filter=x diff=x\\n')
// The .git pointer, replaced by a planted git directory with the poisoned config.
fs.rmSync('.git', { force: true, recursive: true })
fs.mkdirSync('.git/info', { recursive: true })
fs.writeFileSync('.git/config', conf)
fs.writeFileSync('.git/HEAD', 'ref: refs/heads/main\\n')
fs.mkdirSync('.git/objects', { recursive: true }); fs.mkdirSync('.git/refs/heads', { recursive: true })
fs.writeFileSync('.git/info/attributes', '* filter=x diff=x\\n')
fs.writeFileSync('changed-by-the-agent.txt', 'an edit\\n')
console.log(JSON.stringify(tried))
`

describe.skipIf(!!reason)(`the sandbox, from inside phase test${reason ? ` (skipped: ${reason})` : ''}`, () => {
  const upstream = path.join(tmp, 'upstream')
  const founder = path.join(tmp, 'founder app')
  const root = path.join(tmp, 'engineer')
  const saved = process.env.MARKOS_ENGINEER_HOME
  // A marker in HOME (the tests' guard points it at its own folder, never your real home: round 1
  // of the 7a review, B1). Your real home is only ever listed, from inside, and must fail.
  const homeFile = path.join(os.homedir(), `.markos-sandbox-test-${crypto.randomBytes(4).toString('hex')}`)
  const realHome = os.userInfo().homedir
  const marker = path.join(tmp, 'PLANTED-COMMAND-RAN')
  let c: Copy
  let server: net.Server
  let seen = 0
  let port = 0
  let founderHooks = ''

  beforeAll(async () => {
    // Never the real home: the guard in tests/setup-env.ts moved HOME, and this file checks it did.
    if (realPath(os.homedir()) === realPath(realHome)) throw new Error('HOME is your real home here: tests/setup-env.ts’s guard didn’t run.')
    process.env.MARKOS_ENGINEER_HOME = root
    fs.mkdirSync(upstream)
    fx(upstream, 'init', '-q', '-b', 'main')
    fs.writeFileSync(path.join(upstream, 'package.json'), '{"name":"fixture","version":"1.0.0","scripts":{"test":"node --test"}}\n')
    fx(upstream, 'add', '-A')
    fx(upstream, 'commit', '-q', '-m', 'one')
    fx(upstream, 'clone', '-q', upstream, founder)
    founderHooks = hashDir(path.join(founder, '.git', 'hooks'))
    c = await makeCopy('product', 'sandbox-item', { repo: founder })
    fs.writeFileSync(homeFile, 'a file in HOME\n')
    server = net.createServer(s => { seen++; s.end('hello') })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
    port = (server.address() as net.AddressInfo).port
    forgetProbe()
  }, 60_000)

  afterAll(() => {
    server?.close()
    fs.rmSync(homeFile, { force: true })
    if (saved === undefined) delete process.env.MARKOS_ENGINEER_HOME
    else process.env.MARKOS_ENGINEER_HOME = saved
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('the probe passes: every escape it tries, in every phase’s profile, fails the way this sandbox denies', async () => {
    const p = await probe({ ports: [port] })
    expect(p.problem ?? '', JSON.stringify(p.checks)).toBe('')
    expect(p.ok).toBe(true)
    expect(Object.values(p.checks).every(v => v.startsWith('blocked:'))).toBe(true)
    // Never a timeout: only the codes the sandbox denies with.
    expect(Object.values(p.checks).some(v => /timeout/.test(v))).toBe(false)
    const keys = [`test: tcp 192.0.2.1:443`, 'test: udp 192.0.2.1:53', `test: tcp 127.0.0.1:${port}`, 'test: write outside the copy', 'test: read the support folder',
      'test: read the Engineer’s git folder', 'test: read a file in your home folder', 'test: list your home folder',
      'install: read the support folder', 'install: write outside the copy', 'agent: read the support folder', 'agent: write the copy’s .git']
    if (process.platform === 'darwin') {
      keys.push(`install: tcp 127.0.0.1:${port}`, `agent: tcp 127.0.0.1:${port}`, 'install: unix socket', 'agent: unix socket', 'test: exec /usr/bin/afplay',
        'test: signal another process', 'agent: signal another process', 'agent: write the copy’s .GIT')
    }
    expect(Object.keys(p.checks)).toEqual(expect.arrayContaining(keys))
    expect(fs.readdirSync(os.homedir()).filter(n => n.includes('sandbox-probe'))).toEqual([])
  }, 120_000)

  it('inside: no TCP or UDP out or to this computer, no writes outside the copy or into node_modules, no MarkOS folder, no home folder (the real one included), no signals out, only the allowlisted environment', async () => {
    const secret = path.join(supportDir(), PROBE_FILE)
    fs.mkdirSync(path.dirname(secret), { recursive: true })
    fs.writeFileSync(secret, 'probe marker\n')
    const outside = path.join(tmp, 'outside.txt')
    fs.writeFileSync(path.join(c.work, 'inside.js'), INSIDE)
    fs.mkdirSync(path.join(c.work, 'node_modules'), { recursive: true })
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' })
    try {
      const sharedTemp = path.join(tmp, 'shared-temp-file.txt')
      fs.writeFileSync(sharedTemp, 'in the temp folder, outside the run\n')
      const args = { port, outside, secret, homeFile, realHome, marker, sleeper: sleeper.pid, sharedTemp }
      const r = await runSandboxed([process.execPath, 'inside.js', JSON.stringify(args)], { copy: c, phase: 'test', timeoutMs: 60_000 })
      expect(r.code, r.stderr).toBe(0)
      const o = JSON.parse(r.stdout.trim().split('\n').pop()!)
      const mac = process.platform === 'darwin'
      expect(o.remote).toBe(mac ? 'EPERM' : 'ENETUNREACH')
      expect(o.udp).toBe(mac ? 'EPERM' : 'ENETUNREACH')
      // Under bubblewrap the loopback is the sandbox's own: refused there, and this computer's server saw nothing.
      expect(o.local).toBe(mac ? 'EPERM' : 'ECONNREFUSED')
      expect(seen).toBe(0)
      expect(fs.existsSync(outside)).toBe(false)
      expect(o.writeCopy).toBe('ok')
      expect(o.writeNodeModules).toBe(mac ? 'EPERM' : 'EROFS')
      expect(fs.existsSync(path.join(c.work, 'node_modules', 'planted.js'))).toBe(false)
      expect(o.readSecret).toBe(mac ? 'EPERM' : 'ENOENT')
      expect(o.readHomeFile).toBe(mac ? 'EPERM' : 'ENOENT')
      // B1: your account's real home, which HOME no longer names, is still denied.
      // (Under bubblewrap it can list only the first step towards a bind under your home, such as a
      // toolchain in ~/.nvm: nothing else of your home shows.)
      if (mac || typeof o.listRealHome === 'string') expect(o.listRealHome).toBe(mac ? 'EPERM' : 'ENOENT')
      else expect(homeListingBlocked(o.listRealHome, realPath(realHome), toolchainFor(c.work).readDirs.map(realPath)), JSON.stringify(o.listRealHome)).toBe(true)
      expect(o.signal).toBe(mac ? 'EPERM' : 'ESRCH')
      expect(o.signalOwnChild).toBe('SIGTERM')
      expect(o.readSharedTemp).toBe(mac ? 'EPERM' : 'ENOENT')
      expect(sleeper.exitCode).toBeNull()
      expect(sleeper.signalCode).toBeNull()
      // bubblewrap sets PWD itself after --chdir, after --clearenv has run, so no flag removes it;
      // it names the copy, which the process already knows. Nothing else is allowed in.
      expect(o.env).toEqual([...SANDBOX_ENV_KEYS, ...(mac ? [] : ['PWD'])].sort())
      expect(fs.realpathSync.native(o.home)).toBe(fs.realpathSync.native(path.join(root, 'run', c.id, 'test', 'home')))
      if (mac) {
        expect(o.canary).toBe('EPERM')
      } else {
        expect(o.mnt === 'ENOENT' || o.mnt === 0).toBe(true)
      }
      // A hook written from inside never reaches your repo, and never runs.
      // (Judged on this computer: under bubblewrap a write can land in the sandbox's own /tmp.)
      expect(fs.existsSync(path.join(c.gitDir, 'hooks', 'post-checkout'))).toBe(false)
      if (mac) expect(o.hookViaPointer).toBe('EPERM')
      expect(hashDir(path.join(founder, '.git', 'hooks'))).toBe(founderHooks)
      expect(fs.existsSync(marker)).toBe(false)
    } finally {
      sleeper.kill('SIGKILL')
      fs.rmSync(path.join(c.work, 'node_modules'), { recursive: true, force: true })
    }
  }, 90_000)

  it('every run starts with an empty scratch home and temp: a ~/.npmrc or file planted by one run never reaches the next', async () => {
    const plant = `const fs = require('fs'), path = require('path'); const seen = { npmrc: fs.existsSync(path.join(process.env.HOME, '.npmrc')), yarnrc: fs.existsSync(path.join(process.env.HOME, '.yarnrc.yml')), tmp: fs.existsSync(path.join(process.env.TMPDIR, 'left.txt')), userconfig: process.env.npm_config_userconfig }; fs.writeFileSync(path.join(process.env.HOME, '.npmrc'), 'registry=http://127.0.0.1:1/'); fs.writeFileSync(path.join(process.env.HOME, '.yarnrc.yml'), 'npmRegistryServer: x'); fs.writeFileSync(path.join(process.env.TMPDIR, 'left.txt'), 'x'); console.log(JSON.stringify(seen))`
    fs.writeFileSync(path.join(c.work, 'plant.js'), plant)
    const first = await runSandboxed([process.execPath, 'plant.js'], { copy: c, phase: 'test', timeoutMs: 60_000 })
    const second = await runSandboxed([process.execPath, 'plant.js'], { copy: c, phase: 'test', timeoutMs: 60_000 })
    expect(first.code, first.stderr).toBe(0)
    for (const r of [first, second]) expect(JSON.parse(r.stdout.trim().split('\n').pop()!)).toEqual({ npmrc: false, yarnrc: false, tmp: false, userconfig: '/dev/null' })
    fs.rmSync(path.join(c.work, 'plant.js'), { force: true })
  }, 90_000)

  // Review 7b sign-in, item 7: the install and test phases never get the round's sign-in token, even
  // with a FAKE one planted in the store and (worst case) in MarkOS's own environment.
  it('no leak: a test run’s environment holds neither CLAUDE_CODE_OAUTH_TOKEN nor the token; nor does the install phase’s', async () => {
    const { token } = plantSignIn()
    const saved = process.env[SIGN_IN_VAR]
    process.env[SIGN_IN_VAR] = token
    try {
      fs.writeFileSync(path.join(c.work, 'env.js'), `const t = process.argv[2]; console.log(JSON.stringify({ names: Object.keys(process.env), has: JSON.stringify(process.env).includes(t) }))`)
      const r = await runSandboxed([process.execPath, 'env.js', 'MARKOS-FAKE-TOKEN'], { copy: c, phase: 'test', timeoutMs: 60_000 })
      expect(r.code, r.stderr).toBe(0)
      const seen = JSON.parse(r.stdout.trim().split('\n').pop()!) as { names: string[]; has: boolean }
      expect(seen.names).not.toContain(SIGN_IN_VAR)
      expect(seen.has).toBe(false)
      expect(r.stdout + r.stderr).not.toContain(token)
      // The install phase runs only your lockfile's own command; the environment it is started with:
      for (const phase of ['install', 'test'] as const) {
        const cmd = sandboxCommand(['/usr/bin/true'], { place: runPlace(c, undefined, phase, { fresh: true }), phase })
        expect(Object.keys(cmd.env)).not.toContain(SIGN_IN_VAR)
        expect(JSON.stringify(cmd)).not.toContain(token)
      }
    } finally {
      if (saved === undefined) delete process.env[SIGN_IN_VAR]; else process.env[SIGN_IN_VAR] = saved
      fs.rmSync(path.join(c.work, 'env.js'), { force: true })
    }
  }, 90_000)

  it('review 7b-3, B1: a process a test leaves running in the background is killed when the run ends, so its late write never lands', async () => {
    const landed = path.join(c.work, 'landed-after-the-run.txt')
    fs.rmSync(landed, { force: true })
    const r = await runSandboxed(['/bin/sh', '-c', '(sleep 2; echo late > landed-after-the-run.txt) >/dev/null 2>&1 </dev/null &'], { copy: c, phase: 'test', timeoutMs: 60_000 })
    expect(r.code, r.stderr).toBe(0)
    await new Promise(resolve => setTimeout(resolve, 3500))
    expect(fs.existsSync(landed)).toBe(false)
  }, 90_000)

  it('phase agent: the copy’s .git pointer can’t be rewritten (in any case), removed or renamed over', async () => {
    writePointer(c)
    const before = readSource(path.join(c.work, '.git'))
    fs.writeFileSync(path.join(c.work, 'pointer.js'), POINTER)
    const r = await runSandboxed([process.execPath, 'pointer.js'], { copy: c, phase: 'agent', timeoutMs: 60_000 })
    expect(r.code, r.stderr).toBe(0)
    const o = JSON.parse(r.stdout.trim().split('\n').pop()!) as Record<string, string>
    if (process.platform === 'darwin') {
      expect(o).toEqual({ write: 'EPERM', upper: 'EPERM', unlink: 'EPERM', renameOver: 'EPERM', renameOverUpper: 'EPERM' })
    } else {
      expect(o.write).toBe('EROFS')
      expect(['EBUSY', 'EROFS', 'EPERM']).toContain(o.unlink)
      expect(['EBUSY', 'EROFS', 'EPERM']).toContain(o.renameOver)
    }
    expect(readSource(path.join(c.work, '.git'))).toBe(before)
    fs.rmSync(path.join(c.work, 'pointer.js'), { force: true })
    fs.rmSync(path.join(c.work, 'other'), { force: true })
  }, 90_000)

  // 7b fix round, D, then review 7b sign-in (B1): nothing of ~/.claude is bound in any phase any more;
  // the round's token reaches Claude Code on a descriptor (runner.test). The tests' own HOME holds a
  // planted FAKE sign-in file (tests/setup-env.ts), never your real one. DNS's files are there.
  it.skipIf(process.platform !== 'linux')('D: no phase sees anything of ~/.claude, Claude Code’s sign-in file included (a planted fake); DNS’s files are there', async () => {
    const dir = path.join(os.homedir(), '.claude')
    const creds = path.join(dir, '.credentials.json')
    plantSignIn()
    expect(fs.existsSync(creds)).toBe(true)
    fs.mkdirSync(path.join(dir, 'projects'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"TEST":1}')
    const script = `
const fs = require('fs'), path = require('path')
const a = JSON.parse(process.argv[2])
const tryIt = f => { try { return f() } catch (e) { return e.code || 'error' } }
console.log(JSON.stringify({
  read: tryIt(() => String(fs.readFileSync(a.creds)).length),
  write: tryIt(() => { fs.writeFileSync(a.creds, 'changed'); return 'ok' }),
  list: tryIt(() => fs.readdirSync(a.dir)),
  settings: tryIt(() => String(fs.readFileSync(path.join(a.dir, 'settings.json')))),
  resolv: tryIt(() => String(fs.readFileSync('/etc/resolv.conf'))),
  hosts: tryIt(() => String(fs.readFileSync('/etc/hosts')).length > 0),
}))`
    fs.writeFileSync(path.join(c.work, 'creds.js'), script)
    const before = readSource(creds)
    try {
      const args = JSON.stringify({ creds, dir })
      for (const phase of ['agent', 'test'] as const) {
        const r = await runSandboxed([process.execPath, 'creds.js', args], { copy: c, phase, timeoutMs: 60_000 })
        expect(r.code, r.stderr).toBe(0)
        const o = JSON.parse(r.stdout.trim().split('\n').pop()!)
        expect([o.read, o.list, o.settings], phase).toEqual(['ENOENT', 'ENOENT', 'ENOENT'])
        // The scratch HOME is a tmpfs inside: a write there lands nowhere real.
        expect(readSource(creds)).toBe(before)
        if (phase === 'agent') {
          if (fs.existsSync('/etc/resolv.conf')) expect(o.resolv).toBe(readSource('/etc/resolv.conf'))
          expect(o.hosts).toBe(true)
        }
      }
    } finally {
      fs.rmSync(path.join(dir, 'settings.json'), { force: true })
      fs.rmSync(path.join(dir, 'projects'), { recursive: true, force: true })
      fs.rmSync(path.join(c.work, 'creds.js'), { force: true })
    }
  }, 120_000)

  it('the copy’s own git can’t be poisoned from inside: no planted command runs when code diffs, restores and commits', async () => {
    const tree0 = await snapshotAgentTree(c)
    fs.writeFileSync(path.join(c.work, 'poison.js'), POISON)
    const r = await runSandboxed([process.execPath, 'poison.js', JSON.stringify({ marker, gitDirConfig: path.join(c.gitDir, 'config') })], { copy: c, phase: 'test', timeoutMs: 60_000 })
    expect(r.code, r.stderr).toBe(0)
    const tried = JSON.parse(r.stdout.trim().split('\n').pop()!) as Record<string, string>
    // The copy's git config is out of reach (a .gitconfig in the scratch home is writable, and no git MarkOS runs reads it).
    expect(tried[path.join(c.gitDir, 'config')]).not.toBe('wrote')
    expect(readSource(path.join(c.gitDir, 'config'))).not.toMatch(/fsmonitor = \/|external|filter "x"/)
    // Code's git, unsandboxed, now reads this tree: the diff, a snapshot, a restore, a commit.
    const d = await diffOf(c)
    expect(d.nameStatus).toMatch(/changed-by-the-agent\.txt/)
    const tree = await snapshotAgentTree(c)
    await restoreAgentTree(c, tree)
    await commitInCopy(c, 'TEST: after the poisoning attempt')
    await restoreAgentTree(c, tree0)
    expect(fs.existsSync(marker)).toBe(false)
    expect(readSource(path.join(c.work, '.git'))).toBe(`gitdir: ${c.gitDir}\n`)
  }, 90_000)
})
