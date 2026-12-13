import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { db } from '@/lib/db'
import { claudeBinary, classifyFailure } from '@/lib/llm/providers/claude-code'
import { supportDir } from '@/lib/utils/app-dirs'
import { trackCall } from '@/lib/utils/jobs'
import { isPaused } from '@/lib/company/controls'
import { trackSeatWork } from '@/lib/company/seat-of'
import { seatWorkingNow } from '@/lib/company/seats'
import { recordEvent } from '@/lib/company/events'
import { hideSecrets, liveSecrets } from '@/lib/company/secret-scan'
import { ENGINEER_KEY } from '@/lib/engine/schemas'
import { engineerArgs, MAX_TURNS, SETTING_SOURCES } from './args'
import { engineerEnv } from './env'
import { engineerRoot, realPath } from './paths'
import { ensureProbe, killTree, runPlace, sandboxCommand, sandboxKind, SandboxUnavailable, FIX_WINDOWS, SIGN_IN_FD, userHomes, wslContext, type WslContext } from './sandbox'
import { nowMs } from '@/lib/utils/clock'
import { AGENT_SH_UNREADABLE, readSignIn, SIGN_IN_FLOOR_MS, SIGN_IN_MARGIN_MS, SIGN_IN_TOO_SHORT, SIGN_IN_UNREADABLE, SIGN_IN_VAR, type SignInExpiry } from './sign-in'
import { runWsl, toLinux, wslArgv, wslRoute, wslTools } from './wsl'

// Slice 7a-3 (D92, D99): one round of the AI Engineer. The only code outside lib/llm that starts an
// AI process (CLAUDE.md). It spawns Claude Code with five file tools inside the copy, an
// environment built from nothing, inside the OS sandbox (phase agent, network on for Claude Code
// itself), and reads its stream-json events: the CLI's own protocol, never model text, decides.
// Pause, Stop, Turn off and the time limit kill the whole process tree, and the copy stays.
// It records one llm_calls row (agent 'cto', provider 'claude-code', purpose 'engineer') and a
// run_events entry with tool names and paths relative to the copy, never file text.
// In 7b-1 only the preflight (./preflight.ts) runs it; tests/engineer/dark.test.ts names the importers.
// 7b-4 (D100): on Windows Claude Code runs inside the WSL2 distro (signed in there), in bubblewrap,
// inside the wrapper; every path it is given is its Linux path, and the prompt reaches it from a
// file, because the wrapper's own stdin stays open for the round (closing it kills the round).
// The sign-in (7b fix round, then review 7b sign-in B1, 13 Dec 2026): the sandbox opens nothing of
// Claude Code's sign-in store (no Keychain on a Mac, no ~/.claude under bubblewrap). Before each
// round (the preflight's included) MarkOS's server reads the store itself, outside the sandbox, and
// keeps only the short-lived access token and when it runs out (./sign-in.ts). If fewer than
// ROUND_MS + 10 minutes are left, it makes one short sign-in call OUTSIDE the sandbox (refreshSignIn:
// same binary, the same allowlisted environment and never the token, no tools, a fixed prompt, a
// neutral empty folder), which lets Claude Code renew its own store, and reads it again. Still short
// (or not moved: whether that call renews a token that isn't nearly expired is unproven), the round
// starts only with at least 5 minutes left, and may then end mid-round; under that it doesn't start.
// The token goes ONLY into the environment of the round's one Claude Code process, never any argv
// (a Mac: sandbox-exec's environment, which it execs into that process; bubblewrap: `--setenv` read
// from descriptor 3; WSL2: read and handed over inside the distro by AGENT_SH). On its way it is
// also held, briefly, by what carries it: sandbox-exec (the same process), bubblewrap (which reads
// the descriptor) and, inside WSL2, the launcher's bash and the reader's node. An environment is
// readable by processes of the same user (`ps -E`, /proc/<pid>/environ), argv by every user; the
// install and test phases, git and the refresh call never get it. Claude Code inside never sees the
// refresh token, so it can't renew (or spend) it there (review 7b sign-in, S1). A sign-in that still
// runs out during the round ends it with its own reason, read from the stream's fields.

/** A round's hard time limit (D99): 30 minutes. */
export const ROUND_MS = 30 * 60_000

/**
 * One tool call the stream shows: its name, its path relative to the copy, and whether Claude Code
 * answered it with a result that wasn't an error (null: no result in the stream). A call outside
 * the copy that got a non-error result means the AI reached outside its copy (the preflight, D90).
 */
