import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { confirmHere, fallbackAllowed, isLoopbackUrl, isOllamaCloud, onThisComputer, probeOllama, setOllamaProbe, showSaysRemote, whereItRuns } from '@/lib/company/local'
import { connectionsFile } from '@/lib/llm/connection'
import { setClockForTests } from '@/lib/utils/clock'

// One rule for "on this computer" (Slice 4a-1, D22): a loopback host only, never a cloud model.
const saved = process.env.OLLAMA_HOST
// Each write gets a later mtime than the one before, by a fixed step, so the cached read (keyed on
// mtime) always sees the change. Never a random offset: two random ones can land on the same
// mtime, and the cache then returns the earlier address (the flake seen once under Etc/GMT+1).
// Two seconds a step, so a file system that keeps whole seconds still tells them apart.
const MTIME_STEP_MS = 2000
let stamp = Math.floor(Date.now() / 1000) * 1000
function compat(baseUrl: string | null) {
  const file = connectionsFile()
  if (!baseUrl) { fs.rmSync(file, { force: true }); return }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ compat: { preset: 'custom', baseUrl } }))
  stamp += MTIME_STEP_MS
  const t = new Date(stamp)
  fs.utimesSync(file, t, t)
}
afterEach(() => {
  if (saved === undefined) delete process.env.OLLAMA_HOST
  else process.env.OLLAMA_HOST = saved
  compat(null)
})

describe('where a model runs', () => {
  it('Ollama: loopback is here, a private address is the network, anything else is remote', () => {
    const ref = { provider: 'ollama' as const, model: 'qwen2.5:7b' }
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    expect(whereItRuns(ref)).toBe('here')
    expect(onThisComputer(ref)).toBe(true)
    process.env.OLLAMA_HOST = 'http://192.168.1.5:11434'
    expect(whereItRuns(ref)).toBe('network')
    expect(onThisComputer(ref)).toBe(false)
    process.env.OLLAMA_HOST = 'http://models.example.com:11434'
    expect(whereItRuns(ref)).toBe('remote')
    // Not an IP literal: a name that starts 127. is somewhere else.
    process.env.OLLAMA_HOST = 'http://127.evil.com:11434'
    expect(whereItRuns(ref)).toBe('remote')
  })

  it('an Ollama cloud model is remote even through the loopback app (A16)', () => {
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    expect(isOllamaCloud('gpt-oss:120b-cloud')).toBe(true)
    expect(isOllamaCloud('kimi:cloud')).toBe(true)
    expect(isOllamaCloud('qwen2.5:7b')).toBe(false)
    expect(whereItRuns({ provider: 'ollama', model: 'gpt-oss:120b-cloud' })).toBe('remote')
    expect(fallbackAllowed({ provider: 'ollama', model: 'gpt-oss:120b-cloud' })).toBe(false)
  })

  it('OpenAI-compatible: localhost is here, 10.x is the network, a hosted API bills', () => {
    const ref = { provider: 'openai-compat' as const, model: 'm' }
    compat('http://localhost:1234/v1')
    expect(whereItRuns(ref)).toBe('here')
    compat('http://10.0.0.2:1234/v1')
    expect(whereItRuns(ref)).toBe('network')
    compat('https://openrouter.ai/api/v1')
    expect(whereItRuns(ref)).toBe('billed')
  })

  it('Claude Code is the plan; Gemini and the Anthropic API bill; only fake:local stands for here in tests', () => {
    expect(whereItRuns({ provider: 'claude-code', model: 'sonnet' })).toBe('plan')
    expect(whereItRuns({ provider: 'gemini', model: 'gemini-3.8-flash' })).toBe('billed')
    expect(whereItRuns({ provider: 'anthropic', model: 'claude-sonnet-5' })).toBe('billed')
    expect(whereItRuns({ provider: 'fake', model: 'local' })).toBe('here')
    expect(whereItRuns({ provider: 'fake', model: 'fake' })).toBe('unknown')
  })

  it('the fallback may use Ollama on this computer only, never a loopback server of another kind', () => {
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    expect(fallbackAllowed({ provider: 'ollama', model: 'qwen2.5:7b' })).toBe(true)
    compat('http://localhost:1234/v1')
    expect(fallbackAllowed({ provider: 'openai-compat', model: 'm' })).toBe(false)
    expect(fallbackAllowed({ provider: 'claude-code', model: 'sonnet' })).toBe(false)
    process.env.OLLAMA_HOST = 'http://192.168.1.5:11434'
    expect(fallbackAllowed({ provider: 'ollama', model: 'qwen2.5:7b' })).toBe(false)
  })
})

