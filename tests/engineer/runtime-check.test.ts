import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CHECK_LABELS, failingText, gatherRuntime, judgeRuntime, KEY_AUTH, managedSettingsFiles, managedSettingsProblems, PLAN_AUTH, readManaged, runtimeCheck, withTimeout, type RuntimeInputs } from '@/lib/engineer/runtime-check'
import { MIN_CLAUDE_CODE } from '@/lib/engineer/args'
import { FIX_BWRAP, FIX_TOOLCHAIN, FIX_USERNS, FIX_WINDOWS } from '@/lib/engineer/sandbox'
import { problems } from '../ui/plain-words'

// Slice 7b-1 (D89): the five lines that gate Approve on the AI Engineer's card. judgeRuntime is pure,
// so every line, Windows' "needs WSL2" included, is checked on every OS; on windows-latest the real
// check runs too and says needs WSL2.

const ready: RuntimeInputs = {
  platform: 'darwin',
  claude: { installed: true, version: `${MIN_CLAUDE_CODE} (Claude Code)`, loggedIn: true, method: 'claude.ai' },
  walls: { ok: true },
  repo: { product: 'TEST product', repo: 'acme/app' },
  managed: { files: [], problems: [] },
}
const failing = (i: RuntimeInputs) => judgeRuntime(i).lines.filter(l => !l.ok).map(l => l.key)

describe('judgeRuntime: each line, judged by code (pure)', () => {
  it('everything in place passes all five, in order', () => {
    const r = judgeRuntime(ready)
    expect(r.ok).toBe(true)
    expect(r.lines.map(l => l.key)).toEqual(['claude', 'walls', 'repo', 'windows', 'settings'])
    expect(r.lines.map(l => l.label)).toEqual(Object.values(CHECK_LABELS))
  })

  it('Claude Code: missing, unreadable version, older, not signed in, an API key, an unknown sign-in', () => {
    const c = (claude: Partial<RuntimeInputs['claude']>) => judgeRuntime({ ...ready, claude: { ...ready.claude, ...claude } }).lines[0]
    expect(c({ installed: false }).reason).toMatch(/isn’t installed/)
    expect(c({ version: 'garbage' }).reason).toMatch(/couldn’t read Claude Code’s version/)
    expect(c({ version: null }).ok).toBe(false)
    expect(c({ version: '2.1.301 (Claude Code)' }).reason).toMatch(/2\.1\.301 is older than 2\.1\.302/)
    expect(c({ version: '2.2.0' }).ok).toBe(true)
    expect(c({ loggedIn: false }).reason).toMatch(/isn’t signed in/)
    for (const m of ['apiKey', 'api_key', 'console', 'bedrock', 'vertex', 'foundry', 'third_party']) expect(c({ method: m }).reason, m).toMatch(/API key/)
    for (const m of ['claude.ai', 'claudeai', 'oauth', 'oauth_token', 'subscription']) expect(c({ method: m }).ok, m).toBe(true)
    expect(c({ method: 'something-new' }).reason).toMatch(/couldn’t tell how Claude Code is signed in \(“something-new”\)/)
    expect(c({ method: null }).ok).toBe(false)
    expect(PLAN_AUTH.test('apiKey')).toBe(false)
    expect(KEY_AUTH.test('claude.ai')).toBe(false)
  })

  it('the walls: each probe failure says what to do', () => {
    const w = (message: string, platform = 'linux') => judgeRuntime({ ...ready, platform, walls: { ok: false, message } }).lines[1].reason
    expect(w(`x ${FIX_BWRAP} y`)).toBe(FIX_BWRAP)
    expect(w(`x ${FIX_USERNS}`)).toMatch(/user namespaces/)
    expect(w(`${FIX_TOOLCHAIN}`)).toBe(FIX_TOOLCHAIN)
    expect(w('anything', 'darwin')).toMatch(/This Mac’s walls/)
    expect(w('anything')).toMatch(/walls for the tests didn’t hold/)
  })

  it('a product whose code folder is on GitHub', () => {
    expect(failing({ ...ready, repo: null })).toEqual(['repo'])
  })

  it('on Windows, the walls and the Windows line both say "Needs WSL2"; nothing else does', () => {
    const r = judgeRuntime({ ...ready, platform: 'win32', walls: { ok: false, message: FIX_WINDOWS } })
    expect(r.ok).toBe(false)
    expect(r.lines.filter(l => !l.ok).map(l => [l.key, l.reason!.startsWith('Needs WSL2')])).toEqual([['walls', true], ['windows', true]])
    // Even a probe that somehow passed on Windows leaves the WSL2 line failing until 7b-4.
    expect(failing({ ...ready, platform: 'win32' })).toEqual(['windows'])
    expect(failing({ ...ready, platform: 'linux' })).toEqual([])
  })

  it('managed settings that reach wider fail the last line, naming the file', () => {
    const r = judgeRuntime({ ...ready, managed: { files: ['/etc/claude-code/managed-settings.json'], problems: ['allow 2 tool rules'] } })
    expect(r.lines[4].reason).toMatch(/\(\/etc\/claude-code\/managed-settings\.json\) allow 2 tool rules/)
    expect(failingText(r)).toBe(r.lines[4].reason)
  })

  it('the five labels and every reason are plain words (no banned words on screen)', () => {
    const texts = [
      ...Object.values(CHECK_LABELS),
      ...judgeRuntime({ platform: 'win32', claude: { installed: false, version: null, loggedIn: false, method: null }, walls: { ok: false, message: FIX_WINDOWS }, repo: null, managed: { files: [], problems: ['run hooks'] } }).lines.map(l => l.reason ?? ''),
      ...judgeRuntime({ ...ready, platform: 'darwin', walls: { ok: false, message: 'x' }, claude: { ...ready.claude, method: 'apiKey' } }).lines.map(l => l.reason ?? ''),
    ]
    for (const t of texts) expect(problems(t), t).toEqual([])
    // And none of the plan's other words a founder doesn't need (copy rules).
    for (const t of texts) expect(t, t).not.toMatch(/\b(worktree|clone|sandbox-exec|bwrap|diff|token)\b/i)
  })
})

