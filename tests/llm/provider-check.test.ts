import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GEMINI_FLASH } from '@/lib/llm/models'
import type { ModelRef } from '@/lib/llm/types'

// The provider check (Slice 4a-3, .github/workflows/provider-check.yml): runs only there, with
// MARKOS_PROVIDER_CHECK=1 and the maintainer's own keys. Each hosted AI gets one full-size Test
// and must return the task shape. Never run with anyone else's keys; its result is never quoted.
const on = process.env.MARKOS_PROVIDER_CHECK === '1'
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'markos-provider-check-'))
const saved = { home: process.env.MARKOS_HOME, force: process.env.MARKOS_FORCE_MODEL }
const refs: ModelRef[] = [
  ...(process.env.ANTHROPIC_API_KEY ? [{ provider: 'anthropic' as const, model: 'claude-sonnet-5' }] : []),
  ...(process.env.GEMINI_API_KEY ? [{ provider: 'gemini' as const, model: GEMINI_FLASH }] : []),
]

describe.skipIf(!on || !refs.length)('the full-size Test on the hosted AIs', () => {
  beforeAll(async () => {
    process.env.MARKOS_HOME = home
    delete process.env.MARKOS_FORCE_MODEL
    const { setPauseCheck } = await import('@/lib/company/call')
    setPauseCheck(() => false)
  })
  afterAll(() => {
    if (saved.home === undefined) delete process.env.MARKOS_HOME
    else process.env.MARKOS_HOME = saved.home
    if (saved.force !== undefined) process.env.MARKOS_FORCE_MODEL = saved.force
    fs.rmSync(home, { recursive: true, force: true })
  })

  for (const ref of refs) {
    it(`${ref.provider}:${ref.model} returns the task shape`, async () => {
      const { fullSizeTest } = await import('@/lib/company/ai-test')
      const r = await fullSizeTest(ref)
      console.log(`${ref.provider}:${ref.model}: ok=${r.ok} firstTry=${r.firstTry} seconds=${r.seconds}${r.error ? ` error=${r.error}` : ''}`)
      expect(r.ok).toBe(true)
    }, 300_000)
  }
})
