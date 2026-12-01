// One rule for "on this computer" (Slice 4a-1, D22), for everything in lib/company. lib/llm keeps
// its own wider idea of local (any Ollama, or a server on the local network) only to pick its
// limiter: a remote Ollama getting one call at a time is harmless. Everything that decides what
// is free, what a label says, what Keep everything on this computer allows and what the night's
// fallback may use reads this file.
//
//   here     an AI on this computer: Ollama on a loopback address with a model that isn't one
//            of Ollama's cloud models (by name, or by what /api/show said), or an
//            OpenAI-compatible server on a loopback address (127.x, ::1 or localhost only)
//   network  a server elsewhere on your network (a private address): no bill, not this computer
//   remote   an Ollama somewhere else, or one of Ollama's cloud models: cost unknown
//   plan     Claude Code, on your Claude plan
//   billed   an API key that bills per call (Gemini, the Anthropic API, OpenRouter and others)
//   unknown  nothing to go on (an OpenAI-compatible AI that isn't set up)
import { compatConnection, ollamaUrl } from '@/lib/llm/connection'
import { isNearbyUrl } from '@/lib/llm/presets'
import type { ModelRef } from '@/lib/llm/types'
import { nowMs } from '@/lib/utils/clock'

export type WhereItRuns = 'here' | 'network' | 'remote' | 'plan' | 'billed' | 'unknown'

type Ref = Pick<ModelRef, 'provider'> & { model?: string | null }

/**
 * One of Ollama's cloud models: served through the Ollama app on this computer, but run on
 * Ollama's servers. Named with a `-cloud` suffix (gpt-oss:120b-cloud) or a `cloud` tag
 * (A16: check the naming on a real install).
 */
export function isOllamaCloud(model: string | null | undefined): boolean {
  return /(^|[-:])cloud$/i.test(String(model ?? '').trim())
}

/**
 * A loopback address written out (review 4a): 127.x.x.x, ::1, or the name `localhost`, which the
 * system resolves to loopback by standard (RFC 6761) and which Ollama's own docs use. Never
 * `*.localhost` or any other name: what those resolve to depends on the system and Node version.
 */
export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  } catch {
    return false
  }
}

// ---- where an Ollama model really runs (review 4a, S3) --------------------------------------
// A name check alone can't see a model created FROM a cloud model (a Modelfile `FROM …-cloud`, or
// `ollama create` from one): it gets a name of its own and inherits the cloud model's remote fields
// (ollama create.go). `ollama cp` from a cloud model is refused by Ollama itself, so it isn't a way
// in. Ollama's /api/show answers `remote_host` and `remote_model` for a model that runs on another
// Ollama (its cloud included), and leaves them out for one on this computer (ollama api/types.go,
// ShowResponse, read at commit d0e8482). Names ending -cloud or :cloud are answered by Ollama's
// cloud, so the name rule stays in front of this probe. The answer is cached so the synchronous
// checks (whereItRuns, the gateway) can use it: a model found remote is remote.
type Probe = { at: number; where: 'here' | 'remote' | 'unknown'; why?: string }
const probeShared = globalThis as { __markosOllamaProbe?: Map<string, Probe> }
const probes = (probeShared.__markosOllamaProbe ??= new Map<string, Probe>())
const PROBE_OK_MS = 10 * 60_000
const PROBE_FAIL_MS = 30_000

const probeKey = (base: string, model: string) => `${base.replace(/\/+$/, '')} ${model}`

/** True when a /api/show answer marks the model as running somewhere else. */
export function showSaysRemote(body: unknown): boolean {
  if (!body || typeof body !== 'object') return true
  const b = body as Record<string, unknown>
  const filled = (v: unknown) => typeof v === 'string' ? v.trim() !== '' : v !== undefined && v !== null && v !== false
  if (filled(b.remote_host) || filled(b.remote_model)) return true
  // Any other field Ollama might add for it (remote_*), or a family that names the cloud.
  if (Object.keys(b).some(k => /^remote/i.test(k) && filled(b[k]))) return true
  const family = (b.details as { family?: unknown } | undefined)?.family
  return typeof family === 'string' && /cloud/i.test(family)
}

/** Tests only: what /api/show said, without asking Ollama. */
export function setOllamaProbe(model: string, where: Probe['where'] | null, base = ollamaUrl()) {
  if (where === null) probes.delete(probeKey(base, model))
  else probes.set(probeKey(base, model), { at: nowMs(), where })
}

/**
 * Asks Ollama where this model runs. 'unknown' when Ollama didn't answer, or answered something
 * MarkOS can't read: the callers that decide "on this computer" refuse it.
 */
