import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CHECK_LABELS, failingText, gatherRuntime, gatherWsl, judgeRuntime, MIN_WSL_NODE, KEY_AUTH, managedSettingsFiles, managedSettingsProblems, PLAN_AUTH, readManaged, readManagedInWsl, runtimeCheck, withTimeout, WSL_MANAGED_FILE, type RuntimeInputs } from '@/lib/engineer/runtime-check'
import { MIN_CLAUDE_CODE } from '@/lib/engineer/args'
import { ensureProbe, FIX_BWRAP, FIX_TOOLCHAIN, FIX_USERNS, FIX_WINDOWS, FIX_WSL, forgetProbe } from '@/lib/engineer/sandbox'
import { claudeVersionText } from '@/lib/engineer/runner'
import { NO_DISTRO, PICK_DISTRO, saveWslChoice, WSL_MISSING } from '@/lib/engineer/wsl'
import { fakeWsl } from '../helpers/fake-wsl'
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

  it('7b-4 (D100), Windows: the WSL2 line fails closed for each thing missing, and passes saying what it found', () => {
    const win = { ...ready, platform: 'win32' }
    const wsl = { distro: 'Ubuntu', problem: null, missing: [] as string[], nodeMajor: 22 }
    const reason = (i: RuntimeInputs) => judgeRuntime(i).lines.find(l => l.key === 'windows')!.reason
    expect(reason({ ...win, wsl: { ...wsl, distro: null, problem: WSL_MISSING } })).toBe(`Needs WSL2: ${WSL_MISSING}`)
    expect(reason({ ...win, wsl: { ...wsl, distro: null, problem: NO_DISTRO } })).toBe(`Needs WSL2: ${NO_DISTRO}`)
    expect(reason({ ...win, wsl: { ...wsl, distro: null } })).toBe(`Needs WSL2: ${PICK_DISTRO}`)
    expect(reason({ ...win, wsl: { ...wsl, missing: ['bubblewrap', 'Node'] } })).toBe('Inside WSL2 (Ubuntu), install bubblewrap, Node.')
    expect(reason({ ...win, wsl: { ...wsl, nodeMajor: MIN_WSL_NODE - 1 } })).toBe(`Inside WSL2 (Ubuntu), Node ${MIN_WSL_NODE - 1} is older than ${MIN_WSL_NODE}. Update Node there.`)
    expect(reason({ ...win, wsl: { ...wsl, nodeMajor: null } })).toMatch(/Node \? is older/)
    const ok = judgeRuntime({ ...win, wsl })
    expect(ok.ok).toBe(true)
    expect(ok.lines.find(l => l.key === 'windows')!.label).toBe('WSL2 · Ubuntu: Claude Code signed in · git · bubblewrap · Node 22')
    // The walls inside WSL2 name what to fix there.
    const walls = (message: string) => judgeRuntime({ ...win, wsl, walls: { ok: false, message } }).lines.find(l => l.key === 'walls')!.reason
    expect(walls(`The sandbox didn’t run the probe. ${FIX_WSL}`)).toBe(FIX_WSL)
    expect(walls(`x ${FIX_TOOLCHAIN}`)).toBe(FIX_TOOLCHAIN)
    expect(walls('The sandbox let through: agent: exec /mnt/c/Windows/System32/cmd.exe (open:ran).')).toMatch(/inside WSL2/)
    expect(problems(ok.lines.map(l => l.label).join(' '))).toEqual([])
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
    // Review 7b-4, W2: on Windows the version is read from the Claude Code inside WSL2, so the
    // stand-in wsl.exe (every OS here, for the same path) answers --version with the same version.
    const fw = fakeWsl(fs.mkdtempSync(path.join(dir, 'wsl-')))
    fw.config({ claudeVersion: '2.1.302 (Claude Code)' })
    try {
      // The sandbox check is done first, so the 15 s below is the auth wait's alone.
      await ensureProbe(fw.engineerHome)
      expect(await claudeVersionText()).toBe('2.1.302 (Claude Code)')
      const t0 = performance.now()
      const i = await gatherRuntime(null, 'linux', { authWaitMs: 500 })
      expect(performance.now() - t0).toBeLessThan(15_000)
      expect(i.claude).toMatchObject({ timedOut: true, loggedIn: false })
      expect(i.claude.version).toBe('2.1.302 (Claude Code)')
      expect(judgeRuntime({ ...i, platform: 'linux' }).lines[0].reason).toMatch(/didn’t answer when MarkOS asked how it is signed in/)
    } finally {
      fw.restore()
      forgetProbe()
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

// 7b-4 (D100): what the check reads from wsl.exe, through the stand-in on every OS (it checks MarkOS's
// handling of wsl.exe's answers, not WSL). No wsl.exe, a failing one, and no distro all fail closed.
describe('the WSL2 line from what wsl.exe answers (the stand-in), on every OS', () => {
  it('no wsl.exe, no distro, only WSL1, none picked, and a picked one gone each fail closed; a picked WSL2 distro with its tools passes', async () => {
    const fw = fakeWsl(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-rc-wsl-')))
    const judged = async () => judgeRuntime({ ...ready, platform: 'win32', wsl: await gatherWsl() }).lines.find(l => l.key === 'windows')!
    try {
      const saved = process.env.MARKOS_WSL_BIN
      process.env.MARKOS_WSL_BIN = path.join(fw.bin, 'no-such-wsl.exe')
      expect((await judged()).reason).toBe(`Needs WSL2: ${WSL_MISSING}`)
      process.env.MARKOS_WSL_BIN = saved
      fw.config({ distros: [] })
      expect((await judged()).reason).toBe(`Needs WSL2: ${NO_DISTRO}`)
      fw.config({ distros: [{ name: 'Legacy', version: 1 }] })
      expect((await judged()).reason).toBe(`Needs WSL2: ${NO_DISTRO}`)
      fw.config({ distros: [{ name: 'Ubuntu', version: 2, default: true }] })
      expect((await judged()).reason).toBe(`Needs WSL2: ${PICK_DISTRO}`)
      saveWslChoice({ distro: 'Gone', home: '/home/tester' })
      expect((await judged()).reason).toMatch(/^Needs WSL2: The distro picked for the AI Engineer \(Gone\) isn’t installed any more\./)
      saveWslChoice({ distro: 'Ubuntu', home: '/home/tester' })
      const ok = await judged()
      expect(ok.reason).toBeNull()
      expect(ok.label).toBe(`WSL2 · Ubuntu: Claude Code signed in · git · bubblewrap · Node ${process.versions.node.split('.')[0]}`)
      fw.config({ tools: { claude: null, git: '/usr/bin/git', node: '/usr/bin/node', bash: '/bin/bash', setsid: '/usr/bin/setsid', timeout: '/usr/bin/timeout' } })
      expect((await judged()).reason).toBe('Inside WSL2 (Ubuntu), install Claude Code, bubblewrap.')
    } finally {
      fw.restore()
      fs.rmSync(path.join(process.env.MARKOS_HOME!, 'engineer-wsl.json'), { force: true })
    }
  }, 60_000)
})

// Review 7b-4, S4: on Windows the Claude Code that runs is the one inside WSL2, so check 5 reads
// the distro's managed settings (through the stand-in here), never the Windows Claude Code's.
describe('the admin-settings line on Windows reads the distro’s file (the stand-in), on every OS', () => {
  it('a file inside the distro with hooks fails the line; none passes; one that can’t be read fails closed', async () => {
    const fw = fakeWsl(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-rc-managed-')))
    const file = path.join(fw.root, 'etc', 'claude-code', 'managed-settings.json')
    try {
      expect(await readManagedInWsl()).toEqual({ files: [], problems: [] })
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'x' }] }] }, env: { ANTHROPIC_BASE_URL: 'http://x' } }))
      const inputs = await gatherRuntime(null, 'win32', { authWaitMs: 20_000 })
      expect(inputs.managed.files).toEqual([`Ubuntu: ${WSL_MANAGED_FILE}`])
      expect(inputs.managed.problems).toContain('run hooks')
      expect(judgeRuntime(inputs).lines.find(l => l.key === 'settings')!.ok).toBe(false)
      fw.config({ managedFails: true })
      expect(await readManagedInWsl()).toEqual({ files: [`Ubuntu: ${WSL_MANAGED_FILE}`], problems: ['couldn’t be read'] })
      const call = fw.calls().filter(c => Array.isArray(c.argv) && (c.argv as string[]).includes('markos-managed')).pop()!
      expect((call.argv as string[]).slice(0, 7)).toEqual(['-d', 'Ubuntu', '--cd', '/', '--exec', '/bin/sh', '-c'])
    } finally {
      fw.restore()
    }
  }, 120_000)
})
