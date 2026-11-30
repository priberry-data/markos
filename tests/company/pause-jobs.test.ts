import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { pause, resume } from '@/lib/company/controls'
import { startAgentRun } from '@/lib/engine/orchestrator'
import { founderSays } from '@/lib/engine/execs/team-room'
import { DIAGNOSTIC_PREFIX, isJobRunning, PausedError, startJob } from '@/lib/utils/jobs'
import { POST as intake } from '@/app/api/products/[id]/intake/route'
import { POST as directive } from '@/app/api/directives/route'
import { POST as taskAction } from '@/app/api/tasks/[id]/route'
import { resetControls } from './controls-helpers'

// Pause stops every model call (design §9): no new job starts, running ones are stopped,
// and nothing is left half-started.

let productId = ''

beforeAll(async () => {
  const { data, error } = await db().from('products').insert({ name: 'TEST: pause jobs', url: 'https://pause.example.test', night_enabled: false }).select('id').single()
  if (error) throw error
  productId = data.id
})

afterEach(async () => {
  await resume()
  await resetControls()
})

afterAll(async () => {
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('agent_runs').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
})

describe('Pause and jobs', () => {
  it('refuses a new job while Paused, except a founder diagnostic', async () => {
    await pause()
    expect(() => startJob('test:paused', async () => {})).toThrow(PausedError)
    expect(() => startJob('test:paused', async () => {})).toThrow('Paused · Resume to run this')
    expect(isJobRunning('test:paused')).toBe(false)
    await expect(startJob(`${DIAGNOSTIC_PREFIX}test-ai`, async () => 'ok')).resolves.toBe('ok')
    await expect(startJob('test:small-night', async () => 'ok', { allowWhilePaused: true })).resolves.toBe('ok')
    await resume()
    await expect(startJob('test:after-resume', async () => 'ran')).resolves.toBe('ran')
  })

  it('Pause stops a running job', async () => {
    let reason = ''
    const job = startJob('test:long', signal => new Promise<void>(resolve => {
      signal.addEventListener('abort', () => { reason = (signal.reason as Error).message; resolve() })
    }))
    expect(isJobRunning('test:long')).toBe(true)
    await pause()
    await job
    expect(reason).toBe('Paused by you')
    expect(isJobRunning('test:long')).toBe(false)
  })

  it('a Paused run is refused before its run row is written', async () => {
    await pause()
    await expect(startAgentRun(productId, 'content')).rejects.toThrow(PausedError)
    const { data } = await db().from('agent_runs').select('id').eq('product_id', productId)
    expect(data).toEqual([])
  })

  it('the team room and the repo read are refused while Paused, with nothing written', async () => {
    await pause()
    const marker = `paused-room-${Date.now()}`
    await expect(founderSays(marker)).rejects.toThrow(PausedError)
    const { data: posts } = await db().from('team_messages').select('id').eq('content', marker)
    expect(posts).toEqual([])
    const res = await intake(new Request('http://localhost') as never, { params: Promise.resolve({ id: productId }) })
    expect(res.status).toBe(423)
    const { data: p } = await db().from('products').select('intake_status').eq('id', productId).single()
    expect(p!.intake_status).not.toBe('reading')
  })

  it('an instruction typed while Paused is refused (423) and never saved at "routing"', async () => {
    await pause()
    const text = `paused-directive-${Date.now()}`
    const res = await directive(new Request('http://localhost/api/directives', { method: 'POST', body: JSON.stringify({ text }) }) as never)
    expect(res.status).toBe(423)
    const { data } = await db().from('directives').select('id').eq('text', text)
    expect(data).toEqual([])
  })

  it('Retry and Reroute while Paused are refused (423) and change nothing', async () => {
    const { data: t, error } = await db().from('tasks').insert({
      exec: 'cto', product_id: productId, task: 'paused retry', origin: 'night', status: 'failed', result_summary: 'Earlier result',
    }).select('id').single()
    if (error) throw error
    await pause()
    for (const body of [{ action: 'retry' }, { action: 'reroute', exec: 'cpo' }]) {
      const res = await taskAction(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }) as never, { params: Promise.resolve({ id: t.id }) })
      expect(res.status).toBe(423)
    }
    const { data: after } = await db().from('tasks').select('status, exec, result_summary').eq('id', t.id).single()
    expect(after).toEqual({ status: 'failed', exec: 'cto', result_summary: 'Earlier result' })
  })
})
