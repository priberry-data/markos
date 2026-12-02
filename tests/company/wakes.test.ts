import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest, ProviderResponse } from '@/lib/llm/types'
import { setClockForTests } from '@/lib/utils/clock'
import { PausedError } from '@/lib/utils/jobs'
import { pause, resume } from '@/lib/company/controls'
import { submitAsk } from '@/lib/company/router'
import {
  CLOUD_SLOTS, LOCAL_SLOTS, MOVED_ASIDE, priorityOf, resetWakesForTests, stopCurrent, wake, wakeState, waitLine, withPlace,
} from '@/lib/company/wakes'
import { startNight } from '@/lib/engine/execs/night'
import { POST as stopRoute } from '@/app/api/wakes/stop/route'
import { GET as lineRoute } from '@/app/api/wakes/route'
import { resetControls } from './controls-helpers'
import { TASK, newProduct, status, taskIn } from './work-helpers'
import { sourceFiles, read, rel } from '../ui/source'
import { readSource } from '../source'

// Slice 4b-2: the priority scheduler. Your ask goes first, one job at a time on this computer,
// up to three elsewhere, and Stop it moves the job on this computer aside. Test database, fake AI
// ('fake:local' stands for a model on this computer, 'fake:fake' for one elsewhere).

const NAME = 'TEST wakes'
let productId = ''
const forced = process.env.MARKOS_FORCE_MODEL
const nights: string[] = []
const gate = () => { let open!: () => void; const p = new Promise<void>(r => { open = r }); return { p, open } }
const until = async (fn: () => boolean | Promise<boolean>, ms = 30_000) => {
  const end = Date.now() + ms
  while (!(await fn())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 25)) }
}
const answer = (req: ProviderRequest): Partial<ProviderResponse> => ({ text: req.jsonSchema ? JSON.stringify(TASK) : 'notes' })
/** A call that runs until its signal aborts (the job holding the place on this computer). */
const hang = (req: ProviderRequest, onAbort: () => void) => new Promise<Partial<ProviderResponse>>((_, reject) => {
  req.signal?.addEventListener('abort', () => { onAbort(); reject(req.signal!.reason) }, { once: true })
})

beforeAll(async () => {
  productId = await newProduct(NAME)
})

afterEach(async () => {
  process.env.MARKOS_FORCE_MODEL = forced
  setClockForTests(null)
  setFakeHandler(answer)
  await resetControls()
  resetWakesForTests()
})

afterAll(async () => {
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('agent_runs').delete().eq('product_id', productId)
  const { data: asks } = await db().from('directives').select('id').like('text', 'TEST: wakes%')
  const ids = (asks ?? []).map(a => a.id as string)
  if (ids.length) {
    await db().from('tasks').delete().in('directive_id', ids)
    await db().from('agent_runs').delete().in('directive_id', ids)
    await db().from('directives').delete().in('id', ids)
  }
  if (nights.length) {
    await db().from('agent_runs').delete().in('night_id', nights)
    await db().from('nights').delete().in('id', nights)
  }
  await db().from('products').delete().eq('id', productId)
})

describe('priority', () => {
  it('routing your ask, then your asks’ and decisions’ work, then repeats, then the team’s own', () => {
    expect(priorityOf('route')).toBe(0)
    expect(priorityOf('task', 'founder')).toBe(1)
    expect(priorityOf('task', 'decision')).toBe(1)
    expect(priorityOf('step', 'routine')).toBe(2)
    expect(priorityOf('task', 'cmo')).toBe(3)
    expect(priorityOf('step', null)).toBe(3)
  })
})

