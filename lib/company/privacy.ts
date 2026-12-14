// "Keep everything on this computer" (FINAL §9, Slice 4a-1). A switch in Settings, stored in
// ai-policy.json in MarkOS's own folder on this computer (beside ai.json, readable only by you),
// never in the database: a restore loads a backup's rows, and a privacy setting must never be
// loosened by one (D20). The night's fallback (4a-4) and the full-size Test results (4a-3) live in
// the same file, because they describe this computer's AI, as ai.json does.
//
// When it is on, MarkOS uses only an AI on this computer (lib/company/local.ts): no cloud AI, no
// web search (not even one lent to another AI), no morning email, no Firecrawl or r.jina.ai
// reading your site (this computer still fetches it itself), and on a Mac the nightly backup stays
// in the MarkOS folder instead of iCloud Drive (F7). Still going out: emails and posts the founder
// chooses to send, this computer's own visits to their site, connected databases, and dictation.
//
// Unset, it is on when every seat's model runs on this computer, and off otherwise (D21); the first
// time it works out as on, it is saved as on (review 4a, S1).
// MARKOS_KEEP_LOCAL=1 still forces it on, for CI and older setups. Read at call time, so a test
// can flip it.
import fs from 'node:fs'
import path from 'node:path'
import { AGENTS, AGENT_KEYS, modelFor, parseRef, refToString, teamDefault, type AgentKey } from '@/lib/llm/models'
import { supportDir } from '@/lib/utils/app-dirs'
import { RETIRED_AGENT_KEYS } from '@/lib/engine/schemas'
import { confirmHere, fallbackAllowed, onThisComputer } from './local'

/** One full-size Test of a model (4a-3). */
export interface ModelTest { at: string; seconds: number; ok: boolean; firstTry: boolean }

export interface AiPolicy {
  /** The founder's own choice. Unset: follows the models (D21). */
  keepLocal?: boolean
  /** What the server last worked out for an unset switch, so the start script can read it (F7). */
  derivedKeepLocal?: boolean
  /** When the Claude plan runs out at night, carry on with this model on this computer (F1). */
  fallback?: { on: boolean; model: string }
  /** The last full-size Test per model ref ("ollama:qwen2.5:7b"). */
  tests?: Record<string, ModelTest>
  /** Models the founder asked for simple answers from (Advanced). */
  simpleAnswers?: string[]
  /**
   * Each hired seat's Test before its first task (Slice 7c-2, D107), by seat key: for one trial
   * (its start) and one model. Kept with this computer's AI, as the per-model tests are.
   */
  firstTests?: Record<string, { trial: string; model: string; at: string; ok: boolean; seconds: number; error?: string }>
  /** Never saved: the file is there but couldn't be read (aiPolicy fails closed). */
  unreadable?: true
}

export const aiPolicyFile = () => path.join(/*turbopackIgnore: true*/ supportDir(), 'ai-policy.json')

let cache: { mtimeMs: number; size: number; file: string; value: AiPolicy } | null = null

/**
 * A file that is there but can't be read (review 4a): the switch reads as on, and nothing
 * rewrites the file, so the founder's choice, the fallback and the Test results aren't lost.
 */
const UNREADABLE: AiPolicy = Object.freeze({ keepLocal: true, unreadable: true }) as AiPolicy

/** Said when a change can't be saved because ai-policy.json can't be read. */
export const POLICY_UNREADABLE = 'MarkOS can’t read ai-policy.json in its folder on this computer, so Keep everything on this computer stays on and nothing was changed. Fix or delete that file, then try again.'

/** The policy file, cached by its modified time (as ai.json is read). Missing: empty. There but unreadable: the switch on. */
export function aiPolicy(): AiPolicy {
  const file = aiPolicyFile()
  let mtimeMs: number
  let size: number
  try {
    const st = fs.statSync(file)
    mtimeMs = st.mtimeMs
    size = st.size
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? {} : UNREADABLE
  }
  // Size as well as the time: two writes inside one clock tick (coarse on some Windows file
  // systems) keep the same mtime, and the second must not be served from the first's cache.
  if (cache && cache.file === file && cache.mtimeMs === mtimeMs && cache.size === size) return cache.value
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return UNREADABLE
    const value = raw as AiPolicy
    cache = { mtimeMs, size, file, value }
    return value
  } catch {
    return UNREADABLE
  }
}

/** Whether ai-policy.json is there but couldn't be read. */
export function aiPolicyUnreadable(): boolean {
  return aiPolicy().unreadable === true
}

/** Writes the whole file: a temporary file and a rename, so it is never half-written; 0600. */
export function writeAiPolicy(next: AiPolicy): void {
  const file = aiPolicyFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
  try { fs.chmodSync(file, 0o600) } catch { /* Windows: the folder is already per-user */ }
  cache = null
}

/** Changes some fields and keeps the rest. Refused (throws) while the file can't be read: it is never overwritten. */
export function updateAiPolicy(patch: Partial<AiPolicy>): AiPolicy {
  const current = aiPolicy()
  if (current.unreadable) throw new Error(POLICY_UNREADABLE)
  const next = { ...current, ...patch }
  writeAiPolicy(next)
  return next
}

// Whether this process has read the seats' models yet (lib/company/seats.ts loadModelOverrides).
// Before that, modelFor answers with the built-in defaults, which say nothing about this
// computer, so the derived value comes from the file instead. On globalThis, like call.ts's stores.
const shared = globalThis as { __markosModelsLoaded?: boolean }

/**
 * The seats and agents whose models decide the derived value: everything that can still work.
 * `platform` stays (7a-1): Security runs as it, so its model can still send calls off this computer.
 */