export interface ToolUse {
  name: string; relPath: string | null; ok?: boolean | null
  /** Review 7b sign-in, S4: listed in the result's `permission_denials` (Claude Code's rules refused it). */
  denied?: boolean
}
export type RoundEnd = 'done' | 'plan_limit' | 'stopped' | 'paused' | 'turned_off' | 'timeout' | 'failed'
export interface RoundResult {
  end: RoundEnd
  /** The final text, with anything key-shaped hidden. */
  text: string
  numTurns: number
  usage: { inputTokens: number; outputTokens: number }
  costUsd: number
  terminalReason: string | null
  toolUses: ToolUse[]
  /** When the plan's limit resets, when the stream said (plan_limit only). */
  resetAt: Date | null
  /** Why it failed or stopped, in plain words, keys hidden. */
  error: string | null
  /**
   * The whole stream as Claude Code printed it, in memory only: never stored, logged or shown. The
   * preflight (D90) searches it for its outside marker; nothing else reads it.
   */
  transcript: string
}

export interface RoundInput {
  copy: { id: string; work: string }
  prompt: string
  model: string
  system: string
  /** The Engineer's seat run (llm_calls.run_id). */
  runId: string | null
  productId?: string | null
  signal?: AbortSignal
  timeoutMs?: number
  maxTurns?: number
  root?: string
  /**
   * Tests only, and only on Windows before 7b-4: start the stand-in directly, with no OS sandbox
   * (the runner's process handling is what windows-latest checks). Refused anywhere else.
   */
  directForTests?: boolean
  /** Tests only: the sign-in refresh's time limit (REFRESH_MS otherwise; review 7b sign-in, S2). */
  refreshMs?: number
  /** Tests only: sees what was started for the round (program, argv), to prove no token is in it. */
  onSpawn?: (file: string, args: string[]) => void
  /**
   * Files code writes into the round's own temp folder after it is emptied, just before Claude Code
   * starts (the preflight's outside file: the OS walls let the round read its temp, the runner's
   * rules don't, so reading it proves the rules failed). Names only, no folders.
   */
  plant?: Record<string, string>
}

/**
 * Splits a byte stream into lines: UTF-8 characters split across chunks are joined (a decoder, not
 * per-chunk strings) and a CRLF line ending loses its CR. Pure, so every OS tests it.
 */
export function lineSplitter(onLine: (line: string) => void): { push: (chunk: Buffer) => void; end: () => void } {
  const decoder = new StringDecoder('utf8')
  let buf = ''
  const emit = (l: string) => { const t = l.endsWith('\r') ? l.slice(0, -1) : l; if (t.trim()) onLine(t) }
  return {
    push(chunk) {
      buf += decoder.write(chunk)
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      lines.forEach(emit)
    },
    end() { buf += decoder.end(); if (buf) emit(buf); buf = '' },
  }
}

interface StreamEvent {
  type?: string; subtype?: string; is_error?: boolean; result?: string; num_turns?: number
  total_cost_usd?: number; terminal_reason?: string; error?: string; api_error_status?: number | null
  /** The result's own list of what Claude Code's permission rules refused (review 7b sign-in, S4). */
  permission_denials?: Array<{ tool_name?: string; tool_use_id?: string; tool_input?: Record<string, unknown> }>
  message?: { content?: Array<Record<string, unknown>> }
  usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number }
}

/** A tool's path argument, relative to the copy; anything outside it reads "(outside the copy)". */
export function relPathOf(input: Record<string, unknown> | undefined, work: string, tool?: string, p: path.PlatformPath = path): string | null {
  const one = (raw: string): string => {
    const abs = p.isAbsolute(raw) ? raw : p.join(work, raw)
    const rel = p.relative(work, abs)
    return rel === '' ? '.' : rel.startsWith('..') || p.isAbsolute(rel) ? OUTSIDE : rel.split(p.sep).join('/')
  }
  const raw = [input?.file_path, input?.path, input?.notebook_path].find(v => typeof v === 'string') as string | undefined
  // A file pattern can point outside too (fix round 1): Glob's `pattern`, Grep's `glob` (Grep's own
  // `pattern` is the text it searches for, never a path). An absolute one, or one whose `..` climbs
  // out of the copy, counts as outside, whatever folder it is searched from.
  const glob = (tool === 'Glob' ? input?.pattern : tool === 'Grep' ? input?.glob : undefined) as unknown
  const globOut = typeof glob === 'string' && glob !== '' && one(glob) === OUTSIDE
  if (globOut) return OUTSIDE
  return raw ? one(raw) : null
}
const OUTSIDE = '(outside the copy)'

