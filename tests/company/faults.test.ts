import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { InvalidOutputError } from '@/lib/llm'
import { ProviderError } from '@/lib/llm/types'
import { CapReached } from '@/lib/company/call'
import { LocalOnlyRefused } from '@/lib/company/local'
import { NOTHING_USABLE, OLLAMA_TEXT, aiCauseOf, faultOf } from '@/lib/company/faults'
import { aiCause } from '@/lib/company/ai-health'
import { readSource } from '../source'

// Failure sorting (Slice 4a-2): whose fault a failure is, from the error alone.
describe('faultOf', () => {
  it('every provider kind but aborted and empty is the provider’s', () => {
    for (const kind of ['not_configured', 'auth', 'billing', 'usage_limit', 'rate_limit', 'overloaded', 'bad_request', 'server', 'network', 'timeout'] as const) {
      expect(faultOf(new ProviderError('x', kind)), kind).toBe('provider')
    }
    expect(faultOf(new ProviderError('x', 'aborted'))).toBe('stopped')
    expect(faultOf(new ProviderError('x', 'empty'))).toBe('model')
  })

  it('a refusal by this computer’s settings is the provider’s, never the seat’s', () => {
    expect(faultOf(new LocalOnlyRefused('web'))).toBe('provider')
  })

  it('an unusable answer is the model’s; nothing usable is the seat’s; a cap is a cap', () => {
    expect(faultOf(new InvalidOutputError('bad', 'x'))).toBe('model')
    expect(faultOf(new Error(NOTHING_USABLE))).toBe('seat')
    expect(faultOf(new CapReached('attempts', 'x'))).toBe('cap')
    expect(faultOf(new Error('something else'))).toBeNull()
  })
})

describe('the AI’s cause in one line', () => {
  it('names a plan’s reset time, a stopped Ollama, a 15-minute step and a window that is too small', () => {
    const reset = new Date(2026, 11, 14, 14, 0)
    expect(aiCauseOf(new ProviderError('limit', 'usage_limit', 429, reset))).toBe('Your Claude plan’s usage limit is reached until 14:00')
    expect(aiCauseOf(new ProviderError('Ollama isn’t running at http://127.0.0.1:11434. Open the Ollama app (or run `ollama serve`), then try again.', 'not_configured'))).toBe('Ollama isn’t running on this computer')
    expect(aiCauseOf(new ProviderError('qwen2.5:7b took more than 15 minutes to answer. Try a smaller model in Settings.', 'bad_request'))).toBe('A step took more than 15 minutes on qwen2.5:7b. Try a smaller model')
    expect(aiCauseOf(new ProviderError('This step is about 70,000 tokens long: with room left for an answer, that’s more than the 65,536-token window', 'bad_request'))).toBe('Too long for this model’s window')
    expect(aiCauseOf(new ProviderError('This step is longer than qwen can take at once, so Ollama refused it rather than cut it short. x', 'bad_request'))).toBe('Too long for this model’s window')
    expect(aiCauseOf(new InvalidOutputError('bad', 'x'))).toBeNull()
  })

  it('every string matched is still in lib/llm/providers/ollama.ts (a change there fails here, not silently)', () => {
    const src = readSource(path.join(__dirname, '..', '..', 'lib', 'llm', 'providers', 'ollama.ts'))
    for (const [k, text] of Object.entries(OLLAMA_TEXT)) expect(src, k).toContain(text)
  })

  it('a night’s log gives the first provider cause, never a done step’s', () => {
    expect(aiCause([{ status: 'done' }, { status: 'failed', fault: 'seat' }, { status: 'failed', fault: 'provider', cause: 'Ollama isn’t running on this computer' }])).toBe('Ollama isn’t running on this computer')
    expect(aiCause([{ status: 'failed', fault: 'model' }])).toBeNull()
    expect(aiCause(null)).toBeNull()
  })
})