describe('review 4a: what "on this computer" really means', () => {
  it('only a loopback address written out: 127.x, ::1 or localhost; never *.localhost', () => {
    expect(isLoopbackUrl('http://127.0.0.1:11434')).toBe(true)
    expect(isLoopbackUrl('http://[::1]:11434')).toBe(true)
    expect(isLoopbackUrl('http://localhost:11434')).toBe(true)
    expect(isLoopbackUrl('http://ollama.localhost:11434')).toBe(false)
    expect(isLoopbackUrl('http://127.evil.com')).toBe(false)
    process.env.OLLAMA_HOST = 'http://ollama.localhost:11434'
    expect(onThisComputer({ provider: 'ollama', model: 'qwen2.5:7b' })).toBe(false)
  })

  it('/api/show: remote_host or remote_model makes a model remote; an answer that can’t be read does too', () => {
    expect(showSaysRemote({ remote_host: 'https://ollama.com:443', remote_model: 'gpt-oss:120b' })).toBe(true)
    expect(showSaysRemote({ remote_model: 'gpt-oss:120b' })).toBe(true)
    expect(showSaysRemote({ details: { family: 'llama' }, capabilities: ['completion'] })).toBe(false)
    expect(showSaysRemote({ details: { family: 'cloud' } })).toBe(true)
    expect(showSaysRemote(null)).toBe(true)
  })

  it('a cloud model copied to a plain name is found by asking Ollama, and then reads as remote everywhere', async () => {
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    const ref = { provider: 'ollama' as const, model: 'mymodel-review4a' }
    expect(whereItRuns(ref)).toBe('here')
    const asked: RequestInit[] = []
    const fake = (async (_url: unknown, init: RequestInit) => {
      asked.push(init)
      return new Response(JSON.stringify({ remote_host: 'https://ollama.com:443', remote_model: 'gpt-oss:120b' }), { status: 200 })
    }) as unknown as typeof fetch
    expect(await confirmHere(ref, fake)).toMatch(/runs on another computer/)
    expect(asked[0].redirect).toBe('error')
    // Both spellings, for Ollama versions that read `name` and ones that read `model`.
    expect(JSON.parse(String(asked[0].body))).toEqual({ model: 'mymodel-review4a', name: 'mymodel-review4a' })
    expect(whereItRuns(ref)).toBe('remote')
    expect(fallbackAllowed(ref)).toBe(false)
    setOllamaProbe(ref.model, null)
  })

  it('a model Ollama can’t answer for is refused (fails closed); one it says is here passes', async () => {
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    const down = (async () => { throw new Error('connect ECONNREFUSED') }) as unknown as typeof fetch
    expect(await confirmHere({ provider: 'ollama', model: 'qwen-down-review4a' }, down)).toMatch(/can’t treat it as on this computer/)
    const here = (async () => new Response(JSON.stringify({ details: { family: 'qwen2' } }), { status: 200 })) as unknown as typeof fetch
    expect(await confirmHere({ provider: 'ollama', model: 'qwen-here-review4a' }, here)).toBeNull()
    expect((await probeOllama('qwen-here-review4a')).where).toBe('here')
    setOllamaProbe('qwen-down-review4a', null)
    setOllamaProbe('qwen-here-review4a', null)
  })

  it('a model found remote stays remote when a later check times out (round 2)', async () => {
    process.env.OLLAMA_HOST = 'http://127.0.0.1:11434'
    const ref = { provider: 'ollama' as const, model: 'copied-cloud-round2' }
    const remote = (async () => new Response(JSON.stringify({ remote_host: 'https://ollama.com:443' }), { status: 200 })) as unknown as typeof fetch
    const down = (async () => { throw new Error('The operation was aborted due to timeout') }) as unknown as typeof fetch
    const t0 = Date.parse('2026-12-01T12:00:00Z')
    setClockForTests(t0)
    try {
      expect((await probeOllama(ref.model, undefined, remote)).where).toBe('remote')
      // Past the 10-minute cache: Ollama doesn't answer this time.
      setClockForTests(t0 + 11 * 60_000)
      expect((await probeOllama(ref.model, undefined, down)).where).toBe('remote')
      expect(whereItRuns(ref)).toBe('remote')
      expect(await confirmHere(ref, down)).not.toBeNull()
    } finally {
      setClockForTests(null)
      setOllamaProbe(ref.model, null)
    }
  })
})