export async function probeOllama(model: string, base = ollamaUrl(), fetcher: typeof fetch = fetch): Promise<Probe> {
  const key = probeKey(base, model)
  const cached = probes.get(key)
  if (cached && nowMs() - cached.at < (cached.where === 'unknown' ? PROBE_FAIL_MS : PROBE_OK_MS)) return cached
  let probe: Probe
  try {
    const res = await fetcher(`${base.replace(/\/+$/, '')}/api/show`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, name: model }),
      redirect: 'error', signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) probe = { at: nowMs(), where: 'unknown', why: `Ollama answered ${res.status} when asked about ${model}` }
    else probe = { at: nowMs(), where: showSaysRemote(await res.json()) ? 'remote' : 'here' }
  } catch (err) {
    probe = { at: nowMs(), where: 'unknown', why: `Ollama didn’t say where ${model} runs (${(err as Error).message})` }
  }
  // A model once found remote stays remote: a later timeout or error never turns it back into
  // "unknown", which the name rule would read as on this computer (round 2 of review 4a).
  if (probe.where === 'unknown' && cached?.where === 'remote') {
    const kept = { ...cached, at: nowMs() }
    probes.set(key, kept)
    return kept
  }
  probes.set(key, probe)
  return probe
}

/** Ollama's /api/show said this model runs on another computer (its cloud included). */
export function probedRemote(model: string | null | undefined): boolean {
  if (!model) return false
  return probes.get(probeKey(ollamaUrl(), model))?.where === 'remote'
}

/**
 * Before the fallback, the switch or the Test treats a model as on this computer: null when it is,
 * else why not, in plain words. An Ollama model is asked about (/api/show); one Ollama can't
 * answer for is refused (fails closed).
 */
export async function confirmHere(ref: Ref | null | undefined, fetcher?: typeof fetch): Promise<string | null> {
  if (!ref) return 'No model is chosen'
  if (!onThisComputer(ref)) return `${ref.model ?? ref.provider} isn’t on this computer`
  if (ref.provider !== 'ollama' || !ref.model) return null
  const probe = await probeOllama(ref.model, ollamaUrl(), fetcher)
  if (probe.where === 'remote') return `${ref.model} runs on another computer through Ollama (one of Ollama’s cloud models), not on this one`
  if (probe.where === 'unknown') return `${probe.why ?? `Ollama didn’t say where ${ref.model} runs`}, so MarkOS can’t treat it as on this computer`
  return null
}

/** Tests only: the ref `fake:local` stands for a model on this computer. Production never sees it. */
function fakeLocal(ref: Ref): boolean {
  return ref.provider === 'fake' && ref.model === 'local' && Boolean(process.env.VITEST)
}

/** Tests only: the ref `fake:billed` stands for a paid key (round 3). Production never sees it. */
function fakeBilled(ref: Ref): boolean {
  return ref.provider === 'fake' && ref.model === 'billed' && Boolean(process.env.VITEST)
}

function compatUrl(): string | null {
  try {
    return compatConnection()?.baseUrl ?? null
  } catch {
    return null
  }
}

/** Where a model runs, from the live AI settings. */
export function whereItRuns(ref: Ref | null | undefined): WhereItRuns {
  if (!ref) return 'unknown'
  switch (ref.provider) {
    case 'claude-code': return 'plan'
    case 'gemini':
    case 'anthropic': return 'billed'
    case 'fake': return fakeLocal(ref) ? 'here' : fakeBilled(ref) ? 'billed' : 'unknown'
    case 'ollama': {
      if (isOllamaCloud(ref.model) || probedRemote(ref.model)) return 'remote'
      const url = ollamaUrl()
      if (isLoopbackUrl(url)) return 'here'
      if (isNearbyUrl(url)) return 'network'
      return 'remote'
    }
    case 'openai-compat': {
      const url = compatUrl()
      if (!url) return 'unknown'
      if (isLoopbackUrl(url)) return 'here'
      if (isNearbyUrl(url)) return 'network'
      return 'billed'
    }
    default: return 'unknown'
  }
}

/** On this computer: a loopback host only, never another computer, never a cloud model. */
export function onThisComputer(ref: Ref | null | undefined): boolean {
  return whereItRuns(ref) === 'here'
}

/**
 * The only models the night's fallback may use (F1): Ollama on this computer. A loopback
 * OpenAI-compatible server is on this computer too, but the fallback is promised as "a free
 * model on your computer" through Ollama, so it stays to Ollama (and `fake:local` in tests).
 */
export function fallbackAllowed(ref: Ref | null | undefined): boolean {
  if (!ref || !onThisComputer(ref)) return false
  return ref.provider === 'ollama' || fakeLocal(ref)
}

/** Why a call was refused while everything stays on this computer, or in the night's fallback. */
export type LocalOnlyReason = 'web' | 'files' | 'cloud'

const REFUSED: Record<LocalOnlyReason, string> = {
  web: 'Needs the web, and everything stays on this computer',
  files: 'Needs your files',
  cloud: 'Needs a cloud AI',
}

/** A call the setup refused (not the seat's fault, and not the AI's). */
export class LocalOnlyRefused extends Error {
  constructor(readonly reason: LocalOnlyReason, message: string = REFUSED[reason]) {
    super(message)
    this.name = 'LocalOnlyRefused'
  }
}

/** The words a label shows next to a model. */
export function placeWords(where: WhereItRuns): string | null {
  if (where === 'here') return 'on this computer'
  if (where === 'network') return 'on another computer on your network'
  if (where === 'remote') return 'remote · cost unknown'
  if (where === 'plan') return 'on your Claude plan'
  if (where === 'billed') return 'billed'
  return null
}
