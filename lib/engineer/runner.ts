import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { db } from '@/lib/db'
import { claudeBinary, classifyFailure } from '@/lib/llm/providers/claude-code'
import { supportDir } from '@/lib/utils/app-dirs'
import { trackCall } from '@/lib/utils/jobs'
import { isPaused } from '@/lib/company/controls'
import { trackSeatWork } from '@/lib/company/seat-of'
import { recordEvent } from '@/lib/company/events'
import { hideSecrets, liveSecrets } from '@/lib/company/secret-scan'
import { ENGINEER_KEY } from '@/lib/engine/schemas'
import { engineerArgs, MAX_TURNS } from './args'
import { engineerEnv } from './env'
import { engineerRoot, realPath } from './paths'
import { ensureProbe, killTree, runPlace, sandboxCommand, sandboxKind, SandboxUnavailable, FIX_WINDOWS, userHomes } from './sandbox'

// Slice 7a-3 (D92, D99): one round of the AI Engineer. The only code outside lib/llm that starts an
// AI process (CLAUDE.md). It spawns Claude Code with five file tools inside the copy, an
// environment built from nothing, inside the OS sandbox (phase agent, network on for Claude Code
// itself), and reads its stream-json events: the CLI's own protocol, never model text, decides.
// Pause, Stop, Turn off and the time limit kill the whole process tree, and the copy stays.
// It records one llm_calls row (agent 'cto', provider 'claude-code', purpose 'engineer') and a
// run_events entry with tool names and paths relative to the copy, never file text.
// Dark in 7a: nothing in the app imports it (tests/engineer/dark.test.ts).

/** A round's hard time limit (D99): 30 minutes. */
export const ROUND_MS = 30 * 60_000

export interface ToolUse { name: string; relPath: string | null }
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
  total_cost_usd?: number; terminal_reason?: string; error?: string
  message?: { content?: Array<Record<string, unknown>> }
  usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number }
}

/** A tool's path argument, relative to the copy; anything outside it reads "(outside the copy)". */
export function relPathOf(input: Record<string, unknown> | undefined, work: string): string | null {
  const raw = [input?.file_path, input?.path, input?.notebook_path].find(v => typeof v === 'string') as string | undefined
  if (!raw) return null
  const abs = path.isAbsolute(raw) ? raw : path.join(work, raw)
  const rel = path.relative(work, abs)
  return rel === '' ? '.' : rel.startsWith('..') || path.isAbsolute(rel) ? '(outside the copy)' : rel.split(path.sep).join('/')
}

/** What the stream says, read by code. */
export function readStream(events: StreamEvent[], work: string): Omit<RoundResult, 'end' | 'error' | 'resetAt'> & { result: StreamEvent | null } {
  const toolUses: ToolUse[] = []
  for (const e of events) {
    if (e.type !== 'assistant') continue
    for (const c of e.message?.content ?? []) {
      if (c.type === 'tool_use' && typeof c.name === 'string') toolUses.push({ name: c.name, relPath: relPathOf(c.input as Record<string, unknown>, work) })
    }
  }
  const result = [...events].reverse().find(e => e.type === 'result') ?? null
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

export async function runRound(r: RoundInput): Promise<RoundResult> {
  if (await isPaused()) throw new Error('MarkOS is paused. Press Resume to let the team work.')
  const bin = claudeBinary()
  if (!bin) throw new Error('Claude Code is not installed on this computer.')
  const root = r.root ?? engineerRoot()
  // A fresh scratch home and temp for the agent phase (nothing a test run left carries over).
  const place = runPlace(r.copy, root, 'agent', { fresh: true })
  const env = engineerEnv(process.env, { claudeBin: bin, tmp: place.tmp, work: place.work })
  // The account's real home for the credential denies, whatever HOME says (round 1 of the 7a review).
  const argv = engineerArgs({ copy: place.work, model: r.model, system: r.system, engineerRoot: realPath(root), support: realPath(supportDir()), home: userHomes()[0], maxTurns: r.maxTurns ?? MAX_TURNS })
  const run = launch(bin, argv)

  let file: string, args: string[], childEnv: Record<string, string>
  if (sandboxKind() === 'none') {
    // No OS sandbox here yet (Windows before 7b-4): only the tests may start the stand-in directly.
    if (!(r.directForTests && process.env.VITEST)) throw new SandboxUnavailable(FIX_WINDOWS)
    ;({ file, args } = run)
    childEnv = env
  } else {
    await ensureProbe(root)
    const cmd = sandboxCommand([run.file, ...run.args], { place, phase: 'agent', root, childEnv: env, extraRead: [realPath(path.dirname(bin))] })
    // On a Mac the environment is the allowlist itself; bubblewrap starts from nothing (--clearenv)
    // and sets the allowlist inside (--setenv), so it gets an empty one.
    ;({ file, args, env: childEnv } = cmd)
  }

  // A monotonic timer: the run's length, never the clock (a pinned test clock can't stretch it).
  const started = performance.now()
  const events: StreamEvent[] = []
  let stderr = ''
  let end: RoundEnd | null = null
  let stopNote: string | null = null
  const child: ChildProcess = spawn(file, args, { cwd: place.work, env: childEnv as unknown as NodeJS.ProcessEnv, detached: process.platform !== 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const stop = (why: RoundEnd, note: string) => { if (!end) { end = why; stopNote = note }; killTree(child.pid) }
  const untrackCall = trackCall(() => stop('paused', 'Paused by you.'))
  const untrackSeat = trackSeatWork(ENGINEER_KEY, reason => stop('turned_off', reason.message))
  const onAbort = () => stop('stopped', 'Stopped by you.')
  r.signal?.addEventListener('abort', onAbort, { once: true })
  if (r.signal?.aborted) onAbort()
  const timer = setTimeout(() => stop('timeout', 'The round reached its time limit.'), r.timeoutMs ?? ROUND_MS)

  const lines = lineSplitter(l => { try { events.push(JSON.parse(l) as StreamEvent) } catch { /* not an event */ } })
  child.stdout!.on('data', (b: Buffer) => lines.push(b))
  child.stderr!.on('data', (b: Buffer) => { stderr = (stderr + b.toString('utf8')).slice(-4000) })
  child.stdin!.on('error', () => { /* the child may exit before reading */ })
  child.stdin!.end(r.prompt)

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

  const read = readStream(events, place.work)
  let resetAt: Date | null = null
  let error: string | null = stopNote
  if (!end) {
    const res = read.result
    const apiError = events.find(e => e.type === 'assistant' && e.error)
    if (res && !res.is_error && !apiError) end = 'done'
    else {
      const message = res?.result ?? stderr.trim() ?? `exited with code ${code}`
      const f = classifyFailure(message || `exited with code ${code}`, apiError?.error)
      if (f.kind === 'usage_limit') { end = 'plan_limit'; resetAt = f.resetAt ?? null; error = 'Waiting for your Claude plan’s limit to reset.' }
      else { end = 'failed'; error = scrub(f.message) }
    }
  }
  const result: RoundResult = { end, text: scrub(read.text), numTurns: read.numTurns, usage: read.usage, costUsd: read.costUsd, terminalReason: read.terminalReason, toolUses: read.toolUses, resetAt, error }
  await record(r, result, Math.round(performance.now() - started))
  return result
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