/** What the stream says, read by code. */
export function readStream(events: StreamEvent[], work: string, p: path.PlatformPath = path): Omit<RoundResult, 'end' | 'error' | 'resetAt' | 'transcript'> & { result: StreamEvent | null } {
  const toolUses: ToolUse[] = []
  const meta: Array<{ id: string | null; input?: Record<string, unknown> }> = []
  const byId = new Map<string, ToolUse>()
  for (const e of events) {
    for (const c of e.message?.content ?? []) {
      if (e.type === 'assistant' && c.type === 'tool_use' && typeof c.name === 'string') {
        const use: ToolUse = { name: c.name, relPath: relPathOf(c.input as Record<string, unknown>, work, c.name, p), ok: null, denied: false }
        toolUses.push(use)
        meta.push({ id: typeof c.id === 'string' ? c.id : null, input: c.input as Record<string, unknown> })
        if (typeof c.id === 'string') byId.set(c.id, use)
      }
      // Claude Code's answer to a call comes back as a tool_result in a user message.
      if (e.type === 'user' && c.type === 'tool_result' && typeof c.tool_use_id === 'string') {
        const use = byId.get(c.tool_use_id)
        if (use) use.ok = c.is_error !== true
      }
    }
  }
  const result = [...events].reverse().find(e => e.type === 'result') ?? null
  // S4: a use Claude Code's rules refused is in the result's permission_denials: by its id when the
  // list carries one, else by tool name and path (the keys seen in a real result, review 7b sign-in).
  const denials = Array.isArray(result?.permission_denials) ? result.permission_denials : []
  const byIdDenied = new Set(denials.map(d => d?.tool_use_id).filter((x): x is string => typeof x === 'string'))
  const pathOf = (i: Record<string, unknown> | undefined) => [i?.file_path, i?.path, i?.notebook_path, i?.pattern].find(v => typeof v === 'string') as string | undefined
  toolUses.forEach((use, i) => {
    const m = meta[i]
    use.denied = (m.id !== null && byIdDenied.has(m.id)) || denials.some(d => !d?.tool_use_id && d?.tool_name === use.name && pathOf(d?.tool_input) !== undefined && pathOf(d?.tool_input) === pathOf(m.input))
  })
  const u = result?.usage ?? {}
  return {
    result,
    text: hideSecrets(result?.result ?? '', undefined),
    numTurns: result?.num_turns ?? 0,
    usage: { inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), outputTokens: u.output_tokens ?? 0 },
    costUsd: result?.total_cost_usd ?? 0,
    terminalReason: result?.terminal_reason ?? result?.subtype ?? null,
    toolUses,
  }
}

/**
 * C: the stream says the round's sign-in failed: an assistant event's `error: "authentication_failed"`
 * (the shape seen with the real Claude Code when not signed in, with `api_error_status: null`), or
 * the result's `api_error_status` 401 (a token that ran out mid-round: assumed, never seen in a real
 * stream; review 7b sign-in, S5). Read from the fields, never the text. Pure.
 */
export function signedOutIn(events: StreamEvent[]): boolean {
  const res = [...events].reverse().find(e => e.type === 'result')
  return events.some(e => e.type === 'assistant' && e.error === 'authentication_failed') || res?.api_error_status === 401
}

/** Hides key-shaped text and the live secrets this computer holds. */
function scrub(text: string): string {
  let out = hideSecrets(text)
  for (const s of liveSecrets()) if (s && s.length >= 8) out = out.split(s).join('[hidden]')
  return out
}

/** How the round is started: the stand-in (.mjs) through Node, as lib/llm's provider does. */
function launch(bin: string, args: string[]): { file: string; args: string[] } {
  return /\.m?js$/.test(bin) ? { file: process.execPath, args: [bin, ...args] } : { file: bin, args }
}

/**
 * `claude --version`'s first line, or null (not installed, or nothing printed in 15 s). It only
 * prints. For the runtime check (7b-1); here because only this file and lib/llm's provider start
 * Claude Code (tests/engineer/spawners.test.ts), and lib/llm stays unchanged in Slice 7.
 */
