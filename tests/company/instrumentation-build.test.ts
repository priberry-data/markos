import { afterEach, describe, expect, it, vi } from 'vitest'

// `next build` loads instrumentation.ts too (review 6b nit): with NEXT_PHASE set to the build
// phase, register() must touch nothing (no database, no timers). Its first step is mocked so a
// register() that goes on is seen at once, and nothing real starts.
const reached = vi.fn(() => { throw new Error('register went on') })
vi.mock('@/lib/company/call', () => ({ setPauseCheck: reached }))

const saved = { runtime: process.env.NEXT_RUNTIME, phase: process.env.NEXT_PHASE }
afterEach(() => {
  process.env.NEXT_RUNTIME = saved.runtime
  if (saved.phase === undefined) delete process.env.NEXT_PHASE
  else process.env.NEXT_PHASE = saved.phase
  reached.mockClear()
})

describe('instrumentation during next build', () => {
  it('does nothing in the build phase', async () => {
    process.env.NEXT_RUNTIME = 'nodejs'
    process.env.NEXT_PHASE = 'phase-production-build'
    const { register } = await import('@/instrumentation')
    await register()
    expect(reached).not.toHaveBeenCalled()
  })

  it('goes on when the server starts (the control)', async () => {
    process.env.NEXT_RUNTIME = 'nodejs'
    delete process.env.NEXT_PHASE
    const { register } = await import('@/instrumentation')
    await expect(register()).rejects.toThrow('register went on')
  })
})
