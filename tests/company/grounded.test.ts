import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { db } from '@/lib/db'
import { renderBrief, loadBrain } from '@/lib/engine/brain'
import { setFakeHandler } from '@/lib/llm/providers/fake'
import type { ProviderRequest } from '@/lib/llm/types'
import { createTasks, executeTask } from '@/lib/engine/execs/tasks'
import { RESEARCH } from '../fixtures'

// A call that searches the web carries no private context; a call that reads
// files carries no web-sourced sections (FINAL.md, Grounded calls).
const PRIVATE = 'PRIVCANARY-5521'
const seen: ProviderRequest[] = []
const text = (r: ProviderRequest) => `${r.system}\n${r.prompt}`
let productId = ''
let repo = ''

beforeAll(async () => {
  repo = mkdtempSync(path.join(tmpdir(), 'markos-grounded-'))
  writeFileSync(path.join(repo, 'index.ts'), 'export const x = 1\n')
  const { data, error } = await db().from('products').insert({
    name: 'TEST: grounded', url: 'https://grounded.example.test', description: 'A public one-liner',
    goals: [`Reach 100 paying users ${PRIVATE}`], already_tried: `Cold email ${PRIVATE}`, raising: true,
    repo_paths: [repo], night_enabled: false,
  }).select('id').single()
  if (error) throw error
  productId = data.id
  await db().from('product_brains').upsert({ product_id: productId, research: RESEARCH }, { onConflict: 'product_id' })
  setFakeHandler(req => {
    seen.push(req)
    const k = Object.keys((req.jsonSchema?.properties ?? {}) as object)
    if (k.includes('deliverable')) return { text: JSON.stringify({ summary: 'Done.', deliverable: 'Done.', findings: [], content_drafts: [], pipeline_adds: [], numbers_needed: [], handoffs: [], open_questions: [] }) }
    return { text: req.jsonSchema ? '{}' : 'Working notes.' }
  })
})

afterAll(async () => {
  await db().from('tasks').delete().eq('product_id', productId)
  await db().from('products').delete().eq('id', productId)
  rmSync(repo, { recursive: true, force: true })
})

describe('grounded calls carry no private context', () => {
  it('the public brief has only public product facts', async () => {
    const brain = await loadBrain(productId)
    const pub = renderBrief(brain, { audience: 'public' })
    expect(pub).toContain('A public one-liner')
    expect(pub).not.toContain(PRIVATE)
    expect(pub).not.toMatch(/raising|ad budget|launch date/i)
    const files = renderBrief(brain, { research: true, strategy: true, audience: 'files' })
    expect(files).not.toContain('## RESEARCH')
    expect(renderBrief(brain)).toContain('## RESEARCH')
  })

  it('a task’s web search sees no goals, calendar or private fields; its file read sees no web research', async () => {
    for (const exec of ['cfo'] as const) {
      const [id] = await createTasks([{ exec, productId, task: 'Check the signup flow', origin: 'night' }])
      await executeTask(id)
    }
    const grounded = seen.filter(r => r.grounded)
    const files = seen.filter(r => (r.readPaths ?? []).length > 0)
    expect(grounded.length).toBeGreaterThan(0)
    expect(files.length).toBeGreaterThan(0)
    for (const r of grounded) {
      expect(text(r)).not.toContain(PRIVATE)
      expect(text(r)).not.toContain("FOUNDER'S CALENDAR")
    }
    for (const r of files) expect(text(r)).not.toContain('## RESEARCH')
  })
})
