import { readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { repoRel } from '../repo-rel'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { configureAccounting, ProviderError } from '@/lib/llm'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import { CapReached, countAttempt, guarded, installCallCaps, setPauseCheck } from '@/lib/company/call'
import { generateText } from '@/lib/company/llm'
import { db } from '@/lib/db'
import { pause, resume } from '@/lib/company/controls'
import { resetControls } from './controls-helpers'
import { readSource } from '../source'

// Every AI call runs under caps: at most 3 provider attempts and a deadline.
let attempts = 0
beforeAll(() => {
  installCallCaps() // first, so the in-memory recorder below replaces it
  configureAccounting({ record: async () => { attempts++; countAttempt() }, lookupSpent: async () => 0 })
})
afterAll(() => { setPauseCheck(() => false) })
const ctx = { agent: 'cto' as const }
const args = { system: 's', prompt: 'p', purpose: 'test' }
// Like a real provider: never answers, but stops when its signal aborts.
const slow = (req: { signal?: AbortSignal }) => new Promise<never>((_, reject) => {
  req.signal?.addEventListener('abort', () => reject(new ProviderError('Cancelled.', 'aborted')), { once: true })
})

describe('guarded AI calls', () => {
  it('stops a call that keeps failing after exactly 3 recorded attempts', async () => {
    attempts = 0
    setFakeHandler(() => { throw new ProviderError('busy', 'overloaded') })
    const err = await generateText(ctx, args).catch(e => e)
    expect(attempts).toBe(3)
    expect(err).toBeInstanceOf(CapReached)
    expect((err as CapReached).cap).toBe('attempts')
  }, 30_000)

  it('cuts a slow call at its deadline, and says it was the time limit', async () => {
    setFakeHandler(slow)
    const err = await guarded(ctx, c => import('@/lib/llm').then(m => m.generateText(c, args)), { deadlineMs: 300 }).catch(e => e)
    expect(err).toBeInstanceOf(CapReached)
    expect((err as CapReached).cap).toBe('minutes')
  })

  it('a founder’s Stop stays a Stop, not a cap', async () => {
    setFakeHandler(slow)
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 100)
    const err = await generateText({ ...ctx, signal: stop.signal }, args).catch(e => e)
    expect(err).not.toBeInstanceOf(CapReached)
  })

  it('while Paused, no attempt is made', async () => {
    attempts = 0
    setPauseCheck(() => true)
    setFakeHandler(() => ({ text: 'hi' }))
    const err = await generateText(ctx, args).catch(e => e)
    expect(err).toBeInstanceOf(CapReached)
    expect(attempts).toBe(0)
    setPauseCheck(() => false)
  })

  it('with nothing wired at boot, a guarded call still asks the controls in the database', async () => {
    attempts = 0
    setPauseCheck(null)
    await db().from('company_controls').upsert({ id: 1, paused_at: new Date().toISOString() })
    try {
      setFakeHandler(() => ({ text: 'hi' }))
      const err = await generateText(ctx, args).catch(e => e)
      expect(err).toBeInstanceOf(CapReached)
      expect((err as CapReached).cap).toBe('paused')
      expect(attempts).toBe(0)
    } finally {
      await resetControls()
      setPauseCheck(() => false)
    }
  })

  it('Pause stops a call already in flight, even one made inside a request (no job)', async () => {
    setFakeHandler(slow)
    const call = generateText(ctx, args).catch(e => e)
    await new Promise(r => setTimeout(r, 50))
    try {
      await pause()
      const err = await Promise.race([call, new Promise(r => setTimeout(() => r('still running'), 5000))])
      expect(err).toBeInstanceOf(CapReached)
      expect((err as CapReached).cap).toBe('paused')
    } finally {
      await resume()
      await resetControls()
    }
  })

  it('Settings → Test AI connection: nothing runs while Paused, and it is capped like any call', async () => {
    const { POST } = await import('@/app/api/settings/test-ai/route')
    attempts = 0
    setPauseCheck(() => true)
    try {
      setFakeHandler(() => ({ text: 'ready' }))
      const paused = await (await POST()).json()
      expect(paused).toMatchObject({ ok: false, paused: true })
      expect(paused.error).toMatch(/Paused/)
      expect(attempts).toBe(0)
    } finally { setPauseCheck(() => false) }
    setFakeHandler(() => { throw new ProviderError('busy', 'overloaded') })
    const failed = await (await POST()).json()
    expect(failed.ok).toBe(false)
    expect(attempts).toBe(3)
    setFakeHandler(() => ({ text: 'ready' }))
    attempts = 0
    const ok = await (await POST()).json()
    expect(ok).toMatchObject({ ok: true })
    expect(ok.answer.text).toBe('ready')
  }, 60_000)

  it('no file outside lib/llm and lib/company calls the AI functions directly', () => {
    const repo = resolve(__dirname, '../..')
    // No exceptions: Settings → Test AI connection goes through the caps and Pause too.
    const pending = new Set<string>()
    const hits: string[] = []
    const walk = (d: string) => readdirSync(d).forEach(f => {
      const p = join(d, f)
      if (statSync(p).isDirectory()) return f === 'node_modules' ? undefined : walk(p)
      const r = repoRel(repo, p)
      if (!/\.tsx?$/.test(f) || r.startsWith('lib/llm/') || r.startsWith('lib/company/') || pending.has(r)) return
      const src = readSource(p)
      for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'@\/lib\/llm'/g)) {
        if (/\b(generateText|generateObject|researchThenShape)\b/.test(m[1])) hits.push(r)
      }
    })
    walk(join(repo, 'lib')); walk(join(repo, 'app')); walk(join(repo, 'components'))
    expect(hits).toEqual([])
  })
})
