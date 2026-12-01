import { NextResponse } from 'next/server'
import { NO_SEARCH, generateText, searchModelFor } from '@/lib/company/llm'
import { CapReached } from '@/lib/company/call'
import { compatConnection } from '@/lib/llm/connection'
import { AGENT_KEYS, modelFor, parseRef, refToString, shapeModelFor } from '@/lib/llm/models'
import { confirmHere, fallbackAllowed } from '@/lib/company/local'
import { fullSizeTest, smallModel } from '@/lib/company/ai-test'
import { workingAgents } from '@/lib/company/privacy'
import { loadModelOverrides } from '@/lib/company/seats'
import { claudeAuthStatus } from '@/lib/llm/providers/claude-code'
import { claudeInstallHint } from '@/lib/llm/install-hint'
import { listGeminiModels } from '@/lib/llm/providers/gemini'
import { listCompatModels } from '@/lib/llm/providers/openai-compat'
import { listOllamaModels } from '@/lib/llm/providers/ollama'
import type { ModelRef } from '@/lib/llm/types'
import { modelLabel } from '@/lib/llm/ai-status'
import { describeFailure } from '@/lib/engine/orchestrator'
import { nowMs } from '@/lib/utils/clock'

/**
 * Check the AI setup end to end, for whichever AIs the agents use: Claude Code
 * is installed and signed in; every configured model exists for its key or
 * server; the team's AI answers; and, if any AI that's set up can search, a tiny
 * live search returns sources.
 *
 * Its two AI calls are like every other: at most 3 attempts, a time limit (shorter
 * than the team's, TEST_DEADLINE_MS), and none while MarkOS is Paused (Pause stops
 * every AI call, this one included; pressing Pause mid-test stops it too).
 */
