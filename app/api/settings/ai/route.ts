import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { clearSeatModels, loadModelOverrides } from '@/lib/company/seats'
import { customerMoveAsks, customerProviderLine, endpointOf } from '@/lib/ui/settings'
import { cleanBaseUrl, readConnections, writeConnections, type AiConnections } from '@/lib/llm/connection'
import { AGENTS, DEFAULT_KEY, allowedRef, modelFor, parseRef, validModelId } from '@/lib/llm/models'
import { isLocalUrl, presetById } from '@/lib/llm/presets'
import { listCompatModels } from '@/lib/llm/providers/openai-compat'
import { listOllamaModels } from '@/lib/llm/providers/ollama'
import { ProviderError } from '@/lib/llm/types'
import { describeFailure } from '@/lib/engine/orchestrator'

// Settings → Your AI. Keys are written to MarkOS's own folder on this computer
// (lib/llm/connection.ts) and never come back out: the browser only learns
// whether one is saved.

type Body = {
  action?: 'models' | 'save' | 'key' | 'claude' | 'team'
  ref?: string
  preset?: string
  baseUrl?: string
  apiKey?: string
  model?: string
  provider?: 'gemini' | 'anthropic'
  /** The founder's own click to move the Customer team to another provider with the team. */
  confirmCustomerProvider?: boolean
}

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })

/** The connection a request describes, falling back to the saved key for the same server. */
function described(body: Body, saved: AiConnections) {
  const preset = presetById(body.preset)
  if (!preset) return { error: 'Pick an AI from the list.' as const }
  const baseUrl = cleanBaseUrl(body.baseUrl?.trim() || preset.baseUrl)
  if (!baseUrl) return { error: 'That address doesn’t look right. Use https://…, or http:// only for this computer or your own network.' as const }
  const typed = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  if (typed && !/^[\x21-\x7e]{8,512}$/.test(typed)) return { error: 'That key has characters a key can’t contain.' as const }
  const reuse = saved.compat && saved.compat.baseUrl === baseUrl ? saved.compat.apiKey : undefined
  const apiKey = typed || reuse || undefined
  if (preset.provider === 'openai-compat' && preset.needsKey && !apiKey && !isLocalUrl(baseUrl)) {
    return { error: `${preset.label} needs an API key. Get one at ${preset.link}` as const }
  }
  return { preset, baseUrl, apiKey }
}

/**
 * A team-wide change moves the Customer team too (setTeam clears every seat's own model), and
 * customers' emails then go to the new provider (FINAL A5). Like changing that one seat
 * (app/api/settings/models), it needs its own click: without { confirmCustomerProvider: true },
 * a 409 with the words to show. Returns that response, or null when no confirm is needed.
 * The server counts, not just the provider (review 4b round 2, must-fix 3): OpenAI-compatible
 * covers LM Studio on this computer and every cloud company, so LM Studio to DeepSeek, or OpenAI
 * to DeepSeek, asks too. `conn` is the connection the change saves (the saved one otherwise).
 */
async function needsCustomerConfirm(body: Body, ref: string | null, conn: AiConnections = readConnections()): Promise<NextResponse | null> {
  if (body.confirmCustomerProvider === true) return null
  await loadModelOverrides()
  const before = modelFor('cx').provider
  // Where the Customer team runs after the change, by modelFor's own order with the new team choice.
  const env = (k: string) => parseRef(process.env[k])
  const after = (env('MARKOS_FORCE_MODEL') ?? env('MARKOS_MODEL_CX') ?? (ref ? parseRef(ref) : null) ?? env('MARKOS_MODEL_DEFAULT') ?? AGENTS.cx.model).provider
  const was = endpointOf(before, readConnections())
  const will = endpointOf(after, conn)
  if (!customerMoveAsks({ provider: before, key: was.key }, { provider: after, key: will.key, nearby: will.nearby })) return null
  return NextResponse.json({ error: customerProviderLine(after, will.words), confirm: 'cx' }, { status: 409 })
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Body
  const saved = readConnections()

  try {
    if (body.action === 'key') {
      if (body.provider !== 'gemini' && body.provider !== 'anthropic') return fail('Unknown provider.')
      const key = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
      if (key && !/^[\x21-\x7e]{8,512}$/.test(key)) return fail('That key has characters a key can’t contain.')
      const next = { ...saved }
      if (body.provider === 'gemini') next.geminiKey = key || undefined
      else next.anthropicKey = key || undefined
      writeConnections(next)
      return NextResponse.json({ success: true })
    }

    if (body.action === 'team') {
      // A known model (Gemini, Anthropic API, Claude Code) for the whole team.
      if (!allowedRef(body.ref)) return fail('Pick a model from the list.')
      const ask = await needsCustomerConfirm(body, body.ref as string)
      if (ask) return ask
      await setTeam(body.ref as string)
      return NextResponse.json({ success: true })
    }

    if (body.action === 'claude') {
      // Back to the default: Claude Code for the whole team.
      const ask = await needsCustomerConfirm(body, null)
      if (ask) return ask
      await setTeam(null)
      return NextResponse.json({ success: true })
    }

    const d = described(body, saved)
    if ('error' in d) return fail(d.error as string)

    if (body.action === 'models') {
      const models = d.preset.provider === 'ollama'
        ? await listOllamaModels(d.baseUrl)
        : await listCompatModels({ baseUrl: d.baseUrl, apiKey: d.apiKey })
      return NextResponse.json({ models: models.slice(0, 500) })
    }

    if (body.action === 'save') {
      if (!validModelId(body.model)) return fail('Type or pick the model to use.')
      const next: AiConnections = { ...saved }
      if (d.preset.provider === 'ollama') next.ollama = { baseUrl: d.baseUrl }
      else next.compat = { preset: d.preset.id, baseUrl: d.baseUrl, apiKey: d.apiKey }
      // Asked before anything is written, so a Cancel changes nothing.
      const ask = await needsCustomerConfirm(body, `${d.preset.provider}:${body.model}`, next)
      if (ask) return ask
      writeConnections(next)
      await setTeam(`${d.preset.provider}:${body.model}`)
      return NextResponse.json({ success: true })
    }

    return fail('Unknown action.')
  } catch (err) {
    const message = err instanceof ProviderError ? err.message : describeFailure(err).message
    return fail(message)
  }
}

/** The whole team on one AI: the team-wide choice replaces every per-agent pick. */
async function setTeam(ref: string | null) {
  const models = ref ? { [DEFAULT_KEY]: ref } : {}
  const { error } = await db().from('profiles').update({ agent_models: models }).eq('id', 1)
  if (error) throw new Error(error.message)
  // Every seat too: a seat left on its own model would stay on the old AI.
  await clearSeatModels()
}