describe('admission', () => {
  it('work elsewhere runs 3 at once; work on this computer runs 1 at a time', async () => {
    for (const [model, slots] of [['fake:fake', CLOUD_SLOTS], ['fake:local', LOCAL_SLOTS]] as const) {
      process.env.MARKOS_FORCE_MODEL = model
      const g = gate()
      let running = 0
      let most = 0
      const all = Array.from({ length: 5 }, (_, i) => withPlace({ name: `admit ${i}`, seat: 'cmo' }, async () => {
        running++; most = Math.max(most, running); await g.p; running--
      }))
      await until(() => wakeState().holding.length === slots && wakeState().waiting.length === 5 - slots)
      expect(wakeState().holding.every(h => h.local === (model === 'fake:local'))).toBe(true)
      g.open()
      await Promise.all(all)
      expect(most).toBe(slots)
      expect(wakeState()).toEqual({ holding: [], waiting: [] })
    }
  })

  it('on this computer: when the place frees, your ask is routed first, then your asks’ work, then repeats, then the team’s', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    const order: string[] = []
    const hold = gate()
    const night = withPlace({ name: 'a night step', seat: 'cmo' }, () => hold.p)
    await until(() => wakeState().holding.length === 1)
    const step = (name: string, origin: string) => withPlace({ name, seat: 'cmo', origin }, async () => { order.push(name) })
    const team = step('team', 'cmo')
    const repeat = step('repeat', 'routine')
    const mine = step('mine', 'founder')
    setFakeHandler(req => {
      if (req.prompt.includes('TEST: wakes order') && !order.includes('route')) order.push('route')
      return { text: '{}' }
    })
    const id = await submitAsk({ text: 'TEST: wakes order ask', origin: 'founder' })
    await until(() => wakeState().waiting.some(w => w.key === `directive:${id}`))
    hold.open()
    await Promise.all([night, team, repeat, mine])
    expect(order).toEqual(['route', 'mine', 'repeat', 'team'])
  })

  it('the same work woken twice runs once', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    const hold = gate()
    const step = withPlace({ name: 'held', seat: 'cmo' }, () => hold.p)
    // The held step must have the place before the task is woken: on a slow runner (Windows CI, 5a)
    // the task could take it first, finish, and leave nothing waiting to look at.
    await until(() => wakeState().holding.length === 1)
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId, task: 'TEST: wakes twice' })
    wake('task', id)
    wake('task', id)
    await until(() => wakeState().waiting.length === 1)
    await new Promise(r => setTimeout(r, 100))
    expect(wakeState().waiting.map(w => w.key)).toEqual([`task:${id}`])
    hold.open()
    await step
    await until(async () => (await status(id)) === 'done')
  })
})

describe('Stop it', () => {
  it('aborts the current call (the fake sees its signal abort), puts the task back in the queue, and it runs again after your ask', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId, task: 'TEST: wakes stop task' })
    const order: string[] = []
    let aborted = false
    let taskCalls = 0
    setFakeHandler(req => {
      if (req.prompt.includes('TEST: wakes stop ask')) { if (!order.includes('route')) order.push('route'); return { text: '{}' } }
      if (!req.prompt.includes('TEST: wakes stop task')) return answer(req)
      if (++taskCalls === 1) return hang(req, () => { aborted = true })
      if (!order.includes('task again')) order.push('task again')
      return answer(req)
    })
    wake('task', id)
    await until(() => taskCalls === 1)
    // Nothing waits for the place: Stop it moves nothing.
    expect(stopCurrent()).toBeNull()
    const ask = await submitAsk({ text: 'TEST: wakes stop ask', origin: 'founder' })
    await until(() => wakeState().waiting.some(w => w.key === `directive:${ask}`))
    // The thread's line: what holds the place, about how long it has left, and Stop it.
    const line = await waitLine([`directive:${ask}`])
    expect(line).toMatchObject({ stoppable: true })
    expect(line!.text).toMatch(/^Waiting for the current job, about \d+ min$/)
    const res = await lineRoute(new Request(`http://localhost/api/wakes?keys=directive:${ask}`))
    expect((await res.json()).line).toMatchObject({ stoppable: true })

    const stopped = await (await stopRoute()).json()
    expect(stopped).toEqual({ stopped: true })
    await until(() => aborted)
    await until(async () => (await status(id)) === 'done')
    expect(order).toEqual(['route', 'task again'])
    // Moved aside, never cancelled or failed: one seat run closed as cancelled with the reason, a
    // second that finished, and no "couldn't finish" note.
    await until(async () => !(await db().from('agent_runs').select('id').eq('task_id', id).eq('status', 'running')).data!.length)
    const { data: runs } = await db().from('agent_runs').select('status, error_message').eq('task_id', id).order('started_at')
    expect(runs!.map(r => r.status)).toEqual(['cancelled', expect.stringMatching(/^completed/)])
    expect(runs![0].error_message).toMatch(/Moved aside/)
    const { data: events } = await db().from('run_events').select('kind, data').eq('task_id', id)
    expect((events ?? []).some(e => e.kind === 'note' && (e.data as { about?: string }).about === 'failed')).toBe(false)
    const { data: row } = await db().from('tasks').select('status, error_message').eq('id', id).single()
    expect(row).toEqual({ status: 'done', error_message: null })
  })

  it('a job that can’t be moved aside (routing an ask) is left alone, and the line says no Stop it', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    let routing = 0
    const release = gate()
    setFakeHandler(async req => {
      if (req.prompt.includes('TEST: wakes first ask')) { routing++; await release.p }
      return { text: '{}' }
    })
    const first = await submitAsk({ text: 'TEST: wakes first ask', origin: 'founder' })
    await until(() => routing > 0)
    const second = await submitAsk({ text: 'TEST: wakes second ask', origin: 'founder' })
    await until(() => wakeState().waiting.some(w => w.key === `directive:${second}`))
    expect(stopCurrent()).toBeNull()
    expect(await waitLine([`directive:${second}`])).toMatchObject({ stoppable: false })
    // Its own line: nothing of the first ask waits.
    expect(await waitLine([`directive:${first}`])).toBeNull()
    release.open()
    await until(() => wakeState().holding.length === 0 && wakeState().waiting.length === 0)
  })
})