const TEST_DEADLINE_MS = 150_000
export async function POST(req?: Request) {
  // The team default, the marketing agents and every seat's own model (lib/company/seats.ts).
  await loadModelOverrides()
  const body = req ? (await req.json().catch(() => ({}))) as { action?: unknown; model?: unknown } : {}
  if (body.action === 'full') {
    // One model on this computer, for the night's fallback (Slice 4a-4): only Ollama here.
    if (body.model !== undefined) {
      const ref = parseRef(body.model)
      if (!ref || !fallbackAllowed(ref)) return NextResponse.json({ ok: false, error: 'Only an Ollama model on this computer can be tested here.' }, { status: 400 })
      // Asked where it really runs first (review 4a, S3): never a cloud model under another name.
      const why = await confirmHere(ref)
      if (why) return NextResponse.json({ ok: false, error: `${why}.` }, { status: 400 })
      return fullSizeTests([ref])
    }
    return fullSizeTests()
  }

  const searcher = searchModelFor('research')
  const refs: ModelRef[] = [...AGENT_KEYS.flatMap(k => [modelFor(k), shapeModelFor(k)]), ...(searcher ? [searcher] : [])]
  const providers = new Set(refs.map(r => r.provider))
  const modelsOf = (p: ModelRef['provider']) => [...new Set(refs.filter(m => m.provider === p).map(m => m.model))]

  try {
    let claude: Awaited<ReturnType<typeof claudeAuthStatus>> | null = null
    if (providers.has('claude-code')) {
      claude = await claudeAuthStatus()
      if (!claude.installed) {
        return NextResponse.json({ ok: false, claude, error: `Claude Code is not installed. ${claudeInstallHint()} Or pick another AI above.` })
      }
      if (!claude.loggedIn) {
        return NextResponse.json({ ok: false, claude, error: 'Claude Code is installed but not signed in. In a terminal run `claude`, then type /login.' })
      }
    }

    // A model the key or server doesn't have would fail every run with a confusing error.
    const checks: Array<{ models: string[]; list: () => Promise<string[]>; hint: string; filter?: RegExp }> = []
    if (providers.has('gemini')) checks.push({ models: modelsOf('gemini'), list: listGeminiModels, hint: 'This Gemini key can’t use', filter: /flash|pro/ })
    if (providers.has('ollama')) checks.push({ models: modelsOf('ollama'), list: () => listOllamaModels(), hint: 'Ollama doesn’t have (run `ollama pull <name>` in a terminal)' })
    const compat = compatConnection()
    if (providers.has('openai-compat') && compat) {
      checks.push({
        models: modelsOf('openai-compat'),
        // Not every server lists its models; then the live test below is the check.
        list: () => listCompatModels(compat).catch(() => [] as string[]),
        hint: 'Your AI server doesn’t list',
      })
    }
    for (const c of checks) {
      const available = await c.list()
      if (!available.length) continue
      const missing = c.models.filter(m => !available.includes(m))
      if (missing.length) {
        return NextResponse.json({
          ok: false, missing,
          suggestions: available.filter(a => !c.filter || c.filter.test(a)).slice(0, 12),
          error: `${c.hint} ${missing.join(', ')}. Pick one it has in Settings.`,
        })
      }
    }

    // The team's own AI answers.
    const team = modelFor('chief_of_staff')
    const started = nowMs()
    const hello = await generateText({ agent: 'chief_of_staff' }, {
      system: 'Answer in a few words.',
      prompt: 'Reply with: ready',
      maxOutputTokens: 200,
      purpose: 'connection test',
    }, { deadlineMs: TEST_DEADLINE_MS })
    const answer = { model: modelLabel(team), text: hello.text.slice(0, 120), seconds: Math.round((nowMs() - started) / 100) / 10 }

    if (!searcher) return NextResponse.json({ ok: true, claude, answer, search: null, noSearch: NO_SEARCH })

    const search = await generateText({ agent: 'research' }, {
      system: 'Answer in one sentence.',
      prompt: 'Search the web: what is today’s date, and one headline from today’s news?',
      grounded: true,
      maxOutputTokens: 300,
      purpose: 'connection test',
    }, { deadlineMs: TEST_DEADLINE_MS })
    return NextResponse.json({
      ok: true,
      claude,
      answer,
      search: { answer: search.text.slice(0, 300), sources: search.sources.length, via: modelLabel(search.model) },
    })
  } catch (err) {
    if (err instanceof CapReached && err.cap === 'paused') {
      return NextResponse.json({ ok: false, paused: true, error: 'MarkOS is Paused, so no AI call runs, this test included. Press Resume, then test again.' })
    }
    return NextResponse.json({ ok: false, error: describeFailure(err).message }, { status: 400 })
  }
}

/**
 * The full-size Test (Slice 4a-3): one real-sized job, about a made-up product, to each distinct
 * model the team uses. Like every call it is refused while Paused. Results are saved on this
 * computer (ai-policy.json); a model that fails it, or needs a second try, is asked for simple answers.
 */
async function fullSizeTests(only?: ModelRef[]) {
  const seen = new Map<string, ModelRef>()
  for (const r of only ?? workingAgents().map(k => modelFor(k))) seen.set(refToString(r), r)
  const results: Array<{ model: string; label: string; seconds: number; ok: boolean; firstTry: boolean; simple: boolean; error?: string }> = []
  try {
    for (const ref of seen.values()) {
      const r = await fullSizeTest(ref)
      results.push({ model: refToString(ref), label: modelLabel(ref), seconds: r.seconds, ok: r.ok, firstTry: r.firstTry, simple: smallModel(ref), ...(r.error ? { error: r.error } : {}) })
    }
    return NextResponse.json({ ok: results.every(r => r.ok), results })
  } catch (err) {
    if (err instanceof CapReached && err.cap === 'paused') {
      return NextResponse.json({ ok: false, paused: true, error: 'MarkOS is Paused, so no AI call runs, this test included. Press Resume, then test again.' })
    }
    return NextResponse.json({ ok: false, error: describeFailure(err).message, results }, { status: 400 })
  }
}