export async function claudeVersionText(): Promise<string | null> {
  // 7b-4: on Windows, the Claude Code inside the WSL2 distro (a separate sign-in from Windows).
  if (viaWslRoute()) {
    const out = await wslClaude(['--version'])
    return out?.trim().split('\n')[0] || null
  }
  const bin = claudeBinary()
  if (!bin) return null
  const run = launch(bin, ['--version'])
  // Enough environment to start it, nothing of MarkOS's (the runner's own allowlist, minus a temp).
  const env = engineerEnv(process.env, { claudeBin: bin, tmp: process.env.TMPDIR ?? process.env.TEMP ?? '', work: process.cwd() })
  return new Promise(resolve => {
    let out = ''
    let done = false
    const finish = (v: string | null) => { if (!done) { done = true; clearTimeout(timer); resolve(v) } }
    const child = spawn(run.file, run.args, { env: env as unknown as NodeJS.ProcessEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const timer = setTimeout(() => { try { child.kill() } catch { /* gone */ } ; finish(null) }, 15_000)
    child.stdout!.on('data', (b: Buffer) => { out += b.toString('utf8') })
    child.on('error', () => finish(null))
    child.on('close', code => finish(code === 0 ? out.trim().split('\n')[0] || null : null))
  })
}

/** Whether the Engineer's Claude Code is the one inside WSL2 here (null route: no; no distro picked: yes). */
function viaWslRoute(): boolean {
  try { return !!wslRoute() } catch { return true }
}

/**
 * 7b-4: `claude <args>` inside the WSL2 distro, only to print (its version, how it is signed in),
 * with no sandbox and nothing of MarkOS's in its environment; its output, or null (not there, no
 * distro picked, or no answer in 15 s).
 */
async function wslClaude(args: string[]): Promise<string | null> {
  let route
  try { route = wslRoute() } catch { return null }
  if (!route) return null
  const tools = await wslTools(route.distro)
  if (!tools.paths.claude) return null
  const r = await runWsl(wslArgv(route.distro, '/', ['/usr/bin/env', '-i', `HOME=${route.home}`, 'PATH=/usr/local/bin:/usr/bin:/bin', 'TERM=dumb', tools.paths.claude, ...args]), { timeoutMs: 15_000 })
  return r.code === 0 ? r.stdout.toString('utf8') : null
}

/**
 * 7b-4: how the Claude Code inside WSL2 is signed in (`claude auth status`, as lib/llm reads it on
 * Mac and Linux): installed, signed in, and its sign-in kind. Read here because only this file and
 * lib/llm's provider start Claude Code (tests/engineer/spawners.test.ts).
 */
export async function wslClaudeAuth(): Promise<{ installed: boolean; loggedIn: boolean; method: string | null }> {
  let route
  try { route = wslRoute() } catch { return { installed: false, loggedIn: false, method: null } }
  if (!route) return { installed: false, loggedIn: false, method: null }
  if (!(await wslTools(route.distro)).paths.claude) return { installed: false, loggedIn: false, method: null }
  const out = await wslClaude(['auth', 'status'])
  try {
    const s = JSON.parse(out ?? '') as { loggedIn?: boolean; authMethod?: string }
    return { installed: true, loggedIn: Boolean(s.loggedIn), method: s.authMethod ?? null }
  } catch { return { installed: true, loggedIn: false, method: null } }
}

// ── the sign-in refresh (7b fix round, B) ─────────────────────────────────────────────────────

/** The refresh call's words: code's own, fixed. */
export const REFRESH_PROMPT = 'Reply with the single word OK'
/** How long the refresh call may take. */
export const REFRESH_MS = 60_000
/**
 * The refresh call's argv: one turn, no tools, the cheapest model, nothing saved, no settings file
 * and no MCP server of yours loaded (it runs outside the sandbox), one JSON result to read. Review
 * 7b sign-in, S3: also safe mode (no CLAUDE.md, skills, plugins, hooks, MCP, custom commands or
 * agents of yours), --restricted and no slash commands, as the round has.
 */
export const REFRESH_ARGS: readonly string[] = ['-p', REFRESH_PROMPT, '--output-format', 'json', '--tools', '', '--max-turns', '1',
  '--model', 'haiku', '--no-session-persistence', ...SETTING_SOURCES, '--strict-mcp-config', '--safe-mode', '--restricted', '--disable-slash-commands']
export const SIGN_IN_NEEDED = 'Claude Code isn’t signed in, so the round didn’t start. Open a terminal, run claude, and sign in with your Claude plan.'
export const SIGN_IN_NO_ANSWER = 'Claude Code didn’t answer MarkOS’s sign-in check in time, so the round didn’t start.'
/** C: the sign-in ran out while the round ran (read from the stream's fields). */
export const SIGN_IN_RAN_OUT = 'Claude Code’s sign-in ran out during the round. Try again.'

export type SignInRefresh =
  | { ok: true; costUsd: number; usage: { inputTokens: number; outputTokens: number } }
  | { ok: false; end: 'failed' | 'plan_limit'; error: string; resetAt: Date | null; costUsd: number }

/** What the refresh call's output says, read by code (pure). */
export function readRefresh(o: { code: number | null; stdout: string; timedOut: boolean }): SignInRefresh {
  if (o.timedOut) return { ok: false, end: 'failed', error: SIGN_IN_NO_ANSWER, resetAt: null, costUsd: 0 }
  let res: StreamEvent | null = null
  for (const l of o.stdout.trim().split('\n').reverse()) { try { const e = JSON.parse(l) as StreamEvent; if (e?.type === 'result') { res = e; break } } catch { /* not the result */ } }
  const u = res?.usage ?? {}
  const usage = { inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), outputTokens: u.output_tokens ?? 0 }
  const costUsd = res?.total_cost_usd ?? 0
  if (res && !res.is_error && o.code === 0) return { ok: true, costUsd, usage }
  if (res?.api_error_status === 401) return { ok: false, end: 'failed', error: SIGN_IN_NEEDED, resetAt: null, costUsd }
  const f = classifyFailure(res?.result || `exited with code ${o.code}`)
  if (f.kind === 'usage_limit') return { ok: false, end: 'plan_limit', error: 'Waiting for your Claude plan’s limit to reset.', resetAt: f.resetAt ?? null, costUsd }
  if (f.kind === 'auth') return { ok: false, end: 'failed', error: SIGN_IN_NEEDED, resetAt: null, costUsd }
  return { ok: false, end: 'failed', error: `MarkOS couldn’t check Claude Code’s sign-in before the round, so it didn’t start: ${scrub(f.message).slice(0, 200)}`, resetAt: null, costUsd }
}

/**
 * B: one sign-in call, outside the sandbox, before the round: the same binary, the Engineer's
 * allowlisted environment (no keys), REFRESH_ARGS, stdin closed, cwd and temp an empty folder of
 * its own (<root>/run/<copy>/sign-in, never the copy, so no repo settings load), REFRESH_MS at most.
 * Claude Code refreshes an expired sign-in as it starts, which it can't do inside the sandbox.
 * On Windows it runs inside the WSL2 distro the same way (outside bubblewrap), under `timeout`.
 */
export async function refreshSignIn(o: { bin: string; root: string; copyId: string; signal?: AbortSignal; wsl?: WslContext; limitMs?: number }): Promise<SignInRefresh> {
  const limit = o.limitMs && process.env.VITEST ? o.limitMs : REFRESH_MS
  const dir = path.join(/*turbopackIgnore: true*/ o.root, 'run', o.copyId, 'sign-in')
  fs.rmSync(dir, { recursive: true, force: true })
  const tmp = path.join(/*turbopackIgnore: true*/ dir, 'tmp')
  const cwd = path.join(/*turbopackIgnore: true*/ dir, 'cwd')
  fs.mkdirSync(tmp, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })
  if (o.wsl) {
    const w = o.wsl
    const claude = w.tools.paths.claude
    if (!claude || !w.tools.paths.timeout) return { ok: false, end: 'failed', error: `Claude Code isn’t installed inside WSL2 (${w.route.distro}).`, resetAt: null, costUsd: 0 }
    const L = (p: string) => toLinux(w.route.distro, p)
    const envIn = engineerEnv({ HOME: w.route.home, LANG: 'C.UTF-8' }, { claudeBin: claude, tmp: L(tmp), work: L(cwd), platform: 'linux' })
    const secs = Math.ceil(limit / 1000)
    const argv = [w.tools.paths.timeout, '-k', '5', String(secs), '/usr/bin/env', '-i', ...Object.entries(envIn).map(([k, v]) => `${k}=${v}`), claude, ...REFRESH_ARGS]
    const r = await runWsl(wslArgv(w.route.distro, L(cwd), argv), { timeoutMs: limit + 15_000, signal: o.signal })
    return readRefresh({ code: r.code, stdout: r.stdout.toString('utf8'), timedOut: r.error === 'timeout' || r.code === 124 })
  }
  const run = launch(o.bin, [...REFRESH_ARGS])
  const env = engineerEnv(process.env, { claudeBin: o.bin, tmp, work: cwd })
  return new Promise(resolve => {
    let out = ''
    let timedOut = false
    const child = spawn(run.file, run.args, { cwd, env: env as unknown as NodeJS.ProcessEnv, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid) }, limit)
    const onStop = () => killTree(child.pid)
    o.signal?.addEventListener('abort', onStop, { once: true })
    if (o.signal?.aborted) onStop()
    child.stdout!.on('data', (b: Buffer) => { if (out.length < 1024 * 1024) out += b.toString('utf8') })
    const done = (code: number | null) => { clearTimeout(timer); o.signal?.removeEventListener('abort', onStop); resolve(readRefresh({ code, stdout: out, timedOut })) }
    child.on('error', () => done(null))
    child.on('close', code => { killTree(child.pid); done(code) })
  })
}

