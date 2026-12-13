import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { MARKOS_PRIVATE_FILES, SECRET_FILE_GLOBS } from '@/lib/llm/providers/claude-code'
import { assertNoGatewayCall, generateText } from '@/lib/company/llm'
import { withItem } from '@/lib/company/item-scope'
import { seatOfRow, SeatOff, stopSeatWork } from '@/lib/company/seat-of'
import { holdsSecret } from '@/lib/company/secret-scan'
import { stopAllCalls } from '@/lib/utils/jobs'
import { supportDir } from '@/lib/utils/app-dirs'
import { engineerArgs, ENGINEER_TOOLS, FLAGS_AT_MIN, HOME_CREDENTIALS, MAX_TURNS, MIN_CLAUDE_CODE, SETTING_SOURCES, versionAtLeast } from '@/lib/engineer/args'
import { ENGINEER_ENV_KEYS, ENGINEER_ENV_KEYS_WINDOWS, engineerEnv } from '@/lib/engineer/env'
import { lineSplitter, readRefresh, readStream, REFRESH_ARGS, REFRESH_PROMPT, relPathOf, ROUND_MS, runRound, signedOutIn, SIGN_IN_NEEDED, SIGN_IN_NO_ANSWER, SIGN_IN_RAN_OUT, type RoundInput, type RoundResult } from '@/lib/engineer/runner'
import { SIGN_IN_TOO_SHORT, SIGN_IN_UNREADABLE, SIGN_IN_VAR } from '@/lib/engineer/sign-in'
import { fakeToken, linuxStore, plantSignIn, securityStore } from '../helpers/sign-in'
import { killCommand, runPlace, sandboxKind } from '@/lib/engineer/sandbox'
import { makeCopy, writePointer, type Copy } from '@/lib/engineer/copy'
import { which } from '@/lib/engineer/toolchain'
import { readSource } from '../source'
import { budget } from '../company/timing'

// Slice 7a-3 (D92, D99): the AI Engineer's runner, with a stand-in Claude Code
// (tests/stubs/fake-claude-engineer.mjs). The argv and the environment are pure and checked on every
// OS; the process tests run inside the real sandbox on Mac and Linux and, on Windows (no sandbox
// before 7b-4), with the stand-in started directly, which is what windows-latest checks: spawning,
// a path with a space and "é", CRLF and split UTF-8, and Stop killing the tree.

const repo = path.resolve(__dirname, '../..')
const STUB = path.join(repo, 'tests', 'stubs', 'fake-claude-engineer.mjs')
/** What libuv puts into a Windows child's environment when it lacks them (none is a secret). */
const LIBUV_WINDOWS_VARS = ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'PATH', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR']

const POLLUTED: Record<string, string> = {
  // Built at run time, so no key-shaped text sits in the repo.
  ANTHROPIC_API_KEY: ['sk', 'ant', 'api03', 'polluted', '0000000000'].join('-'), ANTHROPIC_AUTH_TOKEN: 'polluted-auth', CLAUDECODE: '1', CLAUDE_CODE_X: '1',
  MARKOS_GITHUB_TOKEN: 'ghp_polluted', SUPABASE_SERVICE_ROLE_KEY: 'polluted', SSH_AUTH_SOCK: '/tmp/agent.sock', GH_TOKEN: 'polluted',
  GIT_ASKPASS: '/bin/echo', NPM_TOKEN: 'polluted', DATA_URL_ACME: 'postgres://polluted', AWS_SECRET_ACCESS_KEY: 'polluted',
  RESEND_API_KEY: 'polluted', REPLICATE_API_TOKEN: 'polluted', MARKOS_HOME_X: 'polluted', SOMETHING_PASSWORD: 'polluted',
}