describe('Pause', () => {
  it('drops the queue: work not started stays queued, nothing starts after, and a wake is refused', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    const hold = gate()
    const step = withPlace({ name: 'held', seat: 'cmo' }, () => hold.p)
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId, task: 'TEST: wakes paused' })
    wake('task', id)
    await until(() => wakeState().waiting.length === 1)
    await pause()
    expect(wakeState().waiting).toEqual([])
    expect(() => wake('task', id)).toThrow(PausedError)
    hold.open()
    await step
    await new Promise(r => setTimeout(r, 300))
    expect(await status(id)).toBe('queued')
    // Resume starts the daytime work the Pause left queued (review 4b, must-fix 2).
    await resume()
    await until(async () => (await status(id)) === 'done')
  })

  it('Resume wakes only daytime work: night work waits for the night (a source check)', () => {
    const src = read('lib/company/leases.ts')
    const body = src.slice(src.indexOf('export async function wakeQueuedDaytime('), src.indexOf('\n}\n', src.indexOf('export async function wakeQueuedDaytime(')))
    expect(body).toMatch(/\.eq\('status', 'queued'\)\.is\('night_id', null\)/)
    expect(body).toMatch(/if \(!mayWake\(\)\) return 0/)
    expect(read('lib/company/controls.ts')).toMatch(/wakeQueuedDaytime\(\)/)
  })
})

describe('the sweep and a run that still holds the place (review 4b, must-fix 2)', () => {
  it('a task put back in the queue under its old run is woken again when that run lets go', async () => {
    // On this computer (the one place), as the earlier tests here leave Keep everything on this computer on.
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    const first = gate()
    let calls = 0
    setFakeHandler(async req => {
      // Only this task's calls (other work in the shared database may run too).
      if (JSON.stringify(req).includes('swept under its run') && ++calls === 1) await first.p
      return answer(req)
    })
    const id = await taskIn('queued', { exec: 'cmo', product_id: productId, task: 'TEST: wakes swept under its run' })
    wake('task', id)
    await until(async () => (await status(id)) === 'running')
    // The computer slept: the lease ran out and the sweep put the task back while the old run
    // still holds task:<id>. Its wake must not be dropped.
    await db().from('tasks').update({ lease_until: new Date(Date.now() - 60_000).toISOString() }).eq('id', id)
    const { sweepLeases } = await import('@/lib/company/leases')
    expect((await sweepLeases()).requeued).toContain(id)
    expect(await status(id)).toBe('queued')
    expect(wakeState().holding.map(h => h.key)).toContain(`task:${id}`)
    // The old run wakes up: its writes are fenced out, it lets go, and the task runs again.
    first.open()
    await until(async () => (await status(id)) === 'done')
    expect(calls).toBeGreaterThan(1)
  })
})