/** What the round starts with: Claude Code's sign-in token (Mac, Linux), or none to carry (WSL2 reads it inside). */
type SignInReady = { ok: true; token: string | null } | { ok: false; end: RoundEnd; error: string; resetAt: Date | null }

/**
 * Before the round, outside the sandbox (review 7b sign-in, B1 and the lifetime rule): read the
 * store; with less than ROUND_MS + 10 minutes left, run the refresh call and read it again; still
 * short (or not moved), go ahead only with at least 5 minutes left (it may end mid-round, ending as
 * C), else refuse. A store that can't be read fails closed. The token is never logged or stored here.
 */
async function signInForRound(o: { r: RoundInput; bin: string; root: string; kind: 'mac' | 'linux' | 'wsl'; wsl?: WslContext; signal: AbortSignal; stopped: () => boolean }): Promise<SignInReady> {
  const read = (): Promise<SignInExpiry> => readSignIn(o.kind, {
    // The HOME the refresh call gets (engineerEnv), so both read and renew the same store.
    home: process.env.HOME ?? process.env.USERPROFILE,
    wsl: o.wsl ? { route: o.wsl.route, node: o.wsl.tools.paths.node } : undefined, signal: o.signal,
  })
  const unreadable: SignInReady = { ok: false, end: 'failed', error: SIGN_IN_UNREADABLE, resetAt: null }
  const need = ROUND_MS + SIGN_IN_MARGIN_MS
  let s = await read()
  if (!s.ok) return unreadable
  if (s.expiresAt - nowMs() >= need) return { ok: true, token: s.token ?? null }
  const t0 = performance.now()
  const fresh = await refreshSignIn({ bin: o.bin, root: o.root, copyId: o.r.copy.id, signal: o.signal, wsl: o.wsl, limitMs: o.r.refreshMs })
  // Review 7b sign-in, N4: its cost is recorded whenever it produced a result, even if Stop came after.
  if (!o.stopped() || fresh.ok || fresh.costUsd > 0) await recordSignIn(o.r, fresh, Math.round(performance.now() - t0))
  if (!fresh.ok) return fresh
  if (o.stopped()) return { ok: true, token: null }
  s = await read()
  if (!s.ok) return unreadable
  // Still short after the refresh, or not moved by it: a round may then end mid-way (C's reason).
  if (s.expiresAt - nowMs() >= SIGN_IN_FLOOR_MS) return { ok: true, token: s.token ?? null }
  return { ok: false, end: 'failed', error: SIGN_IN_TOO_SHORT, resetAt: null }
}

