import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { AGENT_SH, AGENT_SH_UNREADABLE, KEYCHAIN_SERVICE, pickSignIn, readLinuxSignIn, readMacSignIn, SECURITY, SECURITY_ARGS, securityBin, SIGN_IN_JS, SIGN_IN_UNREADABLE, SIGN_IN_VAR } from '@/lib/engineer/sign-in'
import { fakeToken, linuxStore, plantSignIn, securityStore, signInRecord } from '../helpers/sign-in'
import { BASH_C } from '@/lib/engineer/wsl'

// Review 7b sign-in, B1 (coordinator, 13 Dec 2026): MarkOS reads Claude Code's sign-in outside the
// sandbox and keeps two fields of it. Every value here is FAKE; no test reads a real store.

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-sign-in-')))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))
const soon = () => Date.now() + 3600_000

describe('the two fields, read by code (pickSignIn)', () => {
  it('takes only the access token and when it runs out, never the refresh token or anything else', () => {
    const token = fakeToken()
    const at = soon()
    const got = pickSignIn(signInRecord(token, at))
    expect(got).toEqual({ ok: true, token, expiresAt: at })
    expect(Object.keys(got).sort()).toEqual(['expiresAt', 'ok', 'token'])
    expect(JSON.stringify(got)).not.toContain('REFRESH')
  })

  it('any other shape, a missing field or a doubtful value fails closed, saying nothing of the text', () => {
    const token = fakeToken()
    const bad = [
      '', 'not json', `{"claudeAiOauth": "${token}"`, 'null', '[]', '{}',
      JSON.stringify({ claudeAiOauth: null }),
      JSON.stringify({ claudeAiOauth: { accessToken: token } }),
      JSON.stringify({ claudeAiOauth: { expiresAt: soon() } }),
      JSON.stringify({ accessToken: token, expiresAt: soon() }),
      signInRecord(token, Math.floor(soon() / 1000)), // seconds, not milliseconds
      signInRecord(token, soon() + 0.5),
      JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt: String(soon()) } }),
      signInRecord('short', soon()),
      signInRecord(`${token} with space`, soon()),
      signInRecord(`${token}\n`, soon()),
      signInRecord('x'.repeat(4097), soon()),
    ]
    for (const raw of bad) {
      const got = pickSignIn(raw)
      expect(got, raw.slice(0, 60)).toEqual({ ok: false })
    }
  })

  it('the line it fails with names no value', () => {
    expect(SIGN_IN_UNREADABLE).toBe('MarkOS couldn’t read Claude Code’s sign-in. Run `claude` once in Terminal, then Try again.')
    expect(SIGN_IN_VAR).toBe('CLAUDE_CODE_OAUTH_TOKEN')
  })
})

describe('inside WSL2: the same rules, as the node script the distro runs (SIGN_IN_JS)', () => {
  const run = (mode: string, file: string) => spawnSync(process.execPath, ['-e', SIGN_IN_JS, mode, file], { encoding: 'utf8' })
  it('agrees with pickSignIn on every sample; prints only expiresAt (expiry) or the token alone (token); else nothing, exit 3', () => {
    const token = fakeToken()
    const at = soon()
    const samples = ['not json', signInRecord(token, at), signInRecord(token, Math.floor(at / 1000)), JSON.stringify({ claudeAiOauth: { accessToken: token } }), signInRecord('short', at), signInRecord(`${token} x`, at)]
    samples.forEach((raw, i) => {
      const f = path.join(tmp, `js-${i}.json`)
      fs.writeFileSync(f, raw)
      const want = pickSignIn(raw)
      const e = run('expiry', f)
      const t = run('token', f)
      if (want.ok) {
        expect(e.status).toBe(0)
        expect(e.stdout).toBe(`${JSON.stringify({ expiresAt: at })}\n`)
        expect(e.stdout).not.toContain(token)
        expect(t.status).toBe(0)
        expect(t.stdout).toBe(token)
      } else {
        for (const r of [e, t]) { expect(r.status, raw).toBe(3); expect(r.stdout).toBe(''); expect(r.stderr).toBe('') }
      }
    })
    // A folder, a missing file, an unknown mode: nothing printed, exit 3.
    expect(run('expiry', tmp).status).toBe(3)
    expect(run('expiry', path.join(tmp, 'nope.json')).status).toBe(3)
    const ok = path.join(tmp, 'js-1.json')
    expect(run('everything', ok)).toMatchObject({ status: 3, stdout: '' })
  })
})