describe('managed settings: what reaches wider than the runner (pure)', () => {
  it('allow rules, extra working folders, a bypass mode and hooks; deny rules alone are fine; a broken file fails closed', () => {
    expect(managedSettingsProblems('{}')).toEqual([])
    expect(managedSettingsProblems(JSON.stringify({ permissions: { deny: ['Bash'] } }))).toEqual([])
    expect(managedSettingsProblems(JSON.stringify({ permissions: { allow: ['Bash(*)'] } }))).toEqual(['allow 1 tool rule'])
    expect(managedSettingsProblems(JSON.stringify({ permissions: { additionalDirectories: ['/'] } }))).toEqual(['add working folders'])
    expect(managedSettingsProblems(JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } }))).toEqual(['turn permission checks off'])
    expect(managedSettingsProblems(JSON.stringify({ hooks: { PreToolUse: [] } }))).toEqual(['run hooks'])
    // N3 (fix round 1): managed env that moves where calls go or what signs in, and a key helper.
    expect(managedSettingsProblems(JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://x.example', FOO: '1' } }))).toEqual(['set where Claude Code sends its calls or what it signs in with (ANTHROPIC_BASE_URL)'])
    expect(managedSettingsProblems(JSON.stringify({ env: { ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_USE_BEDROCK: '1' } }))[0]).toMatch(/ANTHROPIC_API_KEY, CLAUDE_CODE_USE_BEDROCK/)
    expect(managedSettingsProblems(JSON.stringify({ env: { DISABLE_TELEMETRY: '1' } }))).toEqual([])
    expect(managedSettingsProblems(JSON.stringify({ apiKeyHelper: '/usr/local/bin/key' }))).toEqual(['run a key helper (apiKeyHelper)'])
    expect(managedSettingsProblems('{ not json')).toEqual(['couldn’t be read'])
    expect(managedSettingsProblems('null')).toEqual(['couldn’t be read'])
  })

  it('N3: every file is read, not just the first found (Windows has two places); a missing one is skipped', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markos-managed-'))
    try {
      const a = path.join(dir, 'a.json'), b = path.join(dir, 'b.json'), none = path.join(dir, 'none.json')
      fs.writeFileSync(a, '{}')
      fs.writeFileSync(b, JSON.stringify({ apiKeyHelper: 'x' }))
      expect(readManaged('win32', [none, a, b])).toEqual({ files: [a, b], problems: ['run a key helper (apiKeyHelper)'] })
      expect(readManaged('win32', [none])).toEqual({ files: [], problems: [] })
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('where each OS keeps them', () => {
    expect(managedSettingsFiles('darwin')).toEqual(['/Library/Application Support/ClaudeCode/managed-settings.json'])
    expect(managedSettingsFiles('linux')).toEqual(['/etc/claude-code/managed-settings.json'])
    expect(managedSettingsFiles('win32', {})).toEqual(['C:\\Program Files\\ClaudeCode\\managed-settings.json', 'C:\\ProgramData\\ClaudeCode\\managed-settings.json'])
  })
})

describe('N4: claude auth status gets a time limit; past it the line fails closed', () => {
  it('withTimeout gives the fallback once the time passes, and the value when it comes first', async () => {
    expect(await withTimeout(new Promise<string>(() => {}), 20, 'late')).toBe('late')
    expect(await withTimeout(Promise.resolve('now'), 1000, 'late')).toBe('now')
    expect(await withTimeout(Promise.reject(new Error('x')), 1000, 'late')).toBe('late')
  })

  it('a Claude Code that never answers auth status: gatherRuntime still returns, and the Claude line says it didn’t answer', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markos-slow-claude-'))
    const stub = path.join(dir, 'slow-claude.mjs')
    // Prints a version at once; "auth status" never answers (it ends by itself after 20 s).
    fs.writeFileSync(stub, "if (process.argv.includes('--version')) { console.log('2.1.302 (Claude Code)') } else { setTimeout(() => {}, 20000) }\n")
    const saved = process.env.MARKOS_CLAUDE_BIN
    process.env.MARKOS_CLAUDE_BIN = stub
    try {
      const t0 = performance.now()
      const i = await gatherRuntime(null, 'linux', { authWaitMs: 500 })
      expect(performance.now() - t0).toBeLessThan(15_000)
      expect(i.claude).toMatchObject({ timedOut: true, loggedIn: false })
      expect(judgeRuntime({ ...i, platform: 'linux' }).lines[0].reason).toMatch(/didn’t answer when MarkOS asked how it is signed in/)
    } finally {
      if (saved === undefined) delete process.env.MARKOS_CLAUDE_BIN; else process.env.MARKOS_CLAUDE_BIN = saved
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

describe.runIf(process.platform === 'win32')('on Windows, the real check (windows-latest)', () => {
  it('reports "needs WSL2", so Approve never shows', async () => {
    const r = await runtimeCheck(null, { fresh: true })
    expect(r.ok).toBe(false)
    const win = r.lines.find(l => l.key === 'windows')!
    expect(win.ok).toBe(false)
    expect(win.reason).toMatch(/^Needs WSL2/)
    expect(r.lines.find(l => l.key === 'walls')!.reason).toMatch(/^Needs WSL2/)
  }, 120_000)
})