describe('the night', () => {
  it('a night step on this computer holds the place; your ask runs next, the step moved aside by Stop it runs again later', async () => {
    process.env.MARKOS_FORCE_MODEL = 'fake:local'
    // 23:00 tonight: room for the night on a model on this computer.
    // Always ahead of the real clock: AI calls are stamped by the database's clock, so a pinned
    // 23:00 already behind it (a run between 23:00 and midnight) would count the suite's earlier
    // calls toward tonight's 40-call cap and the night would stop at once.
    const at = new Date(); at.setHours(23, 0, 0, 0)
    if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1)
    setClockForTests(at.getTime())
    const a = await taskIn('queued', { exec: 'cmo', product_id: productId, origin: 'cmo', task: 'TEST: wakes night A' })
    const b = await taskIn('queued', { exec: 'cmo', product_id: productId, origin: 'cmo', task: 'TEST: wakes night B' })
    const order: string[] = []
    let aborted = false
    let aCalls = 0
    setFakeHandler(req => {
      if (req.prompt.includes('TEST: wakes night ask')) { if (!order.includes('route')) order.push('route'); return { text: '{}' } }
      if (req.prompt.includes('TEST: wakes night A')) {
        if (++aCalls === 1) return hang(req, () => { aborted = true })
        if (!order.includes('A again')) order.push('A again')
      }
      if (req.prompt.includes('TEST: wakes night B') && !order.includes('B')) order.push('B')
      return answer(req)
    })
    const night = await startNight('manual', { onlyProducts: [productId] })
    nights.push(night)
    await until(() => aCalls === 1, 60_000)
    expect(wakeState().holding.map(h => h.kind)).toEqual(['step'])
    const ask = await submitAsk({ text: 'TEST: wakes night ask', origin: 'founder' })
    await until(() => wakeState().waiting.some(w => w.key === `directive:${ask}`))
    expect(stopCurrent()).toMatchObject({ key: expect.stringContaining('TEST: wakes night A') })
    await until(() => aborted)
    await until(async () => (await db().from('nights').select('status').eq('id', night).single()).data!.status !== 'running', 120_000)
    expect(order.slice(0, 3)).toEqual(['route', 'B', 'A again'])
    expect(await status(a)).toBe('done')
    expect(await status(b)).toBe('done')
    const { data: row } = await db().from('nights').select('log').eq('id', night).single()
    const log = row!.log as Array<{ step: string; status: string; detail?: string }>
    const aSteps = log.filter(l => l.step.includes('TEST: wakes night A'))
    expect(aSteps.map(l => l.status)).toEqual(['skipped', 'done'])
    expect(aSteps[0].detail).toBe(MOVED_ASIDE)
    // Never counted as a failure, and never the night's Stop.
    expect(log.some(l => l.status === 'failed' && l.step.includes('TEST: wakes'))).toBe(false)
  }, 180_000)
})

describe('the source', () => {
  it('no task or ask is started outside the scheduler', () => {
    const offenders = sourceFiles('lib', 'app', 'components').filter(f => rel(f) !== 'lib/company/wakes.ts')
      .filter(f => /startJob\(\s*`(task|directive):/.test(read(f)))
      .map(rel)
    expect(offenders).toEqual([])
  })

  it('every night step waits for its place, and Pause drops the queue', () => {
    const night = readSource('lib/engine/execs/night.ts')
    expect(night).toMatch(/withPlace\(/)
    const controls = readSource('lib/company/controls.ts')
    expect(controls).toMatch(/drainWaiting\(/)
  })
})