// The launcher between the wrapper and bubblewrap, run with the real bash (Mac and Linux): the
// token reaches the next program on descriptor 3 alone, never its argv or its environment.
describe.skipIf(process.platform === 'win32')('the round’s launcher inside WSL2 (AGENT_SH), with the real bash', () => {
  // A home whose startup files print, as on GitHub's Apple-silicon Macs (mac-arm run 49285506347):
  // MarkOS's bash never reads them, so nothing of theirs reaches the round's output.
  const noisyHome = path.join(tmp, 'noisy-home')
  fs.mkdirSync(noisyHome, { recursive: true })
  for (const f of ['.bashrc', '.bash_profile', '.profile']) fs.writeFileSync(path.join(noisyHome, f), 'echo FROM_STARTUP_FILE; echo FROM_STARTUP_FILE >&2\n')
  // Stands in for bubblewrap: reports what it got on descriptor 3, its argv and its environment, as hashes.
  const checker = `const fs=require('fs'),c=require('crypto');const h=s=>c.createHash('sha256').update(s).digest('hex');let fd3='';try{fd3=fs.readFileSync(3).toString('utf8')}catch(e){fd3='ERR:'+e.code}
process.stdout.write(JSON.stringify({fd3:h(fd3),argv:h(process.argv.join('\\0')),argvText:process.argv.slice(1).join(' '),envHas:Object.keys(process.env).filter(k=>k.includes('OAUTH')),stdin:fs.readFileSync(0).toString('utf8')}))`
  const launch = (file: string, stdin = '') => spawnSync(BASH_C[0], [...BASH_C.slice(1), AGENT_SH, 'markos-agent', process.execPath, SIGN_IN_JS, file, process.execPath, '-e', checker, '--', '--args', '3'], { encoding: 'utf8', input: stdin, env: { PATH: '/usr/bin:/bin', HOME: noisyHome } as unknown as NodeJS.ProcessEnv })
  const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex')

  it('hands `--setenv CLAUDE_CODE_OAUTH_TOKEN <token>` to the next program on descriptor 3; its argv and environment never hold it; stdin stays the prompt', () => {
    const token = fakeToken()
    const f = path.join(tmp, 'launch-ok.json')
    fs.writeFileSync(f, signInRecord(token, soon()))
    const r = launch(f, 'the prompt')
    expect(r.status).toBe(0)
    expect(r.stderr).toBe('')
    const got = JSON.parse(r.stdout) as { fd3: string; argv: string; argvText: string; envHas: string[]; stdin: string }
    expect(got.fd3).toBe(sha(`--setenv\0${SIGN_IN_VAR}\0${token}\0`))
    expect(got.argvText).not.toContain(token)
    expect(got.argvText).toContain('--args 3')
    expect(got.envHas).toEqual([])
    expect(got.stdin).toBe('the prompt')
    expect(r.stdout).not.toContain(token)
  })

  it('a missing file, another shape or a bad token: exit 86, nothing said, nothing started', () => {
    const token = fakeToken()
    for (const [name, raw] of [['missing', null], ['shape', JSON.stringify({ claudeAiOauth: { accessToken: token } })], ['bad', signInRecord(`${token} x`, soon())]] as const) {
      const f = path.join(tmp, `launch-${name}.json`)
      if (raw !== null) fs.writeFileSync(f, raw)
      const r = launch(f)
      expect(r.status, name).toBe(AGENT_SH_UNREADABLE)
      expect(r.stdout).toBe('')
      expect(r.stderr).toBe('')
    }
  })
})

describe('a Mac: the Keychain item through `security`, outside the sandbox (here the stand-in)', () => {
  it('asks for exactly Claude Code’s item, its secret on stdout; keeps the two fields', async () => {
    const { token, expiresAt } = plantSignIn()
    expect(await readMacSignIn()).toEqual({ ok: true, token, expiresAt })
    const argv = JSON.parse(fs.readFileSync(path.join(path.dirname(securityStore()), 'argv.json'), 'utf8'))
    expect(argv).toEqual(['find-generic-password', '-s', 'Claude Code-credentials', '-w'])
    expect([...SECURITY_ARGS]).toEqual(argv)
    expect(KEYCHAIN_SERVICE).toBe('Claude Code-credentials')
  })

  it('a failed `security` (no such item: 44), another shape, or too much output fails closed', async () => {
    const exitFile = path.join(path.dirname(securityStore()), 'exit.txt')
    fs.writeFileSync(exitFile, '44')
    try { expect(await readMacSignIn()).toEqual({ ok: false }) } finally { fs.rmSync(exitFile) }
    plantSignIn({ raw: 'nonsense' })
    expect(await readMacSignIn()).toEqual({ ok: false })
    plantSignIn({ raw: signInRecord(fakeToken(), soon(), { pad: 'x'.repeat(70_000) }) })
    expect(await readMacSignIn()).toEqual({ ok: false })
    plantSignIn()
  })

  it('the tests never reach the real one: with no stand-in, nothing starts and it fails closed; the stand-in is refused outside the tests', async () => {
    const saved = process.env.MARKOS_SECURITY_BIN
    delete process.env.MARKOS_SECURITY_BIN
    try {
      expect(securityBin()).toBe(SECURITY)
      expect(await readMacSignIn()).toEqual({ ok: false })
    } finally { process.env.MARKOS_SECURITY_BIN = saved }
    expect(() => securityBin({ MARKOS_SECURITY_BIN: '/x/fake.mjs' })).toThrow(/tests only/)
  })
})

describe('Linux: <HOME>/.claude/.credentials.json, outside bubblewrap', () => {
  it('reads the file under the HOME it is given; a folder, a missing or a huge file fails closed', () => {
    const { token, expiresAt } = plantSignIn()
    expect(readLinuxSignIn(process.env.HOME)).toEqual({ ok: true, token, expiresAt })
    const h = path.join(tmp, 'home-dir')
    fs.mkdirSync(path.join(linuxStore(h)), { recursive: true })
    expect(readLinuxSignIn(h)).toEqual({ ok: false })
    expect(readLinuxSignIn(path.join(tmp, 'nobody'))).toEqual({ ok: false })
    expect(readLinuxSignIn(undefined)).toEqual({ ok: false })
    const big = path.join(tmp, 'home-big')
    fs.mkdirSync(path.dirname(linuxStore(big)), { recursive: true })
    fs.writeFileSync(linuxStore(big), signInRecord(fakeToken(), soon(), { pad: 'x'.repeat(70_000) }))
    expect(readLinuxSignIn(big)).toEqual({ ok: false })
  })

  it('the tests never read your account’s own file', () => {
    expect(readLinuxSignIn(os.userInfo().homedir)).toEqual({ ok: false })
  })
})