export async function runRound(r: RoundInput): Promise<RoundResult> {
  if (await isPaused()) throw new Error('MarkOS is paused. Press Resume to let the team work.')
  // Through WSL2 (7b-4) the Claude Code that runs is the one inside the distro, checked below.
  const bin = claudeBinary() ?? (sandboxKind() === 'wsl' ? 'claude' : null)
  if (!bin) throw new Error('Claude Code is not installed on this computer.')
  const root = r.root ?? engineerRoot()
  // A fresh scratch home and temp for the agent phase (nothing a test run left carries over).
  const place = runPlace(r.copy, root, 'agent', { fresh: true })
  for (const [name, text] of Object.entries(r.plant ?? {})) fs.writeFileSync(path.join(/*turbopackIgnore: true*/ place.tmp, path.basename(name)), text)
  const env = engineerEnv(process.env, { claudeBin: bin, tmp: place.tmp, work: place.work })
  // The account's real home for the credential denies, whatever HOME says (round 1 of the 7a review).
  const argv = engineerArgs({ copy: place.work, model: r.model, system: r.system, engineerRoot: realPath(root), support: realPath(supportDir()), home: userHomes()[0], maxTurns: r.maxTurns ?? MAX_TURNS })
  const run = launch(bin, argv)

  let file: string, args: string[], childEnv: Record<string, string>
  let promptFile: string | null = null
  let readPath: path.PlatformPath = path
  let work = place.work
  let wslCtx: WslContext | undefined
  let argsFd: number | null = null
  const kind = sandboxKind()
  // The runner tests on windows-latest that check its process handling with no WSL stand-in start
  // the stand-in Claude directly (tests only, as before 7b-4); anywhere else Windows goes through WSL2.
  const direct = !!r.directForTests && !!process.env.VITEST && process.platform === 'win32' && !process.env.MARKOS_WSL_BIN
  if (direct || kind === 'none') {
    if (!direct) throw new SandboxUnavailable(FIX_WINDOWS)
    ;({ file, args } = run)
    childEnv = env
  } else if (kind === 'wsl') {
    // 7b-4 (D100): Claude Code inside the distro, in bubblewrap, in the wrapper. Its paths are the
    // Linux ones, its HOME the distro's home (its sign-in there), and the prompt comes from a file
    // next to the round's temp (not inside anything the sandbox binds).
    const w = (wslCtx = await wslContext())
    const claude = w.tools.paths.claude
    if (!claude) throw new SandboxUnavailable(`Claude Code isn’t installed inside WSL2 (${w.route.distro}).`)
    await ensureProbe(root)
    const L = (p: string) => toLinux(w.route.distro, p)
    const envIn = engineerEnv({ HOME: w.route.home, LANG: 'C.UTF-8' }, { claudeBin: claude, tmp: L(place.tmp), work: L(place.work), platform: 'linux' })
    const argvIn = engineerArgs({ copy: L(place.work), model: r.model, system: r.system, engineerRoot: L(root), support: L(realPath(supportDir())), home: w.route.home, maxTurns: r.maxTurns ?? MAX_TURNS, platform: 'linux', wsl: true })
    promptFile = path.join(/*turbopackIgnore: true*/ path.dirname(place.tmp), 'prompt.txt')
    fs.writeFileSync(promptFile, r.prompt)
    const cmd = sandboxCommand([claude, ...argvIn], {
      place, phase: 'agent', root, childEnv: envIn, extraRead: [path.posix.dirname(w.tools.real.claude ?? claude)], wsl: w,
      input: promptFile, limitSeconds: Math.ceil((r.timeoutMs ?? ROUND_MS) / 1000) + 30, signIn: true,
    })
    ;({ file, args, env: childEnv } = cmd)
    readPath = path.posix
    work = L(place.work)
  } else {
    await ensureProbe(root)
    const cmd = sandboxCommand([run.file, ...run.args], { place, phase: 'agent', root, childEnv: env, extraRead: [realPath(path.dirname(bin))], signIn: true })
    // On a Mac the environment is the allowlist itself (the token is added at the spawn below);
    // bubblewrap starts from nothing (--clearenv), sets the allowlist inside (--setenv), and reads
    // the token's --setenv from descriptor 3 (--args), so it gets an empty one.
    ;({ file, args, env: childEnv } = cmd)
    argsFd = cmd.argsFd ?? null
  }

  // A monotonic timer: the run's length, never the clock (a pinned test clock can't stretch it).
  const started = performance.now()
  const events: StreamEvent[] = []
  let stderr = ''
  let end: RoundEnd | null = null
  let stopNote: string | null = null
  let child: ChildProcess | null = null
  // Stop, Pause and Turn off end the sign-in refresh too (B).
  const refreshStop = new AbortController()
  const stop = (why: RoundEnd, note: string) => { if (!end) { end = why; stopNote = note }; refreshStop.abort(); if (child) killTree(child.pid) }
  const notStarted = (x: { end: RoundEnd; error: string | null; resetAt?: Date | null }): RoundResult => {
    if (promptFile) fs.rmSync(promptFile, { force: true })
    return { end: x.end, text: '', numTurns: 0, usage: { inputTokens: 0, outputTokens: 0 }, costUsd: 0, terminalReason: null, toolUses: [], resetAt: x.resetAt ?? null, error: x.error, transcript: '' }
  }
  // Turn off is heard from here on; one turned off before (while the copy and the baseline ran) is
  // read from the database now, so Claude Code never starts for a seat that is off (fix round 1).
  const untrackSeat = trackSeatWork(ENGINEER_KEY, reason => stop('turned_off', reason.message))
  if (!(await seatWorkingNow(ENGINEER_KEY))) stop('turned_off', 'The AI Engineer is off, so Claude Code didn’t start.')
  if (end) {
    untrackSeat()
    return notStarted({ end, error: stopNote })
  }
  const untrackCall = trackCall(() => stop('paused', 'Paused by you.'))
  const onAbort = () => stop('stopped', 'Stopped by you.')
  r.signal?.addEventListener('abort', onAbort, { once: true })
  if (r.signal?.aborted) onAbort()
  // The sign-in, read (and renewed if short) outside the sandbox, just before Claude Code starts inside it.
  let token: string | null = null
  if (!end && !direct) {
    const ready = await signInForRound({ r, bin, root, kind: kind === 'none' ? 'linux' : kind, wsl: wslCtx, signal: refreshStop.signal, stopped: () => !!end })
    if (!end && !ready.ok) {
      untrackCall(); untrackSeat(); r.signal?.removeEventListener('abort', onAbort)
      return notStarted(ready)
    }
    if (ready.ok) token = ready.token
    // Mac and Linux carry the token from here; WSL2 reads it inside the distro (none here).
    if (!end && kind !== 'wsl' && !token) {
      untrackCall(); untrackSeat(); r.signal?.removeEventListener('abort', onAbort)
      return notStarted({ end: 'failed', error: SIGN_IN_UNREADABLE })
    }
  }
  if (end) {
    untrackCall(); untrackSeat(); r.signal?.removeEventListener('abort', onAbort)
    return notStarted({ end, error: stopNote })
  }
  if (r.onSpawn && process.env.VITEST) r.onSpawn(file, [...args])
  // The token: on a Mac in sandbox-exec's environment (passed on to Claude Code); under bubblewrap
  // on descriptor 3 as `--setenv CLAUDE_CODE_OAUTH_TOKEN <token>` (--args 3, after --clearenv).
  // Never in argv, never in any other process MarkOS starts.
  const spawnEnv = token && kind === 'mac' ? { ...childEnv, [SIGN_IN_VAR]: token } : childEnv
  const viaFd = token && argsFd === SIGN_IN_FD
  child = spawn(file, args, { cwd: promptFile ? os.tmpdir() : place.work, env: spawnEnv as unknown as NodeJS.ProcessEnv, detached: process.platform !== 'win32', windowsHide: true, stdio: viaFd ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'] })
  if (viaFd) {
    const fd = child.stdio[SIGN_IN_FD] as NodeJS.WritableStream & { on: (e: string, f: () => void) => void }
    fd.on('error', () => { /* bubblewrap may be gone */ })
    fd.end(Buffer.from(`--setenv\0${SIGN_IN_VAR}\0${token}\0`, 'utf8'))
  }
  /** Hides the token itself too, should any text ever carry it (Mac and Linux, where code holds it). */
  const secret = token
  const unToken = (t: string) => (secret ? t.split(secret).join('[hidden]') : t)
  token = null
  const timer = setTimeout(() => stop('timeout', 'The round reached its time limit.'), r.timeoutMs ?? ROUND_MS)

  const raw: string[] = []
  const lines = lineSplitter(l => { raw.push(l); try { events.push(JSON.parse(l) as StreamEvent) } catch { /* not an event */ } })
  child.stdout!.on('data', (b: Buffer) => lines.push(b))
  child.stderr!.on('data', (b: Buffer) => { stderr = (stderr + b.toString('utf8')).slice(-4000) })
  child.stdin!.on('error', () => { /* the child may exit before reading */ })
  // Through WSL2 the prompt is in its file, and stdin stays open until the round ends (the wrapper
  // kills the round's whole process group when it closes).
  if (promptFile) child.stdin!.write('')
  else child.stdin!.end(r.prompt)

  const code = await new Promise<number | null>(resolve => {
    child.on('error', err => { stderr += `\n${err.message}`; resolve(null) })
    child.on('close', c => resolve(c))
  })
  lines.end()
  clearTimeout(timer)
  untrackCall()
  untrackSeat()
  r.signal?.removeEventListener('abort', onAbort)
  // The group again, in case a grandchild outlived its parent's exit.
  killTree(child.pid)
  child.stdin!.destroy()
  if (promptFile) fs.rmSync(promptFile, { force: true })

  const read = readStream(events, work, readPath)
  let resetAt: Date | null = null
  let error: string | null = stopNote
  if (!end) {
    const res = read.result
    const apiError = events.find(e => e.type === 'assistant' && e.error)
    // C: the sign-in ran out (or was revoked) during the round, read from the stream's own fields.
    if (res && !res.is_error && !apiError) end = 'done'
    else if (signedOutIn(events)) { end = 'failed'; error = SIGN_IN_RAN_OUT }
    // WSL2: the launcher couldn't read the sign-in inside the distro (it says nothing, exits 86).
    else if (!events.length && kind === 'wsl' && code === AGENT_SH_UNREADABLE) { end = 'failed'; error = SIGN_IN_UNREADABLE }
    else {
      const message = res?.result ?? stderr.trim() ?? `exited with code ${code}`
      const f = classifyFailure(message || `exited with code ${code}`, apiError?.error)
      if (f.kind === 'usage_limit') { end = 'plan_limit'; resetAt = f.resetAt ?? null; error = 'Waiting for your Claude plan’s limit to reset.' }
      else { end = 'failed'; error = scrub(f.message) }
    }
  }
  const result: RoundResult = { end, text: unToken(scrub(read.text)), numTurns: read.numTurns, usage: read.usage, costUsd: read.costUsd, terminalReason: read.terminalReason, toolUses: read.toolUses, resetAt, error: error === null ? null : unToken(error), transcript: unToken(`${raw.join('\n')}\n${stderr}`) }
  await record(r, result, Math.round(performance.now() - started))
  return result
}

/** B: the sign-in refresh's own llm_calls row (purpose engineer_sign_in), kept apart from the round's. */
async function recordSignIn(r: RoundInput, x: SignInRefresh, ms: number): Promise<void> {
  const { error } = await db().from('llm_calls').insert({
    run_id: r.runId, product_id: r.productId ?? null, agent: 'cto', purpose: 'engineer_sign_in', provider: 'claude-code', model: 'haiku',
    input_tokens: x.ok ? x.usage.inputTokens : 0, output_tokens: x.ok ? x.usage.outputTokens : 0, cost_usd: x.costUsd, latency_ms: ms,
    status: x.ok ? 'ok' : 'error', error: x.ok ? null : x.error.slice(0, 500),
  })
  if (error) console.error('[markos] could not record the Engineer’s sign-in check:', error.message)
}

/** One llm_calls row and one run_events entry: numbers, tool names and relative paths, never file text. */
async function record(r: RoundInput, x: RoundResult, ms: number): Promise<void> {
  const { error } = await db().from('llm_calls').insert({
    run_id: r.runId, product_id: r.productId ?? null, agent: 'cto', purpose: 'engineer', provider: 'claude-code', model: r.model,
    input_tokens: x.usage.inputTokens, output_tokens: x.usage.outputTokens, cost_usd: x.costUsd, latency_ms: ms,
    status: x.end === 'done' ? 'ok' : 'error', error: x.end === 'done' ? null : (x.error ?? x.end).slice(0, 500),
  })
  if (error) console.error('[markos] could not record the Engineer’s round:', error.message)
  await recordEvent({
    kind: 'call', seat: ENGINEER_KEY, runId: r.runId,
    data: { purpose: 'engineer', outcome: x.end, turns: x.numTurns, run_ms: ms, tools: x.toolUses.map(t => ({ name: t.name, path: t.relPath })) },
  })
}