export function workingAgents(): AgentKey[] {
  return AGENT_KEYS.filter(k => !RETIRED_AGENT_KEYS.includes(k))
}

/** Every working seat's model is on this computer. Needs the models loaded. */
export function derivedKeepLocal(): boolean {
  return workingAgents().every(k => onThisComputer(modelFor(k)))
}

/**
 * Called after the seats' models are read: remembers the derived value for the start script, and
 * the first time the switch works out as on (every seat here now, or the server last saw it on),
 * saves it as on (review 4a, S1). From then on it stays on until the founder turns it off: a
 * restore whose seats use a cloud AI, or one seat moved to a cloud model, can't turn it off with
 * no click. A file that can't be read is never rewritten.
 */
export function noteModelsLoaded(): void {
  shared.__markosModelsLoaded = true
  try {
    const p = aiPolicy()
    if (p.unreadable) return
    const derived = derivedKeepLocal()
    const patch: Partial<AiPolicy> = {}
    if (p.derivedKeepLocal !== derived) patch.derivedKeepLocal = derived
    if (typeof p.keepLocal !== 'boolean' && (derived || p.derivedKeepLocal === true)) patch.keepLocal = true
    if (Object.keys(patch).length) updateAiPolicy(patch)
  } catch (err) {
    console.error('[markos] could not save the keep-local default:', (err as Error).message)
  }
}

/**
 * Is Keep everything on this computer on? Synchronous: brief-email.ts and the AI gateway call it
 * on every send and every call.
 */
export function keepEverythingLocal(env: Record<string, string | undefined> = process.env): boolean {
  if (env.MARKOS_KEEP_LOCAL?.trim() === '1') return true
  const p = aiPolicy()
  if (typeof p.keepLocal === 'boolean') return p.keepLocal
  if (shared.__markosModelsLoaded) return derivedKeepLocal()
  return p.derivedKeepLocal === true
}

/** Seats whose model is not on this computer, in the founder's words. */
export function seatsNotHere(): Array<{ key: AgentKey; name: string; model: string }> {
  return workingAgents().filter(k => !onThisComputer(modelFor(k))).map(k => ({ key: k, name: AGENTS[k].name, model: refToString(modelFor(k)) }))
}

export type KeepLocalResult = { ok: true; keepLocal: boolean } | { ok: false; error: string; seats: Array<{ key: AgentKey; name: string; model: string }> }

/**
 * The founder's click on the switch. Turning it on is refused while any seat runs on an AI that
 * isn't on this computer, with the list of seats to switch first: a half-on switch would be a
 * false promise (D21). Turning it off always works.
 */
export async function setKeepLocal(on: boolean): Promise<KeepLocalResult> {
  if (aiPolicyUnreadable()) return { ok: false, error: POLICY_UNREADABLE, seats: [] }
  if (on) {
    const { loadModelOverrides } = await import('./seats')
    await loadModelOverrides()
    const seats = seatsNotHere()
    if (seats.length) {
      return { ok: false, error: `First move these to a model on this computer: ${seats.map(s => s.name).join(', ')}.`, seats }
    }
    // Each Ollama model is asked where it really runs (S3): a cloud model under another name, or
    // one Ollama can't answer for, keeps the switch off.
    const checked = new Map<string, string | null>()
    for (const k of workingAgents()) {
      const ref = modelFor(k)
      const key = refToString(ref)
      if (!checked.has(key)) checked.set(key, await confirmHere(ref))
      const why = checked.get(key)
      if (why) return { ok: false, error: `${why}. Move ${AGENTS[k].name} to a model on this computer first.`, seats: [{ key: k, name: AGENTS[k].name, model: key }] }
    }
  }
  updateAiPolicy({ keepLocal: on })
  return { ok: true, keepLocal: on }
}

/** Ollama models on this computer whose last full-size Test passed: what the fallback may use (F1). */
export function fallbackModels(): string[] {
  return Object.entries(aiPolicy().tests ?? {})
    .filter(([key, t]) => t.ok && fallbackAllowed(parseRef(key)))
    .map(([key]) => key)
    .sort()
}

/** The fallback row shows only on a Claude plan team with a tested model on this computer. */
export function fallbackOffered(): boolean {
  return teamDefault()?.provider === 'claude-code' && fallbackModels().length > 0
}

export type FallbackResult = { ok: true; fallback: { on: boolean; model: string } } | { ok: false; error: string }

/**
 * The founder's click on "When your Claude plan runs out at night". Turning it on is refused
 * unless the team runs on the Claude plan and the model is Ollama on this computer with a passing
 * full-size Test. Turning it off always works and keeps the model chosen.
 */
export async function setFallback(next: { on: boolean; model?: string }): Promise<FallbackResult> {
  const current = aiPolicy().fallback
  const model = next.model ?? current?.model ?? ''
  if (next.on) {
    const { loadModelOverrides } = await import('./seats')
    await loadModelOverrides()
    if (teamDefault()?.provider !== 'claude-code') return { ok: false, error: 'This is for a team on your Claude plan.' }
    if (!fallbackModels().includes(model)) {
      return { ok: false, error: 'Choose an Ollama model on this computer that passed the full-size Test.' }
    }
    const why = await confirmHere(parseRef(model))
    if (why) return { ok: false, error: `${why}.` }
  }
  if (aiPolicyUnreadable()) return { ok: false, error: POLICY_UNREADABLE }
  const fallback = { on: next.on, model }
  updateAiPolicy({ fallback })
  return { ok: true, fallback }
}