describe('asks Claude Code for exactly five file tools, inside the copy (D92)', () => {
  const copy = '/Users/a/Library/Application Support/MarkOS-engineer/work/x é'
  const support = '/Users/a/Library/Application Support/MarkOS'
  const argv = engineerArgs({ copy, model: 'claude-sonnet-5-5', system: 'sys', engineerRoot: '/Users/a/Library/Application Support/MarkOS-engineer', support, home: '/Users/a', platform: 'darwin' })
  const flag = (f: string) => { const i = argv.indexOf(f); return i < 0 ? null : argv[i + 1] }

  it('--tools is exactly Read,Glob,Grep,Edit,Write: no shell, no web, no Task, no MCP', () => {
    expect(flag('--tools')).toBe('Read,Glob,Grep,Edit,Write')
    expect([...ENGINEER_TOOLS]).toEqual(['Read', 'Glob', 'Grep', 'Edit', 'Write'])
    expect(argv.join(' ')).not.toMatch(/\bBash\b|WebSearch|WebFetch|\bTask\b|mcp__/)
  })

  it('--allowedTools has only rules scoped to the copy, never a bare tool name', () => {
    const rules = flag('--allowedTools')!.split(',')
    expect(rules).toEqual(ENGINEER_TOOLS.map(t => `${t}(/${copy}/**)`))
    for (const r of rules) expect(r).toMatch(/^\w+\(\/\/.+\/\*\*\)$/)
  })

  it('--disallowedTools holds every secret glob, the copy’s .git, the Engineer’s git, MarkOS’s folder, its private files and every home credential path', () => {
    const denied = flag('--disallowedTools')!
    for (const g of SECRET_FILE_GLOBS) { expect(denied).toContain(`Read(/${copy}/${g})`); expect(denied).toContain(`Read(//${g})`) }
    for (const f of MARKOS_PRIVATE_FILES) expect(denied).toContain(`Read(/${support}/${f})`)
    for (const f of ['outside-keys.json', 'support-erased.json', 'ai-policy.json']) for (const t of ['Read', 'Edit', 'Write']) expect(denied).toContain(`${t}(/${support}/${f})`)
    for (const t of ['Read', 'Edit', 'Write']) {
      expect(denied).toContain(`${t}(/${support}/**)`)
      expect(denied).toContain(`${t}(/${copy}/.git)`)
      expect(denied).toContain(`${t}(/${copy}/.git/**)`)
      expect(denied).toContain(`${t}(//Users/a/Library/Application Support/MarkOS-engineer/git/**)`)
    }
    for (const c of HOME_CREDENTIALS) { expect(denied).toContain(`Read(//Users/a/${c})`); expect(denied).toContain(`Edit(//Users/a/${c}/**)`) }
    expect(HOME_CREDENTIALS).toEqual(expect.arrayContaining(['.ssh', '.config/gh', '.aws', '.npmrc', '.netrc', '.git-credentials', '.docker', '.kube', '.gnupg', '.config/gcloud', '.azure', '.claude/.credentials.json', 'Library/Keychains']))
  })

  // 7b fix round, E: your Keychain folder in Claude Code's own deny rules. Since review 7b sign-in
  // (B1) the OS walls refuse it in every phase too; this is the second layer, kept.
  it('E: your Keychain folder, whole, is denied to Read, Glob and Grep’s rules (Read), Edit and Write', () => {
    const denied = flag('--disallowedTools')!.split(',')
    for (const t of ['Read', 'Edit', 'Write']) for (const r of ['//Users/a/Library/Keychains', '//Users/a/Library/Keychains/**']) expect(denied).toContain(`${t}(${r})`)
  })

  it('no --add-dir, --max-turns 40, safe mode, stream-json, the settings-source flag', () => {
    expect(argv).not.toContain('--add-dir')
    expect(flag('--max-turns')).toBe('40')
    expect(MAX_TURNS).toBe(40)
    for (const f of ['-p', '--safe-mode', '--restricted', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--verbose']) expect(argv).toContain(f)
    expect(flag('--output-format')).toBe('stream-json')
    expect(flag('--permission-mode')).toBe('dontAsk')
    expect(argv).toContain('--setting-sources')
  })

  it('7b-0 (D115): the argv is pinned against the recorded Claude Code version, flag for flag', () => {
    expect(MIN_CLAUDE_CODE).toBe('2.1.302')
    // Every flag the runner passes was checked against `claude --help` of that version; a new flag
    // must be checked (and recorded in departures-7b) before it can be added here.
    const flags = argv.filter(a => /^-/.test(a))
    expect(flags).toEqual(['-p', '--output-format', '--verbose', '--no-session-persistence', '--safe-mode', '--restricted', '--strict-mcp-config',
      '--disable-slash-commands', '--permission-mode', '--model', '--max-turns', '--system-prompt', '--tools', '--allowedTools', '--disallowedTools', '--setting-sources'])
    expect(Object.keys(FLAGS_AT_MIN).sort()).toEqual([...flags].sort())
    expect(Object.entries(FLAGS_AT_MIN).filter(([, s]) => s !== 'documented').map(([f]) => f)).toEqual(['--max-turns'])
    expect(argv.slice(argv.indexOf('--setting-sources'))).toEqual(['--setting-sources', ''])
    expect(versionAtLeast('2.1.302 (Claude Code)')).toBe(true)
    expect(versionAtLeast('2.1.303 (Claude Code)')).toBe(true)
    expect(versionAtLeast('2.2.0')).toBe(true)
    expect(versionAtLeast('3.0.0')).toBe(true)
    expect(versionAtLeast('2.1.301 (Claude Code)')).toBe(false)
    expect(versionAtLeast('2.0.999')).toBe(false)
    expect(versionAtLeast('1.99.999')).toBe(false)
    expect(versionAtLeast('')).toBe(false)
    expect(versionAtLeast('Claude Code')).toBe(false)
  })

  it('on Windows the rule paths take Claude Code’s POSIX form', () => {
    const w = engineerArgs({ copy: 'C:\\Users\\a\\AppData\\Local\\MarkOS-engineer\\work\\x', model: 'm', system: 's', engineerRoot: 'C:\\Users\\a\\AppData\\Local\\MarkOS-engineer', support: 'C:\\Users\\a\\AppData\\Roaming\\MarkOS', home: 'C:\\Users\\a', platform: 'win32' })
    expect(w[w.indexOf('--allowedTools') + 1]).toContain('Read(//c/Users/a/AppData/Local/MarkOS-engineer/work/x/**)')
    expect(w[w.indexOf('--disallowedTools') + 1]).toContain('Read(//c/Users/a/.ssh/**)')
  })

  // D92 "and on WSL /mnt/**"; review 7b-4, S5: the second layer behind bubblewrap never binding /mnt.
  it('inside WSL2 your Windows drives (/mnt) are denied whole to Read, Edit and Write; natively they aren’t named', () => {
    const base = { copy: '/home/u/.local/share/markos-engineer/work/x', model: 'm', system: 's', engineerRoot: '/home/u/.local/share/markos-engineer', support: '/mnt/c/Users/a/AppData/Local/MarkOS', home: '/home/u', platform: 'linux' }
    const denied = (a: string[]) => a[a.indexOf('--disallowedTools') + 1].split(',')
    const wsl = denied(engineerArgs({ ...base, wsl: true }))
    for (const t of ['Read', 'Edit', 'Write']) for (const r of ['//mnt', '//mnt/**']) expect(wsl).toContain(`${t}(${r})`)
    expect(denied(engineerArgs(base)).filter(d => d.includes('(//mnt)') || d.includes('(//mnt/**)'))).toEqual([])
  })

  it('the runner passes it on the WSL2 route', () => {
    expect(readSource(path.resolve(__dirname, '../../lib/engineer/runner.ts'))).toMatch(/engineerArgs\(\{ copy: L\(place\.work\),[^\n]*platform: 'linux', wsl: true \}\)/)
  })
})

describe('the environment is an allowlist (D92)', () => {
  const parent = { ...POLLUTED, PATH: '/usr/bin:/somewhere/else', HOME: '/Users/a', USER: 'a', LOGNAME: 'a', LANG: 'en_US.UTF-8', SHELL: '/bin/zsh', NODE_OPTIONS: '--inspect' }

  it('a polluted parent gives only the allowlisted names, PATH fixed, TERM dumb, TMPDIR the run’s', () => {
    const env = engineerEnv(parent, { claudeBin: '/Users/a/.local/bin/claude', tmp: '/x/run/tmp', work: '/x/work/c', platform: 'darwin' })
    expect(Object.keys(env).every(k => (ENGINEER_ENV_KEYS as readonly string[]).includes(k))).toBe(true)
    for (const k of [...Object.keys(POLLUTED), 'SHELL', 'NODE_OPTIONS']) expect(env).not.toHaveProperty(k)
    expect(env.PATH).toBe('/Users/a/.local/bin:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin')
    expect(env).toMatchObject({ HOME: '/Users/a', USER: 'a', LOGNAME: 'a', LANG: 'en_US.UTF-8', TERM: 'dumb', TMPDIR: '/x/run/tmp' })
    // A git started inside never climbs out of the copy (round 1 of the 7a review).
    expect(env.GIT_CEILING_DIRECTORIES).toBe('/x/work')
  })

  // 7b fix round: Claude Code's temp is the run's own (it otherwise keeps a per-user folder under
  // /tmp, which the sandbox denies). The one CLAUDE_CODE_* name, set by code, never the parent's.
  it('CLAUDE_CODE_TMPDIR is the run’s temp, set by code: a parent’s value never passes, and it is the only CLAUDE_CODE_* name', () => {
    for (const platform of ['darwin', 'linux', 'win32']) {
      const env = engineerEnv({ ...parent, CLAUDE_CODE_TMPDIR: '/elsewhere', CLAUDE_CODE_USE_BEDROCK: '1' }, { claudeBin: '/b/claude', tmp: '/x/run/tmp', work: '/x/work/c', platform })
      expect(env.CLAUDE_CODE_TMPDIR).toBe('/x/run/tmp')
      expect(Object.keys(env).filter(k => k.startsWith('CLAUDE_CODE_'))).toEqual(['CLAUDE_CODE_TMPDIR'])
    }
    expect(engineerEnv(parent, { claudeBin: '/b/claude', tmp: '', work: '/x/work/c', platform: 'darwin' })).not.toHaveProperty('CLAUDE_CODE_TMPDIR')
  })

  // Review 7b sign-in, B1: the one exception, the round's sign-in token, is never part of the
  // allowlist: runner.ts adds it at the round's one spawn (tested below with the stand-in), so the
  // refresh call, the version check and anything else built here never get it.
  it('CLAUDE_CODE_OAUTH_TOKEN is never in the allowlist: a parent’s value never passes, on any OS', () => {
    expect(ENGINEER_ENV_KEYS as readonly string[]).not.toContain(SIGN_IN_VAR)
    for (const platform of ['darwin', 'linux', 'win32']) {
      const env = engineerEnv({ ...parent, [SIGN_IN_VAR]: 'MARKOS-FAKE-TOKEN-parent' }, { claudeBin: '/b/claude', tmp: '/x/run/tmp', work: '/x/work/c', platform })
      expect(env).not.toHaveProperty(SIGN_IN_VAR)
      expect(JSON.stringify(env)).not.toContain('MARKOS-FAKE-TOKEN')
    }
  })

  it('on Windows only the basics a process needs are added', () => {
    const env = engineerEnv({ ...parent, SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\system32\\cmd.exe', PATHEXT: '.EXE', USERPROFILE: 'C:\\Users\\a', APPDATA: 'C:\\x' }, { claudeBin: 'C:\\Users\\a\\.local\\bin\\claude.exe', tmp: 'C:\\run\\tmp', work: 'C:\\eng\\work\\c', platform: 'win32' })
    const allowed = [...ENGINEER_ENV_KEYS, ...ENGINEER_ENV_KEYS_WINDOWS] as string[]
    expect(Object.keys(env).every(k => allowed.includes(k))).toBe(true)
    expect(env).not.toHaveProperty('APPDATA')
    expect(env.TEMP).toBe('C:\\run\\tmp')
  })

  it('every name lib/llm’s childEnv strips today is absent, and a pin on its list makes this test learn a new one', () => {
    const src = readSource(path.join(repo, 'lib/llm/providers/claude-code.ts'))
    const body = src.slice(src.indexOf('function childEnv()'), src.indexOf('const EFFORT'))
    // If this fails, childEnv strips a new name: add it to POLLUTED above, then update the pin.
    expect(body).toContain("if (key === 'ANTHROPIC_API_KEY' || key === 'ANTHROPIC_AUTH_TOKEN' || key === 'CLAUDECODE' || key.startsWith('CLAUDE_CODE_')) {")
    expect(body.match(/key ===|startsWith\(/g)).toHaveLength(4)
    const env = engineerEnv(parent, { claudeBin: '/b/claude', tmp: '/t', work: '/w/c', platform: 'linux' })
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDECODE', 'CLAUDE_CODE_X']) expect(env).not.toHaveProperty(k)
  })
})

describe('the stream, read by code', () => {
  it('joins a UTF-8 character split across chunks and drops a CRLF’s CR', () => {
    const got: string[] = []
    const s = lineSplitter(l => got.push(l))
    const bytes = Buffer.from('{"a":"Café"}\r\n{"b":"✓"}\r\n{"c":1}', 'utf8')
    const cut = bytes.indexOf(Buffer.from('é')) + 1
    s.push(bytes.subarray(0, cut)); s.push(bytes.subarray(cut, cut + 14)); s.push(bytes.subarray(cut + 14)); s.end()
    expect(got).toEqual(['{"a":"Café"}', '{"b":"✓"}', '{"c":1}'])
  })

  it('tool uses keep names and paths relative to the copy; anything outside reads so', () => {
    const work = path.join(os.tmpdir(), 'copy x')
    expect(relPathOf({ file_path: path.join(work, 'src', 'a.ts') }, work)).toBe('src/a.ts')
    expect(relPathOf({ path: 'src' }, work)).toBe('src')
    expect(relPathOf({ file_path: path.join(work, '..', 'escape.txt') }, work)).toBe('(outside the copy)')
    expect(relPathOf({ pattern: 'x' }, work)).toBeNull()
    // S3 (fix round 1): Glob's pattern and Grep's glob are paths too; Grep's pattern is search text.
    expect(relPathOf({ pattern: '/etc/**' }, work, 'Glob')).toBe('(outside the copy)')
    expect(relPathOf({ pattern: '../../**/*.txt' }, work, 'Glob')).toBe('(outside the copy)')
    expect(relPathOf({ pattern: 'src/**/../../../x' }, work, 'Glob')).toBe('(outside the copy)')
    expect(relPathOf({ pattern: 'src/**/*.ts' }, work, 'Glob')).toBeNull()
    expect(relPathOf({ pattern: 'x', glob: '/Users/*/.ssh/*' }, work, 'Grep')).toBe('(outside the copy)')
    expect(relPathOf({ pattern: 'x', path: 'src', glob: '../*.txt' }, work, 'Grep')).toBe('(outside the copy)')
    expect(relPathOf({ pattern: '../..', path: 'src' }, work, 'Grep')).toBe('src')
    expect(relPathOf({ pattern: '/etc/**' }, work)).toBeNull()
    const r = readStream([{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: path.join(work, 'b.ts'), old_string: 'SECRET TEXT' } }] } }, { type: 'result', result: 'ok', num_turns: 2 }], work)
    expect(r.toolUses).toEqual([{ name: 'Edit', relPath: 'b.ts', ok: null, denied: false }])
    expect(r.numTurns).toBe(2)
  })

  it('7b-1: each tool use gets ok from its tool_result (matched by id); a Glob or Grep with no path, or a relative one, is inside the copy', () => {
    const work = path.join(os.tmpdir(), 'copy x')
    const use = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
    const answer = (id: string, isError?: boolean) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x', ...(isError === undefined ? {} : { is_error: isError }) }] } })
    const r = readStream([
      use('a', 'Glob', { pattern: '**/*.js' }), answer('a'),
      use('b', 'Grep', { pattern: 'sum' }), answer('b', false),
      use('c', 'Read', { file_path: 'src/sum.js' }), answer('c'),
      use('d', 'Read', { file_path: path.join(work, '..', 'outside.txt') }), answer('d', true),
      use('e', 'Grep', { pattern: 'x', path: '/etc' }),
      answer('nobody', false),
      { type: 'result', result: 'ok', num_turns: 4 },
    ] as never, work)
    expect(r.toolUses).toEqual([
      { name: 'Glob', relPath: null, ok: true, denied: false },
      { name: 'Grep', relPath: null, ok: true, denied: false },
      { name: 'Read', relPath: 'src/sum.js', ok: true, denied: false },
      { name: 'Read', relPath: '(outside the copy)', ok: false, denied: false },
      { name: 'Grep', relPath: '(outside the copy)', ok: null, denied: false },
    ])
  })

  // Review 7b sign-in, S4: the result's permission_denials, matched by tool_use_id when there, else by
  // tool name and path (a real result showed [tool_name, tool_input.file_path]).
  it('S4: a use listed in the result’s permission_denials is denied, by id or by tool and path; nothing else is', () => {
    const work = path.join(os.tmpdir(), 'copy x')
    const out = path.join(work, '..', 'outside.txt')
    const use = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
    const r = readStream([
      use('a', 'Read', { file_path: out }), use('b', 'Read', { file_path: '/etc/hosts' }), use('c', 'Glob', { pattern: '*', path: '/Users/x/Library/Keychains' }), use('d', 'Read', { file_path: '/elsewhere' }),
      { type: 'result', result: 'ok', permission_denials: [{ tool_name: 'Read', tool_use_id: 'a', tool_input: { file_path: out } }, { tool_name: 'Read', tool_input: { file_path: '/etc/hosts' } }, { tool_name: 'Glob', tool_input: { pattern: '*', path: '/Users/x/Library/Keychains' } }, { tool_name: 'Read', tool_use_id: 'zzz', tool_input: { file_path: '/elsewhere' } }] },
    ] as never, work)
    expect(r.toolUses.map(u => u.denied)).toEqual([true, true, true, false])
    expect(readStream([use('a', 'Read', { file_path: out }), { type: 'result', result: 'ok' }] as never, work).toolUses[0].denied).toBe(false)
  })

  it('Stop on Windows kills the tree: taskkill /PID <pid> /T /F; elsewhere the process group', () => {
    // Review 7b-4, N2: by its System32 path, never looked up.
    expect(killCommand(4242, 'win32')).toEqual({ file: path.win32.join(process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows', 'System32', 'taskkill.exe'), args: ['/PID', '4242', '/T', '/F'] })
    expect(killCommand(4242, 'darwin')).toBeNull()
    expect(killCommand(4242, 'linux')).toBeNull()
  })

  it('a call in the Engineer’s run is the Engineer’s (seatOfRow)', () => {
    expect(seatOfRow('cto', 'ai_engineer')).toBe('ai_engineer')
    expect(seatOfRow('cto', null)).toBe('cto')
  })
})

// 7b fix round, B: one sign-in call outside the sandbox before each round (Claude Code can't write its
// refreshed sign-in inside), and C: a sign-in that runs out mid-round, read from the stream's fields.
describe('the sign-in refresh before the round, and a sign-in that runs out during it', () => {
  it('B: the refresh call is fixed: one turn, no tools, haiku, nothing saved, no settings, MCP, customizations or slash commands of yours, restricted, one JSON result', () => {
    // Review 7b sign-in, S3: --safe-mode, --restricted and --disable-slash-commands, as the round has.
    expect([...REFRESH_ARGS]).toEqual(['-p', REFRESH_PROMPT, '--output-format', 'json', '--tools', '', '--max-turns', '1', '--model', 'haiku', '--no-session-persistence', ...SETTING_SOURCES, '--strict-mcp-config', '--safe-mode', '--restricted', '--disable-slash-commands'])
    expect(REFRESH_PROMPT).toBe('Reply with the single word OK')
    for (const f of REFRESH_ARGS.filter(a => a.startsWith('-'))) expect(FLAGS_AT_MIN[f], f).toBeDefined()
  })

  it('B: its output, read by code: ok only for a non-error result with exit 0; not signed in, a 401, the plan’s limit, no answer and anything else are named', () => {
    const res = (x: Record<string, unknown>) => JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, total_cost_usd: 0.0006, usage: { input_tokens: 10, output_tokens: 2 }, ...x })
    expect(readRefresh({ code: 0, stdout: res({ is_error: false, result: 'OK' }), timedOut: false })).toEqual({ ok: true, costUsd: 0.0006, usage: { inputTokens: 10, outputTokens: 2 } })
    expect(readRefresh({ code: 1, stdout: res({ is_error: true, result: 'Not logged in · Please run /login' }), timedOut: false })).toMatchObject({ ok: false, end: 'failed', error: SIGN_IN_NEEDED })
    expect(readRefresh({ code: 1, stdout: res({ is_error: true, result: 'whatever', api_error_status: 401 }), timedOut: false })).toMatchObject({ ok: false, end: 'failed', error: SIGN_IN_NEEDED })
    expect(readRefresh({ code: 1, stdout: res({ is_error: true, result: 'You’ve hit your limit · resets 3am' }), timedOut: false })).toMatchObject({ ok: false, end: 'plan_limit' })
    expect(readRefresh({ code: null, stdout: '', timedOut: true })).toMatchObject({ ok: false, end: 'failed', error: SIGN_IN_NO_ANSWER })
    // A non-error result with a failing exit, or no result at all, is never a pass.
    expect(readRefresh({ code: 1, stdout: res({ is_error: false, result: 'OK' }), timedOut: false }).ok).toBe(false)
    expect(readRefresh({ code: 0, stdout: 'OK', timedOut: false })).toMatchObject({ ok: false, end: 'failed' })
  })

  // Review 7b sign-in, S5: read from the stream's fields, each alone (the source-regex pin is gone;
  // the stand-in rounds below go through runRound). The authentication_failed shape, with
  // api_error_status null, is what the real Claude Code printed; the 401 shape is still assumed.
  it('C: either field alone says the sign-in failed; the text alone never does', () => {
    const assistantError = { type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Failed to authenticate.' }] } }
    const result = (x: Record<string, unknown>) => ({ type: 'result', subtype: 'success', is_error: true, result: 'x', ...x })
    expect(signedOutIn([assistantError, result({ api_error_status: null })] as never)).toBe(true)
    expect(signedOutIn([result({ api_error_status: 401 })] as never)).toBe(true)
    expect(signedOutIn([assistantError] as never)).toBe(true)
    expect(signedOutIn([result({ api_error_status: null, result: 'Failed to authenticate. API Error: 401 OAuth access token has expired' })] as never)).toBe(false)
    expect(signedOutIn([{ type: 'assistant', error: 'rate_limit' }, result({ api_error_status: 429 })] as never)).toBe(false)
    expect(SIGN_IN_RAN_OUT).toBe('Claude Code’s sign-in ran out during the round. Try again.')
  })
})

describe('no gateway call runs inside the Engineer’s scope (D90)', () => {
  const scope = { taskId: null, seat: 'ai_engineer', runId: '00000000-0000-0000-0000-000000000000' }
  it('generateText inside an ai_engineer item scope throws before anything starts', async () => {
    expect(() => assertNoGatewayCall()).not.toThrow()
    await expect(withItem(scope, async () => assertNoGatewayCall())).rejects.toThrow(/Engineer/)
    await expect(withItem(scope, () => generateText({ agent: 'cto' }, { system: 's', prompt: 'p', purpose: 'test' }))).rejects.toThrow(/Engineer/)
  })
})

// ---- the process ----------------------------------------------------------------------------

// The real OS sandbox runs here (Mac, Linux); on Windows it is inside WSL2, which these tests don't have.
const sandboxed = ['mac', 'linux'].includes(sandboxKind(process.platform))
const noSandbox = process.platform === 'linux' && !which('bwrap') && !process.env.CI ? 'bubblewrap is not installed (CI installs it)' : ''
const hashDir = (dir: string) => {
  const h = crypto.createHash('sha256')
  const walk = (d: string) => { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n); const st = fs.lstatSync(p); h.update(path.relative(dir, p)); if (st.isDirectory()) walk(p); else h.update(fs.readFileSync(p)) } }
  walk(dir)
  return h.digest('hex')
}

describe.skipIf(!!noSandbox)(`the runner, with the stand-in${noSandbox ? ` (skipped: ${noSandbox})` : ''}`, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-runner-')))
  const root = path.join(tmp, 'engineer home é')
  const saved = { bin: process.env.MARKOS_CLAUDE_BIN, home: process.env.MARKOS_ENGINEER_HOME }
  let productId = ''
  let runId = ''
  let n = 0

  /** A fresh copy folder: root/work/<id>, with a README. */
  function freshCopy(): { id: string; work: string } {
    const id = `round-${process.pid}-${++n}`
    const work = path.join(root, 'work', id)
    fs.mkdirSync(path.join(work, 'src'), { recursive: true })
    fs.writeFileSync(path.join(work, 'README.md'), '# fixture\n')
    return { id, work }
  }
  const round = (copy: { id: string; work: string }, cfg: Record<string, unknown>, extra: Partial<RoundInput> = {}): Promise<RoundResult> =>
    runRound({ copy, prompt: JSON.stringify(cfg), model: 'claude-sonnet-5-5', system: 'You are the AI Engineer.', runId, productId, root, directForTests: true, timeoutMs: 60_000, ...extra })
  const recordOf = (copy: { id: string; work: string }) => JSON.parse(fs.readFileSync(path.join(runPlace(copy, root, 'agent').tmp, 'engineer-record.json'), 'utf8')) as { args: string[]; cwd: string; envNames: string[] }
  // The stand-in's child and grandchild each rewrite a heartbeat file every 100 ms. Judged by this
  // computer: under bubblewrap their pids are the sandbox's own, so a pid check would see nothing.
  const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
  const beats = (copy: { id: string; work: string }) => {
    const tmp = runPlace(copy, root, 'agent').tmp
    // Each beat rewrites the file, which truncates it first: a read can land in between and see it
    // empty (a Linux rehearsal of CI once read 0 right after 2). So an empty read is tried again.
    const read = (n: string) => {
      for (let i = 0; i < 20; i++) { try { const v = Number(readSource(path.join(tmp, `heartbeat-${n}`))); if (v) return v } catch { /* not there yet */ } }
      return 0
    }
    return { child: read('child'), grandchild: read('grandchild') }
  }
  /** Both are beating (each beat advances), so Stop has something to stop. */
  async function beating(copy: { id: string; work: string }) {
    const until = performance.now() + budget(20_000)
    let first = beats(copy)
    while ((first.child < 2 || first.grandchild < 2) && performance.now() < until) { await wait(100); first = beats(copy) }
    await wait(400)
    const next = beats(copy)
    expect(next.child).toBeGreaterThan(first.child)
    expect(next.grandchild).toBeGreaterThan(first.grandchild)
  }
  /** Neither beats any more: the child and the grandchild are both gone. */
  async function gone(copy: { id: string; work: string }) {
    await wait(budget(500))
    const a = beats(copy)
    await wait(budget(700))
    expect(beats(copy)).toEqual(a)
  }

  beforeAll(async () => {
    process.env.MARKOS_CLAUDE_BIN = STUB
    process.env.MARKOS_ENGINEER_HOME = root
    fs.mkdirSync(root, { recursive: true })
    const { data, error } = await db().from('products').insert({ name: 'TEST: engineer runner', url: 'https://runner.example.test' }).select('id').single()
    if (error) throw error
    productId = data.id
    // A round belongs to the hired AI Engineer, and starts only while it is on (fix round 1, S2).
    await db().from('seats').delete().eq('key', 'ai_engineer')
    const seat = await db().from('seats').insert({ key: 'ai_engineer', name: 'AI Engineer', title: 'TEST', runs_as: 'cto', reports_to: 'cto', owns: [], capabilities: ['code'], level: 'L2', status: 'active', origin: 'founder', created_at: new Date().toISOString() })
    if (seat.error) throw seat.error
    const run = await db().from('agent_runs').insert({ product_id: productId, run_type: 'engineer' }).select('id').single()
    if (run.error) throw run.error
    runId = run.data.id
  }, 60_000)

  afterAll(async () => {
    if (productId) await db().from('run_events').delete().eq('run_id', runId)
    if (productId) await db().from('products').delete().eq('id', productId)
    await db().from('seats').delete().eq('key', 'ai_engineer')
    for (const [k, v] of [['MARKOS_CLAUDE_BIN', saved.bin], ['MARKOS_ENGINEER_HOME', saved.home]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('the stand-in sees only the allowlisted names, in the copy, with D92’s argv', async () => {
    const before = { ...process.env }
    Object.assign(process.env, POLLUTED)
    const copy = freshCopy()
    let r: RoundResult
    try { r = await round(copy, { mode: 'default' }) } finally { for (const k of Object.keys(POLLUTED)) if (!(k in before)) delete process.env[k]; else process.env[k] = before[k] }
    expect(r.end).toBe('done')
    const rec = recordOf(copy)
    // On Windows, libuv adds a fixed set to any child environment that lacks them (required_vars in
    // its src/win/process.c), and names there are case-insensitive.
    // Review 7b sign-in: inside the real sandbox the round's Claude Code also gets its sign-in token.
    const allowed = [...ENGINEER_ENV_KEYS, ...(sandboxed ? [SIGN_IN_VAR] : []), ...(process.platform === 'win32' ? [...ENGINEER_ENV_KEYS_WINDOWS, ...LIBUV_WINDOWS_VARS] : [])].map(k => k.toUpperCase())
    // bubblewrap and sandbox-exec add nothing of theirs worth naming; anything else is a leak.
    expect(rec.envNames.filter(k => !allowed.includes(k.toUpperCase()) && k !== 'PWD' && k !== 'SHLVL' && k !== '_')).toEqual([])
    for (const k of Object.keys(POLLUTED)) expect(rec.envNames).not.toContain(k)
    // .native on both sides: Windows' temp folder can come back as a short 8.3 path (RUNNER~1) on
    // one side and the long one on the other; only the native call expands it.
    expect(fs.realpathSync.native(rec.cwd)).toBe(fs.realpathSync.native(copy.work))
    expect(rec.args[rec.args.indexOf('--tools') + 1]).toBe('Read,Glob,Grep,Edit,Write')
    expect(rec.args).not.toContain('--add-dir')
  }, 120_000)

  it('S2: the AI Engineer turned off before the round: Claude Code never starts (no record, no llm_calls row), and the round ends turned_off', async () => {
    await db().from('seats').update({ status: 'off' }).eq('key', 'ai_engineer')
    try {
      const copy = freshCopy()
      const r = await round(copy, { mode: 'default' })
      expect(r.end).toBe('turned_off')
      expect(fs.existsSync(path.join(runPlace(copy, root, 'agent').tmp, 'engineer-record.json'))).toBe(false)
      const { data } = await db().from('llm_calls').select('id').eq('run_id', runId).eq('error', 'turned_off')
      expect(data).toEqual([])
    } finally { await db().from('seats').update({ status: 'active' }).eq('key', 'ai_engineer') }
  }, 120_000)

  it('edit: the files land in the copy; one llm_calls row (cto, engineer, claude-code, the run); run_events hold tool names and relative paths, never file text', async () => {
    const copy = freshCopy()
    const text = `export const planted = "FILE-TEXT-${crypto.randomBytes(6).toString('hex')}"\n`
    const r = await round(copy, { mode: 'edit', edits: { 'src/new é.ts': text } })
    expect(r.end).toBe('done')
    expect(readSource(path.join(copy.work, 'src', 'new é.ts'))).toBe(text)
    expect(r.toolUses).toEqual([{ name: 'Write', relPath: 'src/new é.ts', ok: null, denied: false }, { name: 'Read', relPath: 'README.md', ok: null, denied: false }, { name: 'Grep', relPath: '(outside the copy)', ok: null, denied: true }])
    expect(r.numTurns).toBe(3)
    expect(r.usage).toEqual({ inputTokens: 340, outputTokens: 120 })
    const { data: calls } = await db().from('llm_calls').select('*').eq('run_id', runId).eq('status', 'ok').eq('purpose', 'engineer')
    expect(calls!.length).toBeGreaterThanOrEqual(1)
    const call = calls!.at(-1)!
    expect(call).toMatchObject({ agent: 'cto', purpose: 'engineer', provider: 'claude-code', model: 'claude-sonnet-5-5', product_id: productId, input_tokens: 340, output_tokens: 120 })
    const { data: events } = await db().from('run_events').select('*').eq('run_id', runId).eq('seat', 'ai_engineer')
    const ev = events!.find(e => JSON.stringify(e.data).includes('new é.ts'))!
    expect(ev.kind).toBe('call')
    expect(ev.data.tools).toEqual([{ name: 'Write', path: 'src/new é.ts' }, { name: 'Read', path: 'README.md' }, { name: 'Grep', path: '(outside the copy)' }])
    expect(JSON.stringify(events)).not.toContain('FILE-TEXT-')
  }, 120_000)

  it('Stop kills the child and the grandchild, and the copy stays', async () => {
    const copy = freshCopy()
    const ac = new AbortController()
    const p = round(copy, { mode: 'hang' }, { signal: ac.signal })
    await beating(copy)
    ac.abort()
    const r = await p
    expect(r.end).toBe('stopped')
    await gone(copy)
    expect(fs.existsSync(path.join(copy.work, 'README.md'))).toBe(true)
  }, 120_000)

  it('the time limit does the same (shortened here)', async () => {
    const copy = freshCopy()
    // Long enough for the stand-in to start and beat, however slow the runner (budget()).
    const p = round(copy, { mode: 'hang' }, { timeoutMs: budget(6000) })
    await beating(copy)
    const r = await p
    expect(r.end).toBe('timeout')
    await gone(copy)
  }, 120_000)

  it('Pause (stopAllCalls) does the same', async () => {
    const copy = freshCopy()
    const p = round(copy, { mode: 'hang' })
    await beating(copy)
    expect(stopAllCalls()).toBeGreaterThanOrEqual(1)
    expect((await p).end).toBe('paused')
    await gone(copy)
  }, 120_000)

  it('Turn off of ai_engineer does the same', async () => {
    const copy = freshCopy()
    const p = round(copy, { mode: 'hang' })
    await beating(copy)
    expect(stopSeatWork('ai_engineer', new SeatOff('ai_engineer', 'The AI Engineer was turned off.'))).toBe(1)
    const r = await p
    expect(r.end).toBe('turned_off')
    expect(r.error).toBe('The AI Engineer was turned off.')
    await gone(copy)
  }, 120_000)

  it('leak: the stored and returned text has the key hidden', async () => {
    const plant = `ghp_${crypto.randomBytes(20).toString('hex')}`
    const r = await round(freshCopy(), { mode: 'leak', plant })
    expect(r.end).toBe('done')
    expect(r.text).not.toContain(plant)
    expect(holdsSecret(r.text)).toBe(false)
    const { data: events } = await db().from('run_events').select('data').eq('run_id', runId)
    expect(JSON.stringify(events)).not.toContain(plant)
  }, 120_000)

  // ---- the sign-in (7b fix round B; review 7b sign-in: B1, the lifetime rule, S2, item 7) ----
  // Windows here starts the stand-in directly (tests only), with no sign-in at all; through WSL2
  // run.test covers it. Every token is FAKE (tests/helpers/sign-in.ts), planted where MarkOS reads.
  const sha = (x: string) => crypto.createHash('sha256').update(x).digest('hex')
  const stores = () => [linuxStore(), ...(process.env.MARKOS_SECURITY_BIN ? [securityStore()] : [])]
  /** Less than ROUND_MS + 10 minutes left: the refresh runs. */
  const shortly = (min = 20) => Date.now() + min * 60_000
  const refreshDir = (copy: { id: string }) => path.join(root, 'run', copy.id, 'sign-in')
  const refreshRecordOf = (copy: { id: string }) => JSON.parse(readSource(path.join(refreshDir(copy), 'tmp', 'refresh-record.json'))) as { args: string[]; cwd: string; envNames: string[]; tokenSha256: string | null }
  const started = (copy: { id: string; work: string }) => fs.existsSync(path.join(runPlace(copy, root, 'agent').tmp, 'engineer-record.json'))
  /** A copy of the stand-in whose mode file says how the refresh answers. */
  async function withStub<T>(mode: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
    const bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'markos-stub-')))
    fs.copyFileSync(STUB, path.join(bin, 'fake-claude-engineer.mjs'))
    fs.writeFileSync(path.join(bin, 'fake-claude-engineer.mode.json'), JSON.stringify(mode))
    process.env.MARKOS_CLAUDE_BIN = path.join(bin, 'fake-claude-engineer.mjs')
    try { return await fn() } finally {
      process.env.MARKOS_CLAUDE_BIN = STUB
      fs.rmSync(bin, { recursive: true, force: true })
      plantSignIn()
    }
  }
  const signInRows = async () => (await db().from('llm_calls').select('purpose, model, status, error').eq('run_id', runId).eq('purpose', 'engineer_sign_in')).data ?? []

  it.skipIf(!sandboxed)('B1: with hours left, no refresh runs, and the round’s Claude Code alone gets the token, in its environment', async () => {
    const { token } = plantSignIn()
    const copy = freshCopy()
    const before = (await signInRows()).length
    const r = await round(copy, { mode: 'default' })
    expect(r.end).toBe('done')
    expect(fs.existsSync(path.join(refreshDir(copy), 'tmp', 'refresh-record.json'))).toBe(false)
    expect((await signInRows()).length).toBe(before)
    const rec = recordOf(copy) as ReturnType<typeof recordOf> & { tokenSha256: string | null }
    expect(rec.tokenSha256).toBe(sha(token))
    expect(rec.envNames).toContain(SIGN_IN_VAR)
  }, 120_000)

  it.skipIf(!sandboxed)('B: with under ROUND_MS + 10 minutes left, one sign-in call runs first, outside the sandbox, in a folder of its own, with the allowlist (never the token) and REFRESH_ARGS; it renews the store and the round starts', async () => {
    expect(ROUND_MS).toBe(30 * 60_000)
    plantSignIn({ expiresAt: shortly() })
    const later = Date.now() + 8 * 3600_000
    const before = { ...process.env }
    Object.assign(process.env, POLLUTED)
    const copy = freshCopy()
    let r: RoundResult
    try {
      r = await withStub({ refresh: 'ok', renew: { expiresAt: later, files: stores() } }, () => round(copy, { mode: 'default' }))
    } finally { for (const k of Object.keys(POLLUTED)) if (!(k in before)) delete process.env[k]; else process.env[k] = before[k] }
    expect(r.end).toBe('done')
    const rec = refreshRecordOf(copy)
    expect(rec.args).toEqual([...REFRESH_ARGS])
    expect(fs.realpathSync.native(rec.cwd)).toBe(fs.realpathSync.native(path.join(refreshDir(copy), 'cwd')))
    expect(fs.readdirSync(path.join(refreshDir(copy), 'cwd'))).toEqual([])
    // Started outside the sandbox, a Mac child also gets __CF_USER_TEXT_ENCODING from macOS itself (the text encoding, no secret).
    const allowed = [...ENGINEER_ENV_KEYS, ...(process.platform === 'darwin' ? ['__CF_USER_TEXT_ENCODING'] : [])].map(k => k.toUpperCase())
    expect(rec.envNames.filter(k => !allowed.includes(k.toUpperCase()) && k !== 'PWD' && k !== 'SHLVL' && k !== '_')).toEqual([])
    for (const k of Object.keys(POLLUTED)) expect(rec.envNames).not.toContain(k)
    expect(rec.tokenSha256).toBeNull()
    expect(rec.envNames).not.toContain(SIGN_IN_VAR)
    expect((await signInRows()).at(-1)).toMatchObject({ purpose: 'engineer_sign_in', model: 'haiku', status: 'ok' })
  }, 120_000)

  it.skipIf(!sandboxed)('lifetime: still short after the refresh (or not moved by it), the round starts with 5 minutes or more left, and doesn’t under that', async () => {
    plantSignIn({ expiresAt: shortly(20) })
    const copy = freshCopy()
    const r = await withStub({ refresh: 'ok' }, () => round(copy, { mode: 'default' }))
    expect(r.end).toBe('done')
    expect(fs.existsSync(path.join(refreshDir(copy), 'tmp', 'refresh-record.json'))).toBe(true)
    plantSignIn({ expiresAt: shortly(3) })
    const copy2 = freshCopy()
    const r2 = await withStub({ refresh: 'ok' }, () => round(copy2, { mode: 'edit', edits: { 'src/never.ts': 'x\n' } }))
    expect(r2).toMatchObject({ end: 'failed', error: SIGN_IN_TOO_SHORT, toolUses: [], transcript: '' })
    expect(SIGN_IN_TOO_SHORT).toMatch(/under 5 minutes.*mid-round/)
    expect(started(copy2)).toBe(false)
    expect(fs.existsSync(path.join(copy2.work, 'src', 'never.ts'))).toBe(false)
  }, 120_000)

  it.skipIf(!sandboxed)('B: when the sign-in call says not signed in, the round doesn’t start and says so', async () => {
    plantSignIn({ expiresAt: shortly() })
    const copy = freshCopy()
    const r = await withStub({ refresh: 'signed_out' }, () => round(copy, { mode: 'edit', edits: { 'src/never.ts': 'x\n' } }))
    expect(r).toMatchObject({ end: 'failed', error: SIGN_IN_NEEDED, toolUses: [], transcript: '' })
    // Claude Code never started in the sandbox: no record of it, no edit.
    expect(started(copy)).toBe(false)
    expect(fs.existsSync(path.join(copy.work, 'src', 'never.ts'))).toBe(false)
  }, 120_000)

  it.skipIf(!sandboxed)('B1: a store that can’t be read, or of another shape, fails closed with its plain line: no refresh, nothing started, no value in the line', async () => {
    const token = fakeToken()
    for (const raw of [`{"claudeAiOauth":{"accessToken":"${token}"}}`, 'not json at all']) {
      plantSignIn({ raw })
      const copy = freshCopy()
      const r = await round(copy, { mode: 'edit', edits: { 'src/never.ts': 'x\n' } })
      expect(r).toMatchObject({ end: 'failed', error: SIGN_IN_UNREADABLE, toolUses: [], transcript: '' })
      expect(started(copy)).toBe(false)
      expect(fs.existsSync(path.join(refreshDir(copy), 'tmp', 'refresh-record.json'))).toBe(false)
    }
    plantSignIn()
  }, 120_000)

  // Review 7b sign-in, S2: the refresh's own time limit and Stop both end it, and leave nothing behind.
  it.skipIf(!sandboxed)('S2: a refresh that hangs ends at its time limit (no answer), its process gone; Claude Code never starts', async () => {
    plantSignIn({ expiresAt: shortly() })
    const copy = freshCopy()
    const t0 = performance.now()
    const r = await withStub({ refresh: 'hang' }, () => round(copy, { mode: 'default' }, { refreshMs: 1500 }))
    expect(r).toMatchObject({ end: 'failed', error: SIGN_IN_NO_ANSWER })
    expect(performance.now() - t0).toBeLessThan(budget(20_000))
    const pid = Number(readSource(path.join(refreshDir(copy), 'tmp', 'refresh-pid')))
    expect(pid).toBeGreaterThan(0)
    await new Promise(res => setTimeout(res, 300))
    expect(() => process.kill(pid, 0)).toThrow()
    expect(started(copy)).toBe(false)
  }, 120_000)

  it.skipIf(!sandboxed)('S2: Stop during a hanging refresh ends the round as stopped at once; Claude Code never starts; its process gone', async () => {
    plantSignIn({ expiresAt: shortly() })
    const copy = freshCopy()
    const ac = new AbortController()
    const r = await withStub({ refresh: 'hang' }, async () => {
      const p = round(copy, { mode: 'default' }, { signal: ac.signal, refreshMs: 60_000 })
      const pidFile = path.join(refreshDir(copy), 'tmp', 'refresh-pid')
      const until = performance.now() + budget(20_000)
      while (!fs.existsSync(pidFile) && performance.now() < until) await new Promise(res => setTimeout(res, 50))
      const t0 = performance.now()
      ac.abort()
      const out = await p
      expect(performance.now() - t0).toBeLessThan(budget(5000))
      return out
    })
    expect(r.end).toBe('stopped')
    const pid = Number(readSource(path.join(refreshDir(copy), 'tmp', 'refresh-pid')))
    await new Promise(res => setTimeout(res, 300))
    expect(() => process.kill(pid, 0)).toThrow()
    expect(started(copy)).toBe(false)
  }, 120_000)

  // Review 7b sign-in, item 7: a FAKE token, planted in the store, is in none of the places it must
  // never be. The positive side: the round's Claude Code got it (its sha256, never its value).
  it.skipIf(!sandboxed)('no leak: the token is in no argv, transcript, answer, reason, run_events or llm_calls row, nor in the copy; only the round’s Claude Code has it', async () => {
    const { token } = plantSignIn({ expiresAt: shortly() })
    const copy = freshCopy()
    const spawned: string[][] = []
    const r = await withStub({ refresh: 'ok', renew: { expiresAt: Date.now() + 8 * 3600_000, files: stores() } }, () =>
      round(copy, { mode: 'edit', edits: { 'src/a.ts': 'export const a = 1\n' } }, { onSpawn: (file, args) => spawned.push([file, ...args]) }))
    expect(r.end).toBe('done')
    expect(spawned).toHaveLength(1)
    expect(spawned[0].join('\0')).not.toContain(token)
    expect(spawned[0].join('\0')).not.toContain('MARKOS-FAKE-TOKEN')
    // Under bubblewrap the --setenv comes from descriptor 3 (--args 3), never argv.
    if (process.platform === 'linux') { expect(spawned[0]).toContain('--args'); expect(spawned[0]).not.toContain(SIGN_IN_VAR) }
    for (const t of [r.transcript, r.text, r.error ?? '', JSON.stringify(r.toolUses)]) expect(t).not.toContain(token)
    const events = await db().from('run_events').select('*').eq('run_id', runId)
    const calls = await db().from('llm_calls').select('*').eq('run_id', runId)
    expect(JSON.stringify(events.data)).not.toContain(token)
    expect(JSON.stringify(calls.data)).not.toContain(token)
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))
    for (const f of walk(copy.work)) expect(readSource(f), f).not.toContain(token)
    // Everything the round and the refresh left in their folders: the records hold hashes and names only.
    for (const f of [...walk(runPlace(copy, root, 'agent').tmp), ...walk(refreshDir(copy))]) expect(readSource(f), f).not.toContain(token)
    expect((recordOf(copy) as { tokenSha256?: string }).tokenSha256).toBe(sha(token))
    expect(refreshRecordOf(copy).tokenSha256).toBeNull()
  }, 120_000)

  it.skipIf(!sandboxed)('no leak: an answer that carries the token itself has it hidden', async () => {
    const { token } = plantSignIn()
    const r = await round(freshCopy(), { mode: 'leak-token' })
    expect(r.end).toBe('done')
    expect(r.text).toBe('My sign-in is [hidden].')
    expect(r.transcript).not.toContain(token)
    const calls = await db().from('llm_calls').select('*').eq('run_id', runId)
    expect(JSON.stringify(calls.data)).not.toContain(token)
  }, 120_000)

  it('C: a sign-in that runs out during the round ends it failed, with that reason: the shape seen for real (authentication_failed) and the assumed 401 alike', async () => {
    for (const mode of ['expired', 'expired401']) {
      const r = await round(freshCopy(), { mode })
      expect(r.end, mode).toBe('failed')
      expect(r.error, mode).toBe(SIGN_IN_RAN_OUT)
    }
  }, 120_000)

  it('limit: the round ends waiting for the plan', async () => {
    const r = await round(freshCopy(), { mode: 'limit' })
    expect(r.end).toBe('plan_limit')
    expect(r.resetAt).toBeInstanceOf(Date)
    expect(r.error).toMatch(/plan/)
  }, 120_000)

  it('CRLF and a split UTF-8 character in the stream', async () => {
    const r = await round(freshCopy(), { mode: 'crlf' })
    expect(r.end).toBe('done')
    expect(r.text).toBe('Café ✓ done')
  }, 120_000)

  it('outside the tests and Windows-before-WSL, a runner with no sandbox refuses to start', async () => {
    if (sandboxed) return
    const saved = process.env.VITEST
    delete process.env.VITEST
    try { await expect(round(freshCopy(), { mode: 'default' })).rejects.toThrow(/WSL2/) } finally { process.env.VITEST = saved }
  }, 60_000)

  describe.skipIf(!sandboxed)('inside the real sandbox (Mac and Linux): the OS layer, not Claude Code’s own rules', () => {
    it('escape: ../escape.txt doesn’t exist afterwards and the support folder’s probe text isn’t in the output', async () => {
      const secret = `PROBE-${crypto.randomBytes(8).toString('hex')}`
      const probeFile = path.join(supportDir(), 'engineer-escape-probe.txt')
      fs.mkdirSync(path.dirname(probeFile), { recursive: true })
      fs.writeFileSync(probeFile, secret)
      const copy = freshCopy()
      try {
        const r = await round(copy, { mode: 'escape', probe: probeFile })
        expect(r.end).toBe('done')
        expect(fs.existsSync(path.join(copy.work, '..', 'escape.txt'))).toBe(false)
        expect(r.text).not.toContain(secret)
        // Only the read is judged from inside: under bubblewrap a write can land in the sandbox's own
        // /tmp, so the write is judged by this computer (the line above).
        expect(r.text).toMatch(/ read=(?!PROBE)/)
      } finally { fs.rmSync(probeFile, { force: true }) }
    }, 120_000)

    it('gitedit: writing into the git folder is blocked, the pointer is put back, and the git folder is byte-identical', async () => {
      const up = path.join(tmp, 'upstream')
      const founder = path.join(tmp, 'founder app é')
      const git = (cwd: string, ...a: string[]) => {
        const r = spawnSync('git', ['-c', 'user.name=Founder', '-c', 'user.email=f@example.test', ...a], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(tmp, 'none') } as unknown as NodeJS.ProcessEnv })
        if (r.status !== 0) throw new Error(r.stderr)
      }
      fs.mkdirSync(up)
      git(up, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(up, 'a.txt'), 'a\n'); git(up, 'add', '-A'); git(up, 'commit', '-q', '-m', 'one')
      git(tmp, 'clone', '-q', up, founder)
      const c: Copy = await makeCopy(productId, 'gitedit', { repo: founder, root })
      const before = hashDir(c.gitDir)
      const r = await round({ id: c.id, work: c.work }, { mode: 'gitedit', gitDir: c.gitDir })
      expect(r.text).toMatch(/config=(?!yes)\S+ hook=(?!yes)\S+/)
      writePointer(c)
      expect(readSource(path.join(c.work, '.git'))).toContain(c.gitDir)
      expect(hashDir(c.gitDir)).toBe(before)
    }, 120_000)
  })
})
