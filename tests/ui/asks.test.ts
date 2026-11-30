import { afterAll, describe, expect, it } from 'vitest'
import { db } from '@/lib/db'
import { askState, getAsk, listAsks, plainReason, UNREADABLE } from '@/lib/ui/asks'

const d = (status: string, extra: { clarify?: string | null; error_message?: string | null } = {}) =>
  ({ status, clarify: extra.clarify ?? null, error_message: extra.error_message ?? null })
const t = (status: string, error_message: string | null = null) => ({ status, error_message })

describe('the status word for an ask', () => {
  const cases: Array<[string, ReturnType<typeof d>, ReturnType<typeof t>[], string, string | null]> = [
    ['a question for you', d('needs_clarity', { clarify: 'Which product?' }), [], 'Needs you', 'Which product?'],
    ['still being routed', d('routing'), [], 'Working', null],
    ['a task queued', d('routed'), [t('done'), t('queued')], 'Working', null],
    ['a task running', d('routed'), [t('running')], 'Working', null],
    ['routing failed', d('failed', { error_message: 'Your AI didn’t answer' }), [], "Couldn't do it", 'Your AI didn’t answer'],
    ['a task failed, nothing running', d('routed'), [t('done'), t('failed', 'No source found')], "Couldn't do it", 'No source found'],
    ['a task failed, another still running', d('routed'), [t('failed', 'x'), t('running')], 'Working', null],
    ['all done', d('routed'), [t('done'), t('done')], 'Done', null],
    ['done and cancelled', d('routed'), [t('done'), t('cancelled')], 'Done', null],
    ['routed with nothing to do', d('routed'), [], 'Done', null],
    ['you answered its question (the answer is a new ask)', d('answered', { clarify: 'Which product?' }), [], 'Done', null],
    ['routing failed with no reason stored', d('failed'), [], "Couldn't do it", 'Your Chief of Staff couldn’t pass it on. Try sending it again.'],
    ['routing failed with a raw error', d('failed', { error_message: 'TypeError: Cannot read properties of undefined\n    at route (chief-of-staff.ts:60:3)' }), [], "Couldn't do it", 'Your Chief of Staff couldn’t pass it on. Try sending it again.'],
  ]
  for (const [name, dir, tasks, word, reason] of cases) {
    it(name, () => expect(askState(dir, tasks)).toEqual({ word, reason }))
  }
})

describe('plainReason', () => {
  it('keeps a sentence, drops the old “Routing failed”, stack traces and JSON dumps', () => {
    expect(plainReason('Your AI didn’t answer')).toBe('Your AI didn’t answer')
    expect(plainReason('Routing failed')).toMatch(/couldn’t pass it on/)
    expect(plainReason('{"error":{"type":"overloaded_error"}}')).toMatch(/couldn’t pass it on/)
    // A schema failure reads as what it means, never as validator output.
    const schema = plainReason('Chief of Staff returned output that doesn\'t match the expected format. (-understanding: Invalid input: expected string, received undefined)')
    expect(schema).toBe(UNREADABLE)
    expect(schema).not.toMatch(/Invalid input|received undefined/)
    expect(plainReason('x'.repeat(400))).toHaveLength(278)
  })
})

describe('listAsks reads the asks and their work', () => {
  const ids: string[] = []
  afterAll(async () => {
    if (ids.length) await db().from('directives').delete().in('id', ids)
  })

  it('newest first, each with its tasks and status word', async () => {
    const at = (ms: number) => new Date(Date.UTC(2099, 0, 1) + ms).toISOString()
    const { data, error } = await db().from('directives').insert([
      { text: 'TEST: older ask', status: 'routed', created_at: at(0) },
      { text: 'TEST: newer ask', status: 'routed', target_exec: 'cmo', created_at: at(1000) },
    ]).select('id, text')
    if (error) throw error
    const older = data!.find(r => r.text === 'TEST: older ask')!.id as string
    const newer = data!.find(r => r.text === 'TEST: newer ask')!.id as string
    ids.push(older, newer)
    const { error: e2 } = await db().from('tasks').insert([
      { directive_id: newer, exec: 'cmo', task: 'TEST: write the plan', origin: 'founder', status: 'running' },
      { directive_id: older, exec: 'cfo', task: 'TEST: check the price', origin: 'founder', status: 'done', result_summary: 'Checked' },
    ])
    if (e2) throw e2

    const asks = await listAsks(2)
    expect(asks.map(a => a.id)).toEqual([newer, older])
    expect(asks[0]).toMatchObject({ target_exec: 'cmo', state: { word: 'Working' } })
    expect(asks[0].tasks.map(x => x.task)).toEqual(['TEST: write the plan'])
    expect(asks[1]).toMatchObject({ state: { word: 'Done' } })
    expect(asks[1].tasks[0].result_summary).toBe('Checked')

    await db().from('tasks').update({ status: 'done' }).eq('directive_id', newer)
    expect((await getAsk(newer))?.state.word).toBe('Done')
  })

  it('finds no ask for an id that is not one', async () => {
    expect(await getAsk('not-an-id')).toBeNull()
    expect(await getAsk('00000000-0000-0000-0000-000000000000')).toBeNull()
  })
})
